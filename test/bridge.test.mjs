import test from "node:test";
import assert from "node:assert/strict";
import Module from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const mainPath = path.resolve(__dirname, "../src/main.js");

// Lightweight mock of the Obsidian module so src/main.js loads directly in Node tests
const mockRequestLog = [];
let mockRequestHandler = async () => ({ status: 404, json: null, text: "" });

const mockObsidian = {
  Plugin: class Plugin {
    constructor(app, manifest) {
      this.app = app;
      this.manifest = manifest || { version: "3.0.0" };
    }
    register() {}
    registerEvent() {}
    registerDomEvent() {}
    registerInterval(id) { return id; }
    addCommand() {}
    addSettingTab() {}
    addStatusBarItem() { return { addClass() {}, createSpan() { return { addEventListener() {}, setAttribute() {}, style: {} }; } }; }
  },
  Modal: class Modal {
    constructor(app) { this.app = app; }
    open() {}
    close() {}
  },
  Notice: class Notice {
    constructor(msg) { this.msg = msg; }
    hide() {}
  },
  PluginSettingTab: class PluginSettingTab {
    constructor(app, plugin) { this.app = app; this.plugin = plugin; }
  },
  Setting: class Setting {},
  requestUrl: async (opts) => {
    mockRequestLog.push(opts);
    return await mockRequestHandler(opts);
  },
};

const origLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === "obsidian") return mockObsidian;
  return origLoad.apply(this, arguments);
};

const req = Module.createRequire(import.meta.url);
const BridgePlugin = req(mainPath);
const internals = BridgePlugin.__bridgeInternals;
Module._load = origLoad;

test("Group Library & Personal Library URI builders + parser", () => {
  assert.equal(
    internals.buildZoteroOpenPdfURI("users", "12345", "ABCD1234", { page: 7, annotation: "WXYZ9876" }),
    "zotero://open-pdf/library/items/ABCD1234?page=7&annotation=WXYZ9876"
  );
  assert.equal(
    internals.buildZoteroOpenPdfURI("groups", "555001", "ABCD1234", { page: 4, annotation: "WXYZ9876" }),
    "zotero://open-pdf/groups/555001/items/ABCD1234?page=4&annotation=WXYZ9876"
  );
  assert.equal(
    internals.buildZoteroSelectURI("groups", "555001", "ITEM1234"),
    "zotero://select/groups/555001/items/ITEM1234"
  );
  assert.equal(
    internals.buildZoteroSelectURI("users", "12345", "ITEM1234"),
    "zotero://select/library/items/ITEM1234"
  );
  assert.equal(
    internals.buildZoteroNoteURI("groups", "555001", "NOTE1234"),
    "zotero://note/g/555001/NOTE1234/"
  );
  assert.equal(
    internals.buildZoteroNoteURI("users", "12345", "NOTE1234"),
    "zotero://note/u/NOTE1234/"
  );

  assert.deepEqual(
    internals.parseZoteroUriLibrary("http://zotero.org/groups/555001/items/ABCD1234"),
    { libPath: "groups", libraryID: "555001" }
  );
  assert.deepEqual(
    internals.parseZoteroUriLibrary("zotero://note/g/555001/NOTE1234/"),
    { libPath: "groups", libraryID: "555001" }
  );
  assert.deepEqual(
    internals.parseZoteroUriLibrary("zotero://open-pdf/groups/555001/items/ABCD1234?page=2"),
    { libPath: "groups", libraryID: "555001" }
  );
});

test("Local API base URL sanitizer strictly enforces localhost:23119", () => {
  assert.equal(internals.sanitizeLocalApiBase(""), "http://localhost:23119/api");
  assert.equal(internals.sanitizeLocalApiBase("http://localhost:23119"), "http://localhost:23119/api");
  assert.equal(internals.sanitizeLocalApiBase("http://localhost:23119/api/"), "http://localhost:23119/api");
  assert.equal(internals.sanitizeLocalApiBase("https://evil.example/api"), "http://localhost:23119/api");
  assert.equal(internals.zoteroApiPrefix("users", "999"), "users/0");
  assert.equal(internals.zoteroApiPrefix("groups", "555001"), "groups/555001");
});

