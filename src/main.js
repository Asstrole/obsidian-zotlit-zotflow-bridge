const { Plugin, Modal, Notice, PluginSettingTab, Setting, requestUrl } = require("obsidian");
const { spawn } = require("child_process");
const fs = require("fs");
const path = require("path");
const os = require("os");

const IS_FLATPAK = Boolean(process.env.FLATPAK_ID || fs.existsSync("/.flatpak-info"));

function getBridgeUiTheme() {
  return typeof document !== "undefined" && document.body && document.body.classList.contains("theme-light")
    ? "light"
    : "dark";
}

function appendSafeBridgeLogoSvg(host, svgMarkup) {
  if (!host || !svgMarkup || typeof DOMParser !== "function") return;
  try {
    const parsed = new DOMParser().parseFromString(svgMarkup, "image/svg+xml");
    const svgRoot = parsed && parsed.documentElement;
    if (svgRoot && svgRoot.nodeName.toLowerCase() === "svg") {
      host.appendChild(host.ownerDocument.importNode(svgRoot, true));
    }
  } catch {
    // Graceful fallback if SVG parsing fails.
  }
}

/**
 * Pure-vector 76x46 "logo" bento for ZotLit + ZotFlow Bridge: a rose bridge-arch
 * hub linking a Zotero citation tile to an Obsidian note tile.
 */
function renderBridgeLogoBentoSVG(theme = "dark") {
  const isLight = theme === "light";
  const bg = isLight ? "#f8fafc" : "#0b101b";
  const cell = isLight ? "#ffffff" : "#111827";
  const stroke = isLight ? "#cbd5e1" : "#24324a";
  const muted = isLight ? "#64748b" : "#94a3b8";
  const acc = isLight ? "#e11d48" : "#fb7185";
  const violet = isLight ? "#7c3aed" : "#a78bfa";
  const ok = isLight ? "#059669" : "#34d399";
  const gradId = `zzb-logo-hub-${theme}`;
  const hubTop = isLight ? "#f43f5e" : "#fb7185";
  const hubBottom = isLight ? "#9f1239" : "#be123c";

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 76 46" width="76" height="46" role="img" aria-label="ZotLit + ZotFlow Bridge logo">`,
    `<defs><linearGradient id="${gradId}" x1="0" y1="0" x2="1" y2="1">`,
    `<stop offset="0" stop-color="${hubTop}"/><stop offset="1" stop-color="${hubBottom}"/>`,
    `</linearGradient></defs>`,
    `<rect x="0.5" y="0.5" width="75" height="45" rx="10" fill="${bg}" stroke="${stroke}" stroke-width="1"/>`,
    `<rect x="5" y="5" width="28" height="36" rx="7" fill="url(#${gradId})"/>`,
    `<path d="M10.5 27.5 Q19 14 27.5 27.5" fill="none" stroke="#ffffff" stroke-width="2" stroke-linecap="round"/>`,
    `<line x1="10.5" y1="27.5" x2="27.5" y2="27.5" stroke="#ffffff" stroke-width="1.35" stroke-opacity="0.65"/>`,
    `<line x1="15" y1="27.5" x2="15" y2="23" stroke="#ffffff" stroke-width="1.15" stroke-opacity="0.72"/>`,
    `<line x1="19" y1="27.5" x2="19" y2="21" stroke="#ffffff" stroke-width="1.15" stroke-opacity="0.82"/>`,
    `<line x1="23" y1="27.5" x2="23" y2="23" stroke="#ffffff" stroke-width="1.15" stroke-opacity="0.72"/>`,
    `<circle cx="10.5" cy="27.5" r="2.2" fill="#ffffff"/>`,
    `<circle cx="27.5" cy="27.5" r="2.2" fill="#ffffff"/>`,
    `<path d="M33 17 C36.5 17 36.5 14 40 14 M33 29 C36.5 29 36.5 32 40 32" fill="none" stroke="${acc}" stroke-width="1.25" stroke-linecap="round" opacity="0.85"/>`,
    `<circle cx="36.2" cy="23" r="1.4" fill="${acc}"/>`,
    `<rect x="40" y="5" width="31" height="15.5" rx="4.5" fill="${cell}" stroke="${acc}" stroke-opacity="0.58"/>`,
    `<rect x="44" y="9.2" width="14" height="2.8" rx="1.4" fill="${acc}"/>`,
    `<rect x="44" y="14" width="19" height="2.2" rx="1.1" fill="${muted}" opacity="0.65"/>`,
    `<circle cx="65.2" cy="10.6" r="2" fill="${acc}"/>`,
    `<path d="M55.5 20.5 V25.5" stroke="${muted}" stroke-width="1.2" stroke-dasharray="1.8 1.5" stroke-opacity="0.8"/>`,
    `<rect x="40" y="25.5" width="31" height="15.5" rx="4.5" fill="${cell}" stroke="${violet}" stroke-opacity="0.58"/>`,
    `<rect x="44" y="29.7" width="14" height="2.8" rx="1.4" fill="${violet}"/>`,
    `<rect x="44" y="34.5" width="17" height="2.2" rx="1.1" fill="${muted}" opacity="0.65"/>`,
    `<circle cx="65.2" cy="33.25" r="2.3" fill="${ok}"/>`,
    `</svg>`,
  ].join("");
}

