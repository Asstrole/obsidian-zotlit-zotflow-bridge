# Changelog

## 3.1.1 — 2026-12-20 (Maintenance Freeze)

- **Unified Researcher Suite Registry contract (`src/main.js`):** Defines canonical `registerPlugin` / `unregisterPlugin` / `getPlugin` / `listPlugins` methods alongside legacy `register` / `unregister` / `list` aliases, and calls `registerPlugin || register` / `unregisterPlugin || unregister` when attaching to an existing registry.

## 3.1.0 — 2026-12-20 (Maintenance Freeze)

- **Maintenance Freeze:** Placed `obsidian-zotlit-zotflow-bridge` into minimal maintenance mode while new Layer 0 development transitions to first-party zero-dependency `Taxonomy Zotero Sync`.
- **Deferred `UnderlineGuard` hook (`src/main.js`):** Factored `tryWrapZotFlowHtml2Md()` with an idempotent guard and invoked it in `onload()`, `onLayoutReady()`, and lazily on `active-leaf-change` so ZotFlow load order no longer skips underline preservation.
- **Tier-2 Local API pagination, Group Libraries & parent metadata (`src/main.js`):** Paginates `collectSearchIndex` (`start`/`limit=100` up to 1,000 items), enumerates `/api/groups`, and resolves parent Author/Year/Title metadata instead of showing raw attachment keys.
- **ZotLit intra-pane `MutationObserver` (`src/main.js`):** Adds a debounced (`180ms`) `MutationObserver` on ZotLit item-detail panes (disconnected cleanly in `onunload()`).
- **Group library URI fidelity & `Copy Z-Link` race fix (`src/main.js`):** Honors frontmatter `library-id` in `buildPillBarForLitFile` and awaits `cachedRead()` before copying a Z-Link in `showCitationPopover`.
- **Suite Registry & Obsidian `1.13+` settings definitions (`src/main.js`):** Registers/unregisters `zotlit-zotflow-bridge` (`layer: 0`, `maintenanceFreeze: true`) on `window.__researcherSuiteRegistry` and adds `getSettingDefinitions()`.
