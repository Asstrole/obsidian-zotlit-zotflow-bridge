const { Plugin, Notice, PluginSettingTab, Setting, requestUrl } = require("obsidian");
const { spawn } = require("child_process");
const fs = require("fs");
const path = require("path");
const os = require("os");

const IS_FLATPAK = Boolean(process.env.FLATPAK_ID || fs.existsSync("/.flatpak-info"));

const DEFAULT_SETTINGS = {
  bridgeZotLitNotesToZotFlow: true,
  zoteroNativeDragDrop: true,
  readerInsertPill: true,
  openPdfInAdjacentPane: true,
  showFloatingSwatchBar: true,
  floatingBarMode: "text",
  showSwatchDigits: true,
  showSwatchFormatMenu: true,
  zoteroLibraryIdOverride: "",
};

// =============================================================================
// v2.7 Pure Helper Layer (no Obsidian/DOM dependencies → unit-tested in Node)
// Zotero-native annotation serialization, ZotFlow-compatible Markdown, heading
// resolution, and link parsing.
// =============================================================================
const AGY_ANNOT_MIME = "application/x-agy-zotero-annotations";
const ZF_CITATION_MIME = "application/zotflow-citation";
const ZF_READER_VIEW = "zotflow-zotero-reader-view";
const ZF_NOTE_VIEW = "zotflow-note-editor-view";

// Mirrors Zotero's EditorInstanceUtilities._transformTextToHTML (escape + <br>)
function zoteroEscapeHtmlText(text) {
  return String(text || "")
    .replace(/&/g, "&#x26;")
    .replace(/</g, "&#x3C;")
    .replace(/\r?\n/g, "<br>");
}