test("PDF Image / Area annotation serialization preserves Markdown embed and Zotero data-annotation JSON", () => {
  const ctx = {
    libPath: "users",
    libraryID: "42",
    attachmentKey: "PDFATT01",
    parentKey: "PARENT01",
    authorYear: "Smith, 2024",
    imageFolder: "_Attachments",
  };
  const imgAnn = {
    id: "IMGANN01",
    type: "image",
    color: "#2EA8E5",
    pageLabel: "12",
    position: { pageIndex: 11, rects: [[10, 20, 200, 180]] },
    comment: "Architecture overview figure",
    resolvedImagePath: "_Attachments/IMGANN01.png",
  };

  const md = internals.buildZotFlowMarkdown([imgAnn], ctx);
  assert.ok(md.includes("![[_Attachments/IMGANN01.png]]"), "Should emit Obsidian image embed");
  assert.ok(md.includes('data-annotation="'), "Should emit Zotero data-annotation JSON");
  assert.ok(md.includes("IMGANN01"), "Should preserve annotationKey");
  assert.ok(md.includes("Smith, 2024, p. 12"), "Should include citation label with pageLabel");
  assert.ok(md.includes("Architecture overview figure"), "Should preserve annotation comment");

  const html = internals.buildZoteroNoteHTML([imgAnn], ctx);
  assert.ok(html.includes("<img data-annotation="), "Should emit Zotero HTML <img> with data-annotation");

  const pngDataUrl = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
  const decoded = internals.decodeBase64DataUrlToBytes(pngDataUrl);
  assert.equal(decoded.ext, "png");
  assert.ok(decoded.bytes.byteLength > 20);
});

test("Colored-underline extraction and idempotent Markdown reconciliation", () => {
  const zoteroHtml =
    '<p>This <u style="text-decoration-color: #2ea8e5;">framework</u> contrasts with ' +
    '<u style="text-decoration-color: #e56eee;">knowledge gap</u> and <u style="text-decoration-color: #5fb236">framework</u>.</p>';
  const spans = internals.extractColoredUnderlinesFromHtml(zoteroHtml);
  assert.equal(spans.length, 3);
  assert.equal(spans[0].color, "#2EA8E5");
  assert.equal(spans[1].color, "#E56EEE");
  assert.equal(spans[2].color, "#5FB236");

  const strippedMd = "This <u>framework</u> contrasts with <u>knowledge gap</u> and <u>framework</u>.";
  const pass1 = internals.reconcileColoredUnderlinesInMarkdown(strippedMd, spans);
  assert.equal(pass1.restoredCount, 3);
  assert.equal(
    pass1.markdown,
    'This <u style="text-decoration-color: #2EA8E5">framework</u> contrasts with <u style="text-decoration-color: #E56EEE">knowledge gap</u> and <u style="text-decoration-color: #5FB236">framework</u>.'
  );

  // Idempotent second pass must not double-wrap or re-modify
  const pass2 = internals.reconcileColoredUnderlinesInMarkdown(pass1.markdown, spans);
  assert.equal(pass2.restoredCount, 0);
  assert.equal(pass2.markdown, pass1.markdown);
});

test("Taxonomy slot hex matching and true-color circular dot rendering (zero flower glyph)", () => {
  const slots = [
    { num: "1", id: "yellow", hex: "#FFD400", name: "Yellow", label: "Directives", shortLabel: "Directives" },
    { num: "7", id: "magenta", hex: "#E56EEE", name: "Magenta", label: "Knowledge Gaps", shortLabel: "Knowledge Gaps" },
  ];
  const hit = internals.matchHexToTaxonomySlot("#e46ded", slots);
  assert.equal(hit?.id, "magenta");
  const dotHtml = internals.formatTrueColorDotHtml("#E56EEE");
  assert.equal(dotHtml, '<span style="color: #E56EEE;">●</span>');
  assert.equal(dotHtml.includes("\u{1F338}"), false);
});

