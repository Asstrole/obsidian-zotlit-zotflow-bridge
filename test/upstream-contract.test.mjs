import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

/**
 * Automated Upstream Contract Test for ZotLit + ZotFlow Bridge 3.0.0.
 *
 * Validates that the upstream plugin bundles (ZotFlow & ZotLit) still expose the
 * exact IndexedDB schemas, command IDs, view types, settings keys, and workspace
 * events that Bridge's adapters probe.
 *
 * Usage:
 *   OBSIDIAN_PLUGINS_DIR=/path/to/vault/.obsidian/plugins node --test test/upstream-contract.test.mjs
 *   # or specify ZOTFLOW_MAIN_JS and/or ZOTLIT_MAIN_JS explicitly.
 */
function resolveUpstreamPath(envVar, pluginId) {
  if (process.env[envVar] && fs.existsSync(process.env[envVar])) {
    return process.env[envVar];
  }
  const pluginsDir = process.env.OBSIDIAN_PLUGINS_DIR || "";
  if (pluginsDir) {
    const candidate = path.join(pluginsDir, pluginId, "main.js");
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

const zotflowMainPath = resolveUpstreamPath("ZOTFLOW_MAIN_JS", "zotflow");
const zotlitMainPath = resolveUpstreamPath("ZOTLIT_MAIN_JS", "zotlit");

test("Bridge source enforces strict adapter isolation and zero unindexed getAll()", () => {
  const srcPath = path.resolve(path.dirname(new URL(import.meta.url).pathname), "../src/main.js");
  const src = fs.readFileSync(srcPath, "utf8");
  assert.match(src, /class ZotFlowAdapter/, "ZotFlowAdapter must exist");
  assert.match(src, /class ZotLitAdapter/, "ZotLitAdapter must exist");
  assert.match(src, /class ZoteroDataWaterfall/, "ZoteroDataWaterfall must exist");
  assert.match(src, /runSafeFeature\s*\(/, "runSafeFeature crash-isolation sandbox must exist");
  assert.match(src, /openCursor\s*\(/, "ZotFlowAdapter must stream IndexedDB scans via openCursor()");
  assert.equal(/\.getAll\s*\(/.test(src), false, "Bridge must NEVER call unindexed store.getAll()");
  assert.equal(/127\.0\.0\.1:23119/.test(src), false, "Bridge must use localhost:23119, NEVER raw 127.0.0.1:23119");
  assert.match(src, /http:\/\/localhost:23119\/api/, "Bridge must support Zotero 7 official Local API on localhost:23119");
  assert.match(src, /Zotero-Allowed-Request/, "Bridge Local API calls must send Zotero-Allowed-Request header");
});

test("Upstream ZotFlow contract verification", { skip: !zotflowMainPath && "Set OBSIDIAN_PLUGINS_DIR or ZOTFLOW_MAIN_JS to test live ZotFlow bundle" }, () => {
  const zf = fs.readFileSync(zotflowMainPath, "utf8");
  const manifestPath = path.join(path.dirname(zotflowMainPath), "manifest.json");
  const manifest = fs.existsSync(manifestPath) ? JSON.parse(fs.readFileSync(manifestPath, "utf8")) : {};

  // 1. IndexedDB name & object stores
  assert.match(zf, /zotflow-dev/, `ZotFlow ${manifest.version || "?"}: expected zotflow-dev IDB reference`);
  assert.match(zf, /items:\s*`[^`]*&\[libraryID\+key\]/, "ZotFlow IDB items store primary key &[libraryID+key]");
  assert.match(zf, /\[libraryID\+parentItem\+itemType\+trashed\]/, "ZotFlow IDB items parent compound index");
  assert.match(zf, /libraries:\s*["']&id["']/, "ZotFlow IDB libraries store");

  // 2. View types
  assert.match(zf, /zotflow-zotero-reader-view/, "ZotFlow PDF reader view type");
  assert.match(zf, /zotflow-note-editor-view/, "ZotFlow standalone child-note view type");

  // 3. Command IDs (unprefixed inside ZotFlow)
  for (const cmd of ["sync-all-libraries", "open-tree-view", "create-child-note"]) {
    assert.ok(zf.includes(`"${cmd}"`) || zf.includes(`'${cmd}'`), `ZotFlow command id "${cmd}" must be present`);
  }

  // 4. Settings & annotation image keys
  for (const key of ["librariesConfig", "sourceNoteFolder", "zoteroStoragePath", "linkedAttachmentBaseDir", "annotationImageFolder", "syncInterval"]) {
    assert.ok(zf.includes(key), `ZotFlow settings key "${key}" must be present`);
  }
});

test("Upstream ZotLit contract verification", { skip: !zotlitMainPath && "Set OBSIDIAN_PLUGINS_DIR or ZOTLIT_MAIN_JS to test live ZotLit bundle" }, () => {
  const zl = fs.readFileSync(zotlitMainPath, "utf8");

  // Official ZotLit workspace menu events
  for (const ev of [
    "zotlit:item-menu",
    "zotlit:annotation-menu",
    "zotlit:attachments-menu",
    "zotlit:graph-cited-work-menu",
  ]) {
    assert.ok(zl.includes(ev), `ZotLit workspace menu event "${ev}" must be present`);
  }

  // Structural fallback & citation graph presence
  assert.ok(zl.includes("Open literature note"), "ZotLit item-pane action fallback label");
  assert.ok(zl.includes("citation-graph"), "ZotLit citation graph module");
});