// Minimal escape set verified against ZotFlow's real md2html: these characters
// otherwise become <code>/<em>/<strong>/strike/math when the note syncs to Zotero.
function escapeZfQuoteMarkdown(text) {
  return String(text || "")
    .replace(/([\\`*_~$])/g, "\\$1")
    .replace(/&/g, "&#x26;")
    .replace(/</g, "&#x3C;")
    .replace(/\r?\n/g, "<br>");
}

function zoteroItemURI(libPath, libraryID, key) {
  return `http://zotero.org/${libPath === "groups" ? "groups" : "users"}/${libraryID}/items/${key}`;
}

function isZoteroKey(k) {
  return typeof k === "string" && /^[A-Z0-9]{8}$/.test(k);
}

function formatAuthorYearFromFrontmatter(fm, fallbackTitle) {
  const rawCreators = Array.isArray(fm?.creators)
    ? fm.creators
    : Array.isArray(fm?.authors)
    ? fm.authors
    : fm?.author
    ? [fm.author]
    : [];
  const lastNames = rawCreators
    .map((c) => {
      if (c && typeof c === "object") return String(c.lastName || c.name || "").trim();
      const s = String(c || "").trim();
      if (!s) return "";
      if (s.includes(",")) return s.split(",")[0].trim();
      const parts = s.split(/\s+/);
      return parts[parts.length - 1];
    })
    .filter(Boolean);
  const yrMatch = String(fm?.year || fm?.date || "").match(/(?:18|19|20|21)\d{2}/);
  const yr = yrMatch ? yrMatch[0] : "n.d.";
  if (lastNames.length === 1) return `${lastNames[0]}, ${yr}`;
  if (lastNames.length === 2) return `${lastNames[0]} & ${lastNames[1]}, ${yr}`;
  if (lastNames.length >= 3) return `${lastNames[0]} et al., ${yr}`;
  return `${String(fm?.title || fallbackTitle || "Zotero Item").slice(0, 45)}, ${yr}`;
}

// Exactly the JSON Zotero 7 stores in <span class="highlight" data-annotation="...">
// (key order: attachmentURI, annotationKey, color, pageLabel, position, citationItem).
function buildStoredAnnotation(ann, ctx) {
  const stored = { attachmentURI: zoteroItemURI(ctx.libPath, ctx.libraryID, ctx.attachmentKey) };
  if (isZoteroKey(ann.id)) stored.annotationKey = ann.id;
  if (ann.color) stored.color = ann.color;
  if (ann.pageLabel !== undefined && ann.pageLabel !== null && ann.pageLabel !== "") {
    stored.pageLabel = String(ann.pageLabel);
  }
  if (ann.position) stored.position = ann.position;
  if (ctx.parentKey) {
    const ci = { uris: [zoteroItemURI(ctx.libPath, ctx.libraryID, ctx.parentKey)] };
    if (stored.pageLabel) ci.locator = stored.pageLabel;
    stored.citationItem = ci;
  }
  return stored;
}

function buildCitationObject(ann, ctx) {
  if (!ctx.parentKey) return null;
  const item = { uris: [zoteroItemURI(ctx.libPath, ctx.libraryID, ctx.parentKey)] };
  if (ann.pageLabel !== undefined && ann.pageLabel !== null && ann.pageLabel !== "") {
    item.locator = String(ann.pageLabel);
  }
  return { citationItems: [item], properties: {} };
}

function citationLabelFor(ann, ctx) {
  const base = ctx.authorYear || "Source";
  return ann.pageLabel ? `${base}, p. ${ann.pageLabel}` : base;
}

function annotationSpanClass(ann) {
  return ann.type === "underline" ? "underline" : "highlight";
}

function annotationNavigation(ann) {
  if (isZoteroKey(ann.id)) return { annotationID: ann.id };
  if (ann.position && Array.isArray(ann.position.rects) && ann.position.rects.length) {
    return { position: ann.position };
  }
  if (ann.position && Number.isInteger(ann.position.pageIndex)) return { pageIndex: ann.position.pageIndex };
  return null;
}

// Zotero-native note HTML (what Zotero 7's "Add to Note"/drag inserts:
// template "<p>{{highlight}} {{citation}} {{comment}}</p>").
function buildZoteroNoteHTML(annotations, ctx) {
  const out = [];
  for (const ann of annotations || []) {
    if (!ann || ann.type === "ink" || ann.type === "image") continue;
    const parts = [];
    if (ann.text && String(ann.text).trim()) {
      const stored = buildStoredAnnotation(ann, ctx);
      parts.push(
        `<span class="${annotationSpanClass(ann)}" data-annotation="${encodeURIComponent(JSON.stringify(stored))}">“${zoteroEscapeHtmlText(
          String(ann.text).trim()
        )}”</span>`
      );
    }
    const cit = buildCitationObject(ann, ctx);
    if (cit) {
      parts.push(
        `<span class="citation" data-citation="${encodeURIComponent(JSON.stringify(cit))}">(<span class="citation-item">${zoteroEscapeHtmlText(
          citationLabelFor(ann, ctx)
        )}</span>)</span>`
      );
    }
    if (ann.comment && String(ann.comment).trim()) parts.push(zoteroEscapeHtmlText(String(ann.comment).trim()));
    if (parts.length) out.push(`<p>${parts.join(" ")}</p>`);
  }
  return out.join("\n");
}

// ZotFlow-compatible Markdown (identical to what ZotFlow's html2md emits for the
// Zotero HTML above, with zotflow-span-link anchors that md2html strips again).
function buildZotFlowMarkdown(annotations, ctx) {
  const lib = encodeURIComponent(String(ctx.libraryID));
  const blocks = [];
  for (const ann of annotations || []) {
    if (!ann || ann.type === "ink" || ann.type === "image") continue;
    const parts = [];
    if (ann.text && String(ann.text).trim()) {
      const stored = buildStoredAnnotation(ann, ctx);
      const quote = `“${escapeZfQuoteMarkdown(String(ann.text).trim())}”`;
      const nav = annotationNavigation(ann);
      const inner = nav
        ? `<a class="zotflow-span-link" href="obsidian://zotflow?type=open-attachment&#x26;libraryID=${lib}&#x26;key=${
            ctx.attachmentKey
          }&#x26;navigation=${encodeURIComponent(JSON.stringify(nav))}">${quote}</a>`
        : quote;
      parts.push(
        `<span class="${annotationSpanClass(ann)}" data-annotation="${encodeURIComponent(JSON.stringify(stored))}">${inner}</span>`
      );
    }
    const cit = buildCitationObject(ann, ctx);
    if (cit) {
      parts.push(
        `<span class="citation" data-citation="${encodeURIComponent(
          JSON.stringify(cit)
        )}"><a class="zotflow-span-link" href="obsidian://zotflow?type=open-note&#x26;libraryID=${lib}&#x26;key=${
          ctx.parentKey
        }">(<span class="citation-item">${escapeZfQuoteMarkdown(citationLabelFor(ann, ctx))}</span>)</a></span>`
      );
    }
    if (ann.comment && String(ann.comment).trim()) parts.push(escapeZfQuoteMarkdown(String(ann.comment).trim()));
    if (parts.length) blocks.push(parts.join(" "));
  }
  return blocks.join("\n\n");
}

// --- Heading resolution for inter-note links ([Question Structure] → "## “Structure of …”")
const HEADING_STOPWORDS = new Set([
  "a", "an", "the", "of", "and", "or", "to", "in", "on", "for", "with", "by", "at", "from", "as",
  "is", "are", "be", "see", "linked", "note", "p", "pp",
]);

function plainMarkdownLine(l) {
  return String(l || "")
    .replace(/<[^>]+>/g, "")
    .replace(/!?\[\[([^\]|]+)\|([^\]]+)\]\]/g, "$2")
    .replace(/!?\[\[([^\]]+)\]\]/g, "$1")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/&#x26;|&amp;/gi, "&")
    .replace(/&#x3C;|&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/\\([\\`*_{}\[\]()#+\-.!~|$=])/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

function parseHeadingLine(l) {
  const m = String(l || "").match(/^\s*(?:>\s*)*(#{1,6})\s+(.*)$/);
  return m ? { level: m[1].length, text: plainMarkdownLine(m[2]) } : null;
}

function normalizeForMatch(s) {
  return String(s || "")
    .toLowerCase()
    .replace(/\((?:[^()]*?\b(?:18|19|20|21)\d{2}\b[^()]*?)\)/g, " ") // strip "(Roberts, 2020, p. 3185)"
    .replace(/\(s\)/g, "s")
    .replace(/[“”"'‘’`]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function singularize(w) {
  if (w.length > 4 && w.endsWith("ies")) return w.slice(0, -3) + "y";
  if (w.length > 3 && w.endsWith("s") && !/(ss|us|is|as)$/.test(w)) return w.slice(0, -1);
  return w;
}

function matchTokens(s) {
  return normalizeForMatch(s)
    .split(" ")
    .filter((w) => w && !HEADING_STOPWORDS.has(w))
    .map(singularize);
}

function stem6(w) {
  return w.length >= 5 ? w.slice(0, 6) : w;
}

function scoreHeadingAgainstLabel(label, headingText) {
  const nL = normalizeForMatch(label);
  const nH = normalizeForMatch(headingText);
  if (!nL || !nH) return { score: 0, tier: 0 };
  if (nH === nL) return { score: 100, tier: 1 };
  if (` ${nH} `.includes(` ${nL} `)) return { score: 80 - Math.min(20, (nH.length - nL.length) / 10), tier: 1 };
  const tl = matchTokens(label);
  const th = matchTokens(headingText);
  if (!tl.length || !th.length) return { score: 0, tier: 0 };
  let exact = 0;
  let stemmed = 0;
  for (const w of tl) {
    if (th.includes(w)) exact++;
    else if (th.some((h) => stem6(h) === stem6(w))) stemmed++;
  }
  const cov = (exact + 0.6 * stemmed) / tl.length;
  const matched = exact + stemmed;
  const score = cov * 60 + exact * 2 - Math.max(0, th.length - matched) * 0.5;
  if (cov >= 0.5) return { score, tier: 1 };
  if (exact >= 1) return { score, tier: 2 };
  return { score: 0, tier: 0 };
}

// Returns { line, how } (0-based line within `lines`) or null.
function findBestHeadingLine(lines, label, opts) {
  const o = opts || {};
  const start = Math.max(0, o.start || 0);
  const end = Math.min(lines.length, o.end === undefined ? lines.length : o.end);
  const cleanLabel = plainMarkdownLine(label || "");
  if (normalizeForMatch(cleanLabel).length < 2) return null;
  let best = null;
  for (let i = start; i < end; i++) {
    const h = parseHeadingLine(lines[i]);
    if (!h) continue;
    const s = scoreHeadingAgainstLabel(cleanLabel, h.text);
    if (!s.tier) continue;
    if (
      !best ||
      s.tier < best.tier ||
      (s.tier === best.tier && s.score > best.score + 1e-9)
    ) {
      best = { line: i, tier: s.tier, score: s.score, how: s.tier === 1 ? "heading" : "heading-partial" };
    }
  }
  if (best && best.tier === 1) return { line: best.line, how: best.how };
  // Body phrase fallback ("Participant Point of View" mentioned in prose)
  const nL = normalizeForMatch(cleanLabel);
  if (nL.length >= 4) {
    for (let i = start; i < end; i++) {
      if (parseHeadingLine(lines[i])) continue;
      if (` ${normalizeForMatch(plainMarkdownLine(lines[i]))} `.includes(` ${nL} `)) return { line: i, how: "body" };
    }
  }
  if (best) return { line: best.line, how: best.how };
  if (o.contextLabel && o.contextLabel !== label) {
    const ctxHit = findBestHeadingLine(lines, o.contextLabel, { start, end });
    if (ctxHit) return { line: ctxHit.line, how: "context" };
  }
  return null;
}

// Parse the markdown/wiki link covering `offset` within a single line of text.
function parseLinkAtOffset(lineText, offset) {
  const t = String(lineText || "");
  const re = /(!?)\[\[([^\]]+)\]\]|\[((?:\\\]|[^\]])*)\]\(([^)\s]+)\)/g;
  let m;
  while ((m = re.exec(t))) {
    const from = m.index;
    const to = m.index + m[0].length;
    if (offset < from || offset > to) continue;
    if (m[2] !== undefined) {
      const inner = m[2];
      const pipe = inner.indexOf("|");
      return {
        kind: "wiki",
        target: (pipe >= 0 ? inner.slice(0, pipe) : inner).trim(),
        label: (pipe >= 0 ? inner.slice(pipe + 1) : inner).trim(),
        embed: m[1] === "!",
        from,
        to,
      };
    }
    return { kind: "md", label: m[3].replace(/\\\]/g, "]"), target: m[4].replace(/&#x26;|&amp;/g, "&"), from, to };
  }
  return null;
}

function nearestHeadingAbove(lines, lineIdx) {
  for (let i = Math.min(lineIdx, lines.length - 1); i >= 0; i--) {
    const h = parseHeadingLine(lines[i]);
    if (h) return h.text;
  }
  return "";
}

// Navigation object for ZotFlow's reader from a decoded data-annotation JSON.
function navigationFromStoredAnnotation(dec) {
  const k = String(dec?.annotationKey || "").toUpperCase();
  if (isZoteroKey(k)) return { annotationID: k };
  const pos = dec?.position;
  if (pos && Array.isArray(pos.rects) && pos.rects.length) return { position: pos };
  if (pos && Number.isInteger(pos.pageIndex)) return { pageIndex: pos.pageIndex };
  return null;
}

class ZotLitZotFlowBridgeSettingTab extends PluginSettingTab {
  constructor(app, plugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display() {
    const { containerEl } = this;
    containerEl.empty();
    new Setting(containerEl).setName("ZotLit + ZotFlow bridge").setHeading();

    new Setting(containerEl)
      .setName("Bridge ZotLit zotero:// Note Clicks Into ZotFlow Editor")
      .setDesc("Intercepts zotero://note/... links inside Obsidian and opens the editable Markdown note in _Literature_Notes/ via ZotFlow instead of launching Zotero's desktop editor.")
      .addToggle((tg) =>
        tg.setValue(this.plugin.settings.bridgeZotLitNotesToZotFlow).onChange(async (val) => {
          this.plugin.settings.bridgeZotLitNotesToZotFlow = val;
          await this.plugin.saveSettings();
        })
      );

    containerEl.createEl("h4", { text: "Zotero 7 Parity: PDF Reader ↔ Note Bridge" });

    new Setting(containerEl)
      .setName("Zotero-Native Drag, Drop & Paste Into Notes")
      .setDesc(
        "Dragging (or copying) a PDF highlight or text selection from ZotFlow's PDF Reader into a note inserts a live Zotero quote + citation (<span class=\"highlight\" data-annotation> + <span class=\"citation\">) that round-trips to Zotero 7. Hold Shift / Ctrl / Alt while dropping to use ZotFlow's own citation formats instead."
      )
      .addToggle((tg) =>
        tg.setValue(this.plugin.settings.zoteroNativeDragDrop).onChange(async (val) => {
          this.plugin.settings.zoteroNativeDragDrop = val;
          await this.plugin.saveSettings();
        })
      );

    new Setting(containerEl)
      .setName("📥 Add to Note Pill in the PDF Reader")
      .setDesc(
        "Adds a clickable + draggable “📥 Add to Note” pill to the Reader's selection colour popover and annotation sidebar cards, plus Add to Note / Copy Z-Link rows in the Reader's right-click menus. Inserts into the most recently focused note (standalone Zotero child-note tab or Markdown note)."
      )
      .addToggle((tg) =>
        tg.setValue(this.plugin.settings.readerInsertPill).onChange(async (val) => {
          this.plugin.settings.readerInsertPill = val;
          await this.plugin.saveSettings();
        })
      );

    new Setting(containerEl)
      .setName("Open PDFs From Notes in the Adjacent Pane")
      .setDesc(
        "When an open-attachment / open-annotation link is clicked inside a note and that PDF is not open yet, open it in the neighbouring split (reusing an existing Reader tab when present) so the note stays visible side-by-side."
      )
      .addToggle((tg) =>
        tg.setValue(this.plugin.settings.openPdfInAdjacentPane).onChange(async (val) => {
          this.plugin.settings.openPdfInAdjacentPane = val;
          await this.plugin.saveSettings();
        })
      );

    new Setting(containerEl)
      .setName("Floating Taxonomy Colour Swatch Bar")
      .setDesc(
        "When 3+ characters are selected in a note (Markdown or standalone Zotero child-note), show the 3-mode (A Text · 🖍 Highlight · U Underline) swatch bar + Aa Formatting + 🔤 Headword + 🧹 Clear + 🔊 Pronounce."
      )
      .addToggle((tg) =>
        tg.setValue(this.plugin.settings.showFloatingSwatchBar).onChange(async (val) => {
          this.plugin.settings.showFloatingSwatchBar = val;
          await this.plugin.saveSettings();
          if (!val && typeof this.plugin.hideSwatchBar === "function") this.plugin.hideSwatchBar();
        })
      );

    new Setting(containerEl)
      .setName("Show Shortcut Digits Inside Swatch Dots")
      .setDesc("Display 1–9 shortcut numbers inside the floating palette's color swatches (matches Zotero Taxonomy Note-Taker).")
      .addToggle((tg) =>
        tg.setValue(this.plugin.settings.showSwatchDigits !== false).onChange(async (val) => {
          this.plugin.settings.showSwatchDigits = val;
          await this.plugin.saveSettings();
        })
      );

    new Setting(containerEl)
      .setName("Show Aa Text Formatting Menu in Floating Bar")
      .setDesc("Include a quick Aa formatting dropdown (Bold, Italic, Underline, Headings, Lists, To-do, Blockquote) inside the floating palette.")
      .addToggle((tg) =>
        tg.setValue(this.plugin.settings.showSwatchFormatMenu !== false).onChange(async (val) => {
          this.plugin.settings.showSwatchFormatMenu = val;
          await this.plugin.saveSettings();
        })
      );

    new Setting(containerEl)
      .setName("Zotero Library ID Override (Optional)")
      .setDesc(
        `Leave blank to auto-detect from ZotFlow (currently: ${this.plugin.getZoteroLibraryId?.() || "not detected"}). Only needed if you sync several libraries and links open the wrong one.`
      )
      .addText((txt) =>
        txt
          .setPlaceholder("auto")
          .setValue(this.plugin.settings.zoteroLibraryIdOverride || "")
          .onChange(async (val) => {
            this.plugin.settings.zoteroLibraryIdOverride = val.replace(/\D/g, "");
            await this.plugin.saveSettings();
          })
      );

  }
}

module.exports = class ZotLitZotFlowBridgePlugin extends Plugin {
  async onload() {
    await this.loadSettings();

    const dedupZotFlowTreeLeaves = () => {
      try {
        const leaves = this.app.workspace.getLeavesOfType("zotflow-tree-view");
        if (leaves.length > 1) {
          for (let i = 1; i < leaves.length; i++) {
            leaves[i].detach();
          }
        }
      } catch (_) {}
    };

    this.addCommand({
      id: "open-zotflow-tree-and-edit",
      name: "Open Zotero Notes Browser Inside Obsidian (ZotFlow Tree View — Deduplicated)",
      callback: () => {
        const leaves = this.app.workspace.getLeavesOfType("zotflow-tree-view");
        if (leaves.length > 0) {
          dedupZotFlowTreeLeaves();
          this.app.workspace.revealLeaf(leaves[0]);
        } else {
          this.app.commands.executeCommandById("zotflow:open-tree-view");
        }
      },
    });

    // =========================================================================
    // 1. Semantic OneNote & Zotero Inline Text-Color / Highlight Taxonomy (v2.4.0)
    // =========================================================================
    const TAXONOMY_COLORS = [
      { id: "yellow",  num: "1", emoji: "🟡", name: "Yellow — Noteworthy / Emphasis / Directive",        hex: "#FFD400", mark: "hl-yellow" },
      { id: "orange",  num: "2", emoji: "🟠", name: "Orange — Questions / Ethics / Conflict / Doubt",    hex: "#F19837", mark: "hl-orange" },
      { id: "red",     num: "3", emoji: "🔴", name: "Red — Consequential Emphasis / Imperative",         hex: "#FF6666", mark: "hl-red" },
      { id: "green",   num: "4", emoji: "🟢", name: "Green — Results / Findings / Symptoms / Effects",   hex: "#5FB236", mark: "hl-green" },
      { id: "blue",    num: "5", emoji: "🔵", name: "Blue — Framework / Theories / Concepts / Terms",    hex: "#2EA8E5", mark: "hl-blue" },
      { id: "violet",  num: "6", emoji: "🟣", name: "Deep Violet — Purpose / Methods / RQs / Experiments",hex: "#9956BE", mark: "hl-violet" },
      { id: "magenta", num: "7", emoji: "🌸", name: "Bright Magenta — Knowledge Gaps / Further Research",hex: "#E56EEE", mark: "hl-magenta" },
      { id: "gray",    num: "8", emoji: "⚫", name: "Slate Gray — Manavelins / Literature Abstracts",    hex: "#7E8386", mark: "hl-gray" },
      { id: "white",   num: "9", emoji: "⚪", name: "Pure White — Crisp White Standout Emphasis",        hex: "#FFFFFF", mark: "hl-white" },
    ];

    const stripColorMarkup = (s) => {
      let prev = "";
      let cur = s || "";
      while (cur !== prev) {
        prev = cur;
        cur = cur
          .replace(/<span\s+[^>]*style=["'][^"']*(?:background-)?color:\s*[^"']+["'][^>]*>([\s\S]*?)<\/span>/gi, "$1")
          .replace(/<font\s+color=["'][^"']+["']\s*>([\s\S]*?)<\/font>/gi, "$1")
          .replace(/<mark(?:\s+[^>]*)?>([\s\S]*?)<\/mark>/gi, "$1")
          .replace(/<u\s+style=["'][^"']*text-decoration-color:\s*[^"']+["']\s*>([\s\S]*?)<\/u>/gi, "$1");
      }
      return cur;
    };

    const getActiveEditorAnyView = () => {
      const mdEd = this.app.workspace.activeEditor?.editor;
      if (mdEd) return mdEd;
      const leafView = this.app.workspace.activeLeaf?.view;
      if (leafView?.editor && typeof leafView.editor.getSelection === "function") return leafView.editor;
      if (leafView?.editor?.editor && typeof leafView.editor.editor.getSelection === "function") {
        return leafView.editor.editor;
      }
      return null;
    };

    const isZotFlowNoteEditorActive = () =>
      this.app.workspace.activeLeaf?.view?.getViewType?.() === ZF_NOTE_VIEW;

    const applyFontColor = (editor, hex) => {
      const ed = editor || getActiveEditorAnyView();
      const sel = ed ? ed.getSelection() : "";
      if (!ed || !sel) {
        new Notice("Select words first to apply OneNote-style taxonomy font color.");
        return;
      }
      const clean = stripColorMarkup(sel);
      ed.replaceSelection(`<span style="color: ${hex}">${clean}</span>`);
    };

    const applyBgHighlight = (editor, tcOrMarkCls) => {
      const ed = editor || getActiveEditorAnyView();
      const sel = ed ? ed.getSelection() : "";
      if (!ed || !sel) {
        new Notice("Select words first to apply taxonomy highlight.");
        return;
      }
      const clean = stripColorMarkup(sel);
      const tc = typeof tcOrMarkCls === "string"
        ? TAXONOMY_COLORS.find((c) => c.mark === tcOrMarkCls) || { mark: tcOrMarkCls, hex: "#FFD400" }
        : tcOrMarkCls;
      if (isZotFlowNoteEditorActive() && tc.hex) {
        ed.replaceSelection(`<span style="background-color: ${tc.hex.toLowerCase()}80">${clean}</span>`);
      } else {
        ed.replaceSelection(`<mark class="${tc.mark}">${clean}</mark>`);
      }
    };

    const applyColoredUnderline = (editor, hex) => {
      const ed = editor || getActiveEditorAnyView();
      const sel = ed ? ed.getSelection() : "";
      if (!ed || !sel) {
        new Notice("Select words first to apply colored underline.");
        return;
      }
      const clean = stripColorMarkup(sel);
      ed.replaceSelection(`<u style="text-decoration-color: ${hex}">${clean}</u>`);
    };

    for (const tc of TAXONOMY_COLORS) {
      this.addCommand({
        id: `taxonomy-fontcolor-${tc.id}`,
        name: `Taxonomy Font Color (${tc.num}): ${tc.emoji} ${tc.name}`,
        hotkeys: [{ modifiers: ["Alt"], key: tc.num }],
        callback: () => applyFontColor(null, tc.hex),
      });
      this.addCommand({
        id: `taxonomy-highlight-${tc.id}`,
        name: `Taxonomy Background Highlight: ${tc.emoji} ${tc.name}`,
        callback: () => applyBgHighlight(null, tc),
      });
      this.addCommand({
        id: `taxonomy-underline-${tc.id}`,
        name: `Taxonomy Colored Underline: ${tc.emoji} ${tc.name}`,
        callback: () => applyColoredUnderline(null, tc.hex),
      });
    }

    this.addCommand({
      id: "taxonomy-fontcolor-default-gray",
      name: "Taxonomy Font Color: 🩶 Default Soft Light-Gray (#B0B4BC)",
      hotkeys: [{ modifiers: ["Alt", "Shift"], key: "8" }],
      callback: () => applyFontColor(null, "#B0B4BC"),
    });

    this.addCommand({
      id: "taxonomy-vocab-headword-blue",
      name: "Vocabulary Word-Clump: 🔤 Format Selected Word as Large Sky-Blue Headword (Alt+Shift+5)",
      hotkeys: [{ modifiers: ["Alt", "Shift"], key: "5" }],
      callback: () => {
        const ed = getActiveEditorAnyView();
        const sel = ed ? ed.getSelection() : "";
        if (!ed || !sel) {
          new Notice("Select a vocabulary headword first (Alt+Shift+5).");
          return;
        }
        const clean = stripColorMarkup(sel).trim();
        ed.replaceSelection(`<span class="onenote-headword-lg" style="color: #2EA8E5">${clean}</span> `);
      },
    });

    this.addCommand({
      id: "taxonomy-clear-color",
      name: "Taxonomy Color: 🧹 Clear Inline Color / Highlight / Underline Back to Default Gray",
      hotkeys: [{ modifiers: ["Alt"], key: "0" }],
      callback: () => {
        const ed = getActiveEditorAnyView();
        const sel = ed ? ed.getSelection() : "";
        if (ed && sel) ed.replaceSelection(stripColorMarkup(sel));
      },
    });

    // =========================================================================
    // 1B. Native Port of Zotero "Copy Z-Item v10" / "Copy Z-Link Obs" (Ctrl+Shift+Z)
    // =========================================================================
    const formatApaAuthorYear = (fm, fallbackTitle) => {
      const rawCreators = Array.isArray(fm?.creators)
        ? fm.creators
        : Array.isArray(fm?.authors)
        ? fm.authors
        : fm?.author
        ? [fm.author]
        : [];
      const lastNames = rawCreators
        .map((c) => {
          const s = String(c || "").trim();
          if (!s) return "";
          if (s.includes(",")) return s.split(",")[0].trim();
          const parts = s.split(/\s+/);
          return parts[parts.length - 1];
        })
        .filter(Boolean);
      const yrMatch = String(fm?.year || fm?.date || "").match(/(?:18|19|20|21)\d{2}/);
      const yr = yrMatch ? yrMatch[0] : "n.d.";
      if (lastNames.length === 1) return `${lastNames[0]}, ${yr}`;
      if (lastNames.length === 2) return `${lastNames[0]} & ${lastNames[1]}, ${yr}`;
      if (lastNames.length >= 3) return `${lastNames[0]} et al., ${yr}`;
      return `${String(fm?.title || fallbackTitle || "Zotero Item").slice(0, 45)}, ${yr}`;
    };

    const escapeMdLinkLabel = (s) =>
      String(s || "")
        .replace(/\\/g, "\\\\")
        .replace(/\[/g, "\\[")
        .replace(/\]/g, "\\]");

    const extractZLinkDataFromLineOrFile = (file, txt, lineIdx) => {
      const fm = (file && this.app.metadataCache.getFileCache(file)?.frontmatter) || {};
      const baseApa = formatApaAuthorYear(fm, file?.basename);
      const lines = (txt || "").split("\n");
      const curLine = lines[lineIdx] || "";

      // 1. Check ZotFlow data-annotation JSON on current line (or nearby 2 lines)
      const searchWindow = [curLine, lines[lineIdx - 1] || "", lines[lineIdx + 1] || ""];
      for (const cand of searchWindow) {
        const mAnno = cand.match(/data-annotation="([^"]+)"/);
        if (mAnno) {
          try {
            const decoded = JSON.parse(decodeURIComponent(mAnno[1]));
            const attUri = String(decoded.attachmentURI || "");
            const attKey = (attUri.split("/").pop() || "").toUpperCase();
            const annoKey = String(decoded.annotationKey || "").toUpperCase();
            const pageIdx =
              decoded.position && typeof decoded.position.pageIndex === "number"
                ? decoded.position.pageIndex + 1
                : 1;
            const pageLabel = String(decoded.pageLabel || decoded.citationItem?.locator || pageIdx);
            const zoteroUri = attKey
              ? `zotero://open-pdf/library/items/${attKey}?page=${pageIdx}${annoKey ? `&annotation=${annoKey}` : ""}`
              : "";
            const plainText = cand
              .replace(/<span class="citation"[\s\S]*$/i, "")
              .replace(/<[^>]+>/g, "")
              .replace(/^>\s*/, "")
              .replace(/\s+/g, " ")
              .trim();
            if (zoteroUri) {
              const citeLabel = `${baseApa}, p. ${pageLabel}`;
              return {
                kind: "annotation",
                uri: zoteroUri,
                citeMd: `[${escapeMdLinkLabel(citeLabel)}](${zoteroUri})`,
                quoteMd: plainText
                  ? `${plainText} [${escapeMdLinkLabel(citeLabel)}](${zoteroUri})`
                  : `[${escapeMdLinkLabel(citeLabel)}](${zoteroUri})`,
              };
            }
          } catch (_) {}
        }

        // 2. Check explicit zotero://open-pdf or obsidian://zotflow?type=open-attachment on line
        const mDirectZot = cand.match(/(zotero:\/\/open-pdf\/library\/items\/[A-Z0-9]{8}[^\s)"']*)/i);
        if (mDirectZot) {
          const uri = mDirectZot[1];
          const pm = uri.match(/page=(\d+)/i);
          const citeLabel = pm ? `${baseApa}, p. ${pm[1]}` : baseApa;
          return {
            kind: "pdf",
            uri,
            citeMd: `[${escapeMdLinkLabel(citeLabel)}](${uri})`,
            quoteMd: `[${escapeMdLinkLabel(citeLabel)}](${uri})`,
          };
        }
        const mZfAtt = cand.match(
          /obsidian:\/\/zotflow\?type=open-attachment[^)"'\s]*key=([A-Z0-9]{8})(?:[^)"'\s]*navigation=([^)"'\s&]+))?/i
        );
        if (mZfAtt) {
          const attKey = mZfAtt[1].toUpperCase();
          let annoKey = "";
          if (mZfAtt[2]) {
            try {
              const nav = JSON.parse(decodeURIComponent(mZfAtt[2].replace(/&#x26;/g, "&")));
              annoKey = nav.annotationID || "";
            } catch (_) {}
          }
          const uri = `zotero://open-pdf/library/items/${attKey}${annoKey ? `?page=1&annotation=${annoKey}` : ""}`;
          return {
            kind: "pdf",
            uri,
            citeMd: `[${escapeMdLinkLabel(baseApa)}](${uri})`,
            quoteMd: `[${escapeMdLinkLabel(baseApa)}](${uri})`,
          };
        }
      }

      // 3. Check if cursor is inside a specific <!-- ZF_NOTE_BEG_<KEY> --> child-note block
      let enclosingNoteKey = "";
      let enclosingNoteHeading = "";
      for (let i = Math.min(lineIdx, lines.length - 1); i >= 0; i--) {
        if (/<!--\s*ZF_NOTE_END_/.test(lines[i]) && i < lineIdx) break;
        const mBeg = lines[i].match(/<!--\s*ZF_NOTE_BEG_([A-Z0-9]{8})\s*-->/);
        if (mBeg) {
          enclosingNoteKey = mBeg[1].toUpperCase();
          for (let j = i + 1; j < Math.min(i + 10, lines.length); j++) {
            const l = lines[j].trim();
            if (!l || l.startsWith("<!--")) continue;
            enclosingNoteHeading = l
              .replace(/<[^>]+>/g, "")
              .replace(/^[\\#>*\s“"']+/, "")
              .trim()
              .slice(0, 55);
            break;
          }
          break;
        }
      }

      // 4. Find first PDF attachment in ## Attachments if available, plus parent item key
      const mFirstPdf = (txt || "").match(
        /\[[^\]]+\.pdf\]\(obsidian:\/\/zotflow\?type=open-attachment[^)]*key=([A-Z0-9]{8})\)/i
      );
      const pdfAttKey = mFirstPdf ? mFirstPdf[1].toUpperCase() : "";
      const parentKey = String(fm["zotero-key"] || fm["zotero_key"] || "").toUpperCase();

      if (enclosingNoteKey) {
        const noteUri = `zotero://note/u/${enclosingNoteKey}/`;
        const noteLabel = enclosingNoteHeading ? `${enclosingNoteHeading} (${baseApa})` : baseApa;
        return {
          kind: "note",
          uri: noteUri,
          citeMd: `[${escapeMdLinkLabel(noteLabel)}](${noteUri})`,
          quoteMd: pdfAttKey
            ? `[${escapeMdLinkLabel(baseApa)}](zotero://open-pdf/library/items/${pdfAttKey})`
            : `[${escapeMdLinkLabel(noteLabel)}](${noteUri})`,
        };
      }

      if (pdfAttKey) {
        const uri = `zotero://open-pdf/library/items/${pdfAttKey}`;
        return {
          kind: "item-pdf",
          uri,
          citeMd: `[${escapeMdLinkLabel(baseApa)}](${uri})`,
          quoteMd: `[${escapeMdLinkLabel(baseApa)}](${uri})`,
        };
      }

      if (parentKey) {
        const uri = `zotero://select/library/items/${parentKey}`;
        return {
          kind: "item",
          uri,
          citeMd: `[${escapeMdLinkLabel(baseApa)}](${uri})`,
          quoteMd: `[${escapeMdLinkLabel(baseApa)}](${uri})`,
        };
      }

      return null;
    };

    const copyTextToClipboard = async (text, msg) => {
      try {
        await navigator.clipboard.writeText(text);
        new Notice(msg || `🔗 Copied Zotero link: ${text.slice(0, 72)}`);
      } catch (e) {
        new Notice(`Clipboard error: ${e.message}`);
      }
    };

    const findLitFileByZoteroParentKey = (parentKey) => {
      if (!parentKey) return null;
      const pk = String(parentKey).toUpperCase();
      const files = this.app.vault.getMarkdownFiles().filter((f) => this.isLitNotePath(f.path));
      for (const f of files) {
        const fm = this.app.metadataCache.getFileCache(f)?.frontmatter;
        if (fm && String(fm["zotero-key"] || fm["zotero_key"] || "").toUpperCase() === pk) {
          return f;
        }
      }
      return null;
    };

    this.getReaderLibPath = (libraryID, litFile) => {
      try {
        const zf = this.getZotFlow();
        const cfg = zf?.settings?.librariesConfig?.[String(libraryID)];
        if (cfg && (cfg.libraryType === "group" || cfg.type === "group" || cfg.isGroup === true)) {
          return "groups";
        }
        const cacheEntry =
          zf?._libraryCache?.libraries?.get?.(Number(libraryID)) ||
          zf?._libraryCache?.get?.(Number(libraryID));
        if (cacheEntry && (cacheEntry.type === "group" || cacheEntry.libraryType === "group")) {
          return "groups";
        }
        if (litFile) {
          const fm = this.app.metadataCache.getFileCache(litFile)?.frontmatter || {};
          if (String(fm["library-type"] || fm.libraryType || "").toLowerCase() === "group") return "groups";
          if (/zotero\.org\/groups\//i.test(String(fm["zotero-uri"] || fm.zoteroUri || ""))) return "groups";
        }
      } catch (_) {}
      return "users";
    };

    this.buildReaderCtx = (leaf) => {
      const view = leaf?.view;
      const st = view?.getState?.() || {};
      const attItem = view?.attachmentItem || {};
      const libraryID = String(attItem.libraryID || st.libraryID || this.getZoteroLibraryId());
      const attachmentKey = String(attItem.key || st.itemKey || "").toUpperCase();
      let parentKey = String(attItem.parentItem || "").toUpperCase();
      let litFile = findLitFileByZoteroParentKey(parentKey);
      const fm = litFile ? this.app.metadataCache.getFileCache(litFile)?.frontmatter || {} : {};
      if (!parentKey && fm) {
        parentKey = String(fm["zotero-key"] || fm["zotero_key"] || "").toUpperCase();
      }
      const rawTitle =
        view?.containerEl?.querySelector(".view-header-title")?.textContent?.trim() || "PDF";
      const authorYear = litFile
        ? formatAuthorYearFromFrontmatter(fm, litFile.basename)
        : rawTitle.replace(/\.pdf$/i, "").slice(0, 48);
      const libPath = this.getReaderLibPath(libraryID, litFile);
      return { libPath, libraryID, attachmentKey, parentKey, authorYear, litFile };
    };

    this.getReaderActiveAnnotations = (reader) => {
      if (!reader) return { annotations: [], fromText: false };
      try {
        const selIds = reader._state?.selectedAnnotationIDs;
        if (Array.isArray(selIds) && selIds.length > 0) {
          const matched = (reader._state?.annotations || []).filter((a) => selIds.includes(a.id));
          if (matched.length > 0) return { annotations: matched, fromText: false };
        }
        for (const pv of [reader._primaryView, reader._secondaryView]) {
          if (!pv) continue;
          if (Array.isArray(pv._selectionRanges) && pv._selectionRanges.some((r) => r && !r.collapsed)) {
            const ann = pv._getAnnotationFromSelectionRanges?.(pv._selectionRanges, "highlight");
            if (ann && String(ann.text || "").trim()) return { annotations: [ann], fromText: true };
          }
          if (typeof pv._getAnnotationFromTextSelection === "function") {
            const ann = pv._getAnnotationFromTextSelection("highlight");
            if (ann && String(ann.text || "").trim()) return { annotations: [ann], fromText: true };
          }
        }
        const popupAnn =
          reader._state?.primaryViewSelectionPopup?.annotation ||
          reader._state?.secondaryViewSelectionPopup?.annotation;
        if (popupAnn && String(popupAnn.text || "").trim()) {
          return { annotations: [popupAnn], fromText: true };
        }
        const pvWin = reader._primaryView?._iframeWindow || reader._iframeWindow;
        const rawSel = (pvWin?.getSelection?.()?.toString() || "").replace(/\s+/g, " ").trim();
        if (rawSel) {
          const pageIndex =
            typeof reader._state?.primaryViewState?.pageIndex === "number"
              ? reader._state.primaryViewState.pageIndex
              : 0;
          const pageLabel = reader._state?.pageLabels?.[pageIndex] || String(pageIndex + 1);
          return {
            annotations: [{ type: "highlight", text: rawSel, pageLabel, position: { pageIndex } }],
            fromText: true,
          };
        }
      } catch (_) {}
      return { annotations: [], fromText: false };
    };

    const buildReaderZLink = (annotations, ctx, reader) => {
      const first = (annotations || []).find((a) => a && (a.text || a.position || a.id)) || null;
      const fallbackZeroIdx =
        typeof reader?._state?.primaryViewState?.pageIndex === "number"
          ? reader._state.primaryViewState.pageIndex
          : 0;
      const zeroIdx =
        typeof first?.position?.pageIndex === "number" ? first.position.pageIndex : fallbackZeroIdx;
      const pageIdx = zeroIdx + 1;
      const pageLabel =
        first?.pageLabel || reader?._state?.pageLabels?.[zeroIdx] || String(pageIdx);
      const validAnno = isZoteroKey(first?.id) ? first.id : "";
      const zUri = `zotero://open-pdf/library/items/${ctx.attachmentKey}?page=${pageIdx}${
        validAnno ? `&annotation=${validAnno}` : ""
      }`;
      const navObj = first ? annotationNavigation(first) : { position: { pageIndex: zeroIdx } };
      const zfUri = `obsidian://zotflow?type=open-attachment&libraryID=${encodeURIComponent(
        ctx.libraryID
      )}&key=${ctx.attachmentKey}&navigation=${encodeURIComponent(JSON.stringify(navObj))}`;
      const citeLabel = `${ctx.authorYear}, p. ${pageLabel}`;
      const selText = (annotations || [])
        .map((a) => String(a?.text || "").replace(/\s+/g, " ").trim())
        .filter(Boolean)
        .join(" […] ");
      const citeMd = `[${escapeMdLinkLabel(citeLabel)}](${zUri})`;
      const quoteMd = selText ? `“${selText}” (${citeMd})` : citeMd;
      return {
        attKey: ctx.attachmentKey,
        pageIdx,
        pageLabel,
        validAnno,
        shortCite: ctx.authorYear,
        citeLabel,
        zUri,
        zfUri,
        selText,
        citeMd,
        quoteMd,
      };
    };

    const getReaderLinkContext = (annoSpan) => {
      const readerLeaves = this.app.workspace.getLeavesOfType(ZF_READER_VIEW);
      const activeLeaf =
        this.app.workspace.activeLeaf?.view?.getViewType?.() === ZF_READER_VIEW
          ? this.app.workspace.activeLeaf
          : readerLeaves[0] || null;
      if (!activeLeaf) return null;
      const ctx = this.buildReaderCtx(activeLeaf);
      if (!ctx.attachmentKey) return null;
      const iframeWin = activeLeaf.view?.bridge?.iframe?.contentWindow;
      const reader = iframeWin?._reader || null;
      const active = reader ? this.getReaderActiveAnnotations(reader) : { annotations: [], fromText: false };
      if (!active.annotations.length && annoSpan) {
        const annoId =
          annoSpan?.getAttribute?.("data-annotation-id") ||
          annoSpan?.id?.replace(/^pdfjs_internal_id_/, "") ||
          "";
        if (isZoteroKey(annoId.toUpperCase())) {
          const matched = reader?._state?.annotations?.find((a) => a.id === annoId.toUpperCase());
          if (matched) active.annotations = [matched];
        }
      }
      return buildReaderZLink(active.annotations, ctx, reader);
    };

    this.addCommand({
      id: "copy-zotero-deep-link",
      name: "Copy Z-Link (Copy Z-Item v10 — Exact PDF Region / Note / Item Link)",
      hotkeys: [{ modifiers: ["Mod", "Shift"], key: "z" }],
      callback: async () => {
        const activeLeaf = this.app.workspace.activeLeaf;
        const viewType = activeLeaf?.view?.getViewType?.() || "";

        // A. ZotFlow PDF Reader tab
        if (viewType === "zotflow-zotero-reader-view") {
          const ctx = getReaderLinkContext(null);
          if (ctx) {
            await copyTextToClipboard(ctx.quoteMd, `🔗 Copied PDF Z-Link (p. ${ctx.pageLabel || ctx.pageIdx})!`);
            return;
          }
        }

        // B. Standalone ZotFlow Autonomous Child-Note Editor tab (zotflow-note-editor-view)
        if (viewType === "zotflow-note-editor-view") {
          const noteItem = activeLeaf.view?.noteItem;
          const litFile = findLitFileByZoteroParentKey(noteItem?.parentItem);
          const ed = getActiveEditorAnyView();
          const txt = ed ? ed.getValue() : activeLeaf.view?.currentContent?.() || "";
          const lineIdx = ed ? ed.getCursor().line : 0;
          const res = extractZLinkDataFromLineOrFile(litFile, txt, lineIdx);
          if (res) {
            await copyTextToClipboard(res.citeMd, `🔗 Copied Z-Link: ${res.citeMd}`);
            return;
          }
          if (noteItem?.key) {
            const fm = litFile ? this.app.metadataCache.getFileCache(litFile)?.frontmatter || {} : {};
            const apa = formatApaAuthorYear(fm, noteItem.title || "Note");
            const md = `[${escapeMdLinkLabel(`${noteItem.title || "Note"} (${apa})`)}](zotero://note/u/${noteItem.key}/)`;
            await copyTextToClipboard(md, `🔗 Copied Note Z-Link: ${md}`);
            return;
          }
        }

        // C. Regular Markdown editor / file
        const file = this.app.workspace.getActiveFile();
        if (!file) {
          new Notice("Open a Zotero Note or PDF Reader tab first to copy its Z-Link.");
          return;
        }
        const editor = getActiveEditorAnyView();
        const txt = editor ? editor.getValue() : await this.app.vault.cachedRead(file);
        const lineIdx = editor ? editor.getCursor().line : 0;
        const res = extractZLinkDataFromLineOrFile(file, txt, lineIdx);
        if (!res) {
          new Notice("No Zotero item or PDF annotation metadata found on this note/line.");
          return;
        }
        await copyTextToClipboard(res.citeMd, `🔗 Copied Z-Link: ${res.citeMd}`);
      },
    });

    this.addCommand({
      id: "copy-zotero-quote-and-deep-link",
      name: "Copy Quote + Z-Link (Copy Z-Link Obs Full Quote & PDF Region)",
      callback: async () => {
        const activeLeaf = this.app.workspace.activeLeaf;
        const viewType = activeLeaf?.view?.getViewType?.() || "";
        if (viewType === "zotflow-zotero-reader-view") {
          const ctx = getReaderLinkContext(null);
          if (ctx) {
            await copyTextToClipboard(ctx.quoteMd, "🔗 Copied Quote + Z-Link!");
            return;
          }
        }
        const ed = getActiveEditorAnyView();
        const file =
          viewType === "zotflow-note-editor-view"
            ? findLitFileByZoteroParentKey(activeLeaf?.view?.noteItem?.parentItem)
            : this.app.workspace.getActiveFile();
        if (!ed) return;
        const res = extractZLinkDataFromLineOrFile(file, ed.getValue(), ed.getCursor().line);
        if (!res) {
          new Notice("No Zotero highlight or item metadata found on this line.");
          return;
        }
        await copyTextToClipboard(res.quoteMd, "🔗 Copied Quote + Z-Link!");
      },
    });

    this.registerEvent(
      this.app.workspace.on("editor-menu", (menu, editor, info) => {
        const activeView = this.app.workspace.activeLeaf?.view;
        const file =
          info?.file ||
          (activeView?.getViewType?.() === "zotflow-note-editor-view"
            ? findLitFileByZoteroParentKey(activeView?.noteItem?.parentItem)
            : this.app.workspace.getActiveFile());
        const zres = extractZLinkDataFromLineOrFile(file, editor.getValue(), editor.getCursor().line);
        if (zres) {
          menu.addSeparator();
          menu.addItem((item) => {
            item
              .setTitle("🔗 Copy Z-Link — APA Citation → PDF Region / Item (Ctrl+Shift+Z)")
              .onClick(() => copyTextToClipboard(zres.citeMd, `🔗 Copied Z-Link: ${zres.citeMd}`));
          });
          if (zres.kind === "annotation" && zres.quoteMd !== zres.citeMd) {
            menu.addItem((item) => {
              item
                .setTitle("🔗 Copy Quote + Z-Link (Full Highlight + APA PDF Link)")
                .onClick(() => copyTextToClipboard(zres.quoteMd, "🔗 Copied Quote + Z-Link!"));
            });
          }
          menu.addItem((item) => {
            item
              .setTitle("🔗 Copy Raw zotero:// URI Only")
              .onClick(() => copyTextToClipboard(zres.uri, `🔗 Copied raw URI: ${zres.uri}`));
          });
        }

        if (!editor.getSelection()) return;
        menu.addSeparator();
        for (const tc of TAXONOMY_COLORS) {
          menu.addItem((item) => {
            item
              .setTitle(`🎨 Text ${tc.emoji} ${tc.name.split("—")[0].trim()} (Alt+${tc.num})`)
              .onClick(() => applyFontColor(editor, tc.hex));
          });
        }
        menu.addItem((item) => {
          item
            .setTitle("🎨 Text 🩶 Default Soft Gray (Alt+Shift+8)")
            .onClick(() => applyFontColor(editor, "#B0B4BC"));
        });
        menu.addItem((item) => {
          item
            .setTitle("🔤 Vocabulary Large Sky-Blue Headword (Alt+Shift+5)")
            .onClick(() => {
              const clean = stripColorMarkup(editor.getSelection()).trim();
              if (clean) {
                editor.replaceSelection(`<span class="onenote-headword-lg" style="color: #2EA8E5">${clean}</span> `);
              }
            });
        });
        menu.addItem((item) => {
          item
            .setTitle("🖍️ Highlight (Background)…")
            .onClick(() => applyBgHighlight(editor, TAXONOMY_COLORS[0]));
          if (typeof item.setSubmenu === "function") {
            const sub = item.setSubmenu();
            for (const tc of TAXONOMY_COLORS) {
              sub.addItem((si) =>
                si
                  .setTitle(`${tc.emoji} ${tc.name.split("—")[0].trim()}`)
                  .onClick(() => applyBgHighlight(editor, tc))
              );
            }
          }
        });
        menu.addItem((item) => {
          item
            .setTitle("🖊️ Colored Underline…")
            .onClick(() => applyColoredUnderline(editor, TAXONOMY_COLORS[2].hex));
          if (typeof item.setSubmenu === "function") {
            const sub = item.setSubmenu();
            for (const tc of TAXONOMY_COLORS) {
              sub.addItem((si) =>
                si
                  .setTitle(`${tc.emoji} ${tc.name.split("—")[0].trim()}`)
                  .onClick(() => applyColoredUnderline(editor, tc.hex))
              );
            }
          }
        });
        menu.addItem((item) => {
          item
            .setTitle("🧹 Clear Inline Color / Highlight / Underline (Alt+0)")
            .onClick(() => editor.replaceSelection(stripColorMarkup(editor.getSelection())));
        });
        const selPron = stripColorMarkup(editor.getSelection()).replace(/\s+/g, " ").trim();
        if (selPron && selPron.length <= 60) {
          menu.addItem((item) => {
            item
              .setTitle(`🔊 Pronounce "${selPron.slice(0, 30)}"`)
              .onClick(() => this.playWordPronunciation(selPron));
          });
        }
      })
    );

    // Alt+RightClick on Zotero / OneNote http://zotero:// links in Reading View or ZotLit
    this.registerDomEvent(document, "contextmenu", (evt) => {
      const anchor = evt.target?.closest?.(
        "a[href^='zotero://'], a[href^='http://zotero://'], a[href^='https://zotero://'], a[href^='obsidian://zotflow']"
      );
      if (!anchor) return;
      const inZotLit = evt.target?.closest?.("[data-type*='zotero'], .zotlit");
      if (!inZotLit && !evt.altKey) return;

      const rawHref = (anchor.getAttribute("href") || "").replace(/^https?:\/\/(?=zotero:\/\/)/i, "");
      const label = (anchor.textContent || "Zotero Link").replace(/\s+/g, " ").trim();
      if (rawHref.startsWith("zotero://")) {
        copyTextToClipboard(`[${escapeMdLinkLabel(label)}](${rawHref})`, `🔗 Copied Z-Link!`);
      }
    });

    // =========================================================================
    // 1C. Feature A (v2.7.0): Iframe PDF Reader Bridge + Zotero-Native Drag/Drop/Paste
    // =========================================================================
    this.lastFocusedNoteLeaf = null;
    this._readerHookTimers = new Set();
    this._readerCleanups = [];

    this.trackNoteLeaf = (leaf) => {
      const vt = leaf?.view?.getViewType?.();
      if (vt === "markdown" || vt === ZF_NOTE_VIEW) {
        this.lastFocusedNoteLeaf = leaf;
      }
    };

    this.findLeafForElement = (el) => {
      const leafEl = el?.closest?.(".workspace-leaf");
      if (!leafEl) return null;
      let found = null;
      this.app.workspace.iterateAllLeaves((l) => {
        if (!found && (l.containerEl === leafEl || l.view?.containerEl?.contains?.(el))) {
          found = l;
        }
      });
      return found;
    };

    this.findNoteLeafForElement = (el) => {
      const leaf = this.findLeafForElement(el);
      const vt = leaf?.view?.getViewType?.();
      return vt === "markdown" || vt === ZF_NOTE_VIEW ? leaf : null;
    };

    this.resolveTargetNoteLeaf = () => {
      const allNoteLeaves = [
        ...this.app.workspace.getLeavesOfType(ZF_NOTE_VIEW),
        ...this.app.workspace.getLeavesOfType("markdown"),
      ];
      if (this.lastFocusedNoteLeaf && allNoteLeaves.includes(this.lastFocusedNoteLeaf)) {
        return this.lastFocusedNoteLeaf;
      }
      const rootNote =
        allNoteLeaves.find((l) => this.isRootLeaf(l) && l.view?.getViewType?.() === ZF_NOTE_VIEW) ||
        allNoteLeaves.find((l) => this.isRootLeaf(l));
      return rootNote || null;
    };

    this.insertMarkdownIntoLeaf = (leaf, md, coords) => {
      if (!leaf || !md) return false;
      const ed = this.getNoteEditorApi(leaf) || leaf.view?.editor?.editor || leaf.view?.editor;
      if (!ed || typeof ed.replaceRange !== "function") return false;

      let pos = null;
      if (coords && typeof coords.x === "number" && typeof coords.y === "number") {
        try {
          const cmView = ed.cm || leaf.view?.editor?.cm || leaf.view?.editor?.editor?.cm;
          if (cmView && typeof cmView.posAtCoords === "function" && typeof ed.offsetToPos === "function") {
            const offset = cmView.posAtCoords({ x: coords.x, y: coords.y });
            if (typeof offset === "number" && offset >= 0) {
              pos = ed.offsetToPos(offset);
            }
          }
        } catch (_) {}
      }

      if (!pos) {
        if (!coords && typeof ed.getSelection === "function" && ed.getSelection()) {
          ed.replaceSelection(md);
          return true;
        }
        pos = typeof ed.getCursor === "function" ? ed.getCursor() : { line: Math.max(0, ed.lineCount() - 1), ch: 0 };
      }

      const lineTxt = typeof ed.getLine === "function" ? ed.getLine(pos.line) || "" : "";
      let payload = md;
      if (!lineTxt.trim()) {
        payload = `${md}\n`;
      } else if (pos.ch >= lineTxt.length) {
        payload = `\n\n${md}`;
      } else if (pos.ch === 0) {
        payload = `${md}\n\n`;
      } else {
        const before = lineTxt.slice(0, pos.ch);
        const after = lineTxt.slice(pos.ch);
        payload = `${/\s$/.test(before) ? "" : " "}${md}${/^\s/.test(after) ? "" : " "}`;
      }

      ed.replaceRange(payload, pos, pos);
      try {
        if (typeof ed.posToOffset === "function" && typeof ed.offsetToPos === "function") {
          const endPos = ed.offsetToPos(ed.posToOffset(pos) + payload.length);
          ed.setCursor(endPos);
          ed.scrollIntoView({ from: pos, to: endPos }, true);
        }
      } catch (_) {}
      return true;
    };

    this.insertIntoLastNote = (md) => {
      if (!md) return false;
      const targetLeaf = this.resolveTargetNoteLeaf();
      if (!targetLeaf) {
        copyTextToClipboard(md, "📋 No open note editor found — copied Zotero highlight to clipboard instead.");
        return false;
      }
      const ok = this.insertMarkdownIntoLeaf(targetLeaf, md, null);
      if (ok) {
        try {
          this.app.workspace.revealLeaf(targetLeaf);
        } catch (_) {}
        const title = targetLeaf.view?.getDisplayText?.() || targetLeaf.view?.file?.basename || "note";
        new Notice(`📥 Added to ${title}`);
        return true;
      }
      copyTextToClipboard(md, "📋 Target note is read-only — copied Zotero highlight to clipboard instead.");
      return false;
    };

    const hookReaderIframe = (leaf, iframeWin, reader) => {
      if (!iframeWin || !reader || reader._agyPatched) return;

      // Inject compact native-looking button styles inside the same-origin Reader iframe
      try {
        const doc = iframeWin.document;
        if (doc?.head && !doc.getElementById("agy-reader-bridge-styles")) {
          const stEl = doc.createElement("style");
          stEl.id = "agy-reader-bridge-styles";
          stEl.textContent = `
            .agy-reader-pill-row { display: flex; align-items: center; gap: 5px; padding-top: 4px; flex-wrap: wrap; }
            .agy-reader-pill {
              display: inline-flex; align-items: center; gap: 3px;
              padding: 3px 8px; border-radius: 5px; font-size: 11.5px; font-weight: 600;
              border: 1px solid rgba(128,128,128,0.4); background: rgba(128,128,128,0.14);
              color: inherit; cursor: pointer; user-select: none; line-height: 1.3;
            }
            .agy-reader-pill:hover { border-color: #2ea8e5; background: rgba(46,168,229,0.22); }
            .agy-reader-pill.is-primary { border-color: rgba(46,168,229,0.7); background: rgba(46,168,229,0.2); cursor: grab; }
            .agy-reader-pill.is-primary:active { cursor: grabbing; }
            .agy-sidebar-insert-btn {
              display: inline-flex; align-items: center; justify-content: center;
              padding: 1px 5px; margin-left: 4px; border-radius: 4px; font-size: 11px;
              border: 1px solid rgba(128,128,128,0.35); background: transparent;
              color: inherit; cursor: pointer; opacity: 0.78; line-height: 1.2;
            }
            .agy-sidebar-insert-btn:hover { opacity: 1; border-color: #2ea8e5; background: rgba(46,168,229,0.2); }
          `;
          doc.head.appendChild(stEl);
        }
      } catch (_) {}

      // 1. Wrap reader._onSetDataTransferAnnotations so drags & copies attach AGY_ANNOT_MIME
      let origSetDT = null;
      if (typeof reader._onSetDataTransferAnnotations === "function") {
        origSetDT = reader._onSetDataTransferAnnotations;
        reader._agyPatched = true;
        reader._onSetDataTransferAnnotations = (dt, annOrArr, fromText) => {
          origSetDT.call(reader, dt, annOrArr, fromText);
          if (!this.settings.zoteroNativeDragDrop || !dt) return;
          try {
            let annotations = Array.isArray(annOrArr) ? annOrArr.slice() : annOrArr ? [annOrArr] : [];
            if (
              !fromText &&
              annotations.length === 1 &&
              annotations[0]?.id &&
              Array.isArray(reader._state?.selectedAnnotationIDs) &&
              reader._state.selectedAnnotationIDs.includes(annotations[0].id) &&
              reader._state.selectedAnnotationIDs.length > 1
            ) {
              const selSet = new Set(reader._state.selectedAnnotationIDs);
              annotations = (reader._state.annotations || []).filter((a) => selSet.has(a.id));
            }
            if (!annotations.length) return;
            const ctx = this.buildReaderCtx(leaf);
            if (!ctx.attachmentKey) return;
            const md = buildZotFlowMarkdown(annotations, ctx);
            if (!md) return;
            dt.setData(AGY_ANNOT_MIME, JSON.stringify({ annotations, ctx }));
            try {
              dt.effectAllowed = "copyMove";
            } catch (_) {}
            // Replace broken ^undefined wikilink citations on unsaved text selections
            if (fromText || annotations.some((a) => !isZoteroKey(a?.id))) {
              try {
                dt.clearData(ZF_CITATION_MIME);
              } catch (_) {}
              dt.setData("text/plain", md);
            }
          } catch (err) {
            console.warn("[AGY] _onSetDataTransferAnnotations wrapper failed", err);
          }
        };
      } else {
        reader._agyPatched = true;
      }

      // 2. Listen to Zotero 7 Reader's synchronous customEvent bus inside the iframe
      const onCustomEvent = (evt) => {
        const detail = evt?.detail;
        if (!detail || typeof detail.append !== "function") return;

        // 2a. Text Selection Popup: clickable + draggable "📥 Add to Note" & "🔗 Copy Z-Link"
        if (detail.type === "renderTextSelectionPopup") {
          if (!this.settings.readerInsertPill) return;
          const ann = detail.params?.annotation;
          if (!ann || !String(ann.text || "").trim()) return;
          const doc = detail.doc || iframeWin.document;
          const row = doc.createElement("div");
          row.className = "agy-reader-pill-row";

          const addBtn = doc.createElement("button");
          addBtn.type = "button";
          addBtn.className = "agy-reader-pill is-primary";
          addBtn.textContent = "📥 Add to Note";
          addBtn.title = "Click to insert into last active note, or drag & drop into any note";
          addBtn.draggable = true;
          addBtn.addEventListener("click", (e) => {
            e.preventDefault();
            e.stopPropagation();
            const ctx = this.buildReaderCtx(leaf);
            const md = buildZotFlowMarkdown([ann], ctx);
            this.insertIntoLastNote(md);
            try {
              reader._updateState?.({ primaryViewSelectionPopup: null, secondaryViewSelectionPopup: null });
            } catch (_) {}
          });
          addBtn.addEventListener("dragstart", (e) => {
            e.stopPropagation();
            if (!e.dataTransfer) return;
            const ctx = this.buildReaderCtx(leaf);
            const md = buildZotFlowMarkdown([ann], ctx);
            if (!md) return;
            e.dataTransfer.effectAllowed = "copyMove";
            e.dataTransfer.setData(AGY_ANNOT_MIME, JSON.stringify({ annotations: [ann], ctx }));
            e.dataTransfer.setData("text/plain", md);
          });

          const linkBtn = doc.createElement("button");
          linkBtn.type = "button";
          linkBtn.className = "agy-reader-pill";
          linkBtn.textContent = "🔗 Copy Z-Link";
          linkBtn.title = "Copy Quote + Z-Link to clipboard";
          linkBtn.addEventListener("click", (e) => {
            e.preventDefault();
            e.stopPropagation();
            const ctx = this.buildReaderCtx(leaf);
            const zl = buildReaderZLink([ann], ctx, reader);
            copyTextToClipboard(zl.quoteMd, `🔗 Copied Quote + Z-Link (p. ${zl.pageLabel})!`);
          });

          row.appendChild(addBtn);
          row.appendChild(linkBtn);
          detail.append(row);
          return;
        }

        // 2b. Sidebar Annotation Card Header: compact clickable + draggable "📥" insert button
        if (detail.type === "renderSidebarAnnotationHeader") {
          if (!this.settings.readerInsertPill) return;
          const ann = detail.params?.annotation;
          if (!ann || ann.type === "ink" || ann.type === "image") return;
          const doc = detail.doc || iframeWin.document;
          const btn = doc.createElement("button");
          btn.type = "button";
          btn.className = "agy-sidebar-insert-btn";
          btn.textContent = "📥";
          btn.title = "Insert highlight into active note (or drag into note)";
          btn.draggable = true;
          btn.addEventListener("click", (e) => {
            e.preventDefault();
            e.stopPropagation();
            const ctx = this.buildReaderCtx(leaf);
            const md = buildZotFlowMarkdown([ann], ctx);
            this.insertIntoLastNote(md);
          });
          btn.addEventListener("dragstart", (e) => {
            e.stopPropagation();
            if (!e.dataTransfer) return;
            const ctx = this.buildReaderCtx(leaf);
            const md = buildZotFlowMarkdown([ann], ctx);
            if (!md) return;
            e.dataTransfer.effectAllowed = "copyMove";
            e.dataTransfer.setData(AGY_ANNOT_MIME, JSON.stringify({ annotations: [ann], ctx }));
            e.dataTransfer.setData("text/plain", md);
          });
          detail.append(btn);
          return;
        }

        // 2c. Annotation Context Menu (right-click on highlight in PDF or sidebar)
        if (detail.type === "createAnnotationContextMenu" || detail.type === "renderContextMenu") {
          if (!this.settings.readerInsertPill) return;
          const ids = Array.isArray(detail.params?.ids) ? detail.params.ids : [];
          let anns = ids.length
            ? (reader._state?.annotations || []).filter((a) => ids.includes(a.id))
            : this.getReaderActiveAnnotations(reader).annotations;
          anns = anns.filter((a) => a && a.type !== "ink" && a.type !== "image");
          const ctx = this.buildReaderCtx(leaf);
          if (!ctx.attachmentKey) return;
          const zl = buildReaderZLink(anns, ctx, reader);
          const items = [];
          if (anns.length) {
            items.push({
              label: "📥 Add to Note",
              onCommand: () => {
                const md = buildZotFlowMarkdown(anns, this.buildReaderCtx(leaf));
                this.insertIntoLastNote(md);
              },
            });
            items.push({
              label: `🔗 Copy Quote + Z-Link (${zl.citeLabel})`,
              onCommand: () => copyTextToClipboard(zl.quoteMd, `🔗 Copied Quote + Z-Link (${zl.citeLabel})!`),
            });
          }
          items.push({
            label: `🔗 Copy Z-Link (${zl.citeLabel})`,
            onCommand: () => copyTextToClipboard(zl.citeMd, `🔗 Copied Z-Link: ${zl.citeMd}`),
          });
          detail.append(...items);
          return;
        }

        // 2d. View Context Menu (right-click on text selection or page canvas)
        if (detail.type === "createViewContextMenu") {
          if (!this.settings.readerInsertPill) return;
          const ctx = this.buildReaderCtx(leaf);
          if (!ctx.attachmentKey) return;
          const active = this.getReaderActiveAnnotations(reader);
          const anns = (active.annotations || []).filter((a) => a && String(a.text || "").trim());
          const zl = buildReaderZLink(anns, ctx, reader);
          const items = [];
          if (anns.length) {
            items.push({
              label: "📥 Add to Note",
              onCommand: () => {
                const md = buildZotFlowMarkdown(anns, this.buildReaderCtx(leaf));
                this.insertIntoLastNote(md);
              },
            });
            items.push({
              label: `🔗 Copy Quote + Z-Link (${zl.citeLabel})`,
              onCommand: () => copyTextToClipboard(zl.quoteMd, `🔗 Copied Quote + Z-Link (${zl.citeLabel})!`),
            });
          }
          items.push({
            label: `🔗 Copy Z-Link (${zl.citeLabel})`,
            onCommand: () => copyTextToClipboard(zl.citeMd, `🔗 Copied Z-Link: ${zl.citeMd}`),
          });
          detail.append(...items);
        }
      };

      // 3. Support Ctrl+Shift+Z (Copy Z-Link) even while focus is inside the Reader iframe
      const onReaderKeyDown = (e) => {
        if (!(e.ctrlKey || e.metaKey) || !e.shiftKey || e.altKey) return;
        if (String(e.key || "").toLowerCase() !== "z") return;
        const tag = e.target?.tagName || "";
        if (tag === "INPUT" || tag === "TEXTAREA" || e.target?.isContentEditable) return;
        const ctx = this.buildReaderCtx(leaf);
        if (!ctx.attachmentKey) return;
        const active = this.getReaderActiveAnnotations(reader);
        const zl = buildReaderZLink(active.annotations, ctx, reader);
        e.preventDefault();
        e.stopPropagation();
        copyTextToClipboard(zl.quoteMd, `🔗 Copied PDF Z-Link (p. ${zl.pageLabel})!`);
      };

      iframeWin.addEventListener("customEvent", onCustomEvent);
      iframeWin.addEventListener("keydown", onReaderKeyDown, true);
      const pvWin = reader._primaryView?._iframeWindow;
      const hasDistinctPvWin = Boolean(pvWin && pvWin !== iframeWin);
      if (hasDistinctPvWin) {
        try {
          pvWin.addEventListener("keydown", onReaderKeyDown, true);
        } catch (_) {}
      }
      this._readerCleanups.push(() => {
        try {
          iframeWin.removeEventListener("customEvent", onCustomEvent);
          iframeWin.removeEventListener("keydown", onReaderKeyDown, true);
          if (hasDistinctPvWin) pvWin.removeEventListener("keydown", onReaderKeyDown, true);
        } catch (_) {}
        try {
          if (origSetDT && reader) {
            reader._onSetDataTransferAnnotations = origSetDT;
            delete reader._agyPatched;
          }
        } catch (_) {}
        try {
          iframeWin.document?.getElementById("agy-reader-bridge-styles")?.remove();
        } catch (_) {}
      });
    };

    const scheduleReaderHook = (leaf, attempt = 0) => {
      if (!leaf || leaf.view?.getViewType?.() !== ZF_READER_VIEW) return;
      const iframe = leaf.view?.bridge?.iframe;
      if (iframe && !iframe._agyLoadWatched) {
        iframe._agyLoadWatched = true;
        const onIframeLoad = () => scheduleReaderHook(leaf, 0);
        iframe.addEventListener("load", onIframeLoad);
        this._readerCleanups.push(() => {
          try {
            iframe.removeEventListener("load", onIframeLoad);
            delete iframe._agyLoadWatched;
          } catch (_) {}
        });
      }
      const iframeWin = iframe?.contentWindow;
      const reader = iframeWin?._reader;
      if (iframeWin && reader) {
        if (!reader._agyPatched) {
          hookReaderIframe(leaf, iframeWin, reader);
        }
        return;
      }
      if (attempt >= 20) return;
      const tid = window.setTimeout(() => {
        this._readerHookTimers.delete(tid);
        if (this.app.workspace.getLeavesOfType(ZF_READER_VIEW).includes(leaf)) {
          scheduleReaderHook(leaf, attempt + 1);
        }
      }, 250);
      this._readerHookTimers.add(tid);
    };

    this.attachToZotFlowReaders = () => {
      for (const leaf of this.app.workspace.getLeavesOfType(ZF_READER_VIEW)) {
        scheduleReaderHook(leaf, 0);
      }
    };

    // Track last focused note leaf on focusin as well as active-leaf-change
    this.registerDomEvent(
      document,
      "focusin",
      (evt) => {
        const noteLeaf = this.findNoteLeafForElement(evt.target);
        if (noteLeaf) this.trackNoteLeaf(noteLeaf);
      },
      true
    );

    const hasBypassModifier = (evt) => Boolean(evt.shiftKey || evt.ctrlKey || evt.metaKey || evt.altKey);

    // Parent-document capture-phase dragover: clear 🚫 cursor over note editors
    this.registerDomEvent(
      document,
      "dragover",
      (evt) => {
        if (!this.settings.zoteroNativeDragDrop || hasBypassModifier(evt)) return;
        const types = evt.dataTransfer?.types ? Array.from(evt.dataTransfer.types) : [];
        if (!types.includes(AGY_ANNOT_MIME)) return;
        const inEditor = evt.target?.closest?.(
          ".cm-editor, .zotflow-note-preview-content, .markdown-source-view, [data-type='zotflow-note-editor-view'] .view-content"
        );
        if (!inEditor) return;
        evt.preventDefault();
        try {
          evt.dataTransfer.dropEffect = "copy";
        } catch (_) {}
      },
      true
    );

    // Parent-document capture-phase drop: insert Zotero-native Markdown before ZotFlow's editor-drop runs
    this.registerDomEvent(
      document,
      "drop",
      (evt) => {
        if (!this.settings.zoteroNativeDragDrop || hasBypassModifier(evt)) return;
        const raw = evt.dataTransfer?.getData?.(AGY_ANNOT_MIME);
        if (!raw) return;
        const targetLeaf = this.findNoteLeafForElement(evt.target);
        if (!targetLeaf) return;
        let parsed = null;
        try {
          parsed = JSON.parse(raw);
        } catch (_) {
          return;
        }
        const md = buildZotFlowMarkdown(parsed?.annotations, parsed?.ctx || {});
        if (!md) return;
        evt.preventDefault();
        evt.stopPropagation();
        this.insertMarkdownIntoLeaf(targetLeaf, md, { x: evt.clientX, y: evt.clientY });
        this.trackNoteLeaf(targetLeaf);
        try {
          this.app.workspace.setActiveLeaf(targetLeaf, { focus: true });
        } catch (_) {}
      },
      true
    );

    // Parent-document capture-phase paste: insert Zotero-native Markdown on Ctrl+V from PDF Reader
    this.registerDomEvent(
      document,
      "paste",
      (evt) => {
        if (!this.settings.zoteroNativeDragDrop) return;
        const raw = evt.clipboardData?.getData?.(AGY_ANNOT_MIME);
        if (!raw) return;
        const targetLeaf =
          this.findNoteLeafForElement(evt.target) ||
          (this.app.workspace.activeLeaf &&
          ["markdown", ZF_NOTE_VIEW].includes(this.app.workspace.activeLeaf.view?.getViewType?.())
            ? this.app.workspace.activeLeaf
            : null);
        if (!targetLeaf) return;
        const ed = this.getNoteEditorApi(targetLeaf);
        if (!ed) return;
        let parsed = null;
        try {
          parsed = JSON.parse(raw);
        } catch (_) {
          return;
        }
        const md = buildZotFlowMarkdown(parsed?.annotations, parsed?.ctx || {});
        if (!md) return;
        evt.preventDefault();
        evt.stopPropagation();
        ed.replaceSelection(md);
      },
      true
    );

    // =========================================================================
    // 1D. Feature B (v2.10.0): Floating Taxonomy Palette (3-Mode Parity with Zotero)
    //     [A Text | 🖍 Highlight | U Colored Underline] + Aa Format + 🔤 + 🧹 + 🔊
    // =========================================================================
    this._swatchBarEl = null;
    this._swatchFmtEl = null;
    this._swatchBarTimer = null;

    this.hideSwatchBar = () => {
      if (this._swatchBarTimer) {
        window.clearTimeout(this._swatchBarTimer);
        this._swatchBarTimer = null;
      }
      if (this._swatchFmtEl) {
        this._swatchFmtEl.remove();
        this._swatchFmtEl = null;
      }
      if (this._swatchBarEl) {
        this._swatchBarEl.remove();
        this._swatchBarEl = null;
      }
    };

    const hexLuminance = (hex) => {
      const h = String(hex || "#000000").replace("#", "");
      if (h.length !== 6) return 0;
      const n = parseInt(h, 16);
      const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((c) => {
        c /= 255;
        return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
      });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };

    const toggleWrapSelection = (ed, openTok, closeTok = openTok) => {
      const sel = ed.getSelection();
      if (!sel) return;
      if (sel.startsWith(openTok) && sel.endsWith(closeTok) && sel.length >= openTok.length + closeTok.length) {
        ed.replaceSelection(sel.slice(openTok.length, sel.length - closeTok.length));
      } else {
        ed.replaceSelection(`${openTok}${sel}${closeTok}`);
      }
    };

    const setLinePrefix = (ed, prefix) => {
      const from = ed.getCursor("from");
      const to = ed.getCursor("to");
      const startLine = Math.min(from.line, to.line);
      const endLine = Math.max(from.line, to.line);
      for (let ln = startLine; ln <= endLine; ln++) {
        const raw = ed.getLine(ln) || "";
        const stripped = raw.replace(/^(?:#{1,6}\s+|[-*+]\s+\[[ xX]\]\s+|[-*+]\s+|\d+\.\s+|>\s+)/, "");
        const next = prefix && raw.startsWith(prefix) ? stripped : `${prefix}${stripped}`;
        ed.setLine(ln, next);
      }
    };

    const getSelectionBoundingRect = (cmView) => {
      try {
        const sel = window.getSelection();
        if (sel && sel.rangeCount > 0 && !sel.isCollapsed) {
          const r = sel.getRangeAt(0).getBoundingClientRect();
          if (r && (r.width > 0 || r.height > 0)) return r;
        }
      } catch (_) {}
      try {
        if (cmView && typeof cmView.coordsAtPos === "function" && cmView.state?.selection?.main) {
          const { from, to } = cmView.state.selection.main;
          const a = cmView.coordsAtPos(from);
          const b = cmView.coordsAtPos(to);
          if (a && b) {
            const left = Math.min(a.left, b.left);
            const right = Math.max(a.right, b.right);
            const top = Math.min(a.top, b.top);
            const bottom = Math.max(a.bottom, b.bottom);
            return { left, right, top, bottom, width: Math.max(1, right - left), height: Math.max(1, bottom - top) };
          }
        }
      } catch (_) {}
      return null;
    };

    const showSwatchBarForEditor = (ed, cmView) => {
      this.hideSwatchBar();
      const rect = getSelectionBoundingRect(cmView);
      if (!rect) return;

      const bar = document.createElement("div");
      bar.className = "agy-floating-swatch-bar";
      bar.addEventListener("mousedown", (e) => {
        e.preventDefault();
        e.stopPropagation();
      });

      const closeFmtPopover = () => {
        if (this._swatchFmtEl) {
          this._swatchFmtEl.remove();
          this._swatchFmtEl = null;
        }
        bar.querySelector(".agy-swatch-aa")?.classList.remove("is-active");
      };

      const openFmtPopover = (anchorBtn) => {
        if (this._swatchFmtEl) {
          closeFmtPopover();
          return;
        }
        const pop = document.createElement("div");
        pop.className = "agy-swatch-fmt-popover";
        pop.addEventListener("mousedown", (e) => {
          e.preventDefault();
          e.stopPropagation();
        });

        const addRow = (items) => {
          const row = document.createElement("div");
          row.className = "agy-fmt-row";
          for (const it of items) {
            const b = document.createElement("button");
            b.type = "button";
            b.className = "agy-fmt-btn";
            b.textContent = it.text;
            b.title = it.title;
            if (it.style) b.style.cssText = it.style;
            b.addEventListener("click", (e) => {
              e.preventDefault();
              e.stopPropagation();
              it.run();
              this.hideSwatchBar();
            });
            row.appendChild(b);
          }
          pop.appendChild(row);
        };

        addRow([
          { text: "B", title: "Bold", style: "font-weight:800", run: () => toggleWrapSelection(ed, "**") },
          { text: "I", title: "Italic", style: "font-style:italic;font-family:Georgia,serif", run: () => toggleWrapSelection(ed, "*") },
          { text: "U", title: "Underline", style: "text-decoration:underline", run: () => toggleWrapSelection(ed, "<u>", "</u>") },
          { text: "S", title: "Strikethrough", style: "text-decoration:line-through", run: () => toggleWrapSelection(ed, "~~") },
        ]);
        addRow([
          { text: "X₂", title: "Subscript", run: () => toggleWrapSelection(ed, "<sub>", "</sub>") },
          { text: "X²", title: "Superscript", run: () => toggleWrapSelection(ed, "<sup>", "</sup>") },
          { text: "</>", title: "Inline Code", style: "font-family:monospace;font-size:11px", run: () => toggleWrapSelection(ed, "`") },
        ]);

        const sep = document.createElement("div");
        sep.className = "agy-fmt-sep";
        pop.appendChild(sep);

        const blocks = [
          { label: "Heading 1", style: "font-size:14.5px;font-weight:700", run: () => setLinePrefix(ed, "# ") },
          { label: "Heading 2", style: "font-size:13px;font-weight:700", run: () => setLinePrefix(ed, "## ") },
          { label: "Heading 3", style: "font-size:12px;font-weight:700", run: () => setLinePrefix(ed, "### ") },
          { label: "Paragraph", run: () => setLinePrefix(ed, "") },
          { label: "• Bulleted List", run: () => setLinePrefix(ed, "- ") },
          { label: "☑ To-do List", run: () => setLinePrefix(ed, "- [ ] ") },
          { label: "1. Numbered List", run: () => setLinePrefix(ed, "1. ") },
          { label: "│ Block Quote", run: () => setLinePrefix(ed, "> ") },
        ];
        for (const blk of blocks) {
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = "agy-fmt-item";
          btn.textContent = blk.label;
          if (blk.style) btn.style.cssText = blk.style;
          btn.addEventListener("click", (e) => {
            e.preventDefault();
            e.stopPropagation();
            blk.run();
            this.hideSwatchBar();
          });
          pop.appendChild(btn);
        }

        document.body.appendChild(pop);
        anchorBtn.classList.add("is-active");
        const br = anchorBtn.getBoundingClientRect();
        const pw = pop.offsetWidth || 184;
        const ph = pop.offsetHeight || 260;
        const left = Math.max(8, Math.min(window.innerWidth - pw - 8, br.left));
        let top = br.bottom + 6;
        if (top + ph > window.innerHeight - 8) top = Math.max(8, br.top - ph - 6);
        pop.style.left = `${Math.round(left)}px`;
        pop.style.top = `${Math.round(top)}px`;
        this._swatchFmtEl = pop;
      };

      const renderBarContents = () => {
        closeFmtPopover();
        bar.empty ? bar.empty() : (bar.textContent = "");
        const mode =
          this.settings.floatingBarMode === "highlight"
            ? "highlight"
            : this.settings.floatingBarMode === "underline"
            ? "underline"
            : "text";
        const showDigits = this.settings.showSwatchDigits !== false;

        // 3-Mode Segmented Switcher: A (Text) · 🖍 (Highlight) · U (Colored Underline)
        const modeWrap = document.createElement("span");
        modeWrap.className = "agy-swatch-modes";
        for (const ms of [
          { id: "text", label: "A", title: "Mode: Text Color" },
          { id: "highlight", label: "🖍", title: "Mode: Background Highlight" },
          { id: "underline", label: "U", title: "Mode: Colored Underline", u: true },
        ]) {
          const mb = document.createElement("button");
          mb.type = "button";
          mb.className = "agy-swatch-mode-btn" + (mode === ms.id ? " is-active" : "");
          mb.textContent = ms.label;
          if (ms.u) mb.style.textDecoration = "underline";
          mb.title = ms.title;
          mb.addEventListener("click", (e) => {
            e.preventDefault();
            e.stopPropagation();
            this.settings.floatingBarMode = ms.id;
            this.saveSettings().catch(() => {});
            renderBarContents();
            repositionBar();
          });
          modeWrap.appendChild(mb);
        }
        bar.appendChild(modeWrap);

        for (const tc of TAXONOMY_COLORS) {
          const dot = document.createElement("button");
          dot.type = "button";
          dot.className =
            "agy-swatch-dot" +
            (mode === "highlight" ? " is-bgmode" : mode === "underline" ? " is-umode" : "");
          if (mode === "highlight") {
            dot.style.backgroundColor = `${tc.hex}80`;
            dot.style.borderColor = tc.hex;
          } else if (mode === "underline") {
            dot.style.textDecorationColor = tc.hex;
            dot.style.borderBottom = `2.5px solid ${tc.hex}`;
            dot.textContent = showDigits ? tc.num : "A";
          } else {
            dot.style.backgroundColor = tc.hex;
          }
          if (mode !== "underline" && showDigits) {
            dot.textContent = tc.num;
            dot.style.color = hexLuminance(tc.hex) > 0.45 ? "#1b1b1b" : "#ffffff";
          }
          dot.setAttribute("data-num", tc.num);
          dot.setAttribute("aria-label", tc.name);
          const modeLabel =
            mode === "highlight" ? " [Highlight]" : mode === "underline" ? " [Underline]" : " (Shift+Click: highlight)";
          dot.title = `${tc.num} · ${tc.name}${modeLabel}`;
          dot.addEventListener("click", (e) => {
            e.preventDefault();
            e.stopPropagation();
            if (mode === "highlight" || (mode === "text" && e.shiftKey)) {
              applyBgHighlight(ed, tc);
            } else if (mode === "underline") {
              applyColoredUnderline(ed, tc.hex);
            } else {
              applyFontColor(ed, tc.hex);
            }
            this.hideSwatchBar();
          });
          bar.appendChild(dot);
        }

        // Explicit Soft Gray dot in Text mode (matches Zotero palette parity)
        if (mode === "text") {
          const sepSoft = document.createElement("span");
          sepSoft.className = "agy-swatch-sep";
          bar.appendChild(sepSoft);
          const softDot = document.createElement("button");
          softDot.type = "button";
          softDot.className = "agy-swatch-dot";
          softDot.style.backgroundColor = "#B0B4BC";
          softDot.title = "Default Soft Gray (#B0B4BC · Alt+Shift+8)";
          softDot.addEventListener("click", (e) => {
            e.preventDefault();
            e.stopPropagation();
            applyFontColor(ed, "#B0B4BC");
            this.hideSwatchBar();
          });
          bar.appendChild(softDot);
        }

        const sep = document.createElement("span");
        sep.className = "agy-swatch-sep";
        bar.appendChild(sep);

        if (this.settings.showSwatchFormatMenu !== false) {
          const aaBtn = document.createElement("button");
          aaBtn.type = "button";
          aaBtn.className = "agy-swatch-action agy-swatch-aa";
          aaBtn.textContent = "Aa";
          aaBtn.title = "Format Text (Bold, Italic, Underline, Headings, Lists…)";
          aaBtn.addEventListener("click", (e) => {
            e.preventDefault();
            e.stopPropagation();
            openFmtPopover(aaBtn);
          });
          bar.appendChild(aaBtn);
        }

        const hwBtn = document.createElement("button");
        hwBtn.type = "button";
        hwBtn.className = "agy-swatch-action";
        hwBtn.textContent = "🔤";
        hwBtn.title = "Large Sky-Blue Vocabulary Headword (Alt+Shift+5, no auto-underline)";
        hwBtn.addEventListener("click", (e) => {
          e.preventDefault();
          e.stopPropagation();
          const sel = ed.getSelection();
          if (sel) {
            const clean = stripColorMarkup(sel).trim();
            ed.replaceSelection(`<span class="onenote-headword-lg" style="color: #2EA8E5">${clean}</span> `);
          }
          this.hideSwatchBar();
        });
        bar.appendChild(hwBtn);

        const clrBtn = document.createElement("button");
        clrBtn.type = "button";
        clrBtn.className = "agy-swatch-action";
        clrBtn.textContent = "🧹";
        clrBtn.title = "Clear Inline Color / Highlight / Colored Underline (Alt+0)";
        clrBtn.addEventListener("click", (e) => {
          e.preventDefault();
          e.stopPropagation();
          const sel = ed.getSelection();
          if (sel) ed.replaceSelection(stripColorMarkup(sel));
          this.hideSwatchBar();
        });
        bar.appendChild(clrBtn);

        const pronBtn = document.createElement("button");
        pronBtn.type = "button";
        pronBtn.className = "agy-swatch-action";
        pronBtn.textContent = "🔊";
        pronBtn.title = "Pronounce Selected Word (Studio US Audio)";
        pronBtn.addEventListener("click", (e) => {
          e.preventDefault();
          e.stopPropagation();
          const sel = stripColorMarkup(ed.getSelection() || "").replace(/\s+/g, " ").trim();
          if (sel) this.playWordPronunciation(sel, pronBtn);
        });
        bar.appendChild(pronBtn);
      };

      const repositionBar = () => {
        const bw = bar.offsetWidth || 360;
        const bh = bar.offsetHeight || 32;
        const centerX = rect.left + rect.width / 2 - bw / 2;
        const left = Math.max(10, Math.min(window.innerWidth - bw - 10, centerX));
        let top = rect.top - bh - 8;
        if (top < 10) top = Math.min(window.innerHeight - bh - 10, rect.bottom + 8);
        bar.style.left = `${Math.round(left)}px`;
        bar.style.top = `${Math.round(top)}px`;
      };

      renderBarContents();
      document.body.appendChild(bar);
      repositionBar();
      this._swatchBarEl = bar;
    };

    const scheduleSwatchBarCheck = (evt) => {
      if (!this.settings.showFloatingSwatchBar) return;
      if (evt.target?.closest?.(".agy-floating-swatch-bar, .agy-swatch-fmt-popover, .agy-citation-popover, input, textarea")) return;
      const cmEl = evt.target?.closest?.(".cm-editor");
      if (!cmEl) return;
      const noteLeaf = this.findNoteLeafForElement(cmEl);
      if (!noteLeaf) return;
      if (this._swatchBarTimer) window.clearTimeout(this._swatchBarTimer);
      this._swatchBarTimer = window.setTimeout(() => {
        this._swatchBarTimer = null;
        if (!this.settings.showFloatingSwatchBar) return;
        const ed = this.getNoteEditorApi(noteLeaf) || getActiveEditorAnyView();
        const sel = ed?.getSelection?.() || "";
        if (sel.trim().length >= 3) {
          const cmView = ed?.cm || noteLeaf.view?.editor?.cm || noteLeaf.view?.editor?.editor?.cm;
          showSwatchBarForEditor(ed, cmView);
        } else {
          this.hideSwatchBar();
        }
      }, 30);
    };

    this.registerDomEvent(document, "mouseup", scheduleSwatchBarCheck);
    this.registerDomEvent(document, "keyup", (evt) => {
      if (evt.key === "Escape") {
        this.hideSwatchBar();
        return;
      }
      scheduleSwatchBarCheck(evt);
    });
    this.registerDomEvent(
      document,
      "mousedown",
      (evt) => {
        if (this._swatchBarEl && !evt.target?.closest?.(".agy-floating-swatch-bar, .agy-swatch-fmt-popover")) {
          this.hideSwatchBar();
        }
      },
      true
    );
    this.registerDomEvent(
      document,
      "keydown",
      (evt) => {
        if (evt.key === "Escape" && this._swatchBarEl) this.hideSwatchBar();
      },
      true
    );
    this.registerDomEvent(
      document,
      "scroll",
      (evt) => {
        if (this._swatchBarEl && !evt.target?.closest?.(".agy-floating-swatch-bar, .agy-swatch-fmt-popover")) {
          this.hideSwatchBar();
        }
      },
      true
    );
    this.registerDomEvent(window, "blur", () => this.hideSwatchBar());

    // =========================================================================
    // 2. Zotero Storage Audio/Media/Snapshot Launcher (Fixes .WAV & 1.html Errors)
    // =========================================================================
    const ZOTERO_STORAGE = path.join(os.homedir(), "Zotero", "storage");
    const MEDIA_EXT_RE = /\.(wav|mp3|m4a|ogg|flac|aac|opus|mp4|mkv|webm)$/i;
    const HTML_EXT_RE = /\.(html|htm|xhtml)$/i;

    const launchOnHost = (targetUrlOrPath) => {
      try {
        if (IS_FLATPAK) {
          const p = spawn("flatpak-spawn", ["--host", "xdg-open", targetUrlOrPath], {
            detached: true,
            stdio: "ignore",
          });
          p.unref();
        } else {
          const p = spawn("xdg-open", [targetUrlOrPath], { detached: true, stdio: "ignore" });
          p.unref();
        }
        return true;
      } catch (e) {
        new Notice(`Failed to launch host app: ${e.message}`);
        return false;
      }
    };

    const inspectZoteroStorageDir = (itemKey) => {
      if (!itemKey || !/^[A-Z0-9]{8}$/i.test(itemKey)) return { exists: false };
      const dir = path.join(ZOTERO_STORAGE, itemKey.toUpperCase());
      try {
        if (!fs.existsSync(dir)) return { exists: false };
        const entries = fs.readdirSync(dir).filter((n) => !n.startsWith(".zotero"));
        const media = entries.find((name) => MEDIA_EXT_RE.test(name));
        const html = entries.find((name) => HTML_EXT_RE.test(name));
        const pdf = entries.find((name) => /\.pdf$/i.test(name));
        return {
          exists: true,
          entries,
          mediaPath: media ? path.join(dir, media) : null,
          htmlPath: html ? path.join(dir, html) : null,
          pdfPath: pdf ? path.join(dir, pdf) : null,
        };
      } catch (_) {
        return { exists: false };
      }
    };

    const findMediaInZoteroStorage = (itemKey) => inspectZoteroStorageDir(itemKey).mediaPath || null;

    const findMediaByFilename = (filename) => {
      if (!filename || !MEDIA_EXT_RE.test(filename)) return null;
      try {
        if (!fs.existsSync(ZOTERO_STORAGE)) return null;
        for (const sub of fs.readdirSync(ZOTERO_STORAGE)) {
          const candidate = path.join(ZOTERO_STORAGE, sub, filename);
          if (fs.existsSync(candidate)) return candidate;
        }
      } catch (_) {}
      return null;
    };

    const rescueAudioReaderLeaves = () => {
      const leaves = this.app.workspace.getLeavesOfType("zotflow-zotero-reader-view");
      for (const leaf of leaves) {
        try {
          const st = leaf.view && typeof leaf.view.getState === "function" ? leaf.view.getState() : {};
          const key = st?.itemKey || leaf.view?.attachmentItem?.key || "";
          const headerTitle =
            leaf.view?.containerEl?.querySelector(".view-header-title")?.textContent?.trim() || "";
          const info = inspectZoteroStorageDir(key);
          const mediaPath = info.mediaPath || findMediaByFilename(headerTitle);
          if (mediaPath) {
            leaf.detach();
            launchOnHost(mediaPath);
            new Notice(`🎧 Playing podcast in Fedora media player: ${path.basename(mediaPath)}`);
          } else if (info.htmlPath) {
            leaf.detach();
            launchOnHost(info.htmlPath);
            new Notice(`🌐 Opened Zotero HTML snapshot in browser: ${path.basename(info.htmlPath)}`);
          }
        } catch (_) {}
      }
    };

    this.registerEvent(
      this.app.workspace.on("active-leaf-change", (leaf) => {
        this.trackNoteLeaf(leaf);
        this.hideSwatchBar();
        rescueAudioReaderLeaves();
        dedupZotFlowTreeLeaves();
        this.attachToZotFlowReaders();
        this.decorateActiveLitNoteAndZotLit();
      })
    );
    this.registerEvent(
      this.app.workspace.on("layout-change", () => {
        rescueAudioReaderLeaves();
        dedupZotFlowTreeLeaves();
        this.attachToZotFlowReaders();
        this.decorateActiveLitNoteAndZotLit();
      })
    );

    // =========================================================================
    // 3. Autonomous Standalone Child-Note Bridge + OneNote Zotero Rescuer + ZotLit Visual Books
    // =========================================================================
    this.findVisualBooksForCitekey = (citekey) => {
      if (!citekey) return { artwork: null, classic: null };
      const ckClean = String(citekey).replace(/^@/, "").trim();
      if (!ckClean) return { artwork: null, classic: null };
      const needle = `(${ckClean}).excalidraw`;
      let artwork = null;
      let classic = null;
      for (const f of this.app.vault.getMarkdownFiles()) {
        if (f.path.startsWith("_Visual_Summaries_Artwork/") && f.name.includes(needle)) artwork = f;
        else if (f.path.startsWith("_Visual_Summaries/") && f.name.includes(needle)) classic = f;
      }
      return { artwork, classic };
    };

    this.findVisualBookByText = (rawText) => {
      if (!rawText) return null;
      const ckParen = rawText.match(/\(([A-Za-z0-9_:-]{6,90})\)/);
      if (ckParen) {
        const vb = this.findVisualBooksForCitekey(ckParen[1]);
        if (vb.artwork || vb.classic) return vb.artwork || vb.classic;
      }
      const vsaMatch = rawText.match(/(VSA?\s+—\s+[^\n\r|]+)/i);
      if (vsaMatch) {
        const prefix = vsaMatch[1].replace(/\.excalidraw(?:\.md)?$/i, "").trim().toLowerCase();
        for (const f of this.app.vault.getMarkdownFiles()) {
          if (
            (f.path.startsWith("_Visual_Summaries_Artwork/") || f.path.startsWith("_Visual_Summaries/")) &&
            f.name.toLowerCase().includes(prefix)
          ) {
            return f;
          }
        }
      }
      return null;
    };

    this.scrollToLineInAnyEditor = (ed, targetLine) => {
      setTimeout(() => {
        try {
          if (!ed || typeof ed.lineCount !== "function") return;
          const total = ed.lineCount();
          const safeLine = Math.max(0, Math.min(targetLine, total - 1));
          ed.setCursor({ line: safeLine, ch: 0 });
          ed.scrollIntoView(
            {
              from: { line: Math.max(0, safeLine - 2), ch: 0 },
              to: { line: Math.min(total - 1, safeLine + 14), ch: 0 },
            },
            true
          );
          ed.focus();
        } catch (_) {}
      }, 110);
    };

    this.scrollToLineInMarkdownLeaf = (leaf, targetLine) => {
      const ed = leaf?.view?.editor?.editor || leaf?.view?.editor;
      this.scrollToLineInAnyEditor(ed, targetLine);
    };

    this.getClickContextHeading = (evt, sourceLeaf) => {
      try {
        const ed = this.getNoteEditorApi(sourceLeaf);
        if (ed && typeof ed.getValue === "function") {
          const lines = ed.getValue().split("\n");
          let lineIdx = typeof ed.getCursor === "function" ? ed.getCursor().line : 0;
          const cmView = ed.cm || sourceLeaf?.view?.editor?.cm || sourceLeaf?.view?.editor?.editor?.cm;
          if (
            cmView &&
            typeof cmView.posAtCoords === "function" &&
            typeof ed.offsetToPos === "function" &&
            typeof evt?.clientX === "number"
          ) {
            const off = cmView.posAtCoords({ x: evt.clientX, y: evt.clientY });
            if (typeof off === "number" && off >= 0) {
              lineIdx = ed.offsetToPos(off).line;
            }
          }
          const h = nearestHeadingAbove(lines, lineIdx);
          if (h) return h;
        }
        // Reading View fallback: scan preceding headings inside preview section
        const previewBlock = evt?.target?.closest?.("p, li, blockquote, div");
        const section = evt?.target?.closest?.(".markdown-preview-section");
        if (previewBlock && section) {
          const children = Array.from(section.children);
          let idx = children.findIndex((c) => c === previewBlock || c.contains(previewBlock));
          for (let i = idx; i >= 0; i--) {
            const hEl = children[i].matches?.("h1,h2,h3,h4,h5,h6")
              ? children[i]
              : children[i].querySelector?.("h1,h2,h3,h4,h5,h6");
            if (hEl) {
              const txt = plainMarkdownLine(hEl.textContent || "");
              if (txt) return txt;
            }
          }
        }
      } catch (_) {}
      return "";
    };

    this.scrollStandaloneNoteToHint = (noteKey, sectionHint, contextHeading) => {
      const hint = String(sectionHint || "").trim();
      const ctx = String(contextHeading || "").trim();
      if (hint.length < 2 && ctx.length < 2) return;
      const keyUp = String(noteKey || "").toUpperCase();
      const delays = [140, 340, 680, 1150];
      let done = false;
      for (const delay of delays) {
        const tid = window.setTimeout(() => {
          this._readerHookTimers.delete(tid);
          if (done) return;
          try {
            const leaves = this.app.workspace.getLeavesOfType(ZF_NOTE_VIEW);
            for (const lf of leaves) {
              const st = lf.view?.getState?.() || {};
              if (String(st.noteKey || "").toUpperCase() !== keyUp) continue;
              const ed = this.getNoteEditorApi(lf) || lf.view?.editor?.editor || lf.view?.editor;
              if (!ed || typeof ed.getValue !== "function") continue;
              const raw = ed.getValue();
              if (!raw || !raw.trim()) continue;
              const lines = raw.split("\n");
              const hit = findBestHeadingLine(lines, hint, { contextLabel: ctx });
              if (hit) {
                done = true;
                this.scrollToLineInAnyEditor(ed, hit.line);
                return;
              }
              done = true;
            }
          } catch (_) {}
        }, delay);
        this._readerHookTimers.add(tid);
      }
    };

    this.findNoteLineForMarker = (txt, marker, sectionHint, contextHeading) => {
      const lines = txt.split("\n");
      const idx = lines.findIndex((l) => l.includes(marker));
      if (idx === -1) return 0;
      let contentLine = idx + 1;
      while (contentLine < lines.length && lines[contentLine].trim().startsWith("<!--")) {
        contentLine++;
      }
      let endLine = lines.length;
      for (let j = contentLine; j < lines.length; j++) {
        if (/<!--\s*ZF_NOTE_END_/.test(lines[j])) {
          endLine = j;
          break;
        }
      }
      if (sectionHint || contextHeading) {
        const hit = findBestHeadingLine(lines, sectionHint || "", {
          start: contentLine,
          end: endLine,
          contextLabel: contextHeading || "",
        });
        if (hit) return hit.line;
      }
      return Math.min(contentLine, lines.length - 1);
    };

    this.resolveZoteroNoteOrItem = async (keyUp, sectionHint, contextHeading) => {
      const files = this.app.vault.getMarkdownFiles().filter((f) => this.isLitNotePath(f.path));
      const noteMarker = `ZF_NOTE_BEG_${keyUp}`;
      const annoMarker = `ZF_ANNO_BEG_${keyUp}`;
      for (const f of files) {
        const txt = await this.app.vault.cachedRead(f);
        if (txt.includes(noteMarker)) {
          return {
            kind: "child-note",
            file: f,
            line: this.findNoteLineForMarker(txt, noteMarker, sectionHint, contextHeading),
          };
        }
        if (txt.includes(annoMarker)) {
          return { kind: "annotation", file: f, line: this.findNoteLineForMarker(txt, annoMarker) };
        }
      }
      for (const f of files) {
        const fm = this.app.metadataCache.getFileCache(f)?.frontmatter;
        if (fm && String(fm["zotero-key"] || fm["zotero_key"] || "").toUpperCase() === keyUp) {
          return { kind: "parent-item", file: f, line: 0 };
        }
      }
      return null;
    };

    const extractAttKeyFromFileText = (txt, annoKeyUp) => {
      if (!txt) return "";
      if (annoKeyUp) {
        const reData = /data-annotation="([^"]+)"/g;
        let m;
        while ((m = reData.exec(txt))) {
          try {
            const dec = JSON.parse(decodeURIComponent(m[1]));
            if (String(dec.annotationKey || "").toUpperCase() === annoKeyUp) {
              const att = String((dec.attachmentURI || "").split("/").pop() || "").toUpperCase();
              if (isZoteroKey(att)) return att;
            }
          } catch (_) {}
        }
        const lines = txt.split("\n");
        const annoIdx = lines.findIndex(
          (l) => l.includes(`ZF_ANNO_BEG_${annoKeyUp}`) || new RegExp(`\\^${annoKeyUp}\\b`, "i").test(l)
        );
        if (annoIdx >= 0) {
          for (let i = annoIdx; i >= Math.max(0, annoIdx - 12); i--) {
            const mAtt = lines[i].match(/obsidian:\/\/zotflow\?type=open-attachment[^)"'\s]*key=([A-Z0-9]{8})/i);
            if (mAtt) return mAtt[1].toUpperCase();
            const mPdfName = lines[i].match(/\[([^\]]+\.pdf)(?:,\s*p\.[^\]]*)?\]/i);
            if (mPdfName) {
              const wanted = mPdfName[1].trim().toLowerCase();
              const attRe = /\[([^\]]+\.pdf)\]\(obsidian:\/\/zotflow\?type=open-attachment[^)]*key=([A-Z0-9]{8})\)/gi;
              let am;
              while ((am = attRe.exec(txt))) {
                if (am[1].trim().toLowerCase() === wanted) return am[2].toUpperCase();
              }
            }
          }
        }
      }
      const mFirstPdf = txt.match(/\[[^\]]+\.pdf\]\(obsidian:\/\/zotflow\?type=open-attachment[^)]*key=([A-Z0-9]{8})\)/i);
      if (mFirstPdf) return mFirstPdf[1].toUpperCase();
      const mAnyAtt = txt.match(/obsidian:\/\/zotflow\?type=open-attachment[^)"'\s]*key=([A-Z0-9]{8})/i);
      return mAnyAtt ? mAnyAtt[1].toUpperCase() : "";
    };

    this.resolveAnnotationToAttachmentKey = async (libraryID, annoKey, sourceLeaf) => {
      const keyUp = String(annoKey || "").toUpperCase();
      if (!isZoteroKey(keyUp)) return "";
      const sourceFile =
        sourceLeaf?.view?.getViewType?.() === ZF_NOTE_VIEW
          ? findLitFileByZoteroParentKey(sourceLeaf.view?.noteItem?.parentItem)
          : sourceLeaf?.view?.file || this.app.workspace.getActiveFile();

      // 1. Check current/parent literature note first if it references this annotation
      let sourceTxt = "";
      if (sourceFile) {
        sourceTxt = await this.app.vault.cachedRead(sourceFile);
        if (sourceTxt.includes(keyUp)) {
          const att = extractAttKeyFromFileText(sourceTxt, keyUp);
          if (att) return att;
        }
      }

      // 2. Fast in-memory block-ID lookup (^<ANNOKEY>) across synced literature notes
      const keyLower = keyUp.toLowerCase();
      const litFiles = this.app.vault.getMarkdownFiles().filter((f) => this.isLitNotePath(f.path));
      for (const f of litFiles) {
        const blocks = this.app.metadataCache.getFileCache(f)?.blocks;
        if (blocks && (blocks[keyLower] || blocks[keyUp])) {
          const txt = f === sourceFile ? sourceTxt : await this.app.vault.cachedRead(f);
          const att = extractAttKeyFromFileText(txt, keyUp);
          if (att) return att;
        }
      }

      // 3. Fallback: single PDF attachment in current/parent literature note
      if (sourceTxt) {
        const fallbackAtt = extractAttKeyFromFileText(sourceTxt, "");
        if (fallbackAtt) return fallbackAtt;
      }
      return "";
    };

    // Floating Zotero-style Citation Popover ([📄 Open PDF (p. X) | 📝 Overview | 📚 Show in Zotero | 🔗 Copy Z-Link], Screenshot 8)
    let activeCitePopover = null;
    const closeCitePopover = () => {
      if (activeCitePopover) {
        activeCitePopover.remove();
        activeCitePopover = null;
      }
    };
    this._closeCitePopover = closeCitePopover;

    const showCitationPopover = (evt, citeSpan) => {
      closeCitePopover();
      const sourceLeaf = this.findLeafForElement(citeSpan) || this.app.workspace.activeLeaf;
      let itemKey = "";
      let locator = "";
      let libId = this.getZoteroLibraryId();
      try {
        const raw = citeSpan.getAttribute("data-citation") || "";
        if (raw) {
          const parsed = JSON.parse(decodeURIComponent(raw));
          const first = parsed?.citationItems?.[0] || {};
          const uri = String(first?.uris?.[0] || "");
          const lm = uri.match(/\/(?:users|groups)\/(\d+)\//);
          if (lm) libId = lm[1];
          itemKey = (uri.split("/").pop() || "").toUpperCase();
          locator = String(first?.locator || "").trim();
        }
      } catch (_) {}

      // Also check sibling highlight data-annotation for exact PDF attachment, annotationKey, & position.rects!
      let pdfAttKey = "";
      let pdfPageIdx = null;
      let pdfAnnoKey = "";
      let nearbyDec = null;
      const prevEl = citeSpan.previousElementSibling;
      const parentLine = citeSpan.closest("p, li, blockquote, h1, h2, h3, h4, .cm-line");
      const nearbyAnno =
        (prevEl?.hasAttribute?.("data-annotation") ? prevEl : null) ||
        parentLine?.querySelector?.("[data-annotation]");
      if (nearbyAnno) {
        try {
          const dec = JSON.parse(decodeURIComponent(nearbyAnno.getAttribute("data-annotation") || ""));
          nearbyDec = dec;
          const lm = String(dec.attachmentURI || "").match(/\/(?:users|groups)\/(\d+)\//);
          if (lm) libId = lm[1];
          pdfAttKey = String((dec.attachmentURI || "").split("/").pop() || "").toUpperCase();
          pdfAnnoKey = String(dec.annotationKey || "").toUpperCase();
          if (typeof dec.position?.pageIndex === "number") pdfPageIdx = dec.position.pageIndex;
        } catch (_) {}
      }

      const litFile = findLitFileByZoteroParentKey(itemKey);
      if (!pdfAttKey && litFile) {
        this.app.vault.cachedRead(litFile).then((t) => {
          const m = t.match(/\[[^\]]+\.pdf\]\(obsidian:\/\/zotflow\?type=open-attachment[^)]*key=([A-Z0-9]{8})\)/i);
          if (m) pdfAttKey = m[1].toUpperCase();
        });
      }

      const pop = document.createElement("div");
      pop.className = "agy-citation-popover";
      pop.style.left = `${Math.min(window.innerWidth - 360, Math.max(12, evt.clientX - 60))}px`;
      pop.style.top = `${Math.max(12, evt.clientY - 42)}px`;

      const addBtn = (txt, fn) => {
        const b = document.createElement("button");
        b.textContent = txt;
        b.addEventListener("click", (e) => {
          e.preventDefault();
          e.stopPropagation();
          closeCitePopover();
          fn();
        });
        pop.appendChild(b);
      };

      addBtn(`📄 Open PDF${locator ? ` (p. ${locator})` : ""}`, async () => {
        if (!pdfAttKey && litFile) {
          const t = await this.app.vault.cachedRead(litFile);
          const m = t.match(/\[[^\]]+\.pdf\]\(obsidian:\/\/zotflow\?type=open-attachment[^)]*key=([A-Z0-9]{8})\)/i);
          if (m) pdfAttKey = m[1].toUpperCase();
        }
        if (pdfAttKey) {
          const navObj =
            (nearbyDec && navigationFromStoredAnnotation(nearbyDec)) ||
            (pdfAnnoKey
              ? { annotationID: pdfAnnoKey }
              : typeof pdfPageIdx === "number"
              ? { position: { pageIndex: pdfPageIdx } }
              : locator && /^\d+$/.test(locator)
              ? { position: { pageIndex: Math.max(0, parseInt(locator, 10) - 1) } }
              : null);
          await this.openZotFlowReader(libId, pdfAttKey, navObj, sourceLeaf);
        } else if (itemKey) {
          launchOnHost(`zotero://select/library/items/${itemKey}`);
        }
      });

      if (litFile) {
        addBtn("📝 Overview", () => {
          this.app.workspace.getLeaf("tab").openFile(litFile);
        });
      }

      if (itemKey) {
        addBtn("📚 Show in Zotero", () => {
          launchOnHost(`zotero://select/library/items/${itemKey}`);
        });
      }

      addBtn("🔗 Copy Z-Link", () => {
        const label = (citeSpan.textContent || "Citation").replace(/^[(\s]+|[)\s]+$/g, "").trim();
        const uri = pdfAttKey
          ? `zotero://open-pdf/library/items/${pdfAttKey}?page=${typeof pdfPageIdx === "number" ? pdfPageIdx + 1 : 1}${
              pdfAnnoKey ? `&annotation=${pdfAnnoKey}` : ""
            }`
          : `zotero://select/library/items/${itemKey}`;
        copyTextToClipboard(`[${escapeMdLinkLabel(label)}](${uri})`, `🔗 Copied Z-Link!`);
      });

      document.body.appendChild(pop);
      activeCitePopover = pop;
    };

    const openWikiTargetFromStandaloneNote = async (rawTarget, sourceLeaf) => {
      if (!rawTarget) return false;
      const hashIdx = rawTarget.indexOf("#");
      const filePart = (hashIdx >= 0 ? rawTarget.slice(0, hashIdx) : rawTarget).trim().replace(/^\/+/, "");
      const subpath = (hashIdx >= 0 ? rawTarget.slice(hashIdx + 1) : "").trim();

      let targetFile = null;
      if (!filePart) {
        targetFile = findLitFileByZoteroParentKey(sourceLeaf?.view?.noteItem?.parentItem);
      } else {
        targetFile =
          this.app.metadataCache.getFirstLinkpathDest(filePart, "") ||
          this.app.metadataCache.getFirstLinkpathDest(filePart.replace(/\.md$/i, ""), "") ||
          this.app.vault.getAbstractFileByPath(filePart) ||
          this.app.vault.getAbstractFileByPath(filePart.endsWith(".md") ? filePart : `${filePart}.md`);
      }
      if (!targetFile || !targetFile.path) return false;

      // Reuse existing markdown tab for targetFile, or open in an adjacent non-Reader pane / new tab (never replace standalone editor!)
      let mdLeaf =
        this.app.workspace
          .getLeavesOfType("markdown")
          .find((l) => l.view?.file?.path === targetFile.path) || null;
      if (!mdLeaf) {
        const ws = this.app.workspace;
        let otherMdPane = null;
        if (sourceLeaf && this.isRootLeaf(sourceLeaf)) {
          ws.iterateRootLeaves((l) => {
            if (
              !otherMdPane &&
              l.parent &&
              l.parent !== sourceLeaf.parent &&
              l.view?.getViewType?.() === "markdown"
            ) {
              otherMdPane = l;
            }
          });
        }
        if (otherMdPane) {
          ws.setActiveLeaf(otherMdPane, { focus: false });
          mdLeaf = ws.getLeaf("tab");
        } else {
          mdLeaf = ws.getLeaf("tab");
        }
      }

      await mdLeaf.openFile(targetFile, subpath ? { eState: { subpath: `#${subpath}` } } : undefined);
      await this.app.workspace.revealLeaf(mdLeaf);
      this.app.workspace.setActiveLeaf(mdLeaf, { focus: true });

      if (subpath) {
        let targetLine = -1;
        const cache = this.app.metadataCache.getFileCache(targetFile);
        if (subpath.startsWith("^")) {
          const blkId = subpath.slice(1).trim();
          const blk = cache?.blocks?.[blkId.toLowerCase()] || cache?.blocks?.[blkId];
          if (blk && typeof blk.position?.start?.line === "number") {
            targetLine = blk.position.start.line;
          } else {
            const lines = (await this.app.vault.cachedRead(targetFile)).split("\n");
            const re = new RegExp(`\\^${blkId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i");
            targetLine = lines.findIndex((l) => re.test(l));
          }
        } else {
          const lines = (await this.app.vault.cachedRead(targetFile)).split("\n");
          const hit = findBestHeadingLine(lines, subpath);
          if (hit) targetLine = hit.line;
        }
        if (targetLine >= 0) {
          this.scrollToLineInMarkdownLeaf(mdLeaf, targetLine);
        }
      }
      return true;
    };

    // Unified Capture-Phase Click Handler (OneNote http://zotero://, ZotLit Visual Books, Autonomous Child Notes, PDF Excerpts, Citations, Standalone Wikilinks)
    this.registerDomEvent(
      document,
      "click",
      async (evt) => {
        if (activeCitePopover && !evt.target?.closest?.(".agy-citation-popover")) {
          closeCitePopover();
        }

        const sourceLeaf = this.findLeafForElement(evt.target) || this.app.workspace.activeLeaf;

        // 0. ZotLit Clicking "🎨 Visual Book (Excalidraw): VSA — ..." Child Attachments!
        const zotlitRow = evt.target?.closest?.("li, a, button, [role='treeitem'], [role='row']");
        if (zotlitRow && !evt.target?.closest?.(".agy-litnote-jumpbar, .agy-zotlit-visual-btn")) {
          const rowTxt = (zotlitRow.textContent || "").trim();
          if (
            (rowTxt.includes("🎨 Visual Book") || /^VSA?\s+—\s+/i.test(rowTxt)) &&
            rowTxt.length < 220
          ) {
            const vbFile = this.findVisualBookByText(rowTxt);
            if (vbFile) {
              evt.preventDefault();
              evt.stopPropagation();
              await this.app.workspace.getLeaf("tab").openFile(vbFile);
              new Notice(`🎨 Opened Visual Book: ${vbFile.basename}`);
              return;
            }
          }
        }

        // 1. Clicking un-wrapped PDF excerpt quotes (<span class="highlight|underline" data-annotation="..."> without inner <a>)!
        //    Uses navigationFromStoredAnnotation(dec) to preserve full position.rects spotlight & opens in adjacent pane!
        const directAnchorCheck = evt.target?.closest?.("a[href]");
        const rawAnnoSpan = evt.target?.closest?.("span.highlight[data-annotation], span.underline[data-annotation]");
        if (rawAnnoSpan && !directAnchorCheck) {
          try {
            const dec = JSON.parse(decodeURIComponent(rawAnnoSpan.getAttribute("data-annotation") || ""));
            const attUri = String(dec.attachmentURI || "");
            const attKey = (attUri.split("/").pop() || "").toUpperCase();
            const annoKey = String(dec.annotationKey || "").toUpperCase();
            const pageIdx = typeof dec.position?.pageIndex === "number" ? dec.position.pageIndex : 0;
            const lm = attUri.match(/\/(?:users|groups)\/(\d+)\//);
            const libId = lm ? lm[1] : this.getZoteroLibraryId();
            if (attKey) {
              evt.preventDefault();
              evt.stopPropagation();
              if (evt.shiftKey) {
                launchOnHost(
                  `zotero://open-pdf/library/items/${attKey}?page=${pageIdx + 1}${annoKey ? `&annotation=${annoKey}` : ""}`
                );
              } else {
                const navObj = navigationFromStoredAnnotation(dec) || { position: { pageIndex: pageIdx } };
                await this.openZotFlowReader(libId, attKey, navObj, sourceLeaf);
              }
              return;
            }
          } catch (_) {}
        }

        // 2. Clicking Zotero inline citations (<span class="citation" data-citation="...">, Screenshot 8)!
        const citeSpan = evt.target?.closest?.("span.citation[data-citation]");
        if (citeSpan && !evt.shiftKey) {
          evt.preventDefault();
          evt.stopPropagation();
          showCitationPopover(evt, citeSpan);
          return;
        }

        // 2B. Feature C2: Internal wikilink / #^BLOCKID clicks inside standalone zotflow-note-editor-view tabs
        const inStandalone = evt.target?.closest?.("[data-type='zotflow-note-editor-view']");
        if (inStandalone && !evt.target?.closest?.(".agy-litnote-jumpbar")) {
          const renderedWikiEl = evt.target?.closest?.(
            "a.internal-link, .cm-hmd-internal-link a.cm-underline, .cm-link-alias a.cm-underline"
          );
          const cmWikiEl = evt.target?.closest?.(".cm-hmd-internal-link, .cm-link-alias");
          const onActiveEditLine = Boolean(evt.target?.closest?.(".cm-active"));
          const shouldNavigateWiki = Boolean(
            renderedWikiEl || (cmWikiEl && (evt.ctrlKey || evt.metaKey || !onActiveEditLine))
          );
          const wikiEl = renderedWikiEl || cmWikiEl;
          if (
            shouldNavigateWiki &&
            wikiEl &&
            !evt.target?.closest?.("a[href^='obsidian://'], a[href^='zotero://'], a[href^='http']")
          ) {
            let rawTarget = wikiEl.getAttribute?.("data-href") || "";
            if (!rawTarget && wikiEl.tagName === "A") {
              rawTarget = wikiEl.getAttribute("href") || "";
            }
            if (!rawTarget && sourceLeaf) {
              try {
                const ed = this.getNoteEditorApi(sourceLeaf);
                const cmView = ed?.cm || sourceLeaf.view?.editor?.cm || sourceLeaf.view?.editor?.editor?.cm;
                if (ed && cmView && typeof cmView.posAtCoords === "function" && typeof ed.offsetToPos === "function") {
                  const off = cmView.posAtCoords({ x: evt.clientX, y: evt.clientY });
                  if (typeof off === "number" && off >= 0) {
                    const pos = ed.offsetToPos(off);
                    const lineText = ed.getLine(pos.line) || "";
                    const parsed =
                      parseLinkAtOffset(lineText, pos.ch) ||
                      parseLinkAtOffset(lineText, Math.max(0, pos.ch - 1)) ||
                      parseLinkAtOffset(lineText, pos.ch + 1);
                    if (parsed && parsed.kind === "wiki") {
                      rawTarget = parsed.target;
                    }
                  }
                }
              } catch (_) {}
            }
            if (rawTarget) {
              evt.preventDefault();
              evt.stopPropagation();
              const opened = await openWikiTargetFromStandaloneNote(rawTarget, sourceLeaf);
              if (!opened) new Notice(`Could not resolve link target: ${rawTarget}`);
              return;
            }
          }
        }

        // 3. Intercept zotero://, OneNote-mangled http://zotero:// & https://zotero://, and obsidian://zotflow links!
        const anchor = evt.target?.closest?.(
          "a[href^='zotero://'], a[href^='http://zotero://'], a[href^='https://zotero://'], a[href^='obsidian://zotflow']"
        );
        if (!anchor) return;
        const rawHref = (anchor.getAttribute("href") || "").replace(/&#x26;/g, "&");
        const wasHttpMangled = /^https?:\/\/zotero:\/\//i.test(rawHref);
        const href = rawHref.replace(/^https?:\/\/(?=zotero:\/\/)/i, "");
        const anchorLabel = (anchor.textContent || "").trim();
        const hasZotFlowInThisVault = Boolean(this.getZotFlow());

        // A0. Feature C1: Route obsidian://zotflow?type=open-annotation directly into adjacent PDF Reader pane!
        if (hasZotFlowInThisVault && href.startsWith("obsidian://zotflow") && href.includes("type=open-annotation") && !evt.shiftKey) {
          const qs = new URLSearchParams(href.split("?")[1] || "");
          const annoKey = String(qs.get("key") || "").toUpperCase();
          const libId = qs.get("libraryID") || this.getZoteroLibraryId();
          if (isZoteroKey(annoKey)) {
            const attKey = await this.resolveAnnotationToAttachmentKey(libId, annoKey, sourceLeaf);
            if (attKey) {
              evt.preventDefault();
              evt.stopPropagation();
              await this.openZotFlowReader(libId, attKey, { annotationID: annoKey }, sourceLeaf);
              return;
            }
          }
        }

        // A1. Feature C1 + Media/HTML Rescue: obsidian://zotflow?type=open-attachment
        if (href.startsWith("obsidian://zotflow") && href.includes("type=open-attachment")) {
          const qs = new URLSearchParams(href.split("?")[1] || "");
          const attKey = String(qs.get("key") || "").toUpperCase();
          const libId = qs.get("libraryID") || this.getZoteroLibraryId();
          if (attKey) {
            const info = inspectZoteroStorageDir(attKey);
            if (info.mediaPath) {
              evt.preventDefault();
              evt.stopPropagation();
              launchOnHost(info.mediaPath);
              new Notice(`🎧 Playing podcast in Fedora media player: ${path.basename(info.mediaPath)}`);
              return;
            }
            if (info.htmlPath) {
              evt.preventDefault();
              evt.stopPropagation();
              launchOnHost(info.htmlPath);
              new Notice(`🌐 Opened Zotero HTML snapshot in browser: ${path.basename(info.htmlPath)}`);
              return;
            }
            if (HTML_EXT_RE.test(anchorLabel) && !info.pdfPath) {
              evt.preventDefault();
              evt.stopPropagation();
              const activeFile = this.app.workspace.getActiveFile();
              if (activeFile) {
                const txt = await this.app.vault.cachedRead(activeFile);
                const pdfM = txt.match(/\[[^\]]+\.pdf\]\(obsidian:\/\/zotflow\?type=open-attachment[^)]*key=([A-Z0-9]{8})\)/i);
                if (pdfM) {
                  new Notice(`ℹ️ "${anchorLabel}" has no local snapshot file in Zotero storage — opening the article PDF instead!`);
                  await this.openZotFlowReader(libId, pdfM[1].toUpperCase(), null, sourceLeaf);
                  return;
                }
              }
              new Notice(`ℹ️ "${anchorLabel}" has no saved local snapshot file in Zotero storage.`);
              return;
            }
            if (hasZotFlowInThisVault && !evt.shiftKey) {
              let navObj = null;
              const navRaw = qs.get("navigation");
              if (navRaw) {
                try {
                  navObj = JSON.parse(navRaw);
                } catch (_) {}
              }
              const enclosingAnno = anchor.closest("[data-annotation]");
              if (enclosingAnno && (!navObj || (!navObj.annotationID && !navObj.position?.rects?.length))) {
                try {
                  const dec = JSON.parse(decodeURIComponent(enclosingAnno.getAttribute("data-annotation") || ""));
                  const richNav = navigationFromStoredAnnotation(dec);
                  if (richNav) navObj = richNav;
                } catch (_) {}
              }
              evt.preventDefault();
              evt.stopPropagation();
              await this.openZotFlowReader(libId, attKey, navObj, sourceLeaf);
              return;
            }
          }
        }

        // A2. Autonomous Standalone Child Notes (Feature C3): obsidian://zotflow?type=open-item-note&key=<NOTE_KEY>
        // Plain Click -> Opens ZotFlow's autonomous standalone Note Editor tab & scrolls via findBestHeadingLine!
        // Alt+Click   -> Opens parent _Literature_Notes/@citekey.md overview scrolled to that heading!
        if (
          this.settings.bridgeZotLitNotesToZotFlow &&
          href.startsWith("obsidian://zotflow") &&
          href.includes("type=open-item-note") &&
          !evt.shiftKey
        ) {
          const qs = new URLSearchParams(href.split("?")[1] || "");
          const noteKey = String(qs.get("key") || "").toUpperCase();
          const libId = qs.get("libraryID") || this.getZoteroLibraryId();
          if (isZoteroKey(noteKey)) {
            const contextHeading = this.getClickContextHeading(evt, sourceLeaf);
            if (evt.altKey) {
              const resolved = await this.resolveZoteroNoteOrItem(noteKey, anchorLabel, contextHeading);
              if (resolved) {
                evt.preventDefault();
                evt.stopPropagation();
                const leaf = this.app.workspace.getLeaf("tab");
                await leaf.openFile(resolved.file);
                this.scrollToLineInMarkdownLeaf(leaf, resolved.line);
                return;
              }
            }
            if (hasZotFlowInThisVault) {
              evt.preventDefault();
              evt.stopPropagation();
              await this.openZotFlowNoteEditor(libId, noteKey);
              this.scrollStandaloneNoteToHint(noteKey, anchorLabel, contextHeading);
              return;
            }
            this.scrollStandaloneNoteToHint(noteKey, anchorLabel, contextHeading);
            return;
          }
        }

        if (!href.startsWith("zotero://")) return;

        // If ZotFlow isn't installed in this vault (e.g. Knowledge/user) or bridge is off or Shift+Click:
        // ALWAYS intercept mangled http://zotero:// links (or Flatpak zotero://) and route cleanly to Zotero Desktop!
        if (!this.settings.bridgeZotLitNotesToZotFlow || !hasZotFlowInThisVault || evt.shiftKey) {
          if (wasHttpMangled || IS_FLATPAK) {
            evt.preventDefault();
            evt.stopPropagation();
            launchOnHost(href);
            if (wasHttpMangled) new Notice("🔗 Repaired OneNote http://zotero:// link → opened in Zotero!");
          }
          return;
        }

        // B1. Smart zotero://open-pdf/library/items/<ATT_KEY>?page=<P>&annotation=<ANNO_KEY> routing!
        // Works seamlessly for repaired OneNote http://zotero://open-pdf/... links too!
        const pdfMatch = href.match(/zotero:\/\/open-pdf\/[^/]+\/items\/([A-Z0-9]{8})(?:\?([^\s#]+))?/i);
        if (pdfMatch) {
          const attKey = pdfMatch[1].toUpperCase();
          const info = inspectZoteroStorageDir(attKey);
          if (info.mediaPath) {
            evt.preventDefault();
            evt.stopPropagation();
            launchOnHost(info.mediaPath);
            return;
          }
          // Verify PDF exists locally so ZotFlow Reader opens cleanly; otherwise fall back to Zotero Desktop
          if (!info.pdfPath) {
            evt.preventDefault();
            evt.stopPropagation();
            launchOnHost(href);
            return;
          }
          const qs = new URLSearchParams(pdfMatch[2] || "");
          const annoId = qs.get("annotation") || "";
          const pageNum = parseInt(qs.get("page") || "1", 10);
          const navObj = annoId
            ? { annotationID: annoId.toUpperCase() }
            : { position: { pageIndex: Math.max(0, pageNum - 1) } };
          evt.preventDefault();
          evt.stopPropagation();
          await this.openZotFlowReader(this.getZoteroLibraryId(), attKey, navObj, sourceLeaf);
          if (wasHttpMangled) new Notice(`📄 Opened OneNote Zotero PDF link at p. ${pageNum}!`);
          return;
        }

        // B2. Clicking a Zotero Child Note in ZotLit (zotero://note/u/<NOTE_KEY>/?section=...) -> Autonomous Standalone Tab!
        const noteUriMatch = href.match(/zotero:\/\/note\/[^/]+\/([A-Z0-9]{8})/i);
        if (noteUriMatch) {
          const noteKey = noteUriMatch[1].toUpperCase();
          let secHint = anchorLabel;
          const secMatch = href.match(/[?&]section=([^&#]+)/i);
          if (secMatch) {
            try {
              secHint = decodeURIComponent(secMatch[1]);
            } catch (_) {}
          }
          const contextHeading = this.getClickContextHeading(evt, sourceLeaf);
          if (evt.altKey) {
            const resolved = await this.resolveZoteroNoteOrItem(noteKey, secHint, contextHeading);
            if (resolved) {
              evt.preventDefault();
              evt.stopPropagation();
              const leaf = this.app.workspace.getLeaf("tab");
              await leaf.openFile(resolved.file);
              this.scrollToLineInMarkdownLeaf(leaf, resolved.line);
              return;
            }
          }
          evt.preventDefault();
          evt.stopPropagation();
          await this.openZotFlowNoteEditor(this.getZoteroLibraryId(), noteKey);
          this.scrollStandaloneNoteToHint(noteKey, secHint, contextHeading);
          return;
        }

        const keyMatch = href.match(/zotero:\/\/(?:select|open|open-pdf)\/[^/]+\/items\/([A-Z0-9]{8})/i);
        const keyUp = keyMatch ? keyMatch[1].toUpperCase() : null;
        if (!keyUp) return;

        const mediaPath = findMediaInZoteroStorage(keyUp);
        if (mediaPath) {
          evt.preventDefault();
          evt.stopPropagation();
          launchOnHost(mediaPath);
          new Notice(`🎧 Playing podcast in Fedora media player: ${path.basename(mediaPath)}`);
          return;
        }

        const resolved = await this.resolveZoteroNoteOrItem(keyUp, anchorLabel, this.getClickContextHeading(evt, sourceLeaf));

        if (resolved && resolved.kind === "parent-item" && evt.altKey) {
          evt.preventDefault();
          evt.stopPropagation();
          const leaf = this.app.workspace.getLeaf("tab");
          await leaf.openFile(resolved.file);
          new Notice(`📝 Opened parent ZotFlow overview: ${resolved.file.basename}`);
          return;
        }

        if (wasHttpMangled || IS_FLATPAK) {
          evt.preventDefault();
          evt.stopPropagation();
          launchOnHost(href);
        }
      },
      true
    );

    // =========================================================================
    // 4. Deduplicated Pill Bar on BOTH Overview Notes & Standalone Autonomous Note Tabs + ZotLit Button
    // =========================================================================
    this._decoratingLitNotes = false;
    this.decorateActiveLitNoteAndZotLit = async () => {
      if (this._decoratingLitNotes) return;
      this._decoratingLitNotes = true;
      try {
        const buildPillBarForLitFile = async (leaf, litFile, activeStandaloneNoteKey) => {
          const container = leaf.view?.containerEl;
          if (!container) return;
          const barId = activeStandaloneNoteKey ? `${litFile.path}#${activeStandaloneNoteKey}` : litFile.path;
          const existingBars = Array.from(container.querySelectorAll(".agy-litnote-jumpbar"));
          if (existingBars.length === 1 && existingBars[0].getAttribute("data-path") === barId) {
            return;
          }
          existingBars.forEach((b) => b.remove());

          const txt = await this.app.vault.cachedRead(litFile);
          container.querySelectorAll(".agy-litnote-jumpbar").forEach((b) => b.remove());

          const fm = this.app.metadataCache.getFileCache(litFile)?.frontmatter || {};
          const ck = fm.citekey || fm.citationKey || litFile.basename.replace(/^@/, "");
          const vbooks = this.findVisualBooksForCitekey(ck);

          const mPdf = txt.match(/\[[^\]]+\.pdf\]\((obsidian:\/\/zotflow\?type=open-attachment[^)]+)\)/i);
          const pdfUri = mPdf ? mPdf[1] : "";

          const noteBlocks = [];
          const lines = txt.split("\n");
          for (let i = 0; i < lines.length; i++) {
            const m = lines[i].match(/<!--\s*ZF_NOTE_BEG_([A-Z0-9]{8})\s*-->/);
            if (m) {
              let cLine = i + 1;
              while (cLine < lines.length && (lines[cLine].trim().startsWith("<!--") || !lines[cLine].trim())) {
                cLine++;
              }
              const rawPreview = (lines[cLine] || "Note")
                .replace(/<[^>]+>/g, "")
                .replace(/^[\\#>*\s“"']+/, "")
                .trim()
                .slice(0, 32);
              noteBlocks.push({ key: m[1].toUpperCase(), line: cLine, label: rawPreview || `Note ${noteBlocks.length + 1}` });
            }
          }

          const zItemLink = extractZLinkDataFromLineOrFile(litFile, txt, 0);
          if (noteBlocks.length === 0 && !vbooks.artwork && !vbooks.classic && !zItemLink && !pdfUri) return;

          const bar = document.createElement("div");
          bar.className = "agy-litnote-jumpbar";
          bar.setAttribute("data-path", barId);

          if (pdfUri) {
            const pb = document.createElement("button");
            pb.className = "agy-jump-pill";
            pb.textContent = "📄 PDF";
            pb.title = "Open PDF in Adjacent Split / Tab";
            pb.addEventListener("click", () => {
              const qs = new URLSearchParams(pdfUri.replace(/&#x26;/g, "&").split("?")[1] || "");
              const attKey = String(qs.get("key") || "").toUpperCase();
              const libId = qs.get("libraryID") || this.getZoteroLibraryId();
              if (attKey && this.getZotFlow()) {
                this.openZotFlowReader(libId, attKey, null, leaf);
              } else {
                window.open(pdfUri);
              }
            });
            bar.appendChild(pb);
          }
          if (vbooks.artwork) {
            const vb = document.createElement("button");
            vb.className = "agy-jump-pill is-visual-book";
            vb.textContent = "🎨 Visual Book";
            vb.title = `Open ${vbooks.artwork.basename}`;
            vb.addEventListener("click", () => this.app.workspace.getLeaf("tab").openFile(vbooks.artwork));
            bar.appendChild(vb);
          }
          if (vbooks.classic) {
            const cb = document.createElement("button");
            cb.className = "agy-jump-pill";
            cb.textContent = "📋 Classic Card";
            cb.title = `Open ${vbooks.classic.basename}`;
            cb.addEventListener("click", () => this.app.workspace.getLeaf("tab").openFile(vbooks.classic));
            bar.appendChild(cb);
          }
          if (zItemLink) {
            const zb = document.createElement("button");
            zb.className = "agy-jump-pill is-zlink";
            zb.textContent = "🔗 Copy Z-Link";
            zb.title = "Copy Z-Link for cursor line or PDF/Item (Ctrl+Shift+Z)";
            zb.addEventListener("click", () => {
              const ed = leaf.view?.editor?.editor || leaf.view?.editor;
              const curLine = ed && typeof ed.getCursor === "function" ? ed.getCursor().line : 0;
              const curTxt = ed && typeof ed.getValue === "function" ? ed.getValue() : txt;
              const curRes = extractZLinkDataFromLineOrFile(litFile, curTxt, curLine) || zItemLink;
              copyTextToClipboard(curRes.citeMd, `🔗 Copied Z-Link: ${curRes.citeMd}`);
            });
            bar.appendChild(zb);
          }
          if (activeStandaloneNoteKey) {
            const ob = document.createElement("button");
            ob.className = "agy-jump-pill";
            ob.textContent = "📝 Parent Overview";
            ob.title = `Open ${litFile.basename} overview`;
            ob.addEventListener("click", () => this.app.workspace.getLeaf("tab").openFile(litFile));
            bar.appendChild(ob);
          }
          if (noteBlocks.length > 0) {
            const lbl = document.createElement("span");
            lbl.className = "agy-litnote-jumplabel";
            lbl.textContent = `📑 Notes (${noteBlocks.length}):`;
            bar.appendChild(lbl);
            noteBlocks.forEach((nb, idx) => {
              const p = document.createElement("button");
              p.className = "agy-jump-pill" + (nb.key === activeStandaloneNoteKey ? " is-zlink" : "");
              p.textContent = `${idx + 1}. ${nb.label}`;
              p.title = `Click: Open autonomous tab for note ${nb.key} (Alt+Click: scroll inside overview)`;
              p.addEventListener("click", (e) => {
                if (e.altKey && !activeStandaloneNoteKey) {
                  this.scrollToLineInMarkdownLeaf(leaf, nb.line);
                } else if (this.getZotFlow()) {
                  this.openZotFlowNoteEditor(this.getZoteroLibraryId(), nb.key);
                } else {
                  window.open(`obsidian://zotflow?type=open-item-note&libraryID=${this.getZoteroLibraryId()}&key=${nb.key}`);
                }
              });
              bar.appendChild(p);
            });
          }

          const headerEl = container.querySelector(".view-header");
          if (headerEl && headerEl.parentNode) {
            headerEl.parentNode.insertBefore(bar, headerEl.nextSibling);
          }
        };

        // A1. Regular _Literature_Notes/*.md overview leaves
        for (const leaf of this.app.workspace.getLeavesOfType("markdown")) {
          const file = leaf.view?.file;
          const container = leaf.view?.containerEl;
          if (!container) continue;
          if (!file || !this.isLitNotePath(file.path)) {
            container.querySelectorAll(".agy-litnote-jumpbar").forEach((b) => b.remove());
            continue;
          }
          await buildPillBarForLitFile(leaf, file, "");
        }

        // A2. Autonomous Standalone Child-Note Editor leaves (zotflow-note-editor-view)!
        for (const leaf of this.app.workspace.getLeavesOfType("zotflow-note-editor-view")) {
          const noteItem = leaf.view?.noteItem;
          const litFile = findLitFileByZoteroParentKey(noteItem?.parentItem);
          if (litFile && noteItem?.key) {
            await buildPillBarForLitFile(leaf, litFile, String(noteItem.key).toUpperCase());
          }
        }

        // B. Inject [🎨 Visual Book] button inside ZotLit's Item Details pane beside [Open literature note]
        document.querySelectorAll("button").forEach((btn) => {
          if ((btn.textContent || "").trim() !== "Open literature note") return;
          const parentBar = btn.parentElement;
          if (!parentBar) return;
          const panelRoot = btn.closest(".view-content") || parentBar.parentElement?.parentElement;
          if (!panelRoot) return;
          const panelText = panelRoot.textContent || "";
          const ckMatch = panelText.match(/@([A-Za-z0-9_-]{6,80})/);
          const ck = ckMatch ? ckMatch[1] : "";
          const existing = parentBar.querySelector(".agy-zotlit-visual-btn");
          if (existing && existing.getAttribute("data-ck") === ck) return;
          if (existing) existing.remove();
          if (!ck) return;
          const vbooks = this.findVisualBooksForCitekey(ck);
          if (!vbooks.artwork) return;

          const vBtn = document.createElement("button");
          vBtn.className = "agy-zotlit-visual-btn";
          vBtn.setAttribute("data-ck", ck);
          vBtn.textContent = "🎨 Visual Book";
          vBtn.title = `Open Artwork Visual Book (${vbooks.artwork.basename})`;
          vBtn.addEventListener("click", (e) => {
            e.preventDefault();
            e.stopPropagation();
            this.app.workspace.getLeaf("tab").openFile(vbooks.artwork);
          });
          parentBar.insertBefore(vBtn, btn.nextSibling);
        });
      } finally {
        this._decoratingLitNotes = false;
      }
    };

    setTimeout(() => {
      this.trackNoteLeaf(this.app.workspace.activeLeaf);
      dedupZotFlowTreeLeaves();
      this.attachToZotFlowReaders();
      this.decorateActiveLitNoteAndZotLit();
    }, 800);

    this.installVocabPronunciationEngine();

    this.addSettingTab(new ZotLitZotFlowBridgeSettingTab(this.app, this));
  }

  // ===========================================================================
  // v2.9.0 Live Studio Audio Pronunciation Engine (Reading View + Live Preview CM6 + .vc-pill + Swatch Bar)
  // ===========================================================================
  installVocabPronunciationEngine() {
    this._pronAudioCache = new Map();
    this._activePronAudio = null;

    const isVocabSourcePath = (sourcePath, el) => {
      try {
        if (sourcePath) {
          const fm = this.app.metadataCache?.getCache(sourcePath)?.frontmatter;
          const css = fm?.cssclasses || fm?.cssclass || [];
          const hasCls = Array.isArray(css) ? css.includes("vocab-page") : String(css).includes("vocab-page");
          if (hasCls) return true;
          if (sourcePath.startsWith("01_Vocab/") && !sourcePath.endsWith("00_Vocab_Word_Atlas.md")) return true;
        }
        if (el && el.closest && el.closest(".vocab-page")) return true;
      } catch (_) {}
      return false;
    };

    const extractWordFromH3Line = (lineText) => {
      const m = String(lineText || "").match(/^###\s+(.+)$/);
      if (!m) return "";
      const word = m[1]
        .replace(/<[^>]+>/g, "")
        .replace(/`[^`]*`/g, "")
        .replace(/\([^)]*\)/g, "")
        .split(/[·/—–:]/)[0]
        .replace(/[*_]/g, "")
        .replace(/\s+/g, " ")
        .trim();
      return word && word.length <= 56 ? word : "";
    };

    this.addCommand({
      id: "pronounce-selected-word",
      name: "🔊 Pronounce Selected Word / Headword",
      editorCallback: (editor) => {
        let txt = (editor.getSelection() || "").replace(/<[^>]+>/g, "").trim();
        if (!txt) {
          const line = editor.getLine(editor.getCursor().line) || "";
          txt = line.replace(/^#+\s*/, "").replace(/`[^`]*`/g, "").split(/[·(/—–:]/)[0].replace(/[*_]/g, "").trim();
        }
        if (txt) this.playWordPronunciation(txt);
      },
    });

    // 1. Reading View: inject 🔊 button on every <h3> word heading inside .vocab-page
    this.registerMarkdownPostProcessor((el, ctx) => {
      if (!isVocabSourcePath(ctx?.sourcePath, el)) return;

      el.querySelectorAll("h3").forEach((h3) => {
        if (h3.querySelector(".agy-pron-btn")) return;
        const clone = h3.cloneNode(true);
        clone.querySelectorAll("code, em, .agy-pron-btn, .heading-collapse-indicator").forEach((n) => n.remove());
        let word = (clone.textContent || "")
          .replace(/\([^)]*\)/g, "")
          .split(/[·/—–:]/)[0]
          .replace(/\s+/g, " ")
          .trim();
        if (!word || word.length > 56) return;
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "agy-pron-btn";
        btn.textContent = "🔊";
        btn.dataset.word = word;
        btn.title = `Listen to pronunciation of "${word}"`;
        h3.appendChild(btn);
      });

      el.querySelectorAll(".vc-pill").forEach((pill) => {
        const w = (pill.textContent || "").replace(/\([^)]*\)/g, "").trim();
        if (w) pill.title = `Click to hear "${w}" pronounced`;
      });
    });

    // 2. Live Preview (CM6 Editor Extension): native Decoration.widget 🔊 button on every `### Word` line!
    try {
      const { ViewPlugin, Decoration, WidgetType } = require("@codemirror/view");
      const { RangeSetBuilder } = require("@codemirror/state");
      const pluginRef = this;

      class VocabPronounceWidget extends WidgetType {
        constructor(word) {
          super();
          this.word = word;
        }
        eq(other) {
          return other instanceof VocabPronounceWidget && other.word === this.word;
        }
        toDOM() {
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = "agy-pron-btn agy-pron-lp";
          btn.textContent = "🔊";
          btn.dataset.word = this.word;
          btn.title = `Listen to pronunciation of "${this.word}"`;
          btn.addEventListener("mousedown", (e) => {
            e.preventDefault();
            e.stopPropagation();
          });
          btn.addEventListener("click", (e) => {
            e.preventDefault();
            e.stopPropagation();
            pluginRef.playWordPronunciation(this.word, btn);
          });
          return btn;
        }
        ignoreEvent() {
          return true;
        }
      }

      const vocabPronExtension = ViewPlugin.fromClass(
        class {
          constructor(view) {
            this.decorations = this.buildDecorations(view);
          }
          update(update) {
            if (update.docChanged || update.viewportChanged) {
              this.decorations = this.buildDecorations(update.view);
            }
          }
          buildDecorations(view) {
            const builder = new RangeSetBuilder();
            // Quick check: only decorate .vocab-page notes (check DOM class or top frontmatter)
            const domIsVocab = Boolean(view.dom?.closest?.(".vocab-page"));
            let fmIsVocab = domIsVocab;
            if (!fmIsVocab) {
              const head = view.state.doc.sliceString(0, Math.min(400, view.state.doc.length));
              fmIsVocab = /cssclass(?:es)?:\s*[^\n]*vocab-page/i.test(head);
            }
            if (!fmIsVocab) return builder.finish();

            for (const { from, to } of view.visibleRanges) {
              let pos = from;
              while (pos <= to) {
                const line = view.state.doc.lineAt(pos);
                if (line.text.startsWith("### ")) {
                  const word = extractWordFromH3Line(line.text);
                  if (word) {
                    builder.add(line.to, line.to, Decoration.widget({ widget: new VocabPronounceWidget(word), side: 1 }));
                  }
                }
                if (line.to >= to) break;
                pos = line.to + 1;
              }
            }
            return builder.finish();
          }
        },
        { decorations: (v) => v.decorations }
      );

      this.registerEditorExtension(vocabPronExtension);
    } catch (e) {
      console.warn("[AGY] CM6 Live Preview pronunciation extension unavailable:", e);
    }

    // 3. Delegated click handler: works in BOTH Reading View and Live Preview for .agy-pron-btn AND .vc-pill!
    this.registerDomEvent(document, "click", (evt) => {
      const btn = evt.target?.closest?.(".agy-pron-btn");
      if (btn) {
        evt.preventDefault();
        evt.stopPropagation();
        const word = (btn.dataset.word || "").trim();
        if (word) this.playWordPronunciation(word, btn);
        return;
      }
      const pill = evt.target?.closest?.(".vc-cloud .vc-pill");
      if (pill) {
        evt.preventDefault();
        evt.stopPropagation();
        const word = (pill.textContent || "").replace(/\([^)]*\)/g, "").replace(/\s+/g, " ").trim();
        if (word) this.playWordPronunciation(word, pill);
      }
    });
    this.setupMuseumLightbox();
  }

  async playWordPronunciation(rawWord, triggerEl = null) {
    const clean = String(rawWord || "")
      .replace(/<[^>]+>/g, "")
      .replace(/\([^)]*\)/g, "")
      .replace(/[^\p{L}\p{N}\s'-]/gu, " ")
      .replace(/\s+/g, " ")
      .trim();
    if (!clean) return;
    const key = clean.toLowerCase();

    if (this._activePronAudio) {
      try {
        this._activePronAudio.pause();
        this._activePronAudio.currentTime = 0;
      } catch (_) {}
      this._activePronAudio = null;
    }

    const markBusy = (on) => {
      if (triggerEl && triggerEl.classList) triggerEl.classList.toggle("is-speaking", on);
    };
    markBusy(true);

    const playBlobUrl = (blobUrl) =>
      new Promise((resolve, reject) => {
        const audio = new Audio(blobUrl);
        this._activePronAudio = audio;
        audio.onended = () => {
          if (this._activePronAudio === audio) this._activePronAudio = null;
          markBusy(false);
          resolve(true);
        };
        audio.onerror = (e) => {
          if (this._activePronAudio === audio) this._activePronAudio = null;
          markBusy(false);
          reject(e);
        };
        audio.play().catch((e) => {
          markBusy(false);
          reject(e);
        });
      });

    try {
      if (this._pronAudioCache?.has(key)) {
        await playBlobUrl(this._pronAudioCache.get(key));
        return;
      }

      const fetchMp3Blob = async (url) => {
        const res = await requestUrl({
          url,
          method: "GET",
          headers: { "User-Agent": "Mozilla/5.0" },
          throw: false,
        });
        if (res.status === 200 && res.arrayBuffer && res.arrayBuffer.byteLength > 400) {
          return URL.createObjectURL(new Blob([res.arrayBuffer], { type: "audio/mpeg" }));
        }
        return null;
      };

      let blobUrl = null;
      const singleWord = /^[a-z]+(?:-[a-z]+)?$/.test(key);
      if (singleWord) {
        // Tier 1 & 2: Official Google Dictionary Studio US MP3
        for (const u of [
          `https://ssl.gstatic.com/dictionary/static/sounds/20200429/${encodeURIComponent(key)}--_us_1.mp3`,
          `https://ssl.gstatic.com/dictionary/static/sounds/oxford/${encodeURIComponent(key)}--_us_1.mp3`,
        ]) {
          try {
            blobUrl = await fetchMp3Blob(u);
            if (blobUrl) break;
          } catch (_) {}
        }
        // Tier 3: Free Dictionary API
        if (!blobUrl) {
          try {
            const jres = await requestUrl({
              url: `https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(key)}`,
              method: "GET",
              throw: false,
            });
            if (jres.status === 200 && Array.isArray(jres.json)) {
              let audioUrl = "";
              for (const entry of jres.json) {
                for (const ph of entry.phonetics || []) {
                  if (ph.audio && /us\.mp3/i.test(ph.audio)) {
                    audioUrl = ph.audio;
                    break;
                  }
                  if (ph.audio && !audioUrl) audioUrl = ph.audio;
                }
                if (audioUrl && /us\.mp3/i.test(audioUrl)) break;
              }
              if (audioUrl) blobUrl = await fetchMp3Blob(audioUrl);
            }
          } catch (_) {}
        }
      }

      // Tier 4: Google Neural TTS MP3 (100% coverage for rare words like "brummagem" & phrases!)
      if (!blobUrl) {
        try {
          blobUrl = await fetchMp3Blob(
            `https://translate.google.com/translate_tts?ie=UTF-8&client=tw-ob&tl=en&q=${encodeURIComponent(clean)}`
          );
        } catch (_) {}
      }

      if (blobUrl) {
        this._pronAudioCache?.set(key, blobUrl);
        await playBlobUrl(blobUrl);
        return;
      }

      // Tier 5: Offline fallback (Web Speech API / Fedora spd-say)
      if (typeof window !== "undefined" && window.speechSynthesis) {
        window.speechSynthesis.cancel();
        const utt = new SpeechSynthesisUtterance(clean);
        utt.lang = "en-US";
        utt.onend = () => markBusy(false);
        utt.onerror = () => markBusy(false);
        window.speechSynthesis.speak(utt);
        return;
      }
      markBusy(false);
      new Notice(`🔇 Could not play pronunciation for "${clean}"`);
    } catch (err) {
      markBusy(false);
      console.warn("[AGY] Pronunciation error:", err);
      new Notice(`🔇 Audio unavailable for "${clean}"`);
    }
  }

  // ===========================================================================
  // v2.7 Shared ZotFlow / Workspace Utilities
  // ===========================================================================
  getZotFlow() {
    return this.app.plugins?.plugins?.["zotflow"] || null;
  }

  getZoteroLibraryId() {
    const ov = String(this.settings?.zoteroLibraryIdOverride || "").trim();
    if (/^\d+$/.test(ov)) return ov;
    const zf = this.getZotFlow();
    const cfg = zf?.settings?.librariesConfig;
    if (cfg && typeof cfg === "object") {
      const ids = Object.keys(cfg).filter((k) => /^\d+$/.test(k));
      if (ids.length) return ids[0];
    }
    if (this._cachedLibraryId) return this._cachedLibraryId;
    try {
      const folder = this.getLitFolder();
      for (const f of this.app.vault.getMarkdownFiles()) {
        if (folder && !f.path.startsWith(folder)) continue;
        const lid = this.app.metadataCache.getFileCache(f)?.frontmatter?.["library-id"];
        if (lid !== undefined && /^\d+$/.test(String(lid))) {
          this._cachedLibraryId = String(lid);
          return this._cachedLibraryId;
        }
      }
    } catch (_) {}
    return "0";
  }

  getLitFolder() {
    const zf = this.getZotFlow();
    const raw = String(zf?.settings?.sourceNoteFolder || "_Literature_Notes").replace(/^\/+|\/+$/g, "");
    return raw ? `${raw}/` : "";
  }

  isLitNotePath(p) {
    const folder = this.getLitFolder();
    return folder ? String(p || "").startsWith(folder) : true;
  }

  isRootLeaf(leaf) {
    try {
      return leaf?.getRoot?.() === this.app.workspace.rootSplit;
    } catch (_) {
      return false;
    }
  }

  // A fresh tab in the pane next to `sourceLeaf` (prefers a pane already showing a Reader).
  getAdjacentLeaf(sourceLeaf) {
    const ws = this.app.workspace;
    const src = sourceLeaf && this.isRootLeaf(sourceLeaf) ? sourceLeaf : null;
    if (!src) return ws.getLeaf("tab");
    const others = [];
    ws.iterateRootLeaves((l) => {
      if (l.parent && l.parent !== src.parent) others.push(l);
    });
    const withReader = others.find((l) => l.view?.getViewType?.() === ZF_READER_VIEW);
    const target = withReader || others[0];
    if (target) {
      ws.setActiveLeaf(target, { focus: false });
      return ws.getLeaf("tab");
    }
    return ws.getLeaf("split", "vertical");
  }

  findReaderLeaf(libraryID, attKey) {
    return (
      this.app.workspace.getLeavesOfType(ZF_READER_VIEW).find((l) => {
        const st = l.view?.getState?.() || {};
        return String(st.libraryID) === String(libraryID) && String(st.itemKey || "").toUpperCase() === attKey;
      }) || null
    );
  }

  async openZotFlowReader(libraryID, attKey, navigation, sourceLeaf) {
    const key = String(attKey || "").toUpperCase();
    let leaf = this.findReaderLeaf(libraryID, key);
    if (!leaf) {
      leaf = this.settings.openPdfInAdjacentPane ? this.getAdjacentLeaf(sourceLeaf) : this.app.workspace.getLeaf("tab");
      await leaf.setViewState({ type: ZF_READER_VIEW, active: true, state: { libraryID: Number(libraryID), itemKey: key } });
    }
    await this.app.workspace.revealLeaf(leaf);
    this.app.workspace.setActiveLeaf(leaf, { focus: true });
    if (typeof this.attachToZotFlowReaders === "function") {
      this.attachToZotFlowReaders();
    }
    if (navigation && typeof leaf.view?.readerNavigate === "function") {
      try {
        await leaf.view.readerNavigate(navigation);
      } catch (e) {
        console.warn("[AGY] readerNavigate failed", e);
      }
    }
    return leaf;
  }

  findNoteEditorLeaf(libraryID, noteKey) {
    return (
      this.app.workspace.getLeavesOfType(ZF_NOTE_VIEW).find((l) => {
        const st = l.view?.getState?.() || {};
        return String(st.libraryID) === String(libraryID) && String(st.noteKey || "").toUpperCase() === noteKey;
      }) || null
    );
  }

  async openZotFlowNoteEditor(libraryID, noteKey) {
    const key = String(noteKey || "").toUpperCase();
    let leaf = this.findNoteEditorLeaf(libraryID, key);
    if (leaf) {
      this.app.workspace.setActiveLeaf(leaf, { focus: true });
      await this.app.workspace.revealLeaf(leaf);
      return leaf;
    }
    leaf = this.app.workspace.getLeaf("tab");
    await leaf.setViewState({ type: ZF_NOTE_VIEW, active: true, state: { libraryID: Number(libraryID), noteKey: key } });
    await this.app.workspace.revealLeaf(leaf);
    return leaf;
  }

  getNoteEditorApi(leaf) {
    const v = leaf?.view;
    if (!v) return null;
    if (v.getViewType?.() === "markdown") return v.editor || null;
    if (v.getViewType?.() === ZF_NOTE_VIEW) {
      const ed = v.editor?.editor;
      return ed && typeof ed.replaceRange === "function" ? ed : null;
    }
    return null;
  }

  async loadSettings() {
    this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData());
  }

  async saveSettings() {
    await this.saveData(this.settings);
  }


  // =========================================================================
  // v2.9.0 Full-Screen Museum Lightbox (Click Painting/Chart -> Arrow Nav + 100% Zoom)
  // =========================================================================
  setupMuseumLightbox() {
    this._lightboxEl = null;
    this._lightboxKeyHandler = null;

    const LIGHTBOX_SCOPE_SEL = [
      '.callout[data-callout="art-gallery"]',
      '.callout[data-callout="art-masonry"]',
      '.callout[data-callout="art-diptych"]',
      '.callout[data-callout="art-contact-sheet"]',
      '.art-page .markdown-preview-view',
      '.art-page .markdown-source-view',
      '.kr-charts .markdown-preview-view',
      '.kr-charts .markdown-source-view',
      '.kr-scholar .markdown-preview-view',
      '.kr-method .markdown-preview-view',
      '.kr-theory .markdown-preview-view',
      '.kr-guide .markdown-preview-view'
    ].join(", ");

    this.registerDomEvent(document, "click", (evt) => {
      if (evt.button !== 0 || evt.metaKey || evt.ctrlKey || evt.altKey) return;
      const target = evt.target;
      if (!target || target.tagName !== "IMG") return;
      if (target.closest(".agy-lightbox-overlay")) return;
      if (!target.closest(LIGHTBOX_SCOPE_SEL)) return;
      // Ignore tiny icons <= 64px
      const nw = target.naturalWidth || target.clientWidth || 0;
      const nh = target.naturalHeight || target.clientHeight || 0;
      if (Math.max(nw, nh) <= 64) return;
      // Never hijack external links intentionally wrapping an image
      if (target.closest("a.external-link")) return;

      evt.preventDefault();
      evt.stopPropagation();

      const viewRoot = target.closest(".markdown-preview-view, .markdown-source-view") || target.closest(LIGHTBOX_SCOPE_SEL);
      const allImgs = Array.from(viewRoot ? viewRoot.querySelectorAll("img") : [target]).filter((im) => {
        if (im.closest(".agy-lightbox-overlay")) return false;
        const w = im.naturalWidth || im.clientWidth || 0;
        const h = im.naturalHeight || im.clientHeight || 0;
        return Math.max(w, h) > 64 && Boolean(im.src);
      });
      const idx = Math.max(0, allImgs.indexOf(target));
      this.openMuseumLightbox(allImgs.length ? allImgs : [target], idx);
    });
  }

  openMuseumLightbox(imgEls, startIndex = 0) {
    this.closeMuseumLightbox();
    const items = imgEls.map((im) => {
      const p = im.closest("p");
      const em = p ? p.querySelector("em") : null;
      const embed = im.closest(".image-embed");
      const rawAlt = (em && em.textContent) || im.alt || (embed && embed.getAttribute("src")) || "";
      const caption = String(rawAlt).replace(/^.*\//, "").replace(/\.(png|jpe?g|webp|gif|bmp)$/i, "").trim();
      return { src: im.currentSrc || im.src, caption: caption || "Artwork / Plate" };
    });
    if (!items.length) return;

    let cur = Math.min(Math.max(0, startIndex), items.length - 1);
    const overlay = document.createElement("div");
    overlay.className = "agy-lightbox-overlay";

    const stage = document.createElement("div");
    stage.className = "agy-lightbox-stage";
    const bigImg = document.createElement("img");
    bigImg.className = "agy-lightbox-img";
    stage.appendChild(bigImg);
    overlay.appendChild(stage);

    const prevBtn = document.createElement("button");
    prevBtn.className = "agy-lightbox-nav is-prev";
    prevBtn.textContent = "‹";
    prevBtn.title = "Previous (←)";

    const nextBtn = document.createElement("button");
    nextBtn.className = "agy-lightbox-nav is-next";
    nextBtn.textContent = "›";
    nextBtn.title = "Next (→)";

    if (items.length > 1) {
      overlay.appendChild(prevBtn);
      overlay.appendChild(nextBtn);
    }

    const hud = document.createElement("div");
    hud.className = "agy-lightbox-hud";
    const capEl = document.createElement("span");
    capEl.className = "agy-lightbox-caption";
    const cntEl = document.createElement("span");
    cntEl.className = "agy-lightbox-counter";
    const zoomBtn = document.createElement("button");
    zoomBtn.className = "agy-lightbox-btn";
    zoomBtn.textContent = "🔍 100% (Z)";
    const closeBtn = document.createElement("button");
    closeBtn.className = "agy-lightbox-btn";
    closeBtn.textContent = "✕ Esc";
    hud.append(capEl, cntEl, zoomBtn, closeBtn);
    overlay.appendChild(hud);

    const render = () => {
      stage.classList.remove("is-zoomed");
      zoomBtn.textContent = "🔍 100% (Z)";
      bigImg.src = items[cur].src;
      capEl.textContent = items[cur].caption;
      cntEl.textContent = `${cur + 1} / ${items.length}`;
    };
    const step = (delta) => {
      if (items.length <= 1) return;
      cur = (cur + delta + items.length) % items.length;
      render();
    };
    const toggleZoom = () => {
      const z = stage.classList.toggle("is-zoomed");
      zoomBtn.textContent = z ? "🖼️ Fit (Z)" : "🔍 100% (Z)";
    };

    prevBtn.addEventListener("click", (e) => { e.stopPropagation(); step(-1); });
    nextBtn.addEventListener("click", (e) => { e.stopPropagation(); step(1); });
    zoomBtn.addEventListener("click", (e) => { e.stopPropagation(); toggleZoom(); });
    bigImg.addEventListener("click", (e) => { e.stopPropagation(); toggleZoom(); });
    closeBtn.addEventListener("click", (e) => { e.stopPropagation(); this.closeMuseumLightbox(); });
    overlay.addEventListener("click", (e) => {
      if (e.target === overlay || e.target === stage) this.closeMuseumLightbox();
    });

    const onKey = (e) => {
      if (e.key === "Escape") { e.preventDefault(); this.closeMuseumLightbox(); }
      else if (e.key === "ArrowLeft") { e.preventDefault(); step(-1); }
      else if (e.key === "ArrowRight") { e.preventDefault(); step(1); }
      else if (e.key === "z" || e.key === "Z") { e.preventDefault(); toggleZoom(); }
    };
    window.addEventListener("keydown", onKey, true);
    this._lightboxKeyHandler = onKey;
    this._lightboxEl = overlay;
    document.body.appendChild(overlay);
    render();
  }

  closeMuseumLightbox() {
    if (this._lightboxKeyHandler) {
      window.removeEventListener("keydown", this._lightboxKeyHandler, true);
      this._lightboxKeyHandler = null;
    }
    if (this._lightboxEl && this._lightboxEl.parentNode) {
      this._lightboxEl.parentNode.removeChild(this._lightboxEl);
    }
    this._lightboxEl = null;
  }

  onunload() {
    if (typeof this.hideSwatchBar === "function") this.hideSwatchBar();
    if (this._activePronAudio) {
      try {
        this._activePronAudio.pause();
      } catch (_) {}
      this._activePronAudio = null;
    }
    if (this._pronAudioCache) {
      for (const u of this._pronAudioCache.values()) {
        try {
          URL.revokeObjectURL(u);
        } catch (_) {}
      }
      this._pronAudioCache.clear();
    }
    if (typeof this._closeCitePopover === "function") this._closeCitePopover();
    if (typeof this.closeMuseumLightbox === "function") this.closeMuseumLightbox();
    if (this._readerHookTimers) {
      for (const tid of this._readerHookTimers) window.clearTimeout(tid);
      this._readerHookTimers.clear();
    }
    if (Array.isArray(this._readerCleanups)) {
      for (const fn of this._readerCleanups) {
        try {
          fn();
        } catch (_) {}
      }
      this._readerCleanups = [];
    }
  }
};