const DEFAULT_SETTINGS = {
  bridgeZotLitNotesToZotFlow: true,
  zoteroNativeDragDrop: true,
  readerInsertPill: true,
  openPdfInAdjacentPane: true,
  autoSyncZotFlowOnMiss: true,
  zoteroLibraryIdOverride: "",
  enableReaderDragDrop: true,
  enableProtocolSyncGuard: true,
  enableAutoSyncHeartbeat: false,
  autoSyncIntervalMinutes: 0,
  autoSyncPauseWhileTyping: true,
  enableReaderContextDrawer: true,
  readerContextDrawerOpen: false,
  enableTaxonomyReaderSwatches: true,
  enableZotLitActionBar: true,
  enableAnnotationSearch: true,
  enableMediaRescuer: true,
  enableUnderlineGuard: true,
  zoteroLocalApiBase: "http://localhost:23119/api",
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

function decodeBase64DataUrlToBytes(dataUrl) {
  const s = String(dataUrl || "").trim();
  const m = s.match(/^data:image\/(png|jpeg|jpg|webp);base64,([A-Za-z0-9+/=\s]+)$/i);
  if (!m) return null;
  const ext = m[1].toLowerCase() === "jpeg" ? "jpg" : m[1].toLowerCase();
  const b64 = m[2].replace(/\s+/g, "");
  try {
    if (typeof Buffer !== "undefined") {
      return { ext, bytes: new Uint8Array(Buffer.from(b64, "base64")) };
    }
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return { ext, bytes: out };
  } catch (_) {
    return null;
  }
}

function isSupportedBridgeAnnotation(ann) {
  if (!ann) return false;
  if (ann.type === "image") return true;
  if (ann.type === "ink") return Boolean(ann.image || ann.resolvedImagePath);
  return true;
}

// Zotero-native note HTML (what Zotero 7's "Add to Note"/drag inserts:
// template "<p>{{highlight}} {{citation}} {{comment}}</p>" + image area crops).
function buildZoteroNoteHTML(annotations, ctx) {
  const out = [];
  for (const ann of annotations || []) {
    if (!isSupportedBridgeAnnotation(ann)) continue;
    const parts = [];
    if (ann.type === "image" || (ann.type === "ink" && (ann.image || ann.resolvedImagePath))) {
      const stored = buildStoredAnnotation(ann, ctx);
      const src = ann.resolvedImagePath || ann.image || "";
      const alt = `PDF figure (${citationLabelFor(ann, ctx)})`;
      parts.push(
        `<img data-annotation="${encodeURIComponent(JSON.stringify(stored))}"${
          src ? ` src="${zoteroEscapeHtmlText(src)}"` : ""
        } alt="${zoteroEscapeHtmlText(alt)}">`
      );
    } else if (ann.text && String(ann.text).trim()) {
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
// Zotero HTML above, with zotflow-span-link anchors that md2html strips again,
// plus v3.0.0 PDF area/image annotation embeds with round-trip data-annotation JSON).
function buildZotFlowMarkdown(annotations, ctx) {
  const lib = encodeURIComponent(String(ctx.libraryID ?? "0"));
  const blocks = [];
  for (const ann of annotations || []) {
    if (!isSupportedBridgeAnnotation(ann)) continue;
    const parts = [];
    const isImage = ann.type === "image" || (ann.type === "ink" && (ann.image || ann.resolvedImagePath));
    if (isImage) {
      const stored = buildStoredAnnotation(ann, ctx);
      const imgPath =
        ann.resolvedImagePath ||
        (ctx.imageFolder && isZoteroKey(ann.id) ? `${String(ctx.imageFolder).replace(/\/+$/, "")}/${ann.id}.png` : "");
      const nav = annotationNavigation(ann);
      const figLabel = ann.pageLabel ? `Figure (p. ${escapeZfQuoteMarkdown(String(ann.pageLabel))})` : "Figure";
      const backLinkInner = nav
        ? `<a class="zotflow-span-link" href="obsidian://zotflow?type=open-attachment&#x26;libraryID=${lib}&#x26;key=${
            ctx.attachmentKey
          }&#x26;navigation=${encodeURIComponent(JSON.stringify(nav))}">[${figLabel}]</a>`
        : `[${figLabel}]`;
      const metaSpan = `<span class="highlight" data-annotation="${encodeURIComponent(
        JSON.stringify(stored)
      )}">${backLinkInner}</span>`;
      if (imgPath) {
        parts.push(`![[${imgPath}]]\n${metaSpan}`);
      } else {
        parts.push(metaSpan);
      }
    } else if (ann.text && String(ann.text).trim()) {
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

// =============================================================================
// v3.0.0 Pure Helpers: Group-Library URIs, Local API URL Safety & Taxonomy Colors
// =============================================================================
const ZOTERO_LOCAL_API_DEFAULT = "http://localhost:23119/api";
const ZOTERO_LOCAL_API_HEADERS = {
  "Zotero-Allowed-Request": "1",
  "Zotero-API-Version": "3",
};

function sanitizeLocalApiBase(rawBase) {
  const base = String(rawBase || ZOTERO_LOCAL_API_DEFAULT).trim().replace(/\/+$/, "");
  if (/^http:\/\/localhost:\d+(?:\/api)?$/i.test(base)) {
    return base.endsWith("/api") ? base : `${base}/api`;
  }
  return ZOTERO_LOCAL_API_DEFAULT;
}

function zoteroApiPrefix(libPath, libraryID) {
  if (libPath === "groups" && /^\d+$/.test(String(libraryID || ""))) {
    return `groups/${String(libraryID)}`;
  }
  return "users/0";
}

function buildZoteroOpenPdfURI(libPath, libraryID, attKey, opts = {}) {
  const key = String(attKey || "").toUpperCase();
  if (!key) return "";
  const isGroup = libPath === "groups" && /^\d+$/.test(String(libraryID || ""));
  const scope = isGroup ? `groups/${String(libraryID)}` : "library";
  const params = [];
  if (opts.page !== undefined && opts.page !== null && Number(opts.page) >= 1) {
    params.push(`page=${Math.floor(Number(opts.page))}`);
  }
  if (opts.annotation && isZoteroKey(String(opts.annotation).toUpperCase())) {
    params.push(`annotation=${String(opts.annotation).toUpperCase()}`);
  }
  return `zotero://open-pdf/${scope}/items/${key}${params.length ? `?${params.join("&")}` : ""}`;
}

function buildZoteroSelectURI(libPath, libraryID, itemKey) {
  const key = String(itemKey || "").toUpperCase();
  if (!key) return "";
  const isGroup = libPath === "groups" && /^\d+$/.test(String(libraryID || ""));
  const scope = isGroup ? `groups/${String(libraryID)}` : "library";
  return `zotero://select/${scope}/items/${key}`;
}

function buildZoteroNoteURI(libPath, libraryID, noteKey) {
  const key = String(noteKey || "").toUpperCase();
  if (!key) return "";
  const isGroup = libPath === "groups" && /^\d+$/.test(String(libraryID || ""));
  return isGroup ? `zotero://note/g/${String(libraryID)}/${key}/` : `zotero://note/u/${key}/`;
}

function parseZoteroUriLibrary(uri) {
  const s = String(uri || "");
  const grpHttp = s.match(/zotero\.org\/groups\/(\d+)\//i);
  if (grpHttp) return { libPath: "groups", libraryID: grpHttp[1] };
  const grpApp = s.match(/zotero:\/\/(?:open-pdf|select|open)\/groups\/(\d+)\//i);
  if (grpApp) return { libPath: "groups", libraryID: grpApp[1] };
  const grpNote = s.match(/zotero:\/\/note\/g\/(\d+)\//i);
  if (grpNote) return { libPath: "groups", libraryID: grpNote[1] };
  const usrHttp = s.match(/zotero\.org\/users\/(\d+)\//i);
  if (usrHttp) return { libPath: "users", libraryID: usrHttp[1] };
  return { libPath: "users", libraryID: "" };
}

function normalizeHexColor(raw) {
  const s = String(raw || "").trim();
  if (!s) return "";
  const m6 = s.match(/^#?([0-9a-f]{6})(?:[0-9a-f]{2})?$/i);
  if (m6) return `#${m6[1].toUpperCase()}`;
  const m3 = s.match(/^#?([0-9a-f])([0-9a-f])([0-9a-f])$/i);
  if (m3) return `#${m3[1]}${m3[1]}${m3[2]}${m3[2]}${m3[3]}${m3[3]}`.toUpperCase();
  const rgb = s.match(/^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i);
  if (rgb) {
    const h = [rgb[1], rgb[2], rgb[3]]
      .map((n) => Math.max(0, Math.min(255, parseInt(n, 10))).toString(16).padStart(2, "0"))
      .join("");
    return `#${h.toUpperCase()}`;
  }
  return "";
}

function hexColorDistance(hexA, hexB) {
  const a = normalizeHexColor(hexA);
  const b = normalizeHexColor(hexB);
  if (!a || !b) return 999;
  const dr = parseInt(a.slice(1, 3), 16) - parseInt(b.slice(1, 3), 16);
  const dg = parseInt(a.slice(3, 5), 16) - parseInt(b.slice(3, 5), 16);
  const db = parseInt(a.slice(5, 7), 16) - parseInt(b.slice(5, 7), 16);
  return Math.sqrt(dr * dr + dg * dg + db * db);
}

function formatRelativeSyncAge(syncedAt, nowMs = Date.now()) {
  if (!syncedAt) return "";
  const ts = typeof syncedAt === "number" ? syncedAt : Date.parse(String(syncedAt));
  if (!Number.isFinite(ts) || ts <= 0) return "";
  const diffSec = Math.max(0, Math.floor((nowMs - ts) / 1000));
  if (diffSec < 60) return "just now";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h`;
  return `${Math.floor(diffHr / 24)}d`;
}

// Passively inspect standalone taxonomy-notetaker slots (zero hard dependency!)
function getPassiveTaxonomySlots(app) {
  try {
    const nt = app?.plugins?.plugins?.["taxonomy-notetaker"];
    const raw = nt?.settings?.slots;
    if (!Array.isArray(raw)) return [];
    return raw
      .filter((s) => s && s.enabled !== false && s.hex)
      .map((s) => ({
        num: String(s.num || ""),
        id: String(s.id || s.name || "").toLowerCase(),
        hex: normalizeHexColor(s.hex),
        name: String(s.name || "Color"),
        label: String(s.label || s.name || ""),
        shortLabel: String(s.label || s.name || "").split(",")[0].trim() || String(s.name || "Slot"),
      }))
      .filter((s) => Boolean(s.hex));
  } catch (_) {
    return [];
  }
}

function matchHexToTaxonomySlot(rawHex, slots) {
  const hex = normalizeHexColor(rawHex);
  if (!hex || !Array.isArray(slots) || !slots.length) return null;
  let best = null;
  let bestDist = 62;
  for (const s of slots) {
    const d = hexColorDistance(hex, s.hex);
    if (d < bestDist) {
      bestDist = d;
      best = s;
    }
  }
  return best;
}

function formatTrueColorDotHtml(hex) {
  const h = normalizeHexColor(hex) || "#94A3B8";
  return `<span style="color: ${h};">●</span>`;
}

// =============================================================================
// v3.0.0 M6 Pure Helpers: Colored-Underline Reconciliation & <50ms Search Filter
// =============================================================================
function setObsTip(el, text, pos = "top") {
  if (!el || typeof el.setAttribute !== "function") return;
  try {
    el.removeAttribute("title");
  } catch (_) {}
  const clean = String(text || "").trim();
  if (clean) {
    el.setAttribute("aria-label", clean);
    el.setAttribute("data-tooltip-position", pos);
  }
}

function findBalancedAnnotationSpans(src) {
  const s = String(src || "");
  const out = [];
  const openRe = /<span\b([^>]*data-annotation="([^"]+)"[^>]*)>/gi;
  const tokRe = /<span\b[^>]*>|<\/span>/gi;
  let om;
  while ((om = openRe.exec(s))) {
    const attrs = om[1] || "";
    const clsM = attrs.match(/class="[^"]*\b(highlight|underline)\b[^"]*"/i);
    if (!clsM) continue;
    const innerStart = om.index + om[0].length;
    const scanLimit = Math.min(s.length, innerStart + 24000);
    tokRe.lastIndex = innerStart;
    let depth = 1;
    let closeStart = -1;
    let closeEnd = -1;
    let tm;
    while ((tm = tokRe.exec(s))) {
      if (tm.index >= scanLimit) break;
      if (tm[0].startsWith("</")) {
        depth--;
        if (depth === 0) {
          closeStart = tm.index;
          closeEnd = tm.index + tm[0].length;
          break;
        }
      } else {
        depth++;
      }
    }
    if (closeStart < 0) continue;
    out.push({
      kind: clsM[1].toLowerCase(),
      encodedMeta: om[2],
      innerHtml: s.slice(innerStart, closeStart),
    });
    openRe.lastIndex = closeEnd;
  }
  return out;
}

function extractColoredUnderlinesFromHtml(html) {
  const src = String(html || "");
  const out = [];
  const re = /<u\b([^>]*style=["'][^"']*text-decoration-color\s*:\s*([^;"']+)[^"']*["'][^>]*)>([\s\S]*?)<\/u>/gi;
  let m;
  while ((m = re.exec(src))) {
    const color = normalizeHexColor(String(m[2] || "").trim());
    const text = plainMarkdownLine(m[3]);
    if (color && text) {
      out.push({ text, normalized: normalizeForMatch(text), color });
    }
  }
  return out;
}

function reconcileColoredUnderlinesInMarkdown(md, colorSpans) {
  const src = String(md || "");
  if (!src || !Array.isArray(colorSpans) || !colorSpans.length) {
    return { markdown: src, restoredCount: 0 };
  }
  const used = new Array(colorSpans.length).fill(false);
  let restoredCount = 0;

  const updated = src.replace(/<u(\b[^>]*)?>([\s\S]*?)<\/u>/gi, (full, attrs = "", inner = "") => {
    if (/text-decoration-color/i.test(attrs)) return full;
    const innerPlain = plainMarkdownLine(inner);
    const innerNorm = normalizeForMatch(innerPlain);
    if (!innerNorm) return full;

    let hitIdx = -1;
    for (let i = 0; i < colorSpans.length; i++) {
      if (used[i]) continue;
      if (colorSpans[i].text === innerPlain || colorSpans[i].normalized === innerNorm) {
        hitIdx = i;
        break;
      }
    }
    if (hitIdx === -1) {
      for (let i = 0; i < colorSpans.length; i++) {
        if (colorSpans[i].text === innerPlain || colorSpans[i].normalized === innerNorm) {
          hitIdx = i;
          break;
        }
      }
    }
    if (hitIdx === -1) return full;
    used[hitIdx] = true;
    restoredCount++;
    const color = colorSpans[hitIdx].color;
    const cleanAttrs = String(attrs || "").trim();
    if (cleanAttrs && /style=["']([^"']*)["']/i.test(cleanAttrs)) {
      const merged = cleanAttrs.replace(
        /style=(["'])([^"']*)\1/i,
        (_, q, st) => `style=${q}${st.replace(/;?\s*$/, "; ")}text-decoration-color: ${color}${q}`
      );
      return `<u ${merged}>${inner}</u>`;
    }
    return `<u${cleanAttrs ? ` ${cleanAttrs}` : ""} style="text-decoration-color: ${color}">${inner}</u>`;
  });

  return { markdown: updated, restoredCount };
}

function filterAnnotationSearchEntries(entries, rawQuery, opts = {}) {
  const list = Array.isArray(entries) ? entries : [];
  const q = String(rawQuery || "").trim().toLowerCase();
  const tokens = q ? q.split(/\s+/).filter(Boolean) : [];
  const kind = String(opts.kind || "all").toLowerCase();
  const colorHex = normalizeHexColor(opts.colorHex || "");
  const limit = opts.limit || 80;

  const scored = [];
  for (let i = 0; i < list.length; i++) {
    const e = list[i];
    if (!e) continue;
    if (kind !== "all") {
      if (kind === "comment") {
        if (!e.comment) continue;
      } else if (kind === "highlight") {
        if (e.kind !== "highlight") continue;
      } else if (e.kind !== kind) {
        continue;
      }
    }
    if (colorHex) {
      if (!e.color || hexColorDistance(e.color, colorHex) > 54) continue;
    }
    if (tokens.length) {
      const blob = e.searchBlob || `${e.text || ""} ${e.comment || ""} ${e.authorYear || ""} ${e.title || ""}`.toLowerCase();
      let allMatch = true;
      for (let t = 0; t < tokens.length; t++) {
        if (!blob.includes(tokens[t])) {
          allMatch = false;
          break;
        }
      }
      if (!allMatch) continue;
    }
    let score = 1;
    if (q) {
      if ((e.text || "").toLowerCase().includes(q)) score += 3;
      if ((e.comment || "").toLowerCase().includes(q)) score += 2;
      if ((e.authorYear || "").toLowerCase().includes(q)) score += 1;
    }
    scored.push({ entry: e, score });
  }
  if (q) {
    scored.sort((a, b) => b.score - a.score);
  }
  return scored.slice(0, limit).map((s) => s.entry);
}

// =============================================================================
// v3.0.0 Layer 1 & 2: Strict Upstream Adapters (ZotFlowAdapter & ZotLitAdapter)
// Consolidates ALL upstream plugin internals behind multi-strategy capability probes.
// =============================================================================
class ZotFlowAdapter {
  constructor(app, plugin) {
    this.app = app;
    this.plugin = plugin;
    this._resolvedDbName = null;
    this._readerHookMode = "uninitialized";
  }

  getPlugin() {
    return this.app?.plugins?.plugins?.["zotflow"] || null;
  }

  getVersion() {
    return this.getPlugin()?.manifest?.version || null;
  }

  getSettings() {
    return this.getPlugin()?.settings || {};
  }

  getSourceNoteFolder() {
    const raw = String(this.getSettings()?.sourceNoteFolder || "_Literature_Notes").replace(/^\/+|\/+$/g, "");
    return raw ? `${raw}/` : "";
  }

  getAnnotationImageFolder() {
    const raw = String(this.getSettings()?.annotationImageFolder || "").replace(/^\/+|\/+$/g, "");
    if (raw) return raw;
    try {
      const obsAttach = String(this.app?.vault?.getConfig?.("attachmentFolderPath") || "").replace(/^\/+|\/+$/g, "");
      if (obsAttach && obsAttach !== "." && !obsAttach.startsWith("./")) return obsAttach;
    } catch (_) {}
    return "_Attachments";
  }

  getStoragePaths() {
    const st = this.getSettings();
    const candidates = [];
    const storagePath = String(st?.zoteroStoragePath || "").trim();
    const linkedBase = String(st?.linkedAttachmentBaseDir || "").trim();
    if (storagePath) candidates.push(storagePath);
    if (linkedBase) candidates.push(linkedBase);
    const defaultStorage = path.join(os.homedir(), "Zotero", "storage");
    if (!candidates.includes(defaultStorage)) candidates.push(defaultStorage);
    return {
      primaryStorage: storagePath || defaultStorage,
      linkedBase,
      candidates,
      annotationImageFolder: this.getAnnotationImageFolder(),
    };
  }

  getSyncConfig() {
    const st = this.getSettings();
    return {
      autoSync: Boolean(st?.autoSync),
      syncInterval: Number(st?.syncInterval) || 0,
      librariesConfig: st?.librariesConfig && typeof st.librariesConfig === "object" ? st.librariesConfig : {},
    };
  }

  resolveCommandId(preferredId, fallbackRe) {
    const cmds = this.app?.commands?.commands;
    if (!cmds || typeof cmds !== "object") return null;
    if (preferredId && cmds[preferredId]) return preferredId;
    if (fallbackRe instanceof RegExp) {
      const hit = Object.keys(cmds).find((id) => fallbackRe.test(id));
      if (hit) return hit;
    }
    return null;
  }

  async executeCommand(preferredId, fallbackRe) {
    const id = this.resolveCommandId(preferredId, fallbackRe);
    if (!id) return { ok: false, commandId: null };
    try {
      await this.app.commands.executeCommandById(id);
      return { ok: true, commandId: id };
    } catch (err) {
      return { ok: false, commandId: id, error: err };
    }
  }

  getLibraryType(libraryID, litFile) {
    try {
      const zf = this.getPlugin();
      const idStr = String(libraryID || "");
      const cfg = zf?.settings?.librariesConfig?.[idStr];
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
        const fm = this.app?.metadataCache?.getFileCache?.(litFile)?.frontmatter || {};
        if (String(fm["library-type"] || fm.libraryType || "").toLowerCase() === "group") return "groups";
        if (/zotero\.org\/groups\//i.test(String(fm["zotero-uri"] || fm.zoteroUri || ""))) return "groups";
      }
    } catch (_) {}
    return "users";
  }

  getDefaultLibraryId(fallbackResolver) {
    const ov = String(this.plugin?.settings?.zoteroLibraryIdOverride || "").trim();
    if (/^\d+$/.test(ov)) return ov;
    const cfg = this.getSyncConfig().librariesConfig;
    const ids = Object.keys(cfg).filter((k) => /^\d+$/.test(k));
    if (ids.length) return ids[0];
    return typeof fallbackResolver === "function" ? fallbackResolver() : "0";
  }

  // Multi-strategy IndexedDB probe: "zotflow-dev" -> "zotflow" -> /^zotflow/i with "items" store.
  // Aborts cleanly on onupgradeneeded so we NEVER create a ghost database.
  async _tryOpenExistingDb(dbName) {
    if (!dbName || typeof indexedDB === "undefined") return null;
    return await new Promise((resolve) => {
      let req;
      try {
        req = indexedDB.open(dbName);
      } catch (_) {
        resolve(null);
        return;
      }
      let aborted = false;
      req.onupgradeneeded = (ev) => {
        aborted = true;
        try {
          ev.target.transaction.abort();
        } catch (_) {}
      };
      req.onerror = () => resolve(null);
      req.onsuccess = () => {
        const db = req.result;
        if (aborted || !db || !db.objectStoreNames?.contains?.("items")) {
          try {
            db?.close?.();
          } catch (_) {}
          resolve(null);
          return;
        }
        resolve(db);
      };
    });
  }

  async discoverDatabaseName(forceRefresh = false) {
    if (!forceRefresh && this._resolvedDbName) return this._resolvedDbName;
    if (typeof indexedDB === "undefined") return null;

    const candidates = [];
    try {
      if (typeof indexedDB.databases === "function") {
        const dbs = await indexedDB.databases();
        if (Array.isArray(dbs)) {
          const names = dbs.map((d) => d?.name).filter(Boolean);
          if (names.includes("zotflow-dev")) candidates.push("zotflow-dev");
          if (names.includes("zotflow")) candidates.push("zotflow");
          for (const n of names) {
            if (/^zotflow/i.test(n) && !candidates.includes(n)) candidates.push(n);
          }
        }
      }
    } catch (_) {}

    if (!candidates.length) {
      candidates.push("zotflow-dev", "zotflow");
    }

    for (const name of candidates) {
      const db = await this._tryOpenExistingDb(name);
      if (db) {
        try {
          db.close();
        } catch (_) {}
        this._resolvedDbName = name;
        return name;
      }
    }
    return null;
  }

  async openDbReadonly() {
    const dbName = await this.discoverDatabaseName();
    if (!dbName) return null;
    const db = await this._tryOpenExistingDb(dbName);
    if (!db) {
      this._resolvedDbName = null;
      return null;
    }
    return { db, dbName, stores: Array.from(db.objectStoreNames || []) };
  }

  async getItemAndLib(libraryID, itemKey) {
    const libNum = Number(libraryID);
    const keyStr = String(itemKey || "").trim();
    if (!Number.isFinite(libNum) || !keyStr) return { available: false, item: null, lib: null, dbName: null };
    const opened = await this.openDbReadonly();
    if (!opened) return { available: false, item: null, lib: null, dbName: null };
    const { db, dbName } = opened;
    const hasLibs = db.objectStoreNames.contains("libraries");
    const storeList = hasLibs ? ["items", "libraries"] : ["items"];
    return await new Promise((resolve) => {
      try {
        const tx = db.transaction(storeList, "readonly");
        const itemReq = tx.objectStore("items").get([libNum, keyStr]);
        const libReq = hasLibs ? tx.objectStore("libraries").get(libNum) : null;
        let itemVal = null;
        let libVal = null;
        itemReq.onsuccess = () => {
          itemVal = itemReq.result || null;
        };
        if (libReq) {
          libReq.onsuccess = () => {
            libVal = libReq.result || null;
          };
        }
        tx.oncomplete = () => {
          try { db.close(); } catch (_) {}
          resolve({ available: true, item: itemVal, lib: libVal, dbName });
        };
        tx.onerror = tx.onabort = () => {
          try { db.close(); } catch (_) {}
          resolve({ available: false, item: null, lib: null, dbName });
        };
      } catch (_) {
        try { db.close(); } catch (__) {}
        resolve({ available: false, item: null, lib: null, dbName });
      }
    });
  }

  async getLibraryMeta(libraryID) {
    const libNum = Number(libraryID);
    if (!Number.isFinite(libNum)) return null;
    const opened = await this.openDbReadonly();
    if (!opened) return null;
    const { db } = opened;
    if (!db.objectStoreNames.contains("libraries")) {
      try { db.close(); } catch (_) {}
      return null;
    }
    return await new Promise((resolve) => {
      try {
        const tx = db.transaction(["libraries"], "readonly");
        const req = tx.objectStore("libraries").get(libNum);
        let val = null;
        req.onsuccess = () => { val = req.result || null; };
        tx.oncomplete = () => {
          try { db.close(); } catch (_) {}
          resolve(val);
        };
        tx.onerror = tx.onabort = () => {
          try { db.close(); } catch (_) {}
          resolve(null);
        };
      } catch (_) {
        try { db.close(); } catch (__) {}
        resolve(null);
      }
    });
  }

  // ALWAYS streams via openCursor() (optionally using a narrow compound index) — never unindexed bulk loads.
  async streamItemsByCursor(opts = {}) {
    const {
      indexName = null,
      keyRange = null,
      predicate = null,
      limit = 5000,
      maxScanned = 25000,
    } = opts;
    const opened = await this.openDbReadonly();
    if (!opened) return { available: false, items: [], scanned: 0, dbName: null };
    const { db, dbName } = opened;
    return await new Promise((resolve) => {
      const results = [];
      let scanned = 0;
      try {
        const tx = db.transaction(["items"], "readonly");
        const store = tx.objectStore("items");
        let source = store;
        let usedIndex = false;
        if (indexName && store.indexNames && store.indexNames.contains(indexName)) {
          source = store.index(indexName);
          usedIndex = true;
        }
        const cursorReq = usedIndex && keyRange ? source.openCursor(keyRange) : source.openCursor();
        cursorReq.onsuccess = (ev) => {
          const cursor = ev.target.result;
          if (!cursor || results.length >= limit || scanned >= maxScanned) {
            return;
          }
          scanned++;
          const val = cursor.value;
          try {
            if (!predicate || predicate(val)) results.push(val);
          } catch (_) {}
          if (results.length < limit && scanned < maxScanned) {
            cursor.continue();
          }
        };
        tx.oncomplete = () => {
          try { db.close(); } catch (_) {}
          resolve({ available: true, items: results, scanned, dbName, usedIndex });
        };
        tx.onerror = tx.onabort = () => {
          try { db.close(); } catch (_) {}
          resolve({ available: false, items: results, scanned, dbName, usedIndex });
        };
      } catch (_) {
        try { db.close(); } catch (__) {}
        resolve({ available: false, items: [], scanned: 0, dbName });
      }
    });
  }

  async getChildItems(libraryID, parentKey, itemType = null) {
    const libNum = Number(libraryID);
    const parentUp = String(parentKey || "").toUpperCase();
    if (!Number.isFinite(libNum) || !parentUp) return { available: false, items: [] };

    const isMatch = (rec) => {
      if (!rec) return false;
      if (Number(rec.libraryID) !== libNum) return false;
      if (rec.trashed === true || rec.trashed === 1 || rec.deleted === true) return false;
      const p = String(rec.parentItem || rec.raw?.data?.parentItem || "").toUpperCase();
      if (p !== parentUp) return false;
      if (itemType && String(rec.itemType || rec.raw?.data?.itemType || "") !== itemType) return false;
      return true;
    };

    // Prefer narrow compound index [libraryID+parentItem+itemType+trashed] when itemType is specified
    if (itemType && typeof IDBKeyRange !== "undefined") {
      for (const trashedVal of [0, false]) {
        try {
          const res = await this.streamItemsByCursor({
            indexName: "[libraryID+parentItem+itemType+trashed]",
            keyRange: IDBKeyRange.only([libNum, parentUp, itemType, trashedVal]),
            predicate: isMatch,
            limit: 500,
          });
          if (res.available && res.usedIndex && res.items.length > 0) return res;
        } catch (_) {}
      }
    }

    // Fallback: bounded streaming openCursor() scan filtered by parentItem
    return await this.streamItemsByCursor({ predicate: isMatch, limit: 500 });
  }

  // Multi-strategy Reader iframe & instance probes
  getReaderIframe(leaf) {
    return (
      leaf?.view?.bridge?.iframe ||
      leaf?.view?.containerEl?.querySelector?.("iframe") ||
      null
    );
  }

  getReaderInstance(leaf) {
    const iframe = this.getReaderIframe(leaf);
    const iframeWin = iframe?.contentWindow || null;
    if (!iframeWin) return { iframe: null, iframeWin: null, reader: null };
    const reader = iframeWin._reader || iframeWin.reader || null;
    return { iframe, iframeWin, reader };
  }

  patchReaderDataTransfer(leaf, iframeWin, reader, onTransfer) {
    if (!reader || !iframeWin) return { mode: "unavailable", restore: () => {} };
    if (typeof reader._onSetDataTransferAnnotations === "function") {
      const origSetDT = reader._onSetDataTransferAnnotations;
      reader._onSetDataTransferAnnotations = (dt, annOrArr, fromText) => {
        origSetDT.call(reader, dt, annOrArr, fromText);
        try {
          onTransfer(dt, annOrArr, fromText, "hooked");
        } catch (err) {
          console.warn("[Bridge] _onSetDataTransferAnnotations wrapper failed:", err);
        }
      };
      this._readerHookMode = "hooked";
      return {
        mode: "hooked",
        restore: () => {
          try {
            reader._onSetDataTransferAnnotations = origSetDT;
          } catch (_) {}
        },
      };
    }

    // Fallback if upstream renames/removes _onSetDataTransferAnnotations: standard DOM copy & dragstart hooks
    const onDomFallback = (evt) => {
      try {
        const dt = evt.clipboardData || evt.dataTransfer;
        if (!dt) return;
        const active = this.plugin?.getReaderActiveAnnotations?.(reader);
        if (active?.annotations?.length) {
          onTransfer(dt, active.annotations, active.fromText, "dom-fallback");
        }
      } catch (_) {}
    };
    iframeWin.addEventListener("copy", onDomFallback, true);
    iframeWin.addEventListener("dragstart", onDomFallback, true);
    this._readerHookMode = "dom-fallback";
    return {
      mode: "dom-fallback",
      restore: () => {
        try {
          iframeWin.removeEventListener("copy", onDomFallback, true);
          iframeWin.removeEventListener("dragstart", onDomFallback, true);
        } catch (_) {}
      },
    };
  }

  async createChildNoteForItem(libraryID, parentKey, litFile) {
    const zf = this.getPlugin();
    if (!zf) return { ok: false, reason: "zotflow-missing" };
    const libNum = Number(libraryID);
    const pKey = String(parentKey || "").toUpperCase();

    // Strategy 1: Direct ZotFlow service if exposed in current or future ZotFlow release
    const directSvc = zf.itemNoteService || zf.services?.itemNote || null;
    if (directSvc && typeof directSvc.createChildNote === "function" && Number.isFinite(libNum) && pKey) {
      try {
        const created = await directSvc.createChildNote(libNum, pKey);
        const newKey = typeof created === "string" ? created : created?.key || "";
        if (newKey && typeof this.plugin?.openZotFlowNoteEditor === "function") {
          await this.plugin.openZotFlowNoteEditor(libNum, newKey);
        }
        return { ok: true, method: "direct-service", noteKey: newKey };
      } catch (_) {}
    }

    // Strategy 2: Open/focus parent source Markdown note and invoke ZotFlow's official create-child-note command
    const cmdId = this.resolveCommandId("zotflow:create-child-note", /^zotflow:.*child.*note/i);
    if (litFile && cmdId) {
      try {
        let mdLeaf =
          this.app.workspace.getLeavesOfType("markdown").find((l) => l.view?.file?.path === litFile.path) || null;
        if (!mdLeaf) {
          mdLeaf = this.app.workspace.getLeaf("tab");
          await mdLeaf.openFile(litFile);
        }
        this.app.workspace.setActiveLeaf(mdLeaf, { focus: true });
        await new Promise((r) => window.setTimeout(r, 80));
        await this.app.commands.executeCommandById(cmdId);
        return { ok: true, method: "command", commandId: cmdId };
      } catch (err) {
        return { ok: false, reason: "command-failed", error: err };
      }
    }

    return { ok: false, reason: litFile ? "command-missing" : "source-note-missing" };
  }

  async probeHealth() {
    const installed = Boolean(this.getPlugin());
    const version = this.getVersion();
    const syncCmd = this.resolveCommandId("zotflow:sync-all-libraries", /^zotflow:.*sync/i);
    const treeCmd = this.resolveCommandId("zotflow:open-tree-view", /^zotflow:.*tree/i);
    const childNoteCmd = this.resolveCommandId("zotflow:create-child-note", /^zotflow:.*child.*note/i);
    const opened = await this.openDbReadonly();
    let dbName = null;
    let stores = [];
    if (opened) {
      dbName = opened.dbName;
      stores = opened.stores;
      try { opened.db.close(); } catch (_) {}
    }
    const hasItems = stores.includes("items");
    const hasLibs = stores.includes("libraries");
    const status = !installed
      ? "missing"
      : dbName && hasItems && syncCmd
      ? "healthy"
      : dbName || syncCmd
      ? "fallback"
      : "degraded";
    return {
      installed,
      version,
      status,
      dbName,
      stores,
      hasItems,
      hasLibs,
      commands: { sync: syncCmd, tree: treeCmd, createChildNote: childNoteCmd },
      readerHookMode: this._readerHookMode,
    };
  }
}

class ZotLitAdapter {
  constructor(app, plugin) {
    this.app = app;
    this.plugin = plugin;
    this._registeredEvents = [];
  }

  getPlugin() {
    return this.app?.plugins?.plugins?.["zotlit"] || null;
  }

  getVersion() {
    return this.getPlugin()?.manifest?.version || null;
  }

  extractContextFromMenuInfo(info) {
    if (!info || typeof info !== "object") return { itemKey: "", libraryID: "", libPath: "users", citekey: "" };
    let itemKey = "";
    let libraryID = "";
    let libPath = "users";
    let citekey = String(info.citekey || info.resolution?.citekey || "").replace(/^@/, "").trim();

    const rawIdx = info.indexedKey || info.item?.key || info.key || info.itemKey || "";
    if (typeof rawIdx === "string") {
      if (rawIdx.includes(":")) {
        const parts = rawIdx.split(":");
        if (/^\d+$/.test(parts[0])) libraryID = parts[0];
        const maybeKey = (parts[parts.length - 1] || "").toUpperCase();
        if (isZoteroKey(maybeKey)) itemKey = maybeKey;
      } else if (isZoteroKey(rawIdx.toUpperCase())) {
        itemKey = rawIdx.toUpperCase();
      }
    } else if (rawIdx && typeof rawIdx === "object") {
      if (rawIdx.key && isZoteroKey(String(rawIdx.key).toUpperCase())) itemKey = String(rawIdx.key).toUpperCase();
      if (rawIdx.libraryID) libraryID = String(rawIdx.libraryID);
      if (rawIdx.groupID && Number(rawIdx.groupID) > 0) {
        libraryID = String(rawIdx.groupID);
        libPath = "groups";
      }
    }

    if (info.groupID && Number(info.groupID) > 0) {
      libraryID = String(info.groupID);
      libPath = "groups";
    }
    if (!itemKey && info.resolution?.itemKey && isZoteroKey(String(info.resolution.itemKey).toUpperCase())) {
      itemKey = String(info.resolution.itemKey).toUpperCase();
    }
    if (!itemKey && Array.isArray(info.attachments) && info.attachments[0]?.key) {
      itemKey = String(info.attachments[0].key).toUpperCase();
      if (info.attachments[0].groupID > 0) {
        libraryID = String(info.attachments[0].groupID);
        libPath = "groups";
      }
    }
    return {
      itemKey,
      libraryID,
      libPath,
      citekey,
      attachments: Array.isArray(info.attachments) ? info.attachments : [],
      annotations: Array.isArray(info.annotations) ? info.annotations : [],
    };
  }

  registerMenuHooks(plugin, handlers = {}) {
    const events = [
      ["zotlit:item-menu", handlers.onItemMenu],
      ["zotlit:attachments-menu", handlers.onAttachmentsMenu],
      ["zotlit:annotation-menu", handlers.onAnnotationMenu],
      ["zotlit:graph-cited-work-menu", handlers.onGraphMenu],
    ];
    this._registeredEvents = [];
    for (const [evName, fn] of events) {
      if (typeof fn !== "function") continue;
      plugin.registerEvent(
        this.app.workspace.on(evName, (menu, info) => {
          try {
            fn(menu, info, this.extractContextFromMenuInfo(info));
          } catch (err) {
            console.warn(`[Bridge] ZotLit event ${evName} handler error:`, err);
          }
        })
      );
      this._registeredEvents.push(evName);
    }
  }

  // Structural/attribute-first container finder with English-label fallback
  findItemDetailActionContainers(rootDoc = document) {
    const hits = [];
    const seen = new Set();
    const pushHit = (parentBar, anchorBtn, panelRoot) => {
      if (!parentBar || seen.has(parentBar)) return;
      seen.add(parentBar);
      const panelText = panelRoot?.textContent || "";
      const ckMatch = panelText.match(/@([A-Za-z0-9_:-]{4,80})/);
      const citekey = ckMatch ? ckMatch[1] : "";
      const keyAttr =
        panelRoot?.getAttribute?.("data-item-key") ||
        panelRoot?.querySelector?.("[data-item-key]")?.getAttribute?.("data-item-key") ||
        "";
      const zotLink = panelRoot?.querySelector?.("a[href^='zotero://']")?.getAttribute?.("href") || "";
      const zm = zotLink.match(/\/items\/([A-Z0-9]{8})/i);
      const itemKey = isZoteroKey(keyAttr.toUpperCase())
        ? keyAttr.toUpperCase()
        : zm
        ? zm[1].toUpperCase()
        : "";
      hits.push({ parentBar, anchorBtn, panelRoot, citekey, itemKey });
    };

    // Strategy 1: Structural ZotLit view containers (explicitly excluding ZotFlow Reader & Bridge drawers!)
    const zotlitContainers = rootDoc.querySelectorAll(
      "[data-type*='zotlit']:not([data-type*='zotflow']) .view-content, .zotlit-library-view, .zotlit-item-details"
    );
    zotlitContainers.forEach((panelRoot) => {
      if (panelRoot.closest?.("[data-type*='zotflow'], .bridge-reader-drawer")) return;
      const candBtn =
        panelRoot.querySelector("[class*='action'] button, [class*='toolbar'] button, [class*='header'] button") ||
        panelRoot.querySelector("button");
      if (!candBtn || candBtn.closest?.(".bridge-reader-drawer, .bridge-zotlit-actionbar")) return;
      const actionBar = candBtn.parentElement;
      if (actionBar) {
        const anchorBtn =
          Array.from(actionBar.querySelectorAll("button")).find((b) =>
            /literature note|open note/i.test(b.textContent || b.getAttribute("aria-label") || "")
          ) || candBtn;
        pushHit(actionBar, anchorBtn, panelRoot);
      }
    });

    // Strategy 2: Resilient button label fallback (backward-compatible with ZotLit 2.2.x)
    rootDoc.querySelectorAll("button").forEach((btn) => {
      if (btn.closest?.("[data-type*='zotflow'], .bridge-reader-drawer, .bridge-zotlit-actionbar")) return;
      const lbl = (btn.textContent || btn.getAttribute("aria-label") || "").trim();
      if (!/^open literature note$/i.test(lbl)) return;
      const parentBar = btn.parentElement;
      const panelRoot = btn.closest(".view-content") || parentBar?.parentElement?.parentElement;
      pushHit(parentBar, btn, panelRoot);
    });

    return hits;
  }

  probeHealth() {
    const installed = Boolean(this.getPlugin());
    const version = this.getVersion();
    return {
      installed,
      version,
      status: installed ? (this._registeredEvents.length > 0 ? "healthy" : "fallback") : "missing",
      registeredEvents: this._registeredEvents.slice(),
    };
  }
}

// =============================================================================
// v3.0.0 Layer 3: 3-Tier Data Waterfall (ZotFlow IDB -> Zotero 7 Local API -> Vault)
// Zero hard dependency on ZotFlow or ZotLit when Zotero 7 Desktop is running!
// =============================================================================
class ZoteroDataWaterfall {
  constructor(app, plugin, zfAdapter, zlAdapter) {
    this.app = app;
    this.plugin = plugin;
    this.zfAdapter = zfAdapter;
    this.zlAdapter = zlAdapter;
    this._localApiCache = { checkedAt: 0, ok: false, status: 0, error: "" };
  }

  getLocalApiBase() {
    return sanitizeLocalApiBase(this.plugin?.settings?.zoteroLocalApiBase);
  }

  async fetchLocalApiJson(endpoint, opts = {}) {
    const base = this.getLocalApiBase();
    const url = `${base}/${String(endpoint || "").replace(/^\/+/, "")}`;
    if (typeof requestUrl !== "function") return { ok: false, status: 0, json: null };
    try {
      const res = await requestUrl({
        url,
        method: "GET",
        headers: { ...ZOTERO_LOCAL_API_HEADERS, ...(opts.headers || {}) },
        throw: false,
      });
      if (res.status >= 200 && res.status < 300) {
        return { ok: true, status: res.status, json: res.json ?? null, text: res.text || "" };
      }
      return { ok: false, status: res.status, json: null, text: res.text || "" };
    } catch (err) {
      return { ok: false, status: 0, json: null, error: err?.message || String(err) };
    }
  }

  async checkLocalApiHealth(force = false) {
    const now = Date.now();
    if (!force && now - this._localApiCache.checkedAt < 30000) {
      return { ...this._localApiCache };
    }
    const res = await this.fetchLocalApiJson("users/0/items?limit=1");
    this._localApiCache = {
      checkedAt: now,
      ok: Boolean(res.ok),
      status: res.status || 0,
      error: res.error || (res.ok ? "" : `HTTP ${res.status || "unreachable"}`),
    };
    return { ...this._localApiCache };
  }

  _normalizeItemRecord(rawRec, libraryID, libPath = "users", sourceTier = "idb") {
    if (!rawRec) return null;
    const data = rawRec.raw?.data || rawRec.data || rawRec;
    const key = String(rawRec.key || data.key || "").toUpperCase();
    if (!key) return null;
    const itemType = String(rawRec.itemType || data.itemType || "");
    const parentItem = String(rawRec.parentItem || data.parentItem || "").toUpperCase();
    const tags = Array.isArray(data.tags)
      ? data.tags.map((t) => (typeof t === "string" ? t : t?.tag || "")).filter(Boolean)
      : Array.isArray(rawRec.searchTags)
      ? rawRec.searchTags.slice()
      : [];
    const relations = data.relations || rawRec.raw?.data?.relations || {};
    const dcRel = relations["dc:relation"];
    const relatedUris = Array.isArray(dcRel) ? dcRel : dcRel ? [dcRel] : [];
    const relatedKeys = relatedUris
      .map((u) => {
        const m = String(u || "").match(/\/items\/([A-Z0-9]{8})/i);
        return m ? m[1].toUpperCase() : "";
      })
      .filter(Boolean);
    return {
      key,
      libraryID: String(rawRec.libraryID || libraryID || "0"),
      libPath,
      itemType,
      parentItem,
      version: Number(rawRec.version ?? data.version ?? 0) || 0,
      title: String(data.title || rawRec.title || ""),
      creators: Array.isArray(data.creators) ? data.creators : [],
      date: String(data.date || ""),
      publicationTitle: String(data.publicationTitle || data.bookTitle || data.proceedingsTitle || ""),
      DOI: String(data.DOI || ""),
      abstractNote: String(data.abstractNote || ""),
      noteHtml: String(data.note || ""),
      annotationType: String(data.annotationType || rawRec.annotationType || ""),
      annotationText: String(data.annotationText || rawRec.annotationText || ""),
      annotationComment: String(data.annotationComment || rawRec.annotationComment || ""),
      annotationColor: normalizeHexColor(data.annotationColor || rawRec.annotationColor || ""),
      annotationPageLabel: String(data.annotationPageLabel || rawRec.annotationPageLabel || ""),
      annotationPosition: data.annotationPosition || rawRec.annotationPosition || null,
      contentType: String(data.contentType || ""),
      filename: String(data.filename || ""),
      tags,
      relatedKeys,
      sourceTier,
      raw: rawRec,
    };
  }

  async getItem(libraryID, itemKey, libPath = "users") {
    const keyUp = String(itemKey || "").toUpperCase();
    if (!isZoteroKey(keyUp)) return null;

    // Tier 1: ZotFlow IDB
    const t1 = await this.zfAdapter.getItemAndLib(libraryID, keyUp);
    if (t1.available && t1.item) {
      return this._normalizeItemRecord(t1.item, libraryID, libPath, "idb");
    }

    // Tier 2: Zotero 7 Official Local HTTP API (localhost:23119)
    const health = await this.checkLocalApiHealth(false);
    if (health.ok) {
      const prefix = zoteroApiPrefix(libPath, libraryID);
      const t2 = await this.fetchLocalApiJson(`${prefix}/items/${keyUp}`);
      if (t2.ok && t2.json) {
        return this._normalizeItemRecord(t2.json, libraryID, libPath, "local-api");
      }
    }

    // Tier 3: Vault _Literature_Notes/ cache
    const litFile = this.plugin?.findLitFileByZoteroParentKey?.(keyUp) || null;
    if (litFile) {
      const fm = this.app?.metadataCache?.getFileCache?.(litFile)?.frontmatter || {};
      return {
        key: keyUp,
        libraryID: String(fm["library-id"] || libraryID || "0"),
        libPath,
        itemType: String(fm.itemType || fm.type || "document"),
        parentItem: "",
        version: 0,
        title: String(fm.title || litFile.basename),
        creators: Array.isArray(fm.creators) ? fm.creators : Array.isArray(fm.authors) ? fm.authors : [],
        date: String(fm.year || fm.date || ""),
        publicationTitle: String(fm.publication || fm.journal || ""),
        DOI: String(fm.DOI || fm.doi || ""),
        abstractNote: String(fm.abstract || fm.abstractNote || ""),
        noteHtml: "",
        tags: Array.isArray(fm.tags) ? fm.tags : [],
        relatedKeys: [],
        sourceTier: "vault",
        litFile,
      };
    }
    return null;
  }

  // 2-hop traversal for parent item -> children (notes & PDF attachments) -> attachment /children (PDF annotations)
  async getParentBundle(libraryID, parentKey, libPath = "users") {
    const keyUp = String(parentKey || "").toUpperCase();
    if (!isZoteroKey(keyUp)) {
      return { item: null, childNotes: [], attachments: [], annotations: [], sourceTier: "none" };
    }

    const item = await this.getItem(libraryID, keyUp, libPath);

    // Tier 1: ZotFlow IDB streaming cursor
    const t1Children = await this.zfAdapter.getChildItems(libraryID, keyUp, null);
    if (t1Children.available && (t1Children.items.length > 0 || item?.sourceTier === "idb")) {
      const normalized = t1Children.items
        .map((r) => this._normalizeItemRecord(r, libraryID, libPath, "idb"))
        .filter(Boolean);
      const childNotes = normalized.filter((c) => c.itemType === "note");
      const attachments = normalized.filter((c) => c.itemType === "attachment");
      const annotations = [];
      for (const att of attachments) {
        if (!/pdf/i.test(att.contentType || att.filename || att.title)) continue;
        const annRes = await this.zfAdapter.getChildItems(libraryID, att.key, "annotation");
        for (const a of annRes.items || []) {
          const na = this._normalizeItemRecord(a, libraryID, libPath, "idb");
          if (na) annotations.push(na);
        }
      }
      return { item, childNotes, attachments, annotations, sourceTier: "idb" };
    }

    // Tier 2: Zotero 7 Official Local HTTP API (2-hop traversal!)
    const health = await this.checkLocalApiHealth(false);
    if (health.ok) {
      const prefix = zoteroApiPrefix(libPath, libraryID);
      const hop1 = await this.fetchLocalApiJson(`${prefix}/items/${keyUp}/children?limit=100`);
      if (hop1.ok && Array.isArray(hop1.json)) {
        const children = hop1.json
          .map((r) => this._normalizeItemRecord(r, libraryID, libPath, "local-api"))
          .filter(Boolean);
        const childNotes = children.filter((c) => c.itemType === "note");
        const attachments = children.filter((c) => c.itemType === "attachment");
        const annotations = [];
        for (const att of attachments) {
          if (!/pdf/i.test(att.contentType || att.filename || att.title)) continue;
          const hop2 = await this.fetchLocalApiJson(
            `${prefix}/items/${att.key}/children?itemType=annotation&limit=200`
          );
          if (hop2.ok && Array.isArray(hop2.json)) {
            for (const a of hop2.json) {
              const na = this._normalizeItemRecord(a, libraryID, libPath, "local-api");
              if (na) annotations.push(na);
            }
          }
        }
        return { item, childNotes, attachments, annotations, sourceTier: "local-api" };
      }
    }

    // Tier 3: Vault _Literature_Notes/ fallback
    const litFile = item?.litFile || this.plugin?.findLitFileByZoteroParentKey?.(keyUp) || null;
    const childNotes = [];
    const attachments = [];
    if (litFile) {
      try {
        const txt = await this.app.vault.cachedRead(litFile);
        const lines = txt.split("\n");
        for (let i = 0; i < lines.length; i++) {
          const m = lines[i].match(/<!--\s*ZF_NOTE_BEG_([A-Z0-9]{8})\s*-->/);
          if (m) {
            let titleLine = "";
            for (let j = i + 1; j < Math.min(i + 8, lines.length); j++) {
              const t = lines[j].trim();
              if (t && !t.startsWith("<!--")) {
                titleLine = plainMarkdownLine(t).slice(0, 80);
                break;
              }
            }
            childNotes.push({
              key: m[1].toUpperCase(),
              libraryID: String(libraryID || "0"),
              libPath,
              itemType: "note",
              parentItem: keyUp,
              title: titleLine || `Note ${m[1].toUpperCase()}`,
              sourceTier: "vault",
            });
          }
        }
        const attRe = /\[([^\]]+)\]\(obsidian:\/\/zotflow\?type=open-attachment[^)]*key=([A-Z0-9]{8})\)/gi;
        let am;
        while ((am = attRe.exec(txt))) {
          attachments.push({
            key: am[2].toUpperCase(),
            libraryID: String(libraryID || "0"),
            libPath,
            itemType: "attachment",
            parentItem: keyUp,
            title: am[1],
            filename: am[1],
            contentType: /\.pdf$/i.test(am[1]) ? "application/pdf" : "",
            sourceTier: "vault",
          });
        }
      } catch (_) {}
    }
    return { item, childNotes, attachments, annotations: [], sourceTier: litFile ? "vault" : "none" };
  }

  // 2-hop traversal for a Zotero collection via Local API v3
  async getCollectionAnnotationsViaLocalApi(libraryID, collectionKey, libPath = "users", maxParents = 25) {
    const colKey = String(collectionKey || "").toUpperCase();
    if (!isZoteroKey(colKey)) return { ok: false, items: [], annotations: [] };
    const prefix = zoteroApiPrefix(libPath, libraryID);
    const topRes = await this.fetchLocalApiJson(`${prefix}/collections/${colKey}/items/top?limit=${maxParents}`);
    if (!topRes.ok || !Array.isArray(topRes.json)) return { ok: false, items: [], annotations: [] };
    const parents = topRes.json
      .map((r) => this._normalizeItemRecord(r, libraryID, libPath, "local-api"))
      .filter(Boolean);
    const annotations = [];
    for (const p of parents) {
      const hop1 = await this.fetchLocalApiJson(`${prefix}/items/${p.key}/children?limit=50`);
      if (!hop1.ok || !Array.isArray(hop1.json)) continue;
      for (const ch of hop1.json) {
        const nc = this._normalizeItemRecord(ch, libraryID, libPath, "local-api");
        if (!nc || nc.itemType !== "attachment" || !/pdf/i.test(nc.contentType || nc.filename || nc.title)) continue;
        const hop2 = await this.fetchLocalApiJson(
          `${prefix}/items/${nc.key}/children?itemType=annotation&limit=200`
        );
        if (hop2.ok && Array.isArray(hop2.json)) {
          for (const a of hop2.json) {
            const na = this._normalizeItemRecord(a, libraryID, libPath, "local-api");
            if (na) annotations.push({ ...na, topParentKey: p.key, topParentTitle: p.title });
          }
        }
      }
    }
    return { ok: true, items: parents, annotations };
  }

  // Library-wide annotation + child-note harvester via 3-Tier Waterfall (streaming openCursor scan)
  async collectSearchIndex(opts = {}) {
    const maxItems = opts.limit || 8000;
    const entries = [];
    const parentLookup = new Map();
    const attToParent = new Map();

    // Tier 1: ZotFlow IDB streaming cursor (index parent & attachment maps inline so attachments never eat limit!)
    const t1 = await this.zfAdapter.streamItemsByCursor({
      limit: maxItems,
      maxScanned: opts.maxScanned || 150000,
      predicate: (rec) => {
        if (!rec || rec.trashed === true || rec.trashed === 1 || rec.deleted === true) return false;
        const it = String(rec.itemType || rec.raw?.data?.itemType || "");
        if (it === "annotation" || it === "note") return true;
        if (it === "attachment") {
          attToParent.set(`${rec.libraryID}:${String(rec.key || "").toUpperCase()}`, {
            parentItem: String(rec.parentItem || rec.raw?.data?.parentItem || "").toUpperCase(),
            title: String(rec.raw?.data?.title || rec.title || rec.raw?.data?.filename || ""),
          });
          return false;
        }
        if (it) {
          const k = `${rec.libraryID}:${String(rec.key || "").toUpperCase()}`;
          const d = rec.raw?.data || rec;
          parentLookup.set(k, {
            key: String(rec.key || "").toUpperCase(),
            libraryID: String(rec.libraryID || "0"),
            title: String(d.title || rec.title || ""),
            creators: Array.isArray(d.creators) ? d.creators : [],
            date: String(d.date || ""),
          });
        }
        return false;
      },
    });

    if (t1.available && t1.items.length > 0) {
      for (const r of t1.items) {
        const it = String(r.itemType || r.raw?.data?.itemType || "");
        if (it !== "annotation" && it !== "note") continue;
        const libId = String(r.libraryID || "0");
        const libPath = this.zfAdapter.getLibraryType(libId, null);
        const norm = this._normalizeItemRecord(r, libId, libPath, "idb");
        if (!norm) continue;
        if (it === "annotation") {
          const attInfo = attToParent.get(`${libId}:${norm.parentItem}`) || {};
          const topParentKey = attInfo.parentItem || "";
          const parentMeta = parentLookup.get(`${libId}:${topParentKey}`) || null;
          const authorYear = parentMeta
            ? formatAuthorYearFromFrontmatter(parentMeta, parentMeta.title)
            : attInfo.title || norm.parentItem;
          entries.push({
            kind: norm.annotationType || "highlight",
            key: norm.key,
            libraryID: libId,
            libPath,
            attachmentKey: norm.parentItem,
            parentKey: topParentKey,
            authorYear,
            title: parentMeta?.title || attInfo.title || "",
            text: norm.annotationText,
            comment: norm.annotationComment,
            color: norm.annotationColor,
            pageLabel: norm.annotationPageLabel,
            position: norm.annotationPosition,
            searchBlob: `${norm.annotationText} ${norm.annotationComment} ${authorYear} ${parentMeta?.title || ""}`.toLowerCase(),
            sourceTier: "idb",
          });
        } else if (it === "note") {
          const plain = plainMarkdownLine(norm.noteHtml);
          const parentMeta = parentLookup.get(`${libId}:${norm.parentItem}`) || null;
          const authorYear = parentMeta
            ? formatAuthorYearFromFrontmatter(parentMeta, parentMeta.title)
            : "Child Note";
          entries.push({
            kind: "note",
            key: norm.key,
            libraryID: libId,
            libPath,
            attachmentKey: "",
            parentKey: norm.parentItem,
            authorYear,
            title: plain.slice(0, 90) || `Note ${norm.key}`,
            text: plain.slice(0, 600),
            comment: "",
            color: "",
            pageLabel: "",
            position: null,
            searchBlob: `${plain.slice(0, 1200)} ${authorYear} ${parentMeta?.title || ""}`.toLowerCase(),
            sourceTier: "idb",
          });
        }
        if (entries.length >= maxItems) break;
      }
      return { entries, sourceTier: "idb" };
    }

    // Tier 2: Zotero 7/8/10 Official Local HTTP API (paginated + Group Libraries + parent Author/Year/Title)
    const health = await this.checkLocalApiHealth(false);
    if (health.ok) {
      const defLib = this.plugin?.getZoteroLibraryId?.() || "0";
      const targets = [{ apiPrefix: "users/0", libId: defLib, libPath: "users" }];
      try {
        const gRes = await this.fetchLocalApiJson("users/0/groups");
        if (gRes.ok && Array.isArray(gRes.json)) {
          for (const g of gRes.json) {
            const gid = String(g?.id ?? g?.data?.id ?? "").trim();
            if (gid && /^\d+$/.test(gid)) {
              targets.push({ apiPrefix: `groups/${gid}`, libId: gid, libPath: "groups" });
            }
          }
        }
      } catch (_) {}

      const parentCache = new Map();
      const resolveParentMeta = async (apiPrefix, key) => {
        const k = String(key || "").toUpperCase();
        if (!k) return null;
        const cKey = `${apiPrefix}:${k}`;
        if (parentCache.has(cKey)) return parentCache.get(cKey);
        if (parentCache.size >= 150) return null;
        try {
          const pRes = await this.fetchLocalApiJson(`${apiPrefix}/items/${k}`);
          const d = pRes?.ok ? (pRes.json?.data || pRes.json) : null;
          if (!d) {
            parentCache.set(cKey, null);
            return null;
          }
          // If this is an attachment, step up one level to its parent work
          if (d.itemType === "attachment" && d.parentItem) {
            const grand = await resolveParentMeta(apiPrefix, d.parentItem);
            parentCache.set(cKey, grand);
            return grand;
          }
          const creators = Array.isArray(d.creators) ? d.creators : [];
          const lead = creators[0]?.lastName || creators[0]?.name || "";
          const yrMatch = String(d.date || "").match(/\b(1[89]\d{2}|20\d{2})\b/);
          const year = yrMatch ? yrMatch[1] : "";
          const authorYear = lead && year ? `${lead} (${year})` : lead || year || k;
          const meta = { parentKey: String(d.key || k).toUpperCase(), authorYear, title: String(d.title || "") };
          parentCache.set(cKey, meta);
          return meta;
        } catch (_) {
          parentCache.set(cKey, null);
          return null;
        }
      };

      const cap = Math.min(maxItems || 1000, 1000);
      for (const lib of targets) {
        if (entries.length >= cap) break;
        const pageSize = 100;
        for (let start = 0; start < cap && entries.length < cap; start += pageSize) {
          const res = await this.fetchLocalApiJson(
            `${lib.apiPrefix}/items?itemType=annotation%20||%20note&limit=${pageSize}&start=${start}`
          );
          if (!res.ok || !Array.isArray(res.json) || res.json.length === 0) break;
          for (const raw of res.json) {
            if (entries.length >= cap) break;
            const norm = this._normalizeItemRecord(raw, lib.libId, lib.libPath, "local-api");
            if (!norm) continue;
            if (norm.itemType === "annotation") {
              const pMeta = await resolveParentMeta(lib.apiPrefix, norm.parentItem);
              entries.push({
                kind: norm.annotationType || "highlight",
                key: norm.key,
                libraryID: lib.libId,
                libPath: lib.libPath,
                attachmentKey: norm.parentItem,
                parentKey: pMeta?.parentKey || "",
                authorYear: pMeta?.authorYear || norm.parentItem,
                title: pMeta?.title || "",
                text: norm.annotationText,
                comment: norm.annotationComment,
                color: norm.annotationColor,
                pageLabel: norm.annotationPageLabel,
                position: norm.annotationPosition,
                searchBlob: `${pMeta?.authorYear || ""} ${pMeta?.title || ""} ${norm.annotationText} ${norm.annotationComment}`.toLowerCase(),
                sourceTier: "local-api",
              });
            } else if (norm.itemType === "note") {
              const plain = plainMarkdownLine(norm.noteHtml);
              const pMeta = await resolveParentMeta(lib.apiPrefix, norm.parentItem);
              entries.push({
                kind: "note",
                key: norm.key,
                libraryID: lib.libId,
                libPath: lib.libPath,
                attachmentKey: "",
                parentKey: pMeta?.parentKey || norm.parentItem,
                authorYear: pMeta?.authorYear || "Zotero Note",
                title: pMeta?.title || plain.slice(0, 90) || `Note ${norm.key}`,
                text: plain.slice(0, 600),
                comment: "",
                color: "",
                pageLabel: "",
                position: null,
                searchBlob: `${pMeta?.authorYear || ""} ${pMeta?.title || ""} ${plain.slice(0, 1200)}`.toLowerCase(),
                sourceTier: "local-api",
              });
            }
          }
          if (res.json.length < pageSize) break;
        }
      }
      if (entries.length > 0) {
        return { entries, sourceTier: "local-api" };
      }
    }

    // Tier 3: Vault _Literature_Notes/ fallback
    try {
      const files = (this.app?.vault?.getMarkdownFiles?.() || []).filter((f) => this.plugin?.isLitNotePath?.(f.path));
      for (const f of files.slice(0, 250)) {
        const fm = this.app.metadataCache?.getFileCache?.(f)?.frontmatter || {};
        const authorYear = formatAuthorYearFromFrontmatter(fm, f.basename);
        const parentKey = String(fm["zotero-key"] || fm["zotero_key"] || "").toUpperCase();
        const libId = String(fm["library-id"] || this.plugin?.getZoteroLibraryId?.() || "0");
        const libPath = this.zfAdapter.getLibraryType(libId, f);
        const txt = await this.app.vault.cachedRead(f);
        const spans = findBalancedAnnotationSpans(txt);
        for (const sp of spans) {
          try {
            const dec = JSON.parse(decodeURIComponent(sp.encodedMeta));
            const attKey = String((dec.attachmentURI || "").split("/").pop() || "").toUpperCase();
            const text = plainMarkdownLine(sp.innerHtml).replace(/^[“"]|[”"]$/g, "");
            const color = normalizeHexColor(dec.color || "");
            const pageLabel = String(dec.pageLabel || (typeof dec.position?.pageIndex === "number" ? dec.position.pageIndex + 1 : ""));
            entries.push({
              kind: sp.kind,
              key: String(dec.annotationKey || "").toUpperCase(),
              libraryID: libId,
              libPath,
              attachmentKey: attKey,
              parentKey,
              authorYear,
              title: String(fm.title || f.basename),
              text,
              comment: "",
              color,
              pageLabel,
              position: dec.position || null,
              file: f,
              searchBlob: `${text} ${authorYear} ${fm.title || ""}`.toLowerCase(),
              sourceTier: "vault",
            });
          } catch (_) {}
          if (entries.length >= maxItems) break;
        }
        if (entries.length >= maxItems) break;
      }
    } catch (_) {}
    return { entries, sourceTier: "vault" };
  }
}

// =============================================================================
// v3.0.0 Layer 5: Live Compatibility & Health Diagnostics Settings Panel
// =============================================================================
function renderBridgeDiagnosticsPanel(containerEl, plugin) {
  const wrap = containerEl.createDiv({ cls: "bridge-diag-panel" });
  const header = wrap.createDiv({ cls: "bridge-diag-header" });
  header.createEl("strong", { text: "🩺 Compatibility & Health Diagnostics" });

  const btnGroup = header.createDiv({ cls: "bridge-diag-actions" });
  const rerunBtn = btnGroup.createEl("button", { text: "🔄 Re-Run Self-Test", cls: "bridge-diag-btn" });
  const copyBtn = btnGroup.createEl("button", { text: "📋 Copy Diagnostics", cls: "bridge-diag-btn" });

  const body = wrap.createDiv({ cls: "bridge-diag-body" });
  let lastReportText = "";

  const dotMeta = (state) => {
    if (state === "healthy") return { cls: "is-healthy", color: "#22C55E", label: "Healthy" };
    if (state === "fallback") return { cls: "is-fallback", color: "#F59E0B", label: "Fallback Active" };
    if (state === "disabled" || state === "missing") return { cls: "is-muted", color: "#94A3B8", label: state === "missing" ? "Not Installed" : "Disabled" };
    return { cls: "is-error", color: "#EF4444", label: "Upstream Changed — Auto-Isolated" };
  };

  const addRow = (label, state, detail) => {
    const row = body.createDiv({ cls: "bridge-diag-row" });
    const left = row.createDiv({ cls: "bridge-diag-row-left" });
    const dm = dotMeta(state);
    const dot = left.createSpan({ cls: `bridge-diag-dot ${dm.cls}`, text: "●" });
    dot.style.color = dm.color;
    left.createSpan({ cls: "bridge-diag-label", text: label });
    const right = row.createDiv({ cls: "bridge-diag-row-right" });
    right.createSpan({ cls: `bridge-diag-badge ${dm.cls}`, text: dm.label });
    if (detail) right.createSpan({ cls: "bridge-diag-detail", text: detail });
  };

  const runProbes = async (forceApi = false) => {
    body.empty();
    body.createDiv({ cls: "bridge-diag-loading", text: "Probing upstream adapters & Zotero 7 Local API…" });
    const zfHealth = await plugin.zfAdapter.probeHealth();
    const zlHealth = plugin.zlAdapter.probeHealth();
    const apiHealth = await plugin.waterfall.checkLocalApiHealth(forceApi);
    const ntInstalled = Boolean(plugin.app?.plugins?.plugins?.["taxonomy-notetaker"]);
    const ntVersion = plugin.app?.plugins?.plugins?.["taxonomy-notetaker"]?.manifest?.version || "";

    body.empty();
    addRow(
      "ZotFlow Upstream",
      zfHealth.status,
      zfHealth.installed
        ? `v${zfHealth.version || "?"} · IDB: ${zfHealth.dbName || "none"} · Sync Cmd: ${zfHealth.commands.sync ? "OK" : "missing"}`
        : "Not installed"
    );
    addRow(
      "ZotFlow Reader Iframe Hook",
      zfHealth.readerHookMode === "dom-fallback"
        ? "fallback"
        : zfHealth.installed
        ? "healthy"
        : "missing",
      zfHealth.readerHookMode === "dom-fallback"
        ? "DOM copy/drag fallback active"
        : zfHealth.readerHookMode === "hooked"
        ? "Native DataTransfer bridge attached"
        : "Ready (opens on next PDF tab)"
    );
    addRow(
      "ZotLit Upstream",
      zlHealth.status,
      zlHealth.installed
        ? `v${zlHealth.version || "?"} · Menu Events: ${zlHealth.registeredEvents.length}`
        : "Not installed"
    );
    addRow(
      "Zotero 7 Local HTTP API",
      apiHealth.ok ? "healthy" : "fallback",
      apiHealth.ok
        ? "localhost:23119 reachable (Tier 2 active)"
        : `${apiHealth.error || "Offline"} (Tier 1 IDB / Tier 3 Vault active)`
    );
    addRow(
      "Taxonomy Note-Taker (Optional)",
      ntInstalled ? "healthy" : "disabled",
      ntInstalled ? `v${ntVersion || "?"} · Live palette slots synced` : "Optional companion not installed"
    );

    const featLines = [];
    if (plugin._featureHealth && plugin._featureHealth.size > 0) {
      const subHead = body.createDiv({ cls: "bridge-diag-subhead", text: "Feature Crash-Isolation Sandboxes" });
      subHead.setAttribute("aria-label", "Feature Sandboxes");
      for (const rec of plugin._featureHealth.values()) {
        addRow(rec.name, rec.status, rec.detail || rec.error || "");
        featLines.push(`- ${rec.name}: ${rec.status}${rec.detail ? ` (${rec.detail})` : ""}`);
      }
    }

    lastReportText = [
      `### ZotLit + ZotFlow Bridge Diagnostics (v${plugin.manifest?.version || "3.0.0"})`,
      `- Platform: ${process.platform} (${IS_FLATPAK ? "Flatpak" : "Native"})`,
      `- ZotFlow: ${zfHealth.installed ? `v${zfHealth.version} [${zfHealth.status}] (IDB=${zfHealth.dbName || "none"}, stores=${zfHealth.stores.join(",")})` : "not installed"}`,
      `- ZotLit: ${zlHealth.installed ? `v${zlHealth.version} [${zlHealth.status}] (events=${zlHealth.registeredEvents.join(",")})` : "not installed"}`,
      `- Zotero 7 Local API (localhost:23119): ${apiHealth.ok ? "reachable" : apiHealth.error || "offline"}`,
      `- Taxonomy Note-Taker: ${ntInstalled ? `v${ntVersion}` : "not installed"}`,
      `#### Feature Sandboxes`,
      ...featLines,
    ].join("\n");
  };

  rerunBtn.addEventListener("click", () => runProbes(true));
  copyBtn.addEventListener("click", async () => {
    if (!lastReportText) await runProbes(false);
    try {
      await navigator.clipboard.writeText(lastReportText);
      new Notice("📋 Copied zero-PII compatibility diagnostics to clipboard.");
    } catch (e) {
      new Notice(`Clipboard error: ${e.message}`);
    }
  });

  runProbes(false);
}

// =============================================================================
// v3.0.0 M6: Unified Annotation & Child-Note Instant Search Modal (<50ms)
// =============================================================================
class BridgeAnnotationSearchModal extends Modal {
  constructor(app, plugin) {
    super(app);
    this.plugin = plugin;
    this.query = "";
    this.activeKind = "all";
    this.activeColor = "";
    this.selectedIdx = 0;
    this.filtered = [];
    this.allEntries = [];
    this.sourceTier = "loading";
    this.lastElapsedMs = 0;
  }

  onOpen() {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass("bridge-search-modal");

    const topBar = contentEl.createDiv({ cls: "bridge-search-topbar" });
    this.inputEl = topBar.createEl("input", {
      type: "text",
      cls: "bridge-search-input",
      attr: { placeholder: "Search all Zotero highlights, underlines, comments & child notes…" },
    });
    const refreshBtn = topBar.createEl("button", {
      text: "↻",
      cls: "bridge-search-refresh-btn",
    });
    setObsTip(refreshBtn, "Rebuild index from ZotFlow IDB / Zotero Local API");
    refreshBtn.addEventListener("click", () => this.loadIndex(true));

    this.metaEl = contentEl.createDiv({ cls: "bridge-search-meta", text: "Warming search index…" });
    this.typeBarEl = contentEl.createDiv({ cls: "bridge-search-chipbar" });
    this.colorBarEl = contentEl.createDiv({ cls: "bridge-search-chipbar" });
    this.listEl = contentEl.createDiv({ cls: "bridge-search-results" });

    const types = [
      ["all", "All"],
      ["highlight", "Highlights"],
      ["underline", "Underlines"],
      ["image", "Images"],
      ["comment", "Comments"],
      ["note", "Child Notes"],
    ];
    for (const [val, label] of types) {
      const chip = this.typeBarEl.createEl("button", {
        text: label,
        cls: "bridge-search-chip" + (val === this.activeKind ? " is-active" : ""),
      });
      chip.setAttribute("data-kind", val);
      chip.addEventListener("click", () => {
        this.activeKind = val;
        this.typeBarEl.querySelectorAll(".bridge-search-chip").forEach((c) => {
          c.classList.toggle("is-active", c.getAttribute("data-kind") === val);
        });
        this.renderResults();
      });
    }

    this.inputEl.addEventListener("input", () => {
      this.query = this.inputEl.value;
      this.selectedIdx = 0;
      this.renderResults();
    });
    this.inputEl.addEventListener("keydown", (e) => {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        if (this.filtered.length) {
          this.selectedIdx = (this.selectedIdx + 1) % this.filtered.length;
          this.highlightActiveRow();
        }
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        if (this.filtered.length) {
          this.selectedIdx = (this.selectedIdx - 1 + this.filtered.length) % this.filtered.length;
          this.highlightActiveRow();
        }
      } else if (e.key === "Enter") {
        e.preventDefault();
        const item = this.filtered[this.selectedIdx];
        if (item) this.openEntry(item, e.shiftKey);
      }
    });

    window.setTimeout(() => this.inputEl?.focus?.(), 15);
    this.loadIndex(false);
  }

  async loadIndex(forceRefresh) {
    const cache = this.plugin._annotationSearchIndex;
    const now = Date.now();
    if (!forceRefresh && cache && Array.isArray(cache.entries) && now - cache.loadedAt < 90000) {
      this.allEntries = cache.entries;
      this.sourceTier = cache.sourceTier;
      this.renderColorChips();
      this.renderResults();
      return;
    }
    this.metaEl.setText("Scanning library via 3-Tier Adapter Waterfall…");
    const res = await this.plugin.waterfall.collectSearchIndex({ limit: 5000 });
    this.allEntries = res.entries || [];
    this.sourceTier = res.sourceTier || "none";
    this.plugin._annotationSearchIndex = {
      entries: this.allEntries,
      sourceTier: this.sourceTier,
      loadedAt: Date.now(),
    };
    this.renderColorChips();
    this.renderResults();
  }

  renderColorChips() {
    this.colorBarEl.empty();
    const slots = getPassiveTaxonomySlots(this.app);
    const chips = [];
    if (slots.length) {
      for (const s of slots) {
        chips.push({ hex: s.hex, label: s.shortLabel, tip: `${s.name} — ${s.label}` });
      }
    } else {
      const seen = new Set();
      for (const e of this.allEntries) {
        if (e.color && !seen.has(e.color)) {
          seen.add(e.color);
          chips.push({ hex: e.color, label: e.color, tip: `Filter by ${e.color}` });
        }
        if (chips.length >= 9) break;
      }
    }
    if (!chips.length) return;

    const allBtn = this.colorBarEl.createEl("button", {
      text: "Any Color",
      cls: "bridge-search-chip" + (!this.activeColor ? " is-active" : ""),
    });
    allBtn.addEventListener("click", () => {
      this.activeColor = "";
      this.renderColorChips();
      this.renderResults();
    });

    for (const c of chips) {
      const btn = this.colorBarEl.createEl("button", {
        cls: "bridge-search-chip" + (this.activeColor === c.hex ? " is-active" : ""),
      });
      setObsTip(btn, c.tip);
      const isWhiteDot = c.hex === "#FFFFFF";
      const dot = btn.createSpan({ cls: "bridge-search-dot" + (isWhiteDot ? " is-white-dot" : ""), text: "●" });
      dot.style.color = c.hex;
      btn.createSpan({ text: c.label });
      btn.addEventListener("click", () => {
        this.activeColor = this.activeColor === c.hex ? "" : c.hex;
        this.renderColorChips();
        this.renderResults();
      });
    }
  }

  renderResults() {
    const t0 = typeof performance !== "undefined" ? performance.now() : Date.now();
    this.filtered = filterAnnotationSearchEntries(this.allEntries, this.query, {
      kind: this.activeKind,
      colorHex: this.activeColor,
      limit: 80,
    });
    const t1 = typeof performance !== "undefined" ? performance.now() : Date.now();
    this.lastElapsedMs = Math.max(0.1, t1 - t0);

    const tierLabel =
      this.sourceTier === "idb"
        ? "ZotFlow IDB"
        : this.sourceTier === "local-api"
        ? "Zotero 7 Local API"
        : this.sourceTier === "vault"
        ? "Vault Cache"
        : "Empty";
    this.metaEl.setText(
      `${this.filtered.length} shown of ${this.allEntries.length} indexed (${tierLabel} · ${this.lastElapsedMs.toFixed(1)} ms) · Enter: Open Adjacent · Shift+Enter: Copy Z-Link`
    );

    this.listEl.empty();
    if (!this.filtered.length) {
      this.listEl.createDiv({
        cls: "bridge-search-empty",
        text: this.allEntries.length
          ? "No annotations or child notes match the active query / filters."
          : "No cached annotations found yet. Sync ZotFlow or ensure Zotero 7 Local API is enabled.",
      });
      return;
    }

    const slots = getPassiveTaxonomySlots(this.app);
    this.filtered.forEach((entry, idx) => {
      const row = this.listEl.createDiv({
        cls: "bridge-search-row" + (idx === this.selectedIdx ? " is-selected" : ""),
      });
      const head = row.createDiv({ cls: "bridge-search-row-head" });
      const left = head.createDiv({ cls: "bridge-search-row-left" });
      const dotHex = entry.color || (entry.kind === "note" ? "#2EA8E5" : "#94A3B8");
      const dot = left.createSpan({
        cls: "bridge-search-dot" + (dotHex === "#FFFFFF" ? " is-white-dot" : ""),
        text: "●",
      });
      dot.style.color = dotHex;
      const slot = entry.color ? matchHexToTaxonomySlot(entry.color, slots) : null;
      left.createSpan({
        cls: "bridge-search-source",
        text: `${entry.authorYear || "Zotero"}${entry.pageLabel ? `, p. ${entry.pageLabel}` : ""}`,
      });
      const right = head.createDiv({ cls: "bridge-search-row-right" });
      if (slot) right.createSpan({ cls: "bridge-search-badge", text: slot.shortLabel });
      right.createSpan({ cls: "bridge-search-kind", text: entry.kind });

      const mainText =
        entry.kind === "image"
          ? `[Figure / Area Crop] ${entry.comment || entry.title || ""}`
          : entry.text || entry.comment || entry.title || "(Empty)";
      row.createDiv({ cls: "bridge-search-snippet", text: mainText.slice(0, 240) });
      if (entry.comment && entry.kind !== "image" && entry.comment !== entry.text) {
        row.createDiv({ cls: "bridge-search-comment", text: `💬 ${entry.comment.slice(0, 160)}` });
      }

      row.addEventListener("mouseenter", () => {
        this.selectedIdx = idx;
        this.highlightActiveRow();
      });
      row.addEventListener("click", (e) => {
        this.openEntry(entry, e.shiftKey);
      });
    });
  }

  highlightActiveRow() {
    const rows = this.listEl.querySelectorAll(".bridge-search-row");
    rows.forEach((r, i) => {
      r.classList.toggle("is-selected", i === this.selectedIdx);
      if (i === this.selectedIdx) r.scrollIntoView({ block: "nearest" });
    });
  }

  async openEntry(entry, copyLinkOnly = false) {
    if (!entry) return;
    if (copyLinkOnly) {
      const uri =
        entry.kind === "note"
          ? buildZoteroNoteURI(entry.libPath, entry.libraryID, entry.key)
          : entry.attachmentKey
          ? buildZoteroOpenPdfURI(entry.libPath, entry.libraryID, entry.attachmentKey, {
              page: typeof entry.position?.pageIndex === "number" ? entry.position.pageIndex + 1 : 1,
              annotation: entry.key,
            })
          : buildZoteroSelectURI(entry.libPath, entry.libraryID, entry.parentKey || entry.key);
      const label = `${entry.authorYear || "Zotero"}${entry.pageLabel ? `, p. ${entry.pageLabel}` : ""}`;
      const md = `[${label}](${uri})`;
      try {
        await navigator.clipboard.writeText(md);
        new Notice(`🔗 Copied Z-Link: ${md}`);
      } catch (_) {}
      this.close();
      return;
    }

    const sourceLeaf = this.plugin.getActiveWorkspaceLeaf?.() || null;
    this.close();

    if (entry.kind === "note" && isZoteroKey(entry.key)) {
      if (this.plugin.getZotFlow()) {
        await this.plugin.openZotFlowNoteEditor(entry.libraryID, entry.key);
      } else {
        this.plugin.launchOnHost?.(buildZoteroNoteURI(entry.libPath, entry.libraryID, entry.key));
      }
      return;
    }

    if (entry.attachmentKey) {
      const nav = isZoteroKey(entry.key)
        ? { annotationID: entry.key }
        : entry.position
        ? { position: entry.position }
        : null;
      if (this.plugin.getZotFlow()) {
        await this.plugin.openZotFlowReader(entry.libraryID, entry.attachmentKey, nav, sourceLeaf);
      } else {
        this.plugin.launchOnHost?.(
          buildZoteroOpenPdfURI(entry.libPath, entry.libraryID, entry.attachmentKey, {
            page: typeof entry.position?.pageIndex === "number" ? entry.position.pageIndex + 1 : 1,
            annotation: entry.key,
          })
        );
      }
      return;
    }

    if (entry.file) {
      await this.app.workspace.getLeaf("tab").openFile(entry.file);
    } else if (entry.parentKey) {
      this.plugin.launchOnHost?.(buildZoteroSelectURI(entry.libPath, entry.libraryID, entry.parentKey));
    }
  }

  onClose() {
    this.contentEl.empty();
  }
}

class ZotLitZotFlowBridgeSettingTab extends PluginSettingTab {
  constructor(app, plugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display() {
    const { containerEl } = this;
    containerEl.empty();

    const settingsBrand = containerEl.createDiv({ cls: "zzb-settings-brand" });
    const logoHost = settingsBrand.createDiv({ cls: "zzb-logo-graphic" });
    appendSafeBridgeLogoSvg(logoHost, renderBridgeLogoBentoSVG(getBridgeUiTheme()));
    settingsBrand.createEl("h2", { text: "ZotLit + ZotFlow Bridge" });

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
      .setName("Taxonomy Color Palette & Floating Bar")
      .setDesc(
        "The 3-mode floating taxonomy palette (A Text · 🖍 Highlight · U Colored Underline · Aa Formatting · 🔊 Pronunciation) and Alt+1..9 shortcuts now live in the standalone companion plugin “Taxonomy Note-Taker” (Asstrole/obsidian-taxonomy-notetaker)."
      );

    new Setting(containerEl)
      .setName("Auto-Sync ZotFlow Before Opening Missing or Newer Items")
      .setDesc(
        "Automatically runs ZotFlow Sync before opening an obsidian://zotflow deep link (or note link) whenever the target item is missing or older than Zotero's version in ZotFlow's local cache, preventing blank Zotero Note tabs and 'item not found' errors."
      )
      .addToggle((tg) =>
        tg.setValue(this.plugin.settings.autoSyncZotFlowOnMiss).onChange(async (val) => {
          this.plugin.settings.autoSyncZotFlowOnMiss = val;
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

    containerEl.createEl("h4", { text: "Background Auto-Sync & Zotero 7 Local API" });

    new Setting(containerEl)
      .setName("Opt-In Background ZotFlow Auto-Sync Heartbeat")
      .setDesc(
        "ZotFlow 1.7.1 does not schedule its own background timer. When enabled, Bridge runs a polite background sync timer that pauses when offline or while you are actively typing."
      )
      .addToggle((tg) =>
        tg.setValue(Boolean(this.plugin.settings.enableAutoSyncHeartbeat)).onChange(async (val) => {
          this.plugin.settings.enableAutoSyncHeartbeat = val;
          await this.plugin.saveSettings();
          this.plugin.refreshAutoSyncHeartbeat?.();
        })
      );

    new Setting(containerEl)
      .setName("Background Sync Interval (Minutes)")
      .setDesc("Set to 0 to inherit ZotFlow's configured syncInterval (fallback: 15 min). Minimum active interval: 2 min.")
      .addText((txt) =>
        txt
          .setPlaceholder("0 (inherit ZotFlow)")
          .setValue(String(this.plugin.settings.autoSyncIntervalMinutes ?? 0))
          .onChange(async (val) => {
            const n = parseInt(String(val || "0").replace(/\D/g, ""), 10);
            this.plugin.settings.autoSyncIntervalMinutes = Number.isFinite(n) ? n : 0;
            await this.plugin.saveSettings();
            this.plugin.refreshAutoSyncHeartbeat?.();
          })
      );

    new Setting(containerEl)
      .setName("Pause Background Sync While Actively Typing")
      .setDesc("Defers scheduled background sync whenever a keystroke occurred within the last 15 seconds.")
      .addToggle((tg) =>
        tg.setValue(this.plugin.settings.autoSyncPauseWhileTyping !== false).onChange(async (val) => {
          this.plugin.settings.autoSyncPauseWhileTyping = val;
          await this.plugin.saveSettings();
        })
      );

    new Setting(containerEl)
      .setName("Zotero 7 Official Local API Base URL")
      .setDesc("Tier 2 fallback backbone independent of ZotFlow/ZotLit. Always uses localhost (default: http://localhost:23119/api).")
      .addText((txt) =>
        txt
          .setPlaceholder(ZOTERO_LOCAL_API_DEFAULT)
          .setValue(this.plugin.settings.zoteroLocalApiBase || ZOTERO_LOCAL_API_DEFAULT)
          .onChange(async (val) => {
            this.plugin.settings.zoteroLocalApiBase = sanitizeLocalApiBase(val);
            await this.plugin.saveSettings();
          })
      );

    containerEl.createEl("h4", { text: "Feature Sandboxes (Crash-Isolated Toggles)" });

    const featureToggles = [
      ["enableReaderDragDrop", "ReaderDragDrop — PDF Highlight/Image Drag, Drop & Add-to-Note"],
      ["enableProtocolSyncGuard", "ProtocolSyncGuard — Auto-Sync Missing/Stale Deep Links"],
      ["enableReaderContextDrawer", "ReaderContextDrawer — Collapsible Right-Side PDF Context Drawer"],
      ["enableTaxonomyReaderSwatches", "TaxonomyReaderSwatches — Reader Color Tooltips & Sidebar Dot Filter"],
      ["enableZotLitActionBar", "ZotLitActionBar — Unified ZotLit Item Pane & Citation Graph Actions"],
      ["enableAnnotationSearch", "AnnotationSearch — Library-Wide Instant Annotation & Note Search (Ctrl+Shift+O)"],
      ["enableMediaRescuer", "MediaRescuer — Cross-Platform Audio, HTML Snapshot & Visual Book Rescuer"],
      ["enableUnderlineGuard", "UnderlineGuard — Preserve Colored Underlines Across Zotero → Obsidian Sync"],
    ];
    for (const [key, label] of featureToggles) {
      new Setting(containerEl)
        .setName(label)
        .addToggle((tg) =>
          tg.setValue(this.plugin.settings[key] !== false).onChange(async (val) => {
            this.plugin.settings[key] = val;
            await this.plugin.saveSettings();
            if (key === "enableProtocolSyncGuard" && val) {
              this.plugin.installZotFlowProtocolSyncGuard?.();
            }
            if (key === "enableReaderContextDrawer" || key === "enableZotLitActionBar") {
              this.plugin.decorateActiveLitNoteAndZotLit?.();
            }
          })
        );
    }

    if (this.plugin.zfAdapter && this.plugin.zlAdapter && this.plugin.waterfall) {
      renderBridgeDiagnosticsPanel(containerEl, this.plugin);
    }

  }

  getSettingDefinitions() {
    return [
      { id: "enableUnderlineGuard", name: "Colored Underline Preservation Guard", desc: "Preserve Zotero colored underlines during html2md conversion.", type: "toggle" },
      { id: "enableProtocolSyncGuard", name: "Protocol Sync Guard", desc: "Prevent dropped or conflicting ZotFlow protocol dispatches.", type: "toggle" },
      { id: "enableReaderContextDrawer", name: "Reader Context Drawer", desc: "Show related literature pills and jump actions beside PDFs.", type: "toggle" },
      { id: "enableZotLitActionBar", name: "ZotLit Action Bar", desc: "Inject ZotFlow Reader, + Child Note, and Visual Book controls inside ZotLit.", type: "toggle" },
      { id: "autoSyncIntervalMinutes", name: "Background Auto-Sync Interval (min)", desc: "Heartbeat sync interval (0 uses ZotFlow default).", type: "number" },
    ];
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

    // v3.0.0 Layer 1-4 Hardening Initialization (Strict Adapters, 3-Tier Waterfall, Feature Sandboxes)
    this._featureHealth = new Map();
    this._featureCleanups = [];
    this.zfAdapter = new ZotFlowAdapter(this.app, this);
    this.zlAdapter = new ZotLitAdapter(this.app, this);
    this.waterfall = new ZoteroDataWaterfall(this.app, this, this.zfAdapter, this.zlAdapter);

    this.addCommand({
      id: "open-zotflow-tree-and-edit",
      name: "Open Zotero Notes Browser Inside Obsidian (ZotFlow Tree View — Deduplicated)",
      callback: async () => {
        const leaves = this.app.workspace.getLeavesOfType("zotflow-tree-view");
        if (leaves.length > 0) {
          dedupZotFlowTreeLeaves();
          this.app.workspace.revealLeaf(leaves[0]);
        } else {
          const res = await this.zfAdapter.executeCommand("zotflow:open-tree-view", /^zotflow:.*tree/i);
          if (!res.ok) new Notice("ZotFlow Tree View command is unavailable (check ZotFlow plugin).");
        }
      },
    });

    // =========================================================================
    // 1. Editor Resolver Helper (Uses getMostRecentLeaf)
    // =========================================================================
    this.getActiveWorkspaceLeaf = () => {
      try {
        return this.app.workspace.getMostRecentLeaf?.() || null;
      } catch (_) {
        return null;
      }
    };

    const getActiveEditorAnyView = () => {
      const mdEd = this.app.workspace.activeEditor?.editor;
      if (mdEd) return mdEd;
      const leafView = this.getActiveWorkspaceLeaf()?.view;
      if (leafView?.editor && typeof leafView.editor.getSelection === "function") return leafView.editor;
      if (leafView?.editor?.editor && typeof leafView.editor.editor.getSelection === "function") {
        return leafView.editor.editor;
      }
      return null;
    };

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
      const fileLibId = String(fm["library-id"] || this.getZoteroLibraryId() || "0");
      const fileLibPath = this.getReaderLibPath(fileLibId, file);
      const searchWindow = [curLine, lines[lineIdx - 1] || "", lines[lineIdx + 1] || ""];
      for (const cand of searchWindow) {
        const mAnno = cand.match(/data-annotation="([^"]+)"/);
        if (mAnno) {
          try {
            const decoded = JSON.parse(decodeURIComponent(mAnno[1]));
            const attUri = String(decoded.attachmentURI || "");
            const parsedUriLib = parseZoteroUriLibrary(attUri);
            const effLibId = parsedUriLib.libraryID || fileLibId;
            const effLibPath = parsedUriLib.libPath === "groups" ? "groups" : this.getReaderLibPath(effLibId, file);
            const attKey = (attUri.split("/").pop() || "").toUpperCase();
            const annoKey = String(decoded.annotationKey || "").toUpperCase();
            const pageIdx =
              decoded.position && typeof decoded.position.pageIndex === "number"
                ? decoded.position.pageIndex + 1
                : 1;
            const pageLabel = String(decoded.pageLabel || decoded.citationItem?.locator || pageIdx);
            const zoteroUri = attKey
              ? buildZoteroOpenPdfURI(effLibPath, effLibId, attKey, { page: pageIdx, annotation: annoKey })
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
        const mDirectZot = cand.match(/(zotero:\/\/open-pdf\/(?:library|groups\/\d+)\/items\/[A-Z0-9]{8}[^\s)"']*)/i);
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
          const mLib = cand.match(/libraryID=(\d+)/i);
          const attLibId = mLib ? mLib[1] : fileLibId;
          const attLibPath = this.getReaderLibPath(attLibId, file);
          let annoKey = "";
          if (mZfAtt[2]) {
            try {
              const nav = JSON.parse(decodeURIComponent(mZfAtt[2].replace(/&#x26;/g, "&")));
              annoKey = nav.annotationID || "";
            } catch (_) {}
          }
          const uri = buildZoteroOpenPdfURI(
            attLibPath,
            attLibId,
            attKey,
            annoKey ? { page: 1, annotation: annoKey } : {}
          );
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
        const noteUri = buildZoteroNoteURI(fileLibPath, fileLibId, enclosingNoteKey);
        const noteLabel = enclosingNoteHeading ? `${enclosingNoteHeading} (${baseApa})` : baseApa;
        return {
          kind: "note",
          uri: noteUri,
          citeMd: `[${escapeMdLinkLabel(noteLabel)}](${noteUri})`,
          quoteMd: pdfAttKey
            ? `[${escapeMdLinkLabel(baseApa)}](${buildZoteroOpenPdfURI(fileLibPath, fileLibId, pdfAttKey)})`
            : `[${escapeMdLinkLabel(noteLabel)}](${noteUri})`,
        };
      }

      if (pdfAttKey) {
        const uri = buildZoteroOpenPdfURI(fileLibPath, fileLibId, pdfAttKey);
        return {
          kind: "item-pdf",
          uri,
          citeMd: `[${escapeMdLinkLabel(baseApa)}](${uri})`,
          quoteMd: `[${escapeMdLinkLabel(baseApa)}](${uri})`,
        };
      }

      if (parentKey) {
        const uri = buildZoteroSelectURI(fileLibPath, fileLibId, parentKey);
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

    this.findLitFileByZoteroParentKey = findLitFileByZoteroParentKey;

    this.getReaderLibPath = (libraryID, litFile) => {
      return this.zfAdapter ? this.zfAdapter.getLibraryType(libraryID, litFile) : "users";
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
      const imageFolder = this.zfAdapter?.getAnnotationImageFolder?.() || "_Attachments";
      return { libPath, libraryID, attachmentKey, parentKey, authorYear, litFile, imageFolder };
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
      const zUri = buildZoteroOpenPdfURI(ctx.libPath, ctx.libraryID, ctx.attachmentKey, {
        page: pageIdx,
        annotation: validAnno,
      });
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
      const recentLeaf = this.getActiveWorkspaceLeaf();
      const targetReaderLeaf =
        recentLeaf?.view?.getViewType?.() === ZF_READER_VIEW
          ? recentLeaf
          : readerLeaves[0] || null;
      if (!targetReaderLeaf) return null;
      const ctx = this.buildReaderCtx(targetReaderLeaf);
      if (!ctx.attachmentKey) return null;
      const { reader } = this.zfAdapter.getReaderInstance(targetReaderLeaf);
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
        const currentLeaf = this.getActiveWorkspaceLeaf();
        const viewType = currentLeaf?.view?.getViewType?.() || "";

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
          const noteItem = currentLeaf.view?.noteItem;
          const litFile = findLitFileByZoteroParentKey(noteItem?.parentItem);
          const ed = getActiveEditorAnyView();
          const txt = ed ? ed.getValue() : currentLeaf.view?.currentContent?.() || "";
          const lineIdx = ed ? ed.getCursor().line : 0;
          const res = extractZLinkDataFromLineOrFile(litFile, txt, lineIdx);
          if (res) {
            await copyTextToClipboard(res.citeMd, `🔗 Copied Z-Link: ${res.citeMd}`);
            return;
          }
          if (noteItem?.key) {
            const fm = litFile ? this.app.metadataCache.getFileCache(litFile)?.frontmatter || {} : {};
            const apa = formatApaAuthorYear(fm, noteItem.title || "Note");
            const nLibId = String(noteItem.libraryID || currentLeaf.view?.getState?.()?.libraryID || this.getZoteroLibraryId());
            const nLibPath = this.getReaderLibPath(nLibId, litFile);
            const md = `[${escapeMdLinkLabel(`${noteItem.title || "Note"} (${apa})`)}](${buildZoteroNoteURI(nLibPath, nLibId, noteItem.key)})`;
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
        const currentLeaf = this.getActiveWorkspaceLeaf();
        const viewType = currentLeaf?.view?.getViewType?.() || "";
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
            ? findLitFileByZoteroParentKey(currentLeaf?.view?.noteItem?.parentItem)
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
        const activeView = this.getActiveWorkspaceLeaf()?.view;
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

    this.resolveAndSaveAnnotationImage = async (ann, ctx, reader = null) => {
      if (!ann || (ann.type !== "image" && ann.type !== "ink")) return "";
      if (ann.resolvedImagePath) return ann.resolvedImagePath;
      const folder = String(ctx?.imageFolder || this.zfAdapter?.getAnnotationImageFolder?.() || "_Attachments").replace(
        /^\/+|\/+$/g,
        ""
      );
      const baseName = isZoteroKey(ann.id)
        ? ann.id
        : `${ctx?.attachmentKey || "pdf"}_p${(ann.position?.pageIndex ?? 0) + 1}_${Date.now().toString(36)}`;

      // 1. Reuse existing vault image if already saved (e.g., extracted by ZotFlow)
      for (const ext of ["png", "webp", "jpg"]) {
        const candidatePath = folder ? `${folder}/${baseName}.${ext}` : `${baseName}.${ext}`;
        if (this.app.vault.getAbstractFileByPath(candidatePath)) {
          return candidatePath;
        }
      }

      const writeVaultBinary = async (ext, bytes) => {
        if (!bytes || !bytes.byteLength) return "";
        const targetPath = folder ? `${folder}/${baseName}.${ext}` : `${baseName}.${ext}`;
        try {
          if (folder && !this.app.vault.getAbstractFileByPath(folder)) {
            await this.app.vault.createFolder(folder).catch(() => {});
          }
          const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
          if (typeof this.app.vault.adapter?.writeBinary === "function") {
            await this.app.vault.adapter.writeBinary(targetPath, buf);
          } else {
            await this.app.vault.createBinary(targetPath, buf);
          }
          return targetPath;
        } catch (err) {
          console.warn("[Bridge] Failed saving annotation image crop:", err);
          return "";
        }
      };

      // 2. Direct base64 image payload from Zotero 7 Reader (`ann.image`)
      if (typeof ann.image === "string" && ann.image.startsWith("data:image/")) {
        const decoded = decodeBase64DataUrlToBytes(ann.image);
        if (decoded) {
          const saved = await writeVaultBinary(decoded.ext, decoded.bytes);
          if (saved) return saved;
        }
      }

      // 3. Zotero disk cache (`<ZoteroDataDir>/cache/library/<ANN_KEY>.png`) or Zotero storage
      if (isZoteroKey(ann.id)) {
        const { primaryStorage, candidates } = this.zfAdapter.getStoragePaths();
        const zoteroDataDir = primaryStorage ? path.dirname(primaryStorage) : "";
        const diskCandidates = [];
        if (zoteroDataDir) {
          diskCandidates.push(path.join(zoteroDataDir, "cache", "library", `${ann.id}.png`));
          if (ctx?.libPath === "groups" && ctx?.libraryID) {
            diskCandidates.push(path.join(zoteroDataDir, "cache", "groups", String(ctx.libraryID), `${ann.id}.png`));
          }
        }
        for (const base of candidates) {
          diskCandidates.push(path.join(base, ann.id, `${ann.id}.png`));
        }
        for (const fp of diskCandidates) {
          try {
            if (fs.existsSync(fp)) {
              const rawBuf = fs.readFileSync(fp);
              const saved = await writeVaultBinary("png", new Uint8Array(rawBuf));
              if (saved) return saved;
            }
          } catch (_) {}
        }
      }

      // 4. Zotero 7 Local API image fetch (Tier 2 fallback)
      if (isZoteroKey(ann.id) && typeof requestUrl === "function") {
        try {
          const apiHealth = await this.waterfall.checkLocalApiHealth(false);
          if (apiHealth.ok) {
            const prefix = zoteroApiPrefix(ctx?.libPath || "users", ctx?.libraryID || "0");
            const url = `${this.waterfall.getLocalApiBase()}/${prefix}/items/${ann.id}/file/view`;
            const res = await requestUrl({ url, method: "GET", headers: ZOTERO_LOCAL_API_HEADERS, throw: false });
            if (res.status === 200 && res.arrayBuffer && res.arrayBuffer.byteLength > 64) {
              const saved = await writeVaultBinary("png", new Uint8Array(res.arrayBuffer));
              if (saved) return saved;
            }
          }
        } catch (_) {}
      }

      // 5. Live PDF.js canvas crop fallback inside Reader iframe
      if (reader && ann.position && Array.isArray(ann.position.rects) && ann.position.rects.length) {
        try {
          const pvWin = reader._primaryView?._iframeWindow || reader._iframeWindow;
          const doc = pvWin?.document;
          const pageNum = (Number(ann.position.pageIndex) || 0) + 1;
          const pageEl = doc?.querySelector?.(`.page[data-page-number="${pageNum}"], [data-page-number="${pageNum}"]`);
          const canvas = pageEl?.querySelector?.("canvas");
          const pdfViewer = reader._primaryView?._pdfViewer || pvWin?.PDFViewerApplication?.pdfViewer;
          const pageView = pdfViewer?._pages?.[pageNum - 1];
          const viewport = pageView?.viewport;
          if (canvas && viewport && typeof viewport.convertToViewportRectangle === "function") {
            const rect = ann.position.rects[0];
            const vpRect = viewport.convertToViewportRectangle(rect);
            const scaleX = canvas.width / (canvas.clientWidth || canvas.width || 1);
            const scaleY = canvas.height / (canvas.clientHeight || canvas.height || 1);
            const x1 = Math.max(0, Math.floor(Math.min(vpRect[0], vpRect[2]) * scaleX));
            const y1 = Math.max(0, Math.floor(Math.min(vpRect[1], vpRect[3]) * scaleY));
            const w = Math.max(8, Math.min(canvas.width - x1, Math.ceil(Math.abs(vpRect[2] - vpRect[0]) * scaleX)));
            const h = Math.max(8, Math.min(canvas.height - y1, Math.ceil(Math.abs(vpRect[3] - vpRect[1]) * scaleY)));
            const cropCanvas = document.createElement("canvas");
            cropCanvas.width = w;
            cropCanvas.height = h;
            const c2d = cropCanvas.getContext("2d");
            c2d.drawImage(canvas, x1, y1, w, h, 0, 0, w, h);
            const dataUrl = cropCanvas.toDataURL("image/png");
            const decoded = decodeBase64DataUrlToBytes(dataUrl);
            if (decoded) {
              const saved = await writeVaultBinary("png", decoded.bytes);
              if (saved) return saved;
            }
          }
        } catch (err) {
          console.warn("[Bridge] PDF canvas crop fallback skipped:", err);
        }
      }
      return "";
    };

    this.prepareAnnotationsMarkdown = async (annotations, ctx, reader = null) => {
      const enriched = [];
      for (const ann of annotations || []) {
        if (!ann) continue;
        if (ann.type === "image" || (ann.type === "ink" && ann.image)) {
          const resolvedImagePath = await this.resolveAndSaveAnnotationImage(ann, ctx, reader);
          enriched.push(resolvedImagePath ? { ...ann, resolvedImagePath } : { ...ann });
        } else {
          enriched.push(ann);
        }
      }
      return buildZotFlowMarkdown(enriched, ctx);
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
            .bridge-reader-filter-bar {
              display: flex; flex-wrap: wrap; align-items: center; gap: 4px;
              padding: 6px 8px; border-bottom: 1px solid rgba(128,128,128,0.22);
              font-size: 11px; user-select: none;
            }
            .bridge-reader-filter-chip {
              display: inline-flex; align-items: center; gap: 4px;
              padding: 2px 7px; border-radius: 999px; cursor: pointer;
              border: 1px solid rgba(128,128,128,0.34); background: rgba(128,128,128,0.1);
              color: inherit; font-size: 11px; line-height: 1.3;
            }
            .bridge-reader-filter-chip:hover { border-color: #2ea8e5; }
            .bridge-reader-filter-chip.is-active {
              border-color: #2ea8e5; background: rgba(46,168,229,0.22); font-weight: 600;
            }
            .bridge-reader-filter-dot { font-size: 12px; line-height: 1; }
            .bridge-reader-filter-dot.is-white-dot { -webkit-text-stroke: 0.65px #64748b; }
            .bridge-reader-card-hidden { display: none; }
          `;
          doc.head.appendChild(stEl);
        }
      } catch (_) {}

      // 1. Wrap reader._onSetDataTransferAnnotations via ZotFlowAdapter (with DOM copy/dragstart fallback!)
      reader._agyPatched = true;
      const dtPatch = this.zfAdapter.patchReaderDataTransfer(leaf, iframeWin, reader, (dt, annOrArr, fromText, mode) => {
        if (!this.settings.zoteroNativeDragDrop || this.settings.enableReaderDragDrop === false || !dt) return;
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
        if (fromText || annotations.some((a) => !isZoteroKey(a?.id))) {
          try {
            dt.clearData(ZF_CITATION_MIME);
          } catch (_) {}
          dt.setData("text/plain", md);
        }
        if (mode === "dom-fallback") {
          this.setFeatureHealth("ReaderDragDrop", "fallback", "DOM copy/drag fallback active");
        }
      });
      this.setFeatureHealth(
        "ReaderDragDrop",
        dtPatch.mode === "dom-fallback" ? "fallback" : "healthy",
        dtPatch.mode === "dom-fallback" ? "DOM copy/drag fallback active" : "Native Reader DataTransfer attached"
      );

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

        // 2b. Sidebar Annotation Card Header: compact clickable + draggable "📥" insert button (supports text & image crops!)
        if (detail.type === "renderSidebarAnnotationHeader") {
          if (!this.settings.readerInsertPill) return;
          const ann = detail.params?.annotation;
          if (!isSupportedBridgeAnnotation(ann)) return;
          const doc = detail.doc || iframeWin.document;
          const btn = doc.createElement("button");
          btn.type = "button";
          btn.className = "agy-sidebar-insert-btn";
          btn.textContent = "📥";
          btn.title =
            ann.type === "image"
              ? "Insert cropped figure + Zotero link into active note (or drag into note)"
              : "Insert highlight into active note (or drag into note)";
          btn.draggable = true;
          btn.addEventListener("click", async (e) => {
            e.preventDefault();
            e.stopPropagation();
            const ctx = this.buildReaderCtx(leaf);
            const md = await this.prepareAnnotationsMarkdown([ann], ctx, reader);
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

        // 2c. Annotation Context Menu (right-click on highlight or cropped image in PDF or sidebar)
        if (detail.type === "createAnnotationContextMenu" || detail.type === "renderContextMenu") {
          if (!this.settings.readerInsertPill) return;
          const ids = Array.isArray(detail.params?.ids) ? detail.params.ids : [];
          let anns = ids.length
            ? (reader._state?.annotations || []).filter((a) => ids.includes(a.id))
            : this.getReaderActiveAnnotations(reader).annotations;
          anns = anns.filter((a) => isSupportedBridgeAnnotation(a));
          const ctx = this.buildReaderCtx(leaf);
          if (!ctx.attachmentKey) return;
          const zl = buildReaderZLink(anns, ctx, reader);
          const items = [];
          if (anns.length) {
            items.push({
              label: anns.some((a) => a.type === "image") ? "📥 Add Figure / Annotation to Note" : "📥 Add to Note",
              onCommand: async () => {
                const md = await this.prepareAnnotationsMarkdown(anns, this.buildReaderCtx(leaf), reader);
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

      // 4. M5: Passive Taxonomy-Labeled Reader Swatches & Sidebar True-Color Dot Filter
      let swatchObserver = null;
      let swatchTimer = null;
      this.runSafeFeature("TaxonomyReaderSwatches", "enableTaxonomyReaderSwatches", () => {
        const doc = iframeWin.document;
        const activeFilterColors = new Set();

        const extractColorFromEl = (el) => {
          if (!el) return "";
          const attrColor =
            el.getAttribute?.("data-color") ||
            el.dataset?.color ||
            el.style?.backgroundColor ||
            el.style?.color ||
            el.querySelector?.("svg [fill], circle[fill], rect[fill], path[fill]")?.getAttribute?.("fill") ||
            el.querySelector?.("[style*='background']")?.style?.backgroundColor ||
            "";
          return normalizeHexColor(attrColor);
        };

        const applySwatchTooltips = () => {
          const slots = getPassiveTaxonomySlots(this.app);
          if (!slots.length || !doc) return;
          const candidates = doc.querySelectorAll(
            "button[data-color], [role='menuitem'][data-color], .color-picker button, [class*='color'] button, .selection-popup button, .popup button"
          );
          candidates.forEach((btn) => {
            const hex = extractColorFromEl(btn);
            if (!hex) return;
            const slot = matchHexToTaxonomySlot(hex, slots);
            if (!slot) return;
            const tip = slot.label && slot.label !== slot.name ? `${slot.name} — ${slot.label}` : slot.name;
            if (btn.getAttribute("data-bridge-tax-tip") !== tip) {
              btn.setAttribute("data-bridge-tax-tip", tip);
              btn.title = tip;
              btn.setAttribute("aria-label", tip);
            }
          });
        };

        const applySidebarCardVisibility = (sidebarRoot) => {
          if (!sidebarRoot) return;
          const annMap = new Map();
          for (const a of reader._state?.annotations || []) {
            if (a?.id) annMap.set(String(a.id).toUpperCase(), normalizeHexColor(a.color || ""));
          }
          const cards = sidebarRoot.querySelectorAll(
            "[data-annotation-id], .annotation, [class*='annotation-item'], [class*='sidebar-annotation']"
          );
          cards.forEach((card) => {
            if (activeFilterColors.size === 0) {
              card.classList.remove("bridge-reader-card-hidden");
              return;
            }
            const aid = String(card.getAttribute("data-annotation-id") || "").toUpperCase();
            let cardHex = aid ? annMap.get(aid) || "" : "";
            if (!cardHex) {
              const styled = card.querySelector("[style*='background'], [style*='border-color'], [style*='color']");
              cardHex = extractColorFromEl(styled) || extractColorFromEl(card);
            }
            let matched = false;
            for (const targetHex of activeFilterColors) {
              if (cardHex && hexColorDistance(cardHex, targetHex) <= 52) {
                matched = true;
                break;
              }
            }
            card.classList.toggle("bridge-reader-card-hidden", !matched);
          });
        };

        const syncSidebarFilterBar = () => {
          if (!doc) return;
          const sidebarRoot =
            doc.querySelector("#sidebarContent, .annotations-view, [class*='annotations-list'], .sidebar .annotations") ||
            doc.querySelector("[data-annotation-id]")?.parentElement;
          if (!sidebarRoot) return;

          const anns = Array.isArray(reader._state?.annotations) ? reader._state.annotations : [];
          if (!anns.length) {
            sidebarRoot.querySelector(".bridge-reader-filter-bar")?.remove();
            return;
          }

          const slots = getPassiveTaxonomySlots(this.app);
          const colorCounts = new Map();
          for (const a of anns) {
            const hex = normalizeHexColor(a?.color || "");
            if (!hex) continue;
            const slot = matchHexToTaxonomySlot(hex, slots);
            const bucketKey = slot ? slot.hex : hex;
            const prev = colorCounts.get(bucketKey) || {
              hex: bucketKey,
              name: slot ? slot.shortLabel : hex,
              tip: slot ? `${slot.name} — ${slot.label}` : `Filter color ${hex}`,
              count: 0,
            };
            prev.count++;
            colorCounts.set(bucketKey, prev);
          }
          if (!colorCounts.size) return;

          const sig = Array.from(colorCounts.values())
            .map((c) => `${c.hex}:${c.count}:${activeFilterColors.has(c.hex) ? 1 : 0}`)
            .join("|");
          let bar = sidebarRoot.querySelector(".bridge-reader-filter-bar");
          if (bar && bar.getAttribute("data-sig") === sig) {
            applySidebarCardVisibility(sidebarRoot);
            return;
          }
          if (!bar) {
            bar = doc.createElement("div");
            bar.className = "bridge-reader-filter-bar";
            sidebarRoot.insertBefore(bar, sidebarRoot.firstChild);
          }
          bar.setAttribute("data-sig", sig);
          bar.textContent = "";

          const allChip = doc.createElement("button");
          allChip.type = "button";
          allChip.className = "bridge-reader-filter-chip" + (activeFilterColors.size === 0 ? " is-active" : "");
          allChip.textContent = `All (${anns.length})`;
          allChip.addEventListener("click", (e) => {
            e.preventDefault();
            e.stopPropagation();
            activeFilterColors.clear();
            syncSidebarFilterBar();
          });
          bar.appendChild(allChip);

          for (const bucket of colorCounts.values()) {
            const chip = doc.createElement("button");
            chip.type = "button";
            chip.className = "bridge-reader-filter-chip" + (activeFilterColors.has(bucket.hex) ? " is-active" : "");
            chip.title = bucket.tip;
            const dot = doc.createElement("span");
            dot.className = "bridge-reader-filter-dot" + (bucket.hex === "#FFFFFF" ? " is-white-dot" : "");
            dot.style.color = bucket.hex;
            dot.textContent = "●";
            const lbl = doc.createElement("span");
            lbl.textContent = `${bucket.name} (${bucket.count})`;
            chip.appendChild(dot);
            chip.appendChild(lbl);
            chip.addEventListener("click", (e) => {
              e.preventDefault();
              e.stopPropagation();
              if (activeFilterColors.has(bucket.hex)) activeFilterColors.delete(bucket.hex);
              else activeFilterColors.add(bucket.hex);
              syncSidebarFilterBar();
            });
            bar.appendChild(chip);
          }
          applySidebarCardVisibility(sidebarRoot);
        };

        const runSwatchPass = () => {
          try {
            applySwatchTooltips();
            syncSidebarFilterBar();
          } catch (_) {}
        };
        runSwatchPass();

        if (doc?.body && typeof iframeWin.MutationObserver === "function") {
          swatchObserver = new iframeWin.MutationObserver(() => {
            if (swatchTimer) window.clearTimeout(swatchTimer);
            swatchTimer = window.setTimeout(runSwatchPass, 140);
          });
          swatchObserver.observe(doc.body, { childList: true, subtree: true });
        }
        const slotCount = getPassiveTaxonomySlots(this.app).length;
        this.setFeatureHealth(
          "TaxonomyReaderSwatches",
          "healthy",
          slotCount > 0 ? `Synced ${slotCount} live Taxonomy Note-Taker slots` : "True-color dot sidebar filter active"
        );
      });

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
          if (swatchTimer) window.clearTimeout(swatchTimer);
          if (swatchObserver) swatchObserver.disconnect();
          iframeWin.document?.querySelectorAll?.(".bridge-reader-filter-bar")?.forEach?.((n) => n.remove());
          iframeWin.document?.querySelectorAll?.(".bridge-reader-card-hidden")?.forEach?.((n) =>
            n.classList.remove("bridge-reader-card-hidden")
          );
        } catch (_) {}
        try {
          iframeWin.removeEventListener("customEvent", onCustomEvent);
          iframeWin.removeEventListener("keydown", onReaderKeyDown, true);
          if (hasDistinctPvWin) pvWin.removeEventListener("keydown", onReaderKeyDown, true);
        } catch (_) {}
        try {
          dtPatch.restore();
          if (reader) delete reader._agyPatched;
        } catch (_) {}
        try {
          iframeWin.document?.getElementById("agy-reader-bridge-styles")?.remove();
        } catch (_) {}
      });
    };

    const scheduleReaderHook = (leaf, attempt = 0) => {
      if (!leaf || leaf.view?.getViewType?.() !== ZF_READER_VIEW) return;
      const { iframe, iframeWin, reader } = this.zfAdapter.getReaderInstance(leaf);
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
      if (iframeWin && reader) {
        if (!reader._agyPatched) {
          this.runSafeFeature("ReaderDragDrop", "enableReaderDragDrop", () => {
            hookReaderIframe(leaf, iframeWin, reader);
          });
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
        this.attachReaderContextDrawer?.(leaf);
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

    // Parent-document capture-phase drop: insert Zotero-native Markdown (including PDF image crops!) before ZotFlow's editor-drop runs
    this.registerDomEvent(
      document,
      "drop",
      async (evt) => {
        if (!this.settings.zoteroNativeDragDrop || this.settings.enableReaderDragDrop === false || hasBypassModifier(evt)) return;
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
        const dropCoords = { x: evt.clientX, y: evt.clientY };
        const anns = Array.isArray(parsed?.annotations) ? parsed.annotations : [];
        const ctx = parsed?.ctx || {};
        if (!anns.length) return;
        evt.preventDefault();
        evt.stopPropagation();
        let reader = null;
        if (ctx.attachmentKey) {
          const rLeaf = this.findReaderLeaf(ctx.libraryID, ctx.attachmentKey);
          if (rLeaf) reader = this.zfAdapter.getReaderInstance(rLeaf).reader;
        }
        const md = await this.prepareAnnotationsMarkdown(anns, ctx, reader);
        if (!md) return;
        this.insertMarkdownIntoLeaf(targetLeaf, md, dropCoords);
        this.trackNoteLeaf(targetLeaf);
        try {
          this.app.workspace.setActiveLeaf(targetLeaf, { focus: true });
        } catch (_) {}
      },
      true
    );

    // Parent-document capture-phase paste: insert Zotero-native Markdown (including PDF image crops!) on Ctrl+V from PDF Reader
    this.registerDomEvent(
      document,
      "paste",
      async (evt) => {
        if (!this.settings.zoteroNativeDragDrop || this.settings.enableReaderDragDrop === false) return;
        const raw = evt.clipboardData?.getData?.(AGY_ANNOT_MIME);
        if (!raw) return;
        const recentLeaf = this.getActiveWorkspaceLeaf();
        const targetLeaf =
          this.findNoteLeafForElement(evt.target) ||
          (recentLeaf && ["markdown", ZF_NOTE_VIEW].includes(recentLeaf.view?.getViewType?.())
            ? recentLeaf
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
        const anns = Array.isArray(parsed?.annotations) ? parsed.annotations : [];
        const ctx = parsed?.ctx || {};
        if (!anns.length) return;
        evt.preventDefault();
        evt.stopPropagation();
        let reader = null;
        if (ctx.attachmentKey) {
          const rLeaf = this.findReaderLeaf(ctx.libraryID, ctx.attachmentKey);
          if (rLeaf) reader = this.zfAdapter.getReaderInstance(rLeaf).reader;
        }
        const md = await this.prepareAnnotationsMarkdown(anns, ctx, reader);
        if (!md) return;
        ed.replaceSelection(md);
      },
      true
    );

    // =========================================================================
    // 2. Cross-Platform Zotero Storage Media/Snapshot Rescuer (Electron shell + Flatpak fallback)
    // =========================================================================
    const MEDIA_EXT_RE = /\.(wav|mp3|m4a|ogg|flac|aac|opus|mp4|mkv|webm)$/i;
    const HTML_EXT_RE = /\.(html|htm|xhtml)$/i;

    const launchOnHost = (targetUrlOrPath) => {
      const target = String(targetUrlOrPath || "").trim();
      if (!target) return false;
      const isUrl = /^[a-z][a-z0-9+.-]*:\/\//i.test(target);
      try {
        // On Linux Flatpak, sandboxed Electron cannot launch host files or custom host protocol handlers reliably
        if (IS_FLATPAK && process.platform === "linux") {
          const p = spawn("flatpak-spawn", ["--host", "xdg-open", target], {
            detached: true,
            stdio: "ignore",
          });
          p.unref();
          return true;
        }
        let electronShell = null;
        try {
          electronShell = require("electron")?.shell || null;
        } catch (_) {}
        if (electronShell) {
          if (isUrl && typeof electronShell.openExternal === "function") {
            Promise.resolve(electronShell.openExternal(target)).catch((e) => {
              console.warn("[Bridge] electron.shell.openExternal failed:", e);
            });
            return true;
          }
          if (!isUrl && typeof electronShell.openPath === "function") {
            Promise.resolve(electronShell.openPath(target)).catch((e) => {
              console.warn("[Bridge] electron.shell.openPath failed:", e);
            });
            return true;
          }
        }
        // OS-native CLI fallback if Electron shell is unavailable
        if (process.platform === "darwin") {
          const p = spawn("open", [target], { detached: true, stdio: "ignore" });
          p.unref();
          return true;
        }
        if (process.platform === "win32") {
          const p = spawn("cmd", ["/c", "start", "", target], { detached: true, stdio: "ignore", windowsHide: true });
          p.unref();
          return true;
        }
        const p = spawn("xdg-open", [target], { detached: true, stdio: "ignore" });
        p.unref();
        return true;
      } catch (e) {
        new Notice(`Failed to open external target: ${e.message}`);
        return false;
      }
    };
    this.launchOnHost = launchOnHost;

    const inspectZoteroStorageDir = (itemKey) => {
      if (!itemKey || !/^[A-Z0-9]{8}$/i.test(itemKey)) return { exists: false };
      const keyUp = itemKey.toUpperCase();
      const { candidates } = this.zfAdapter.getStoragePaths();
      for (const baseDir of candidates) {
        const dir = path.join(baseDir, keyUp);
        try {
          if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) continue;
          const entries = fs.readdirSync(dir).filter((n) => !n.startsWith(".zotero"));
          const media = entries.find((name) => MEDIA_EXT_RE.test(name));
          const html = entries.find((name) => HTML_EXT_RE.test(name));
          const pdf = entries.find((name) => /\.pdf$/i.test(name));
          return {
            exists: true,
            dir,
            entries,
            mediaPath: media ? path.join(dir, media) : null,
            htmlPath: html ? path.join(dir, html) : null,
            pdfPath: pdf ? path.join(dir, pdf) : null,
          };
        } catch (_) {}
      }
      return { exists: false };
    };
    this.inspectZoteroStorageDir = inspectZoteroStorageDir;

    const findMediaInZoteroStorage = (itemKey) => inspectZoteroStorageDir(itemKey).mediaPath || null;

    const findMediaByFilename = (filename) => {
      if (!filename || !MEDIA_EXT_RE.test(filename)) return null;
      const { candidates } = this.zfAdapter.getStoragePaths();
      for (const baseDir of candidates) {
        try {
          if (!fs.existsSync(baseDir)) continue;
          const direct = path.join(baseDir, filename);
          if (fs.existsSync(direct)) return direct;
          for (const sub of fs.readdirSync(baseDir)) {
            const candidate = path.join(baseDir, sub, filename);
            if (fs.existsSync(candidate)) return candidate;
          }
        } catch (_) {}
      }
      return null;
    };

    const rescueAudioReaderLeaves = () => {
      if (this.settings?.enableMediaRescuer === false) return;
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
            new Notice(`🎧 Opened media in system media player: ${path.basename(mediaPath)}`);
          } else if (info.htmlPath) {
            leaf.detach();
            launchOnHost(info.htmlPath);
            new Notice(`🌐 Opened Zotero HTML snapshot in system browser: ${path.basename(info.htmlPath)}`);
          }
        } catch (_) {}
      }
    };
    this.setFeatureHealth(
      "MediaRescuer",
      this.settings?.enableMediaRescuer === false ? "disabled" : "healthy",
      "Cross-platform Electron shell + dynamic Zotero storage paths"
    );

    this.registerEvent(
      this.app.workspace.on("active-leaf-change", (leaf) => {
        this.trackNoteLeaf(leaf);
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
      const ckLower = ckClean.toLowerCase();
      const needle = `(${ckLower}).excalidraw`;
      let artwork = null;
      let classic = null;
      let genericMatch = null;
      for (const f of this.app.vault.getMarkdownFiles()) {
        const lowerName = f.name.toLowerCase();
        if (!lowerName.endsWith(".excalidraw.md")) continue;
        if (f.path.startsWith("_Visual_Summaries_Artwork/") && lowerName.includes(needle)) {
          artwork = f;
        } else if (f.path.startsWith("_Visual_Summaries/") && lowerName.includes(needle)) {
          classic = f;
        } else if (!genericMatch) {
          const fmCk = String(this.app.metadataCache?.getFileCache?.(f)?.frontmatter?.citekey || "")
            .replace(/^@/, "")
            .trim()
            .toLowerCase();
          if (lowerName.includes(needle) || (fmCk && fmCk === ckLower)) {
            genericMatch = f;
          }
        }
      }
      if (!artwork && !classic && genericMatch) artwork = genericMatch;
      else if (artwork && !classic && genericMatch) classic = genericMatch;
      return { artwork, classic };
    };

    this.findVisualBookByText = (rawText, rawHref = "") => {
      const text = String(rawText || "");
      const href = String(rawHref || "");
      const combined = `${href} ${text}`;

      // 1. Direct obsidian://open?vault=...&file=<encodedPath> URL resolution
      const uriMatch = combined.match(/obsidian:\/\/open\?[^)\s"'<>]*[?&]file=([^&\s"'<>)]+)/i);
      if (uriMatch) {
        try {
          const decoded = decodeURIComponent(uriMatch[1]).replace(/^\/+/, "");
          const candidates = [decoded];
          if (!decoded.toLowerCase().endsWith(".md")) candidates.push(`${decoded}.md`);
          if (!decoded.toLowerCase().endsWith(".excalidraw.md")) candidates.push(`${decoded}.excalidraw.md`);
          for (const cand of candidates) {
            const direct = this.app.vault.getAbstractFileByPath(cand);
            if (direct && typeof direct.extension === "string") return direct;
          }
        } catch (_) {}
      }

      if (!text) return null;

      // 2. Citekey in parentheses (prioritizes _Visual_Summaries_Artwork/ -> _Visual_Summaries/ -> any .excalidraw.md)
      const ckParen = text.match(/\(([A-Za-z0-9_:-]{6,90})\)/);
      if (ckParen) {
        const vb = this.findVisualBooksForCitekey(ckParen[1]);
        if (vb.artwork || vb.classic) return vb.artwork || vb.classic;
      }

      // 3. Match "🎨 Visual Book (Excalidraw): <Title>" or "VSA? — <Title>" across prioritized folders & any .excalidraw.md
      let titleNeedle = "";
      const vbTitleMatch = text.match(/🎨\s*Visual Book(?:\s*\(Excalidraw\))?\s*:\s*([^\n\r|]+)/i);
      if (vbTitleMatch) {
        titleNeedle = vbTitleMatch[1].replace(/\.excalidraw(?:\.md)?$/i, "").trim().toLowerCase();
      } else {
        const vsaMatch = text.match(/(VSA?\s+—\s+[^\n\r|]+)/i);
        if (vsaMatch) {
          titleNeedle = vsaMatch[1].replace(/\.excalidraw(?:\.md)?$/i, "").trim().toLowerCase();
        }
      }
      if (titleNeedle) {
        const excalidrawFiles = this.app.vault
          .getMarkdownFiles()
          .filter((f) => f.name.toLowerCase().endsWith(".excalidraw.md"));
        const buckets = [
          excalidrawFiles.filter((f) => f.path.startsWith("_Visual_Summaries_Artwork/")),
          excalidrawFiles.filter((f) => f.path.startsWith("_Visual_Summaries/")),
          excalidrawFiles.filter(
            (f) => !f.path.startsWith("_Visual_Summaries_Artwork/") && !f.path.startsWith("_Visual_Summaries/")
          ),
        ];
        for (const bucket of buckets) {
          const hit = bucket.find((f) => {
            const stem = f.basename.replace(/\.excalidraw$/i, "").toLowerCase();
            return stem === titleNeedle || f.name.toLowerCase().includes(titleNeedle) || titleNeedle.includes(stem);
          });
          if (hit) return hit;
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
      const sourceLeaf = this.findLeafForElement(citeSpan) || this.getActiveWorkspaceLeaf();
      let itemKey = "";
      let locator = "";
      let libId = this.getZoteroLibraryId();
      let libPath = "users";
      try {
        const raw = citeSpan.getAttribute("data-citation") || "";
        if (raw) {
          const parsed = JSON.parse(decodeURIComponent(raw));
          const first = parsed?.citationItems?.[0] || {};
          const uri = String(first?.uris?.[0] || "");
          const pLib = parseZoteroUriLibrary(uri);
          if (pLib.libraryID) libId = pLib.libraryID;
          if (pLib.libPath === "groups") libPath = "groups";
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
          const pLib = parseZoteroUriLibrary(dec.attachmentURI || "");
          if (pLib.libraryID) libId = pLib.libraryID;
          if (pLib.libPath === "groups") libPath = "groups";
          pdfAttKey = String((dec.attachmentURI || "").split("/").pop() || "").toUpperCase();
          pdfAnnoKey = String(dec.annotationKey || "").toUpperCase();
          if (typeof dec.position?.pageIndex === "number") pdfPageIdx = dec.position.pageIndex;
        } catch (_) {}
      }

      const litFile = findLitFileByZoteroParentKey(itemKey);
      if (libPath !== "groups") {
        libPath = this.getReaderLibPath(libId, litFile);
      }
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
          launchOnHost(buildZoteroSelectURI(libPath, libId, itemKey));
        }
      });

      if (litFile) {
        addBtn("📝 Overview", () => {
          this.app.workspace.getLeaf("tab").openFile(litFile);
        });
      }

      if (itemKey) {
        addBtn("📚 Show in Zotero", () => {
          launchOnHost(buildZoteroSelectURI(libPath, libId, itemKey));
        });
      }

      addBtn("🔗 Copy Z-Link", async () => {
        if (!pdfAttKey && litFile) {
          try {
            const t = await this.app.vault.cachedRead(litFile);
            const m = t.match(/\[[^\]]+\.pdf\]\(obsidian:\/\/zotflow\?type=open-attachment[^)]*key=([A-Z0-9]{8})\)/i);
            if (m) pdfAttKey = m[1].toUpperCase();
          } catch (_) {}
        }
        const label = (citeSpan.textContent || "Citation").replace(/^[(\s]+|[)\s]+$/g, "").trim();
        const uri = pdfAttKey
          ? buildZoteroOpenPdfURI(libPath, libId, pdfAttKey, {
              page: typeof pdfPageIdx === "number" ? pdfPageIdx + 1 : 1,
              annotation: pdfAnnoKey,
            })
          : buildZoteroSelectURI(libPath, libId, itemKey);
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

        const sourceLeaf = this.findLeafForElement(evt.target) || this.getActiveWorkspaceLeaf();

        // 0. ZotLit Clicking "🎨 Visual Book (Excalidraw): ..." Child Attachments!
        const zotlitRow = evt.target?.closest?.("li, a, button, [role='treeitem'], [role='row']");
        if (zotlitRow && !evt.target?.closest?.(".agy-litnote-jumpbar, .agy-zotlit-visual-btn")) {
          const rowTxt = (zotlitRow.textContent || "").trim();
          const rowHref =
            zotlitRow.getAttribute?.("href") ||
            zotlitRow.querySelector?.("a[href]")?.getAttribute?.("href") ||
            "";
          const isObsExcalidrawUri = /obsidian:\/\/open\?[^)\s]*excalidraw/i.test(rowHref);
          if (
            (isObsExcalidrawUri || rowTxt.includes("🎨 Visual Book") || /^VSA?\s+—\s+/i.test(rowTxt)) &&
            rowTxt.length < 220
          ) {
            const vbFile = this.findVisualBookByText(rowTxt, rowHref);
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
            const parsedUriLib = parseZoteroUriLibrary(attUri);
            const libId = parsedUriLib.libraryID || this.getZoteroLibraryId();
            const libPath = parsedUriLib.libPath === "groups" ? "groups" : this.getReaderLibPath(libId, null);
            if (attKey) {
              evt.preventDefault();
              evt.stopPropagation();
              if (evt.shiftKey) {
                launchOnHost(
                  buildZoteroOpenPdfURI(libPath, libId, attKey, { page: pageIdx + 1, annotation: annoKey })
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
            if (this.settings?.enableMediaRescuer !== false) {
              const info = inspectZoteroStorageDir(attKey);
              if (info.mediaPath) {
                evt.preventDefault();
                evt.stopPropagation();
                launchOnHost(info.mediaPath);
                new Notice(`🎧 Opened media in system media player: ${path.basename(info.mediaPath)}`);
                return;
              }
              if (info.htmlPath) {
                evt.preventDefault();
                evt.stopPropagation();
                launchOnHost(info.htmlPath);
                new Notice(`🌐 Opened Zotero HTML snapshot in system browser: ${path.basename(info.htmlPath)}`);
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

        // B1. Smart zotero://open-pdf/(library|groups/<ID>)/items/<ATT_KEY>?page=<P>&annotation=<ANNO_KEY> routing!
        // Works seamlessly for personal libraries, Zotero Group Libraries, and repaired OneNote http://zotero:// links!
        const pdfMatch = href.match(/zotero:\/\/open-pdf\/(?:library|groups\/(\d+)|[^/]+)\/items\/([A-Z0-9]{8})(?:\?([^\s#]+))?/i);
        if (pdfMatch) {
          const targetLibId = pdfMatch[1] || this.getZoteroLibraryId();
          const attKey = pdfMatch[2].toUpperCase();
          const info = inspectZoteroStorageDir(attKey);
          if (this.settings?.enableMediaRescuer !== false && info.mediaPath) {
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
          const qs = new URLSearchParams(pdfMatch[3] || "");
          const annoId = qs.get("annotation") || "";
          const pageNum = parseInt(qs.get("page") || "1", 10);
          const navObj = annoId
            ? { annotationID: annoId.toUpperCase() }
            : { position: { pageIndex: Math.max(0, pageNum - 1) } };
          evt.preventDefault();
          evt.stopPropagation();
          await this.openZotFlowReader(targetLibId, attKey, navObj, sourceLeaf);
          if (wasHttpMangled) new Notice(`📄 Opened OneNote Zotero PDF link at p. ${pageNum}!`);
          return;
        }

        // B2. Clicking a Zotero Child Note in ZotLit (zotero://note/u/<KEY>/ or zotero://note/g/<GROUP_ID>/<KEY>/) -> Autonomous Standalone Tab!
        const noteUriMatch = href.match(/zotero:\/\/note\/(?:g\/(\d+)|[^/]+)\/([A-Z0-9]{8})/i);
        if (noteUriMatch) {
          const targetLibId = noteUriMatch[1] || this.getZoteroLibraryId();
          const noteKey = noteUriMatch[2].toUpperCase();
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
          await this.openZotFlowNoteEditor(targetLibId, noteKey);
          this.scrollStandaloneNoteToHint(noteKey, secHint, contextHeading);
          return;
        }

        const keyMatch = href.match(/zotero:\/\/(?:select|open|open-pdf)\/(?:library|groups\/\d+|[^/]+)\/items\/([A-Z0-9]{8})/i);
        const keyUp = keyMatch ? keyMatch[1].toUpperCase() : null;
        if (!keyUp) return;

        if (this.settings?.enableMediaRescuer !== false) {
          const mediaPath = findMediaInZoteroStorage(keyUp);
          if (mediaPath) {
            evt.preventDefault();
            evt.stopPropagation();
            launchOnHost(mediaPath);
            new Notice(`🎧 Opened media in system media player: ${path.basename(mediaPath)}`);
            return;
          }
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
          const fmLibId = String(fm["library-id"] || fm["libraryID"] || this.getZoteroLibraryId() || "0").trim() || "0";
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
            setObsTip(pb, "Open PDF in Adjacent Split / Tab");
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
            setObsTip(vb, `Open ${vbooks.artwork.basename}`);
            vb.addEventListener("click", () => this.app.workspace.getLeaf("tab").openFile(vbooks.artwork));
            bar.appendChild(vb);
          }
          if (vbooks.classic) {
            const cb = document.createElement("button");
            cb.className = "agy-jump-pill";
            cb.textContent = "📋 Classic Card";
            setObsTip(cb, `Open ${vbooks.classic.basename}`);
            cb.addEventListener("click", () => this.app.workspace.getLeaf("tab").openFile(vbooks.classic));
            bar.appendChild(cb);
          }
          if (zItemLink) {
            const zb = document.createElement("button");
            zb.className = "agy-jump-pill is-zlink";
            zb.textContent = "🔗 Copy Z-Link";
            setObsTip(zb, "Copy Z-Link for cursor line or PDF/Item (Ctrl+Shift+Z)");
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
            setObsTip(ob, `Open ${litFile.basename} overview`);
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
              setObsTip(p, `Click: Open autonomous tab for note ${nb.key} (Alt+Click: scroll inside overview)`);
              p.addEventListener("click", (e) => {
                if (e.altKey && !activeStandaloneNoteKey) {
                  this.scrollToLineInMarkdownLeaf(leaf, nb.line);
                } else if (this.getZotFlow()) {
                  this.openZotFlowNoteEditor(fmLibId, nb.key);
                } else {
                  window.open(`obsidian://zotflow?type=open-item-note&libraryID=${fmLibId}&key=${nb.key}`);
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

        // B. Unified ZotLit Action Bar via ZotLitAdapter (structural selectors + fallback)
        if (this.settings?.enableZotLitActionBar !== false && this.zlAdapter) {
          const containers = this.zlAdapter.findItemDetailActionContainers(document);
          for (const hit of containers) {
            const { parentBar, anchorBtn, citekey, itemKey } = hit;
            if (!parentBar) continue;
            const sig = `${itemKey || ""}:${citekey || ""}`;
            const existing = parentBar.querySelector(".bridge-zotlit-actionbar");
            if (existing && existing.getAttribute("data-sig") === sig) continue;
            if (existing) existing.remove();
            // Clean up legacy v2.9 single button if present
            parentBar.querySelectorAll(".agy-zotlit-visual-btn").forEach((n) => n.remove());
            if (!citekey && !itemKey) continue;

            const bar = document.createElement("span");
            bar.className = "bridge-zotlit-actionbar";
            bar.setAttribute("data-sig", sig);

            const resolvedLit =
              (itemKey ? findLitFileByZoteroParentKey(itemKey) : null) ||
              (citekey
                ? this.app.vault.getMarkdownFiles().find(
                    (f) =>
                      this.isLitNotePath(f.path) &&
                      (f.basename.toLowerCase() === `@${citekey.toLowerCase()}` ||
                        f.basename.toLowerCase() === citekey.toLowerCase())
                  )
                : null);

            const pdfBtn = document.createElement("button");
            pdfBtn.type = "button";
            pdfBtn.className = "bridge-zotlit-btn";
            pdfBtn.textContent = "📄 ZotFlow Reader";
            setObsTip(pdfBtn, "Open PDF attachment in ZotFlow's embedded Zotero 7 Reader");
            pdfBtn.addEventListener("click", async (e) => {
              e.preventDefault();
              e.stopPropagation();
              await this.openZotLitItemInZotFlowReader({ itemKey, citekey, litFile: resolvedLit });
            });
            bar.appendChild(pdfBtn);

            const noteBtn = document.createElement("button");
            noteBtn.type = "button";
            noteBtn.className = "bridge-zotlit-btn";
            noteBtn.textContent = "📝 + Child Note";
            setObsTip(noteBtn, "Create a new Zotero child note for this item");
            noteBtn.addEventListener("click", async (e) => {
              e.preventDefault();
              e.stopPropagation();
              await this.createChildNoteForZotLitContext({ itemKey, citekey, litFile: resolvedLit });
            });
            bar.appendChild(noteBtn);

            const vbooks = citekey ? this.findVisualBooksForCitekey(citekey) : { artwork: null, classic: null };
            if (vbooks.artwork) {
              const vBtn = document.createElement("button");
              vBtn.type = "button";
              vBtn.className = "agy-zotlit-visual-btn";
              vBtn.setAttribute("data-ck", citekey);
              vBtn.textContent = "🎨 Visual Book";
              setObsTip(vBtn, `Open Artwork Visual Book (${vbooks.artwork.basename})`);
              vBtn.addEventListener("click", (e) => {
                e.preventDefault();
                e.stopPropagation();
                this.app.workspace.getLeaf("tab").openFile(vbooks.artwork);
              });
              bar.appendChild(vBtn);
            }

            if (anchorBtn && anchorBtn.parentElement === parentBar) {
              parentBar.insertBefore(bar, anchorBtn.nextSibling);
            } else {
              parentBar.appendChild(bar);
            }
          }
        }
      } finally {
        this._decoratingLitNotes = false;
      }
    };

    setTimeout(() => {
      this.trackNoteLeaf(this.getActiveWorkspaceLeaf());
      dedupZotFlowTreeLeaves();
      this.attachToZotFlowReaders();
      this.decorateActiveLitNoteAndZotLit();
    }, 800);

    this.runSafeFeature("ProtocolSyncGuard", "enableProtocolSyncGuard", () => {
      this.installZotFlowProtocolSyncGuard();
    });

    this.setupAutoSyncHeartbeat();
    this.setupReaderContextDrawerFeature();
    this.setupAnnotationSearchFeature();
    this.setupUnderlineGuardFeature();
    this.setupZotLitActionBarFeature();
    this.registerWithSuiteRegistry();

    this.addSettingTab(new ZotLitZotFlowBridgeSettingTab(this.app, this));
  }

  registerWithSuiteRegistry() {
    if (typeof window === "undefined") return;
    if (!window.__researcherSuiteRegistry) {
      const plugins = new Map();
      const registerPlugin = (entry) => {
        if (entry && entry.id) plugins.set(entry.id, entry);
        return entry;
      };
      const unregisterPlugin = (id) => plugins.delete(id);
      const getPlugin = (id) => plugins.get(id) || null;
      const listPlugins = () => Array.from(plugins.values());
      window.__researcherSuiteRegistry = {
        registerPlugin,
        unregisterPlugin,
        getPlugin,
        listPlugins,
        register: registerPlugin,
        unregister: unregisterPlugin,
        list: listPlugins,
      };
    }
    const reg = window.__researcherSuiteRegistry;
    const registerFn = reg.registerPlugin || reg.register;
    if (typeof registerFn !== "function") return;
    const ver = this.manifest?.version || "3.1.1";
    registerFn.call(reg, {
      id: "zotlit-zotflow-bridge",
      name: "ZotLit + ZotFlow Bridge",
      layer: 0,
      version: ver,
      maintenanceFreeze: true,
      getHealth: () => ({
        id: "zotlit-zotflow-bridge",
        active: true,
        version: ver,
        maintenanceFreeze: true,
        successor: "taxonomy-zotero-sync",
        zotFlowPresent: Boolean(this.zfAdapter?.getPlugin?.()),
        zotLitPresent: Boolean(this.zlAdapter?.getPlugin?.()),
      }),
    });
  }

  // ===========================================================================
  // v3.0.0 M3: True Background ZotFlow Auto-Sync Heartbeat & Status-Bar Sync Pill
  // ===========================================================================
  getEffectiveAutoSyncIntervalMs() {
    const customMin = Number(this.settings?.autoSyncIntervalMinutes) || 0;
    const zfMin = this.zfAdapter?.getSyncConfig?.().syncInterval || 0;
    const chosenMin = customMin > 0 ? customMin : zfMin > 0 ? zfMin : 15;
    return Math.max(2, chosenMin) * 60 * 1000;
  }

  setupAutoSyncHeartbeat() {
    this._lastEditorKeystrokeAt = 0;
    this._heartbeatSyncing = false;
    this._lastHeartbeatSyncedAt = 0;

    // Lightweight typing detector so scheduled sync never interrupts active editing
    this.registerDomEvent(
      document,
      "keydown",
      (evt) => {
        if (evt.target?.closest?.(".cm-editor, textarea, input, [contenteditable='true']")) {
          this._lastEditorKeystrokeAt = Date.now();
        }
      },
      true
    );

    this.addCommand({
      id: "trigger-zotflow-sync-now",
      name: "Bridge: Sync ZotFlow Libraries Now",
      callback: () => this.triggerBackgroundZotFlowSync("manual"),
    });

    // Always install crisp Status Bar Pill (clicking triggers manual sync)
    try {
      this._syncStatusBarItem = this.addStatusBarItem();
      this._syncStatusBarItem.addClass("bridge-sync-status-item");
      this._syncPillEl = this._syncStatusBarItem.createSpan({ cls: "bridge-sync-pill" });
      this._syncDotEl = this._syncPillEl.createSpan({ cls: "bridge-sync-dot", text: "●" });
      this._syncLabelEl = this._syncPillEl.createSpan({ cls: "bridge-sync-label", text: "ZotFlow" });
      this._syncPillEl.addEventListener("click", (e) => {
        e.preventDefault();
        this.triggerBackgroundZotFlowSync("manual");
      });
    } catch (_) {}

    this.refreshAutoSyncHeartbeat();

    // Polite 30s tick refreshes relative age pill and triggers opt-in heartbeat when due
    this.registerInterval(
      window.setInterval(() => {
        this._onHeartbeatTick();
      }, 30000)
    );
    window.setTimeout(() => this.updateSyncStatusPill(), 1200);
  }

  refreshAutoSyncHeartbeat() {
    const enabled = Boolean(this.settings?.enableAutoSyncHeartbeat);
    const intervalMin = Math.round(this.getEffectiveAutoSyncIntervalMs() / 60000);
    this.setFeatureHealth(
      "AutoSyncHeartbeat",
      enabled ? "healthy" : "disabled",
      enabled
        ? `Opt-in background sync every ${intervalMin}m (pauses when offline/typing)`
        : "Opt-in timer paused (status-bar manual sync pill active)"
    );
    this.updateSyncStatusPill();
  }

  async updateSyncStatusPill(overrideState = null) {
    if (!this._syncPillEl || !this._syncDotEl || !this._syncLabelEl) return;
    const isOffline = typeof navigator !== "undefined" && navigator.onLine === false;
    const hasZotFlow = Boolean(this.zfAdapter?.getPlugin?.());
    const syncCmd = this.zfAdapter?.resolveCommandId?.("zotflow:sync-all-libraries", /^zotflow:.*sync/i);

    let state = overrideState;
    let label = "";
    let dotColor = "#94A3B8";
    let tooltip = "";

    const libId = this.getZoteroLibraryId();
    let syncedAt = this._lastHeartbeatSyncedAt || 0;
    if (hasZotFlow && libId && libId !== "0") {
      try {
        const meta = await this.zfAdapter.getLibraryMeta(libId);
        if (meta?.syncedAt) {
          const parsed = Date.parse(String(meta.syncedAt));
          if (Number.isFinite(parsed) && parsed > syncedAt) syncedAt = parsed;
        }
      } catch (_) {}
    }

    if (state === "syncing" || this._heartbeatSyncing) {
      state = "syncing";
      dotColor = "#2EA8E5";
      label = "↻ Syncing…";
      tooltip = "ZotFlow library sync in progress…";
    } else if (isOffline) {
      state = "offline";
      dotColor = "#94A3B8";
      label = "ZotFlow Offline";
      tooltip = "Offline — background sync paused. Click to retry when online.";
    } else if (hasZotFlow && syncCmd) {
      state = "synced";
      dotColor = "#22C55E";
      const age = formatRelativeSyncAge(syncedAt);
      label = age ? `ZotFlow Synced · ${age}` : "ZotFlow Ready";
      const hb = this.settings?.enableAutoSyncHeartbeat
        ? `Background heartbeat: every ${Math.round(this.getEffectiveAutoSyncIntervalMs() / 60000)}m`
        : "Background heartbeat: OFF (enable in Bridge Settings)";
      const lastStr = syncedAt ? new Date(syncedAt).toLocaleString() : "unknown";
      tooltip = `Last sync: ${lastStr}\n${hb}\nClick to sync ZotFlow libraries now.`;
    } else {
      const api = await this.waterfall.checkLocalApiHealth(false);
      if (api.ok) {
        state = "fallback";
        dotColor = "#F59E0B";
        label = "Local API Fallback";
        tooltip = "ZotFlow not detected — Zotero 7 Local API (localhost:23119) Tier 2 active.";
      } else {
        state = "idle";
        dotColor = "#94A3B8";
        label = "Bridge Idle";
        tooltip = "ZotFlow and Zotero Local API are offline. Click to check again.";
      }
    }

    this._syncPillEl.setAttribute("data-state", state);
    setObsTip(this._syncPillEl, tooltip, "top");
    this._syncDotEl.style.color = dotColor;
    this._syncLabelEl.textContent = label;
  }

  async triggerBackgroundZotFlowSync(reason = "manual") {
    if (this._heartbeatSyncing) return false;
    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      if (reason === "manual") new Notice("Cannot sync ZotFlow while offline.");
      await this.updateSyncStatusPill("offline");
      return false;
    }
    const syncCmd = this.zfAdapter?.resolveCommandId?.("zotflow:sync-all-libraries", /^zotflow:.*sync/i);
    if (!syncCmd) {
      if (reason === "manual") {
        const api = await this.waterfall.checkLocalApiHealth(true);
        new Notice(
          api.ok
            ? "ZotFlow sync command unavailable — using Zotero 7 Local API fallback."
            : "ZotFlow sync command not found — verify ZotFlow is enabled."
        );
      }
      await this.updateSyncStatusPill();
      return false;
    }

    this._heartbeatSyncing = true;
    await this.updateSyncStatusPill("syncing");
    try {
      const res = await this.zfAdapter.executeCommand("zotflow:sync-all-libraries", /^zotflow:.*sync/i);
      if (res.ok) {
        this._lastHeartbeatSyncedAt = Date.now();
        this._zotflowLastSyncTriggerAt = this._lastHeartbeatSyncedAt;
      }
      await new Promise((r) => window.setTimeout(r, 1500));
      return res.ok;
    } catch (_) {
      return false;
    } finally {
      this._heartbeatSyncing = false;
      await this.updateSyncStatusPill();
    }
  }

  async _onHeartbeatTick() {
    await this.updateSyncStatusPill();
    if (!this.settings?.enableAutoSyncHeartbeat) return;
    if (this._heartbeatSyncing) return;
    if (typeof navigator !== "undefined" && navigator.onLine === false) return;
    if (
      this.settings?.autoSyncPauseWhileTyping !== false &&
      this._lastEditorKeystrokeAt &&
      Date.now() - this._lastEditorKeystrokeAt < 15000
    ) {
      return;
    }

    const libId = this.getZoteroLibraryId();
    let lastSyncedMs = this._lastHeartbeatSyncedAt || 0;
    try {
      const meta = await this.zfAdapter.getLibraryMeta(libId);
      if (meta?.syncedAt) {
        const parsed = Date.parse(String(meta.syncedAt));
        if (Number.isFinite(parsed) && parsed > lastSyncedMs) lastSyncedMs = parsed;
      }
    } catch (_) {}

    const intervalMs = this.getEffectiveAutoSyncIntervalMs();
    if (Date.now() - lastSyncedMs >= intervalMs) {
      await this.triggerBackgroundZotFlowSync("heartbeat");
    }
  }

  // ===========================================================================
  // v3.0.0 M5: Collapsible Right-Side PDF Reader Context Drawer
  // ===========================================================================
  setupReaderContextDrawerFeature() {
    this.addCommand({
      id: "toggle-reader-context-drawer",
      name: "Bridge: Toggle PDF Reader Context Drawer",
      callback: () => {
        const cur = this.getActiveWorkspaceLeaf();
        const leaf =
          cur?.view?.getViewType?.() === ZF_READER_VIEW
            ? cur
            : this.app.workspace.getLeavesOfType(ZF_READER_VIEW)[0] || null;
        if (!leaf) {
          new Notice("Open a ZotFlow PDF Reader tab first.");
          return;
        }
        this.toggleReaderContextDrawer(leaf);
      },
    });

    this.runSafeFeature("ReaderContextDrawer", "enableReaderContextDrawer", () => {
      return () => {
        document.querySelectorAll(".bridge-reader-drawer, .bridge-drawer-toggle-btn").forEach((el) => el.remove());
        document.querySelectorAll(".bridge-has-drawer").forEach((el) => el.classList.remove("bridge-has-drawer"));
      };
    });
  }

  toggleReaderContextDrawer(leaf, forceOpen = null) {
    const container = leaf?.view?.containerEl;
    if (!container) return;
    const drawer = container.querySelector(".bridge-reader-drawer");
    const content = container.querySelector(".view-content");
    if (!drawer || !content) {
      this.attachReaderContextDrawer(leaf, true);
      return;
    }
    const nextOpen = forceOpen !== null ? Boolean(forceOpen) : !drawer.classList.contains("is-open");
    drawer.classList.toggle("is-open", nextOpen);
    content.classList.toggle("bridge-has-drawer", nextOpen);
    const toggleBtn = container.querySelector(".bridge-drawer-toggle-btn");
    if (toggleBtn) toggleBtn.classList.toggle("is-active", nextOpen);
    this.settings.readerContextDrawerOpen = nextOpen;
    this.saveSettings().catch(() => {});
    if (nextOpen) {
      this.hydrateReaderContextDrawer(leaf, drawer);
    }
  }

  attachReaderContextDrawer(leaf, openImmediately = false) {
    if (!leaf || leaf.view?.getViewType?.() !== ZF_READER_VIEW) return;
    const container = leaf.view?.containerEl;
    if (!container) return;
    if (this.settings?.enableReaderContextDrawer === false) {
      container.querySelectorAll(".bridge-reader-drawer, .bridge-drawer-toggle-btn").forEach((el) => el.remove());
      container.querySelector(".view-content")?.classList?.remove("bridge-has-drawer");
      return;
    }

    const actionsBar = container.querySelector(".view-actions");
    if (actionsBar && !actionsBar.querySelector(".bridge-drawer-toggle-btn")) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "clickable-icon view-action bridge-drawer-toggle-btn";
      btn.textContent = "📑 Info";
      setObsTip(btn, "Toggle Zotero Context Drawer (Metadata · Child Notes · Visual Books · Tags · Related)", "bottom");
      btn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        this.toggleReaderContextDrawer(leaf);
      });
      actionsBar.insertBefore(btn, actionsBar.firstChild);
    }

    const viewContent = container.querySelector(".view-content");
    if (!viewContent) return;

    let drawer = viewContent.querySelector(".bridge-reader-drawer");
    const ctx = this.buildReaderCtx(leaf);
    const ctxSig = `${ctx.libraryID}:${ctx.attachmentKey}:${ctx.parentKey}`;

    if (!drawer) {
      drawer = document.createElement("aside");
      drawer.className = "bridge-reader-drawer";
      viewContent.appendChild(drawer);
    }

    const shouldOpen = openImmediately || Boolean(this.settings?.readerContextDrawerOpen);
    drawer.classList.toggle("is-open", shouldOpen);
    viewContent.classList.toggle("bridge-has-drawer", shouldOpen);
    const toggleBtn = container.querySelector(".bridge-drawer-toggle-btn");
    if (toggleBtn) toggleBtn.classList.toggle("is-active", shouldOpen);

    if (shouldOpen && drawer.getAttribute("data-ctx-sig") !== ctxSig) {
      this.hydrateReaderContextDrawer(leaf, drawer);
    }
  }

  async hydrateReaderContextDrawer(leaf, drawerEl) {
    if (!leaf || !drawerEl) return;
    const ctx = this.buildReaderCtx(leaf);
    const ctxSig = `${ctx.libraryID}:${ctx.attachmentKey}:${ctx.parentKey}`;
    drawerEl.setAttribute("data-ctx-sig", ctxSig);
    drawerEl.textContent = "";

    const hdr = drawerEl.createDiv({ cls: "bridge-drawer-header" });
    hdr.createSpan({ cls: "bridge-drawer-title", text: "📑 Item Context" });
    const hdrActions = hdr.createDiv({ cls: "bridge-drawer-hdr-actions" });

    const refreshBtn = hdrActions.createEl("button", { text: "↻", cls: "bridge-drawer-icon-btn" });
    setObsTip(refreshBtn, "Refresh context");
    refreshBtn.addEventListener("click", () => {
      drawerEl.removeAttribute("data-ctx-sig");
      this.hydrateReaderContextDrawer(leaf, drawerEl);
    });
    const closeBtn = hdrActions.createEl("button", { text: "✕", cls: "bridge-drawer-icon-btn" });
    setObsTip(closeBtn, "Collapse drawer");
    closeBtn.addEventListener("click", () => this.toggleReaderContextDrawer(leaf, false));

    const body = drawerEl.createDiv({ cls: "bridge-drawer-body" });
    body.createDiv({ cls: "bridge-drawer-muted", text: "Loading item context…" });

    let parentKey = ctx.parentKey;
    if (!parentKey && ctx.attachmentKey) {
      const attRec = await this.waterfall.getItem(ctx.libraryID, ctx.attachmentKey, ctx.libPath);
      if (attRec?.parentItem) parentKey = attRec.parentItem;
    }

    const bundle = parentKey
      ? await this.waterfall.getParentBundle(ctx.libraryID, parentKey, ctx.libPath)
      : { item: null, childNotes: [], attachments: [], annotations: [], sourceTier: "none" };
    const item = bundle.item;
    const litFile = ctx.litFile || (parentKey ? this.findLitFileByZoteroParentKey?.(parentKey) : null);

    body.empty();

    // 1. Metadata & Abstract
    const metaSec = body.createDiv({ cls: "bridge-drawer-section" });
    const metaHead = metaSec.createDiv({ cls: "bridge-drawer-sec-head" });
    metaHead.createSpan({ text: "Metadata" });
    if (bundle.sourceTier && bundle.sourceTier !== "none") {
      metaHead.createSpan({
        cls: "bridge-drawer-tier-badge",
        text: bundle.sourceTier === "idb" ? "IDB" : bundle.sourceTier === "local-api" ? "Local API" : "Vault",
      });
    }
    metaSec.createDiv({ cls: "bridge-drawer-item-title", text: item?.title || ctx.authorYear || "PDF Document" });
    const subParts = [];
    if (item?.creators?.length) {
      const names = item.creators
        .slice(0, 3)
        .map((c) => (typeof c === "string" ? c : c.lastName || c.name || ""))
        .filter(Boolean);
      if (names.length) subParts.push(names.join(", ") + (item.creators.length > 3 ? " et al." : ""));
    }
    if (item?.date) {
      const ym = String(item.date).match(/(?:18|19|20|21)\d{2}/);
      subParts.push(ym ? ym[0] : item.date);
    }
    if (item?.publicationTitle) subParts.push(item.publicationTitle);
    if (subParts.length) {
      metaSec.createDiv({ cls: "bridge-drawer-meta-line", text: subParts.join(" · ") });
    }
    if (item?.DOI) {
      const doiRow = metaSec.createDiv({ cls: "bridge-drawer-meta-line" });
      const cleanDoi = String(item.DOI).replace(/^https?:\/\/doi\.org\//i, "").trim();
      const doiLink = doiRow.createEl("a", {
        text: `DOI: ${cleanDoi}`,
        href: `https://doi.org/${encodeURIComponent(cleanDoi)}`,
        cls: "bridge-drawer-link",
      });
      doiLink.addEventListener("click", (e) => {
        e.preventDefault();
        this.launchOnHost?.(`https://doi.org/${encodeURIComponent(cleanDoi)}`);
      });
    }
    if (item?.abstractNote) {
      const det = metaSec.createEl("details", { cls: "bridge-drawer-abstract" });
      det.createEl("summary", { text: "Abstract" });
      det.createEl("p", { text: item.abstractNote });
    }

    // 2. Sibling Child Notes + 1-Click "+ New Child Note" straight from the PDF Reader!
    const notesSec = body.createDiv({ cls: "bridge-drawer-section" });
    const notesHead = notesSec.createDiv({ cls: "bridge-drawer-sec-head" });
    notesHead.createSpan({ text: `Child Notes (${bundle.childNotes.length})` });
    const newNoteBtn = notesHead.createEl("button", {
      text: "+ New Child Note",
      cls: "bridge-drawer-cta-btn",
    });
    setObsTip(newNoteBtn, "Create a new Zotero child note for this item directly from the PDF Reader");
    newNoteBtn.addEventListener("click", async (e) => {
      e.preventDefault();
      newNoteBtn.disabled = true;
      newNoteBtn.textContent = "Creating…";
      try {
        const res = await this.zfAdapter.createChildNoteForItem(ctx.libraryID, parentKey, litFile);
        if (res.ok) {
          new Notice("📝 Created new Zotero child note!");
          window.setTimeout(() => {
            drawerEl.removeAttribute("data-ctx-sig");
            this.hydrateReaderContextDrawer(leaf, drawerEl);
          }, 900);
        } else {
          new Notice(
            res.reason === "source-note-missing"
              ? "Generate/sync the parent literature note in ZotFlow first to create child notes."
              : "Could not create child note via ZotFlow — opening item in Zotero Desktop."
          );
          if (parentKey && res.reason !== "source-note-missing") {
            this.launchOnHost?.(buildZoteroSelectURI(ctx.libPath, ctx.libraryID, parentKey));
          }
        }
      } finally {
        newNoteBtn.disabled = false;
        newNoteBtn.textContent = "+ New Child Note";
      }
    });

    if (bundle.childNotes.length === 0) {
      notesSec.createDiv({ cls: "bridge-drawer-muted", text: "No child notes yet." });
    } else {
      const list = notesSec.createDiv({ cls: "bridge-drawer-list" });
      bundle.childNotes.forEach((cn, idx) => {
        const preview = plainMarkdownLine(cn.noteHtml || cn.title || "").slice(0, 72) || `Child Note ${idx + 1}`;
        const btn = list.createEl("button", { text: `📝 ${preview}`, cls: "bridge-drawer-item-btn" });
        setObsTip(btn, `Open standalone Zotero child note (${cn.key})`);
        btn.addEventListener("click", () => {
          this.openZotFlowNoteEditor(cn.libraryID || ctx.libraryID, cn.key);
        });
      });
    }

    // 3. Linked Visual Books & Parent Literature Note
    const fm = litFile ? this.app.metadataCache?.getFileCache?.(litFile)?.frontmatter || {} : {};
    const citekey = String(fm.citekey || fm.citationKey || (litFile ? litFile.basename.replace(/^@/, "") : "")).trim();
    const vbooks = citekey ? this.findVisualBooksForCitekey(citekey) : { artwork: null, classic: null };
    if (litFile || vbooks.artwork || vbooks.classic) {
      const vbSec = body.createDiv({ cls: "bridge-drawer-section" });
      vbSec.createDiv({ cls: "bridge-drawer-sec-head", text: "Vault & Visual Books" });
      const vbList = vbSec.createDiv({ cls: "bridge-drawer-list" });
      if (litFile) {
        const ovBtn = vbList.createEl("button", { text: `📄 Overview: ${litFile.basename}`, cls: "bridge-drawer-item-btn" });
        ovBtn.addEventListener("click", () => this.app.workspace.getLeaf("tab").openFile(litFile));
      }
      if (vbooks.artwork) {
        const ab = vbList.createEl("button", {
          text: `🎨 Visual Book: ${vbooks.artwork.basename}`,
          cls: "bridge-drawer-item-btn is-visual",
        });
        ab.addEventListener("click", () => this.app.workspace.getLeaf("tab").openFile(vbooks.artwork));
      }
      if (vbooks.classic) {
        const cb = vbList.createEl("button", {
          text: `📋 Classic Card: ${vbooks.classic.basename}`,
          cls: "bridge-drawer-item-btn",
        });
        cb.addEventListener("click", () => this.app.workspace.getLeaf("tab").openFile(vbooks.classic));
      }
    }

    // 4. Zotero Tags
    const tags = Array.isArray(item?.tags) ? item.tags : [];
    const tagsSec = body.createDiv({ cls: "bridge-drawer-section" });
    tagsSec.createDiv({ cls: "bridge-drawer-sec-head", text: `Zotero Tags (${tags.length})` });
    if (tags.length === 0) {
      tagsSec.createDiv({ cls: "bridge-drawer-muted", text: "No Zotero tags on this item." });
    } else {
      const pillWrap = tagsSec.createDiv({ cls: "bridge-drawer-tags" });
      tags.slice(0, 30).forEach((t) => {
        pillWrap.createSpan({ cls: "bridge-drawer-tag-pill", text: `#${t}` });
      });
    }

    // 5. Related Items (dc:relation)
    const relKeys = Array.isArray(item?.relatedKeys) ? item.relatedKeys : [];
    const relSec = body.createDiv({ cls: "bridge-drawer-section" });
    relSec.createDiv({ cls: "bridge-drawer-sec-head", text: `Related Items (${relKeys.length})` });
    if (relKeys.length === 0) {
      relSec.createDiv({ cls: "bridge-drawer-muted", text: "No dc:relation links on this item." });
    } else {
      const relList = relSec.createDiv({ cls: "bridge-drawer-list" });
      for (const rk of relKeys.slice(0, 15)) {
        const relItem = await this.waterfall.getItem(ctx.libraryID, rk, ctx.libPath);
        const relLit = this.findLitFileByZoteroParentKey?.(rk) || null;
        const label = relItem?.title || relLit?.basename || `Item ${rk}`;
        const rb = relList.createEl("button", { text: `🔗 ${label.slice(0, 72)}`, cls: "bridge-drawer-item-btn" });
        setObsTip(rb, `Open related item ${rk}`);
        rb.addEventListener("click", () => {
          if (relLit) {
            this.app.workspace.getLeaf("tab").openFile(relLit);
          } else {
            this.launchOnHost?.(buildZoteroSelectURI(ctx.libPath, ctx.libraryID, rk));
          }
        });
      }
    }
  }

  // ===========================================================================
  // v3.0.0 M6: Instant Annotation Search, Colored-Underline Guard & ZotLit Action Bar
  // ===========================================================================
  setupAnnotationSearchFeature() {
    this._annotationSearchIndex = null;
    this.addCommand({
      id: "search-zotero-annotations",
      name: "Bridge: Search Zotero Annotations & Child Notes",
      hotkeys: [{ modifiers: ["Mod", "Shift"], key: "o" }],
      callback: () => {
        if (this.settings?.enableAnnotationSearch === false) {
          new Notice("Annotation Search is disabled in Bridge Settings.");
          return;
        }
        new BridgeAnnotationSearchModal(this.app, this).open();
      },
    });
    this.runSafeFeature("AnnotationSearch", "enableAnnotationSearch", () => {
      this.setFeatureHealth("AnnotationSearch", "healthy", "Ctrl+Shift+O instant search ready");
    });
  }

  setupUnderlineGuardFeature() {
    this._underlineCheckedNotes = new Set();
    this.addCommand({
      id: "restore-colored-underlines-active-note",
      name: "Bridge: Restore Colored Underlines in Active Zotero Note",
      callback: async () => {
        const leaf = this.getActiveWorkspaceLeaf();
        const res = await this.reconcileActiveNoteUnderlines(leaf, true);
        if (res.restoredCount > 0) {
          new Notice(`🎨 Restored ${res.restoredCount} colored underline(s) from Zotero!`);
        } else if (res.checked) {
          new Notice("No stripped colored underlines detected in this note.");
        } else {
          new Notice("Open a ZotFlow standalone child note tab to reconcile underline colors.");
        }
      },
    });

    this.runSafeFeature("UnderlineGuard", "enableUnderlineGuard", () => {
      const cleanups = [];

      // 1. Idempotent deferred wrap of ZotFlow convertService.html2md (survives late plugin load order)
      this.tryWrapZotFlowHtml2Md = () => {
        const zf = this.zfAdapter?.getPlugin?.();
        const conv = zf?.convertService;
        if (!conv || typeof conv.html2md !== "function" || conv._bridgeUnderlineWrapped) return false;
        const origHtml2Md = conv.html2md;
        conv._bridgeUnderlineWrapped = true;
        conv.html2md = async function (html, ...rest) {
          const md = await origHtml2Md.call(this, html, ...rest);
          try {
            if (typeof html === "string" && typeof md === "string" && html.includes("text-decoration-color")) {
              const spans = extractColoredUnderlinesFromHtml(html);
              if (spans.length) {
                return reconcileColoredUnderlinesInMarkdown(md, spans).markdown;
              }
            }
          } catch (_) {}
          return md;
        };
        cleanups.push(() => {
          try {
            conv.html2md = origHtml2Md;
            delete conv._bridgeUnderlineWrapped;
          } catch (_) {}
        });
        return true;
      };

      this.tryWrapZotFlowHtml2Md();
      this.app.workspace.onLayoutReady(() => {
        if (this.tryWrapZotFlowHtml2Md?.()) {
          this.setFeatureHealth("UnderlineGuard", "healthy", "html2md hook + Zotero API reconciliation active");
        }
      });

      // 2. Automatic reconciliation when opening a zotflow-note-editor-view tab (+ lazy html2md wrap)
      this.registerEvent(
        this.app.workspace.on("active-leaf-change", (leaf) => {
          if (this.settings?.enableUnderlineGuard === false) return;
          this.tryWrapZotFlowHtml2Md?.();
          if (leaf?.view?.getViewType?.() !== ZF_NOTE_VIEW) return;
          window.setTimeout(() => {
            this.reconcileActiveNoteUnderlines(leaf, false).catch(() => {});
          }, 450);
        })
      );

      this.setFeatureHealth(
        "UnderlineGuard",
        "healthy",
        cleanups.length ? "html2md hook + Zotero API reconciliation active" : "Zotero IDB / Local API reconciliation active"
      );

      return () => {
        for (const fn of cleanups) fn();
      };
    });
  }

  async reconcileActiveNoteUnderlines(leaf, force = false) {
    if (!leaf || leaf.view?.getViewType?.() !== ZF_NOTE_VIEW) {
      return { checked: false, restoredCount: 0 };
    }
    const st = leaf.view?.getState?.() || {};
    const noteItem = leaf.view?.noteItem || {};
    const noteKey = String(noteItem.key || st.noteKey || "").toUpperCase();
    const libId = String(noteItem.libraryID || st.libraryID || this.getZoteroLibraryId());
    if (!isZoteroKey(noteKey)) return { checked: false, restoredCount: 0 };

    const ed = this.getNoteEditorApi(leaf);
    if (!ed || typeof ed.getValue !== "function" || typeof ed.setValue !== "function") {
      return { checked: false, restoredCount: 0 };
    }
    const curMd = ed.getValue();
    if (!/<u(?:\s|>)/i.test(curMd)) {
      return { checked: true, restoredCount: 0 };
    }

    const sig = `${libId}:${noteKey}:${noteItem.version || 0}`;
    if (!force && this._underlineCheckedNotes?.has(sig)) {
      return { checked: true, restoredCount: 0 };
    }
    this._underlineCheckedNotes?.add(sig);

    const libPath = this.getReaderLibPath(libId, null);
    let noteRec = await this.waterfall.getItem(libId, noteKey, libPath);
    let rawHtml = noteRec?.noteHtml || "";
    // If Tier 1 IDB didn't retain text-decoration-color, try Tier 2 Zotero Local API directly
    if (!rawHtml.includes("text-decoration-color")) {
      const apiHealth = await this.waterfall.checkLocalApiHealth(false);
      if (apiHealth.ok) {
        const prefix = zoteroApiPrefix(libPath, libId);
        const res = await this.waterfall.fetchLocalApiJson(`${prefix}/items/${noteKey}`);
        if (res.ok && res.json?.data?.note) {
          rawHtml = String(res.json.data.note);
        }
      }
    }
    if (!rawHtml.includes("text-decoration-color")) {
      return { checked: true, restoredCount: 0 };
    }

    const colorSpans = extractColoredUnderlinesFromHtml(rawHtml);
    const { markdown, restoredCount } = reconcileColoredUnderlinesInMarkdown(curMd, colorSpans);
    if (restoredCount > 0 && markdown !== curMd) {
      const curPos = typeof ed.getCursor === "function" ? ed.getCursor() : null;
      ed.setValue(markdown);
      if (curPos && typeof ed.setCursor === "function") {
        try {
          ed.setCursor(curPos);
        } catch (_) {}
      }
      if (!force) {
        new Notice(`🎨 Preserved ${restoredCount} colored underline(s) from Zotero`);
      }
    }
    return { checked: true, restoredCount };
  }

  async openZotLitItemInZotFlowReader(ctx = {}) {
    const sourceLeaf = this.getActiveWorkspaceLeaf();
    let itemKey = String(ctx.itemKey || "").toUpperCase();
    const citekey = String(ctx.citekey || "").replace(/^@/, "").trim();
    const litFile =
      ctx.litFile ||
      (itemKey ? this.findLitFileByZoteroParentKey?.(itemKey) : null) ||
      (citekey
        ? this.app.vault.getMarkdownFiles().find(
            (f) =>
              this.isLitNotePath(f.path) &&
              (f.basename.toLowerCase() === `@${citekey.toLowerCase()}` ||
                f.basename.toLowerCase() === citekey.toLowerCase())
          )
        : null);

    let libId = String(ctx.libraryID || "");
    if (litFile) {
      const fm = this.app.metadataCache?.getFileCache?.(litFile)?.frontmatter || {};
      if (!itemKey) itemKey = String(fm["zotero-key"] || fm["zotero_key"] || "").toUpperCase();
      if (!libId && fm["library-id"]) libId = String(fm["library-id"]);
    }
    if (!libId) libId = this.getZoteroLibraryId();
    const libPath = ctx.libPath || this.getReaderLibPath(libId, litFile);

    // 1. Direct PDF attachment key supplied
    if (ctx.attachmentKey && isZoteroKey(String(ctx.attachmentKey).toUpperCase())) {
      await this.openZotFlowReader(libId, String(ctx.attachmentKey).toUpperCase(), ctx.navigation || null, sourceLeaf);
      return true;
    }

    // 2. Check lit note for open-attachment PDF link
    if (litFile) {
      try {
        const txt = await this.app.vault.cachedRead(litFile);
        const mPdf = txt.match(/\[[^\]]+\.pdf\]\(obsidian:\/\/zotflow\?type=open-attachment[^)]*key=([A-Z0-9]{8})\)/i);
        if (mPdf) {
          await this.openZotFlowReader(libId, mPdf[1].toUpperCase(), ctx.navigation || null, sourceLeaf);
          return true;
        }
      } catch (_) {}
    }

    // 3. Query 3-Tier Data Waterfall for parent item's PDF attachment
    if (isZoteroKey(itemKey)) {
      const bundle = await this.waterfall.getParentBundle(libId, itemKey, libPath);
      const pdfAtt = (bundle.attachments || []).find((a) =>
        /pdf/i.test(a.contentType || a.filename || a.title || "")
      );
      if (pdfAtt) {
        await this.openZotFlowReader(pdfAtt.libraryID || libId, pdfAtt.key, ctx.navigation || null, sourceLeaf);
        return true;
      }
      this.launchOnHost?.(buildZoteroSelectURI(libPath, libId, itemKey));
      new Notice("No local PDF attachment found — revealed item in Zotero Desktop.");
      return false;
    }

    new Notice("Could not resolve a PDF attachment for this ZotLit item.");
    return false;
  }

  async createChildNoteForZotLitContext(ctx = {}) {
    let itemKey = String(ctx.itemKey || "").toUpperCase();
    const citekey = String(ctx.citekey || "").replace(/^@/, "").trim();
    const litFile =
      ctx.litFile ||
      (itemKey ? this.findLitFileByZoteroParentKey?.(itemKey) : null) ||
      (citekey
        ? this.app.vault.getMarkdownFiles().find(
            (f) =>
              this.isLitNotePath(f.path) &&
              (f.basename.toLowerCase() === `@${citekey.toLowerCase()}` ||
                f.basename.toLowerCase() === citekey.toLowerCase())
          )
        : null);
    let libId = String(ctx.libraryID || "");
    if (litFile) {
      const fm = this.app.metadataCache?.getFileCache?.(litFile)?.frontmatter || {};
      if (!itemKey) itemKey = String(fm["zotero-key"] || fm["zotero_key"] || "").toUpperCase();
      if (!libId && fm["library-id"]) libId = String(fm["library-id"]);
    }
    if (!libId) libId = this.getZoteroLibraryId();
    const res = await this.zfAdapter.createChildNoteForItem(libId, itemKey, litFile);
    if (res.ok) {
      new Notice("📝 Created new Zotero child note!");
    } else {
      new Notice("Generate or sync the ZotFlow literature note first to create a child note.");
    }
  }

  setupZotLitActionBarFeature() {
    this.runSafeFeature("ZotLitActionBar", "enableZotLitActionBar", () => {
      const addStandardActions = (menu, ctx) => {
        if (!menu || typeof menu.addItem !== "function") return;
        menu.addSeparator();
        menu.addItem((item) => {
          item
            .setTitle("📄 Open in ZotFlow Reader")
            .onClick(() => this.openZotLitItemInZotFlowReader(ctx));
        });
        menu.addItem((item) => {
          item
            .setTitle("📝 + New Child Note (ZotFlow)")
            .onClick(() => this.createChildNoteForZotLitContext(ctx));
        });
        const vbooks = ctx.citekey ? this.findVisualBooksForCitekey(ctx.citekey) : { artwork: null, classic: null };
        if (vbooks.artwork) {
          menu.addItem((item) => {
            item
              .setTitle("🎨 Open Visual Book")
              .onClick(() => this.app.workspace.getLeaf("tab").openFile(vbooks.artwork));
          });
        }
      };

      this.zlAdapter.registerMenuHooks(this, {
        onItemMenu: (menu, _info, ctx) => {
          if (this.settings?.enableZotLitActionBar === false) return;
          addStandardActions(menu, ctx);
        },
        onAttachmentsMenu: (menu, _info, ctx) => {
          if (this.settings?.enableZotLitActionBar === false) return;
          const pdf = (ctx.attachments || []).find(
            (a) => a && (/pdf/i.test(a.contentType || a.filename || a.title || "") || isZoteroKey(String(a.key || "").toUpperCase()))
          );
          if (!pdf || !menu?.addItem) return;
          menu.addItem((item) => {
            item.setTitle("📄 Open in ZotFlow Reader (Adjacent Pane)").onClick(() =>
              this.openZotLitItemInZotFlowReader({
                attachmentKey: pdf.key,
                libraryID: pdf.groupID > 0 ? String(pdf.groupID) : ctx.libraryID,
                libPath: pdf.groupID > 0 ? "groups" : ctx.libPath,
              })
            );
          });
        },
        onAnnotationMenu: (menu, _info, ctx) => {
          if (this.settings?.enableZotLitActionBar === false) return;
          const first = (ctx.annotations || [])[0];
          if (!first || !menu?.addItem) return;
          const annoKey = String(first.key || first.id || "").toUpperCase();
          const attKey = String(first.parentItem || first.attachmentKey || "").toUpperCase();
          if (!isZoteroKey(annoKey)) return;
          menu.addItem((item) => {
            item.setTitle("📄 Spotlight Highlight in ZotFlow Reader").onClick(async () => {
              const libId = ctx.libraryID || this.getZoteroLibraryId();
              const resolvedAtt =
                attKey || (await this.resolveAnnotationToAttachmentKey(libId, annoKey, this.getActiveWorkspaceLeaf()));
              if (resolvedAtt) {
                await this.openZotFlowReader(libId, resolvedAtt, { annotationID: annoKey }, this.getActiveWorkspaceLeaf());
              }
            });
          });
        },
        onGraphMenu: (menu, _info, ctx) => {
          if (this.settings?.enableZotLitActionBar === false) return;
          addStandardActions(menu, ctx);
        },
      });

      // Debounced MutationObserver on ZotLit item-detail panes for intra-pane paper switches
      this._zotlitObservers = this._zotlitObservers || new Map();
      this._zotlitMutTimer = null;
      const attachZotLitPaneObservers = () => {
        if (typeof MutationObserver === "undefined" || this.settings?.enableZotLitActionBar === false) return;
        const hits = this.zlAdapter.findItemDetailActionContainers(document);
        for (const hit of hits) {
          const paneEl = hit.parentBar?.closest?.(".workspace-leaf-content") || hit.parentBar?.parentElement;
          if (!paneEl || this._zotlitObservers.has(paneEl)) continue;
          const obs = new MutationObserver(() => {
            if (this._zotlitMutTimer) window.clearTimeout(this._zotlitMutTimer);
            this._zotlitMutTimer = window.setTimeout(() => {
              this._zotlitMutTimer = null;
              this.decorateActiveLitNoteAndZotLit?.();
            }, 180);
          });
          obs.observe(paneEl, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-citekey", "data-item-key"] });
          this._zotlitObservers.set(paneEl, obs);
        }
      };
      this.app.workspace.onLayoutReady(() => attachZotLitPaneObservers());
      this.registerEvent(this.app.workspace.on("active-leaf-change", () => attachZotLitPaneObservers()));
      this.registerEvent(this.app.workspace.on("layout-change", () => attachZotLitPaneObservers()));

      this.setFeatureHealth(
        "ZotLitActionBar",
        this.zlAdapter.getPlugin() ? "healthy" : "fallback",
        this.zlAdapter.getPlugin()
          ? "ZotLit item/attachment/annotation/graph menu hooks + Action Bar active"
          : "ZotLit not installed (hooks ready)"
      );
      return () => {
        if (this._zotlitMutTimer) {
          window.clearTimeout(this._zotlitMutTimer);
          this._zotlitMutTimer = null;
        }
        if (this._zotlitObservers) {
          for (const obs of this._zotlitObservers.values()) {
            try {
              obs.disconnect();
            } catch (_) {}
          }
          this._zotlitObservers.clear();
        }
        document.querySelectorAll(".bridge-zotlit-actionbar").forEach((el) => el.remove());
      };
    });
  }

  // ===========================================================================
  // v3.0.0 Layer 4: Per-Feature Crash Isolation Sandbox
  // ===========================================================================
  setFeatureHealth(name, status, detail = "") {
    if (!this._featureHealth) this._featureHealth = new Map();
    const prev = this._featureHealth.get(name) || {};
    this._featureHealth.set(name, {
      name,
      settingKey: prev.settingKey || "",
      status,
      detail: String(detail || ""),
      error: status === "isolated" ? String(detail || "") : "",
      updatedAt: Date.now(),
    });
  }

  runSafeFeature(name, settingKey, fn) {
    if (!this._featureHealth) this._featureHealth = new Map();
    if (settingKey && this.settings && this.settings[settingKey] === false) {
      this._featureHealth.set(name, {
        name,
        settingKey,
        status: "disabled",
        detail: "Disabled in Settings",
        error: "",
        updatedAt: Date.now(),
      });
      return { ok: false, disabled: true };
    }
    try {
      const cleanup = fn();
      if (typeof cleanup === "function") {
        if (!Array.isArray(this._featureCleanups)) this._featureCleanups = [];
        this._featureCleanups.push(cleanup);
      }
      const existing = this._featureHealth.get(name);
      if (!existing || existing.status !== "fallback") {
        this._featureHealth.set(name, {
          name,
          settingKey: settingKey || "",
          status: "healthy",
          detail: existing?.detail || "Active",
          error: "",
          updatedAt: Date.now(),
        });
      }
      return { ok: true };
    } catch (err) {
      const msg = err?.message || String(err);
      console.warn(`[Bridge] Isolated feature "${name}" after upstream/runtime error:`, err);
      this._featureHealth.set(name, {
        name,
        settingKey: settingKey || "",
        status: "isolated",
        detail: msg,
        error: msg,
        updatedAt: Date.now(),
      });
      return { ok: false, isolated: true, error: err };
    }
  }


  // ===========================================================================
  // v2.7 -> v3.0 Shared ZotFlow / Workspace Utilities (routed via ZotFlowAdapter)
  // ===========================================================================
  getZotFlow() {
    return this.zfAdapter ? this.zfAdapter.getPlugin() : this.app.plugins?.plugins?.["zotflow"] || null;
  }

  getZoteroLibraryId() {
    const fallback = () => {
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
    };
    return this.zfAdapter ? this.zfAdapter.getDefaultLibraryId(fallback) : fallback();
  }

  getLitFolder() {
    return this.zfAdapter ? this.zfAdapter.getSourceNoteFolder() : "_Literature_Notes/";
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
    const ready = await this.ensureZotFlowItemReady(libraryID, key, { type: "open-attachment" });
    if (!ready.ok) return null;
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

  async openZotFlowNoteEditor(libraryID, noteKey, opts = {}) {
    const key = String(noteKey || "").toUpperCase();
    const ready = await this.ensureZotFlowItemReady(libraryID, key, {
      type: "open-item-note",
      minVersion: opts.minVersion || 0,
      forceCheck: Boolean(opts.forceCheck),
    });
    if (!ready.ok) return null;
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

  // =========================================================================
  // ZotFlow Auto-Sync Guard (prevents blank tabs / 'item not found' on stale cache)
  // =========================================================================
  async readZotFlowCacheState(libraryID, itemKey) {
    if (!this.zfAdapter) return { available: false, item: null, lib: null };
    return await this.zfAdapter.getItemAndLib(libraryID, itemKey);
  }

  async ensureZotFlowItemReady(libraryID, itemKey, opts = {}) {
    const zf = this.getZotFlow();
    if (!zf) return { ok: true, skipped: true };
    const libNum = Number(libraryID);
    const keyStr = String(itemKey || "").trim();
    const type = String(opts.type || "open-item-note");
    const minVersion = Number(opts.minVersion) || 0;
    const forceCheck = Boolean(opts.forceCheck);
    if (!Number.isFinite(libNum) || !keyStr) return { ok: true, skipped: true };

    const state = await this.readZotFlowCacheState(libNum, keyStr);
    if (!state.available) return { ok: true, skipped: true };

    const hasExpectedType = (it) => Boolean(it && (type !== "open-item-note" || it.itemType === "note"));
    const isFreshEnough = (it) => !minVersion || (Number(it?.version) || 0) >= minVersion;

    if (hasExpectedType(state.item) && isFreshEnough(state.item) && !forceCheck) {
      return { ok: true, synced: false, item: state.item };
    }

    const libsCfg = this.zfAdapter.getSyncConfig().librariesConfig;
    if (!state.item && libsCfg && Object.keys(libsCfg).length > 0 && !libsCfg[String(libNum)]) {
      new Notice(
        `Zotero library ${libNum} is not enabled in ZotFlow settings for this vault — enable it in ZotFlow Settings or open the matching vault.`,
        8000
      );
      return { ok: false, reason: "library-not-configured" };
    }

    if (this.settings?.autoSyncZotFlowOnMiss === false || this.settings?.enableProtocolSyncGuard === false) {
      return { ok: true, skipped: true };
    }

    const syncCmdId = this.zfAdapter.resolveCommandId("zotflow:sync-all-libraries", /^zotflow:.*sync/i);
    if (!syncCmdId) {
      return { ok: true, skipped: true };
    }

    const pendingKey = `${type}:${libNum}:${keyStr}`;
    if (!this._zotflowPendingSyncs) this._zotflowPendingSyncs = new Map();
    if (this._zotflowPendingSyncs.has(pendingKey)) {
      return await this._zotflowPendingSyncs.get(pendingKey);
    }

    const runWait = (async () => {
      const beforeSyncedAt = String(state.lib?.syncedAt || "");
      const beforeItemVersion = Number(state.lib?.itemVersion) || 0;
      const startedAt = Date.now();
      const maxWaitMs = 60000;
      const notice = new Notice("🔄 Syncing ZotFlow to fetch latest Zotero item…", 0);

      try {
        if (!this._zotflowLastSyncTriggerAt || startedAt - this._zotflowLastSyncTriggerAt > 15000) {
          this._zotflowLastSyncTriggerAt = startedAt;
          await this.zfAdapter.executeCommand("zotflow:sync-all-libraries", /^zotflow:.*sync/i);
        }

        let cur = state;
        while (Date.now() - startedAt < maxWaitMs) {
          await new Promise((r) => window.setTimeout(r, 400));
          cur = await this.readZotFlowCacheState(libNum, keyStr);
          if (hasExpectedType(cur.item) && isFreshEnough(cur.item)) {
            return { ok: true, synced: true, item: cur.item };
          }
          const syncedAtChanged = Boolean(cur.lib?.syncedAt && cur.lib.syncedAt !== beforeSyncedAt);
          const libVersionAdvanced = Boolean(
            cur.lib && Number(cur.lib.itemVersion) > beforeItemVersion && Date.now() - startedAt > 1200
          );
          if (syncedAtChanged || libVersionAdvanced) {
            await new Promise((r) => window.setTimeout(r, 250));
            cur = await this.readZotFlowCacheState(libNum, keyStr);
            break;
          }
          const elapsedSec = Math.floor((Date.now() - startedAt) / 1000);
          if (elapsedSec >= 3 && typeof notice.setMessage === "function") {
            notice.setMessage(`🔄 Syncing ZotFlow from Zotero… (${elapsedSec}s)`);
          }
        }

        if (hasExpectedType(cur.item)) {
          return { ok: true, synced: true, item: cur.item };
        }

        const didComplete = Boolean(cur.lib?.syncedAt && cur.lib.syncedAt !== beforeSyncedAt);
        if (didComplete) {
          new Notice(
            `Zotero item ${keyStr} was not found even after syncing ZotFlow — verify Zotero Sync has finished uploading this item.`,
            8000
          );
        } else {
          new Notice(
            `ZotFlow sync is still running or could not complete (check ZotFlow Activity Center / API key) — item ${keyStr} is not cached yet.`,
            8000
          );
        }
        return { ok: false, reason: didComplete ? "not-found-after-sync" : "sync-timeout" };
      } finally {
        try {
          notice.hide();
        } catch (_) {}
      }
    })();

    this._zotflowPendingSyncs.set(pendingKey, runWait);
    try {
      return await runWait;
    } finally {
      this._zotflowPendingSyncs.delete(pendingKey);
    }
  }

  installZotFlowProtocolSyncGuard() {
    const ph = this.app?.workspace?.protocolHandler;
    if (!ph || !ph.handlers || typeof ph.handlers.get !== "function") return;
    if (this._zotflowProtocolGuardInstalled) return;
    this._zotflowProtocolGuardInstalled = true;

    const wrapHandler = (origFn) => {
      if (typeof origFn !== "function" || origFn.__agyZotFlowWrapped) return origFn;
      const wrapped = async (params) => {
        try {
          const type = String(params?.type || "");
          const libId = parseInt(params?.libraryID, 10);
          const key = String(params?.key || "").trim();
          const minVersion = parseInt(params?.v || "0", 10) || 0;
          const forceCheck = params?.sync === "1";
          if (
            Number.isFinite(libId) &&
            key &&
            (type === "open-item-note" ||
              type === "open-note" ||
              type === "open-attachment" ||
              type === "open-annotation")
          ) {
            const res = await this.ensureZotFlowItemReady(libId, key, { type, minVersion, forceCheck });
            if (!res.ok) return;
          }
        } catch (_) {}
        return await origFn(params);
      };
      wrapped.__agyZotFlowWrapped = true;
      wrapped.__agyZotFlowOrig = origFn;
      return wrapped;
    };

    const wrapExisting = () => {
      const cur = ph.handlers.get("zotflow");
      if (typeof cur === "function" && !cur.__agyZotFlowWrapped) {
        ph.handlers.set("zotflow", wrapHandler(cur));
      }
    };

    const origRegister = ph.register;
    const origUnregister = ph.unregister;

    if (typeof origRegister === "function") {
      ph.register = function (action, handler) {
        if (action === "zotflow" && typeof handler === "function" && !handler.__agyZotFlowWrapped) {
          return origRegister.call(this, action, wrapHandler(handler));
        }
        return origRegister.call(this, action, handler);
      };
    }

    if (typeof origUnregister === "function") {
      ph.unregister = function (action, handler) {
        if (action === "zotflow" && handler) {
          const cur = this.handlers.get("zotflow");
          if (cur && cur.__agyZotFlowWrapped && cur.__agyZotFlowOrig === handler) {
            this.handlers.delete("zotflow");
            return;
          }
        }
        return origUnregister.call(this, action, handler);
      };
    }

    wrapExisting();
    this.app.workspace.onLayoutReady(() => wrapExisting());

    this.register(() => {
      if (ph.register !== origRegister) ph.register = origRegister;
      if (ph.unregister !== origUnregister) ph.unregister = origUnregister;
      const cur = ph.handlers.get("zotflow");
      if (cur && cur.__agyZotFlowWrapped && typeof cur.__agyZotFlowOrig === "function") {
        ph.handlers.set("zotflow", cur.__agyZotFlowOrig);
      }
      this._zotflowProtocolGuardInstalled = false;
    });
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



  onunload() {
    if (typeof window !== "undefined" && window.__researcherSuiteRegistry) {
      const reg = window.__researcherSuiteRegistry;
      const unregisterFn = reg.unregisterPlugin || reg.unregister;
      if (typeof unregisterFn === "function") unregisterFn.call(reg, "zotlit-zotflow-bridge");
    }
    if (this._zotlitMutTimer) {
      window.clearTimeout(this._zotlitMutTimer);
      this._zotlitMutTimer = null;
    }
    if (this._zotlitObservers) {
      for (const obs of this._zotlitObservers.values()) {
        try {
          obs.disconnect();
        } catch (_) {}
      }
      this._zotlitObservers.clear();
    }
    if (typeof this._closeCitePopover === "function") this._closeCitePopover();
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
    if (Array.isArray(this._featureCleanups)) {
      for (const fn of this._featureCleanups) {
        try {
          fn();
        } catch (_) {}
      }
      this._featureCleanups = [];
    }
  }
};

module.exports.__bridgeInternals = {
  AGY_ANNOT_MIME,
  ZF_CITATION_MIME,
  ZF_READER_VIEW,
  ZF_NOTE_VIEW,
  ZOTERO_LOCAL_API_DEFAULT,
  ZOTERO_LOCAL_API_HEADERS,
  zoteroEscapeHtmlText,
  escapeZfQuoteMarkdown,
  zoteroItemURI,
  isZoteroKey,
  formatAuthorYearFromFrontmatter,
  buildStoredAnnotation,
  buildCitationObject,
  citationLabelFor,
  annotationSpanClass,
  annotationNavigation,
  decodeBase64DataUrlToBytes,
  isSupportedBridgeAnnotation,
  buildZoteroNoteHTML,
  buildZotFlowMarkdown,
  plainMarkdownLine,
  parseHeadingLine,
  normalizeForMatch,
  scoreHeadingAgainstLabel,
  findBestHeadingLine,
  parseLinkAtOffset,
  nearestHeadingAbove,
  navigationFromStoredAnnotation,
  sanitizeLocalApiBase,
  zoteroApiPrefix,
  buildZoteroOpenPdfURI,
  buildZoteroSelectURI,
  buildZoteroNoteURI,
  parseZoteroUriLibrary,
  normalizeHexColor,
  hexColorDistance,
  formatRelativeSyncAge,
  getPassiveTaxonomySlots,
  matchHexToTaxonomySlot,
  formatTrueColorDotHtml,
  setObsTip,
  findBalancedAnnotationSpans,
  extractColoredUnderlinesFromHtml,
  reconcileColoredUnderlinesInMarkdown,
  filterAnnotationSearchEntries,
  ZotFlowAdapter,
  ZotLitAdapter,
  ZoteroDataWaterfall,
};