test("Library-wide annotation search filters 5,000 items in <50ms with color & kind filters", () => {
  const entries = [];
  const colors = ["#FFD400", "#5FB236", "#2EA8E5", "#E56EEE"];
  for (let i = 0; i < 5000; i++) {
    const isTarget = i === 3456;
    const text = isTarget
      ? "Constructivist authenticity epistemology in digital archives"
      : `Synthetic highlight passage number ${i} discussing empirical variance`;
    entries.push({
      kind: isTarget ? "highlight" : i % 5 === 0 ? "note" : i % 3 === 0 ? "underline" : "highlight",
      key: `K${String(i).padStart(7, "0")}`,
      color: isTarget ? "#E56EEE" : colors[i % colors.length],
      authorYear: `Author${i % 50}, 202${i % 6}`,
      text,
      comment: isTarget ? "Key dissertation gap" : "",
      searchBlob: `${text} ${isTarget ? "key dissertation gap" : ""}`.toLowerCase(),
    });
  }

  const t0 = performance.now();
  const hits = internals.filterAnnotationSearchEntries(entries, "constructivist epistemology", {
    kind: "highlight",
    colorHex: "#E56EEE",
    limit: 50,
  });
  const elapsed = performance.now() - t0;

  assert.equal(hits.length, 1);
  assert.equal(hits[0].key, "K0003456");
  assert.ok(elapsed < 50, `Expected <50ms search latency, got ${elapsed.toFixed(2)}ms`);
});

test("ZotFlowAdapter command fuzzy fallback & Reader DOM fallback when upstream method disappears", () => {
  const executed = [];
  const mockApp = {
    commands: {
      commands: { "zotflow:background-sync-libraries": {} },
      executeCommandById: async (id) => { executed.push(id); },
    },
    plugins: { plugins: { zotflow: { manifest: { version: "2.0.0" }, settings: {} } } },
  };
  const adapter = new internals.ZotFlowAdapter(mockApp, {});
  assert.equal(
    adapter.resolveCommandId("zotflow:sync-all-libraries", /^zotflow:.*sync/i),
    "zotflow:background-sync-libraries"
  );

  // Reader without _onSetDataTransferAnnotations must cleanly fall back to DOM listeners
  const listeners = new Map();
  const mockIframeWin = {
    addEventListener: (ev, fn) => listeners.set(ev, fn),
    removeEventListener: (ev) => listeners.delete(ev),
  };
  const mockReaderWithoutHook = {};
  const patch = adapter.patchReaderDataTransfer({}, mockIframeWin, mockReaderWithoutHook, () => {});
  assert.equal(patch.mode, "dom-fallback");
  assert.ok(listeners.has("copy") && listeners.has("dragstart"));
  patch.restore();
  assert.equal(listeners.size, 0);
});

test("ZoteroDataWaterfall 2-hop Local API traversal (parent -> children -> PDF attachment annotations)", async () => {
  mockRequestLog.length = 0;
  mockRequestHandler = async (opts) => {
    const u = String(opts.url || "");
    if (u.includes("/items?limit=1")) return { status: 200, json: [{ key: "ANY00001" }] };
    if (u.endsWith("/items/PAR00001")) {
      return {
        status: 200,
        json: {
          key: "PAR00001",
          data: {
            key: "PAR00001",
            itemType: "journalArticle",
            title: "Test Paper",
            tags: [{ tag: "Core" }],
            relations: { "dc:relation": "http://zotero.org/users/0/items/REL00001" },
          },
        },
      };
    }
    if (u.includes("/items/PAR00001/children")) {
      return {
        status: 200,
        json: [
          { key: "NOTE0001", data: { key: "NOTE0001", itemType: "note", parentItem: "PAR00001", note: "<p>My note</p>" } },
          { key: "PDF00001", data: { key: "PDF00001", itemType: "attachment", parentItem: "PAR00001", contentType: "application/pdf", filename: "paper.pdf" } },
        ],
      };
    }
    if (u.includes("/items/PDF00001/children")) {
      return {
        status: 200,
        json: [
          {
            key: "ANN00001",
            data: {
              key: "ANN00001",
              itemType: "annotation",
              parentItem: "PDF00001",
              annotationType: "highlight",
              annotationText: "Two-hop highlight",
              annotationColor: "#FFD400",
              annotationPageLabel: "3",
            },
          },
        ],
      };
    }
    return { status: 404, json: null };
  };

  const mockApp = { plugins: { plugins: {} }, vault: { getMarkdownFiles: () => [] }, metadataCache: {} };
  const mockPlugin = { settings: { zoteroLocalApiBase: "http://localhost:23119/api" } };
  const zfAdapter = new internals.ZotFlowAdapter(mockApp, mockPlugin);
  const zlAdapter = new internals.ZotLitAdapter(mockApp, mockPlugin);
  const waterfall = new internals.ZoteroDataWaterfall(mockApp, mockPlugin, zfAdapter, zlAdapter);

  const bundle = await waterfall.getParentBundle("0", "PAR00001", "users");
  assert.equal(bundle.sourceTier, "local-api");
  assert.equal(bundle.item?.title, "Test Paper");
  assert.deepEqual(bundle.item?.tags, ["Core"]);
  assert.deepEqual(bundle.item?.relatedKeys, ["REL00001"]);
  assert.equal(bundle.childNotes.length, 1);
  assert.equal(bundle.attachments.length, 1);
  assert.equal(bundle.annotations.length, 1);
  assert.equal(bundle.annotations[0].annotationText, "Two-hop highlight");

  // Confirm every Local API request used localhost:23119 and Zotero-Allowed-Request header
  assert.ok(mockRequestLog.length >= 4);
  for (const r of mockRequestLog) {
    assert.ok(r.url.startsWith("http://localhost:23119/api/"), `Unexpected URL: ${r.url}`);
    assert.equal(r.headers["Zotero-Allowed-Request"], "1");
  }
});

test("ZotLitAdapter extracts normalized item, group, and citekey contexts from menu events", () => {
  const zlAdapter = new internals.ZotLitAdapter({}, {});
  const ctx1 = zlAdapter.extractContextFromMenuInfo({ indexedKey: "555001:ABCD1234", groupID: 555001, citekey: "@smith2024" });
  assert.equal(ctx1.itemKey, "ABCD1234");
  assert.equal(ctx1.libraryID, "555001");
  assert.equal(ctx1.libPath, "groups");
  assert.equal(ctx1.citekey, "smith2024");

  const ctx2 = zlAdapter.extractContextFromMenuInfo({ citekey: "doe2025", resolution: { itemKey: "EFGH5678" } });
  assert.equal(ctx2.itemKey, "EFGH5678");
  assert.equal(ctx2.citekey, "doe2025");
});

test("Per-feature crash isolation sandbox isolates failing subsystem without breaking siblings", () => {
  const plugin = new BridgePlugin({}, { version: "3.0.0" });
  plugin.settings = { featBroken: true, featGood: true, featOff: false };
  plugin._featureHealth = new Map();
  plugin._featureCleanups = [];

  const r1 = plugin.runSafeFeature("BrokenFeature", "featBroken", () => {
    throw new Error("Simulated upstream breaking change");
  });
  const r2 = plugin.runSafeFeature("HealthyFeature", "featGood", () => () => {});
  const r3 = plugin.runSafeFeature("DisabledFeature", "featOff", () => {});

  assert.equal(r1.ok, false);
  assert.equal(r1.isolated, true);
  assert.equal(plugin._featureHealth.get("BrokenFeature").status, "isolated");

  assert.equal(r2.ok, true);
  assert.equal(plugin._featureHealth.get("HealthyFeature").status, "healthy");

  assert.equal(r3.disabled, true);
  assert.equal(plugin._featureHealth.get("DisabledFeature").status, "disabled");
});

test("v3.0.1: extractColoredUnderlinesFromHtml restores both #HEX and rgb(r, g, b) ProseMirror underlines", () => {
  const html =
    '<p><u style="text-decoration-color: rgb(46, 168, 229)">RGB blue underline</u> and <u style="text-decoration-color: rgba(229, 110, 238, 0.9)">RGBA magenta gap</u> and <u style="text-decoration-color: #5FB236">Hex green</u></p>';
  const spans = internals.extractColoredUnderlinesFromHtml(html);
  assert.equal(spans.length, 3);
  assert.equal(spans[0].color, "#2EA8E5");
  assert.equal(spans[1].color, "#E56EEE");
  assert.equal(spans[2].color, "#5FB236");

  const strippedMd = "<u>RGB blue underline</u> and <u>RGBA magenta gap</u> and <u>Hex green</u>";
  const rec = internals.reconcileColoredUnderlinesInMarkdown(strippedMd, spans);
  assert.equal(rec.restoredCount, 3);
  assert.ok(rec.markdown.includes('text-decoration-color: #2EA8E5'));
  assert.ok(rec.markdown.includes('text-decoration-color: #E56EEE'));
});

test("v3.0.1: findBalancedAnnotationSpans preserves full quote across nested Note-Taker colored <span> tags", () => {
  const meta = encodeURIComponent(
    JSON.stringify({
      attachmentURI: "http://zotero.org/users/99999/items/ATT00001",
      annotationKey: "ANN99999",
      color: "#ffd400",
      pageLabel: "42",
    })
  );
  const md = `<span class="highlight" data-annotation="${meta}"><a class="zotflow-span-link" href="obsidian://zotflow?type=open-attachment"><span style="color: rgb(126, 131, 134)">“Full quote with </span><span style="color: #05a2ef">nested emphasis</span><span style="color: rgb(126, 131, 134)"> preserved intact.”</span></a></span>`;
  const spans = internals.findBalancedAnnotationSpans(md);
  assert.equal(spans.length, 1);
  assert.equal(spans[0].kind, "highlight");
  const plain = internals.plainMarkdownLine(spans[0].innerHtml);
  assert.ok(plain.includes("Full quote with"));
  assert.ok(plain.includes("nested emphasis"));
  assert.ok(plain.includes("preserved intact."));
});

test("v3.0.1: collectSearchIndex never lets attachments consume annotation limit and preserves parent titles", async () => {
  const mockRecords = [];
  for (let i = 0; i < 60; i++) {
    const pKey = `PAR${String(i).padStart(5, "0")}`;
    const aKey = `ATT${String(i).padStart(5, "0")}`;
    mockRecords.push({ libraryID: 1, key: pKey, itemType: "journalArticle", title: `Paper ${i}`, date: "2024", creators: [{ lastName: `Author${i}` }] });
    mockRecords.push({ libraryID: 1, key: aKey, itemType: "attachment", parentItem: pKey, title: `Paper_${i}.pdf` });
  }
  mockRecords.push({
    libraryID: 1,
    key: "ANN00059",
    itemType: "annotation",
    parentItem: "ATT00059",
    annotationType: "highlight",
    annotationText: "Late-indexed annotation after 60 attachments",
    annotationColor: "#FFD400",
    annotationPageLabel: "9",
  });

  const mockApp = { plugins: { plugins: {} }, vault: { getMarkdownFiles: () => [] }, metadataCache: {} };
  const mockPlugin = { settings: {} };
  const zfAdapter = new internals.ZotFlowAdapter(mockApp, mockPlugin);
  zfAdapter.streamItemsByCursor = async ({ predicate, limit }) => {
    const matched = [];
    for (const r of mockRecords) {
      if (predicate(r)) {
        matched.push(r);
        if (matched.length >= limit) break;
      }
    }
    return { available: true, items: matched, scanned: mockRecords.length, dbName: "zotflow-dev" };
  };
  const zlAdapter = new internals.ZotLitAdapter(mockApp, mockPlugin);
  const waterfall = new internals.ZoteroDataWaterfall(mockApp, mockPlugin, zfAdapter, zlAdapter);

  const res = await waterfall.collectSearchIndex({ limit: 10 });
  assert.equal(res.sourceTier, "idb");
  assert.equal(res.entries.length, 1, "Attachments must not consume the annotation search index limit");
  assert.equal(res.entries[0].key, "ANN00059");
  assert.equal(res.entries[0].parentKey, "PAR00059");
  assert.ok(res.entries[0].authorYear.includes("Author59"));
});

test("v3.0.1: ZotLitAdapter.findItemDetailActionContainers never targets ZotFlow PDF Reader or Bridge drawers", () => {
  const zlAdapter = new internals.ZotLitAdapter({}, {});
  let queriedSelectors = [];
  const fakeDoc = {
    querySelectorAll: (sel) => {
      queriedSelectors.push(sel);
      return [];
    },
  };
  const hits = zlAdapter.findItemDetailActionContainers(fakeDoc);
  assert.equal(hits.length, 0);
  assert.ok(queriedSelectors.length >= 1);
  assert.equal(queriedSelectors[0].includes("[data-type*='zotero']"), false, "Must NOT match [data-type*='zotero'] which hits zotflow-zotero-reader-view!");
  assert.ok(queriedSelectors[0].includes(":not([data-type*='zotflow'])"));
});
