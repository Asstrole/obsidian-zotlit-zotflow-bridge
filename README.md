# ZotLit + ZotFlow Bridge (`3.1.0` — Maintenance Freeze)

> **Maintenance Freeze Notice (`2026-12-20`):** `v3.1.0` is a stability and maintenance release for existing ZotLit + ZotFlow users. New Layer 0 feature development has moved to the upcoming first-party, zero-dependency **[Taxonomy Zotero Sync]** companion (using Zotero 7/8/10's official Local HTTP API directly — no ZotLit, ZotFlow, or Zotero Cloud requirement). Existing users remain supported with bugfixes and `ResearcherSuiteRegistry` integration.

Unifies **[ZotLit](https://github.com/PKM-er/obsidian-zotlit)** (fast local Zotero SQLite browsing, citation graph & `@citekey` citations) and **[ZotFlow](https://github.com/duanxianpi/obsidian-zotflow)** (bidirectional Markdown/Zotero note sync & embedded Zotero 7 PDF Reader) into a resilient, cross-platform Zotero 7 research workspace inside Obsidian.

> **Complete Zotero 7 ⇄ Obsidian Research Suite:**
> - **[Taxonomy Note-Taker for Obsidian](https://github.com/Asstrole/obsidian-taxonomy-notetaker)** — standalone 3-mode floating semantic palette (`[A]` Text · `[🖍]` Highlight · `[U]` Colored Underline), `Aa` formatting, `🔊` pronunciation, and colored `[!tnt-1..9]` summary boxes.
> - **[Taxonomy Note-Taker for Zotero 7](https://github.com/Asstrole/zotero-taxonomy-notetaker)** — identical semantic palette, note fonts (`F`), colored summary notes, and 1-click Obsidian launch inside Zotero Desktop.
> - **[Taxonomy Triage for Obsidian](https://github.com/Asstrole/obsidian-taxonomy-triage)** & **[for Zotero 7](https://github.com/Asstrole/zotero-taxonomy-triage)** — optional verbatim-grounded AI first-pass PDF highlighter and visual summary builder.

![ZotLit + ZotFlow Bridge Unified Ecosystem](docs/ecosystem.svg)

---

## Architecture: 6-Layer Upstream Dependency Hardening & 3-Tier Data Waterfall

Bridge `3.0.0` isolates every upstream ZotFlow and ZotLit dependency behind multi-strategy adapters and per-feature crash sandboxes so upstream plugin updates never crash Obsidian or break unrelated features:

```mermaid
flowchart TD
    UI["Obsidian Workspace & Zotero 7 Features"] --> SANDBOX["Layer 4: Per-Feature Crash Isolation Sandboxes (runSafeFeature)"]
    SANDBOX --> ZFA["Layer 1 & 2: ZotFlowAdapter (IDB Cursor, Fuzzy Commands, Reader Iframe Fallback)"]
    SANDBOX --> ZLA["Layer 1 & 2: ZotLitAdapter (Official zotlit:* Menu Events + Structural Selectors)"]
    SANDBOX --> WF["Layer 3: ZoteroDataWaterfall"]
    WF --> T1["Tier 1: ZotFlow IndexedDB (Streaming openCursor / Compound Indexes)"]
    WF --> T2["Tier 2: Zotero 7 Official Local HTTP API (http://localhost:23119/api — 2-Hop Traversal)"]
    WF --> T3["Tier 3: Vault Literature Notes Markdown Cache"]
    SANDBOX --> DIAG["Layer 5: Live Settings Diagnostics Panel + 1-Click Copy Diagnostics"]
```

---

## What's New in `3.0.0`

| Feature | What It Does |
|---|---|
| **6-Layer Upstream Dependency Hardening Shield** | Consolidates all upstream touches inside `ZotFlowAdapter` & `ZotLitAdapter`, streams IndexedDB strictly via `openCursor()`, falls back cleanly to Zotero 7's official Local HTTP API (`http://localhost:23119/api`) and DOM listeners if upstream hooks shift, isolates every subsystem in a `try/catch` sandbox with individual Settings toggles, and ships a live **🩺 Compatibility & Health Diagnostics** panel plus automated upstream contract tests. |
| **PDF Image & Area Crop Drag-Drop (`ann.type === "image"`)** | Dragging, pasting, or clicking **`📥 Add to Note`** on a cropped PDF chart/table/figure extracts the PNG (via Reader base64, Zotero cache, Local API, or live PDF.js canvas crop), saves it cleanly into Obsidian's attachment folder, and embeds `![[crop.png]]` paired with Zotero's `data-annotation` JSON back-link so cropped figures round-trip to Zotero 7. |
| **Collapsible Right-Side PDF Reader Context Drawer** | Adds a collapsible **`📑 Info`** drawer to every `zotflow-zotero-reader-view` tab displaying Item Metadata & Abstract, Sibling Child Notes + **`+ New Child Note`** straight from the PDF Reader, Linked Visual Books, Zotero Tags, and Related Items (`dc:relation`). |
| **Passive Taxonomy-Labeled Reader Swatches & Sidebar Filter** | Automatically inspects companion `taxonomy-notetaker` slots (zero hard dependency!) to inject live semantic slot tooltips onto ZotFlow Reader's highlight/underline color picker dots and adds clickable true-color circular dot filter chips (`●`) at the top of the Reader's annotation sidebar. |
| **Library-Wide `<50ms` Annotation & Note Search (`Ctrl+Shift+O`)** | Instant cross-library search across all PDF highlights, underlines, area crops, comments, and child notes via the 3-Tier Waterfall, complete with clickable Taxonomy color-slot chips, `Enter` adjacent-pane PDF spotlight jump, and `Shift+Enter` Z-Link copy. |
| **Opt-In Background Auto-Sync Heartbeat & Status Pill** | Polite, opt-in background ZotFlow sync timer (pauses automatically when offline or while you are actively typing) paired with a live Obsidian status-bar pill (`● ZotFlow Synced · 2m` / `↻ Syncing…` / `Local API Fallback`) with 1-click manual sync and last-sync tooltip. |
| **Colored-Underline Round-Trip Protection** | Reconciles `<u style="text-decoration-color: #HEX">` spans stripped during Zotero → Obsidian sync using authoritative Zotero HTML from IDB or Local API so colored underlines survive sync intact. |
| **Unified ZotLit Action Bar & Citation Graph Hooks** | Registers official `zotlit:item-menu`, `zotlit:attachments-menu`, `zotlit:annotation-menu`, and `zotlit:graph-cited-work-menu` actions plus a clean Item Pane bar (`[📄 ZotFlow Reader]` `[📝 + Child Note]` `[🎨 Visual Book]`). |
| **Cross-Platform & Zotero Group Library Support** | Uses Electron `shell.openPath()` / `shell.openExternal()` across macOS, Windows, and Linux (preserving Flatpak host-spawn fallback), resolves Zotero storage paths dynamically, eliminates all deprecated `workspace.activeLeaf` calls, and emits valid Group Library URIs (`/groups/<groupID>/items/...`, `zotero://note/g/<groupID>/...`). |

---

## Core Workflows

### 1. Side-by-Side PDF Reading, Cropped Figures & Context Drawer
1. Open any literature note or standalone Zotero child note in Obsidian.
2. Click any PDF link (`open-attachment`, `open-annotation`, or citation popover **`📄 Open PDF`**) — the PDF opens cleanly in the adjacent split pane without replacing your note.
3. Highlight text **or draw an area/image crop** in the PDF, then drag it (or click **`📥 Add to Note`**) straight into your note. Both text quotes and cropped figure embeds carry Zotero `data-annotation` JSON back-links.
4. Click **`📑 Info`** in the Reader tab header to inspect the paper's abstract, tags, related papers, Visual Books, or click **`+ New Child Note`** without leaving the PDF.

### 2. Library-Wide Instant Annotation Search (`Ctrl+Shift+O`)
- Press **`Ctrl+Shift+O`** (`Cmd+Shift+O` on macOS) or run **Bridge: Search Zotero Annotations & Child Notes**.
- Filter by type (`Highlights`, `Underlines`, `Images`, `Comments`, `Child Notes`) and click any true-color circular dot chip (`●`) to narrow by semantic Taxonomy slot.
- Press **`Enter`** to jump directly to the exact PDF highlight in an adjacent pane, or **`Shift+Enter`** to copy its Markdown Z-Link.

### 3. Opening Child Notes From ZotLit
- **Regular Click** on a child note link → opens ZotFlow's standalone child-note editor tab.
- **`Alt+Click`** → opens the parent Markdown literature note scrolled to the matching heading.
- **`Shift+Click`** → reveals the note directly in Zotero Desktop.

---

## Dependency Hardening & Compatibility Diagnostics

Open **Settings → ZotLit + ZotFlow Bridge** and scroll to **🩺 Compatibility & Health Diagnostics**:

- **Healthy (`●` green):** Upstream plugin contract, IndexedDB stores, commands, or event hooks verified cleanly.
- **Fallback Active (`●` amber):** An optional upstream hook changed or is absent, so Bridge automatically switched to its resilient fallback (e.g., DOM `copy`/`dragstart` bridge or Zotero 7 Local HTTP API Tier 2).
- **Upstream Changed — Auto-Isolated (`●` red):** One specific feature sandbox caught an unexpected error and isolated itself automatically while all other Bridge features keep working uninterrupted.
- Click **`🔄 Re-Run Self-Test`** after updating ZotFlow or ZotLit, or click **`📋 Copy Diagnostics`** to copy a zero-PII Markdown diagnostic block for bug reports.

Every major subsystem (`ReaderDragDrop`, `ProtocolSyncGuard`, `AutoSyncHeartbeat`, `ReaderContextDrawer`, `TaxonomyReaderSwatches`, `ZotLitActionBar`, `AnnotationSearch`, `MediaRescuer`, `UnderlineGuard`) also has its own independent toggle in Settings.

---

## Network & Privacy Disclosure

| Endpoint / Resource | Purpose | Direction & Scope | Opt-In / Controls |
|---|---|---|---|
| `http://localhost:23119/api/...` | Tier 2 fallback reads from **Zotero 7 Desktop's official Local HTTP API** (items, child notes, PDF attachments, annotations, figure previews) when ZotFlow's local IndexedDB cache is unavailable or incomplete. | **100% Localhost only** (never leaves your machine; sends standard `Zotero-Allowed-Request: 1` & `Zotero-API-Version: 3` headers). | Configurable in Settings (`Zotero 7 Official Local API Base URL`). Requires Zotero 7's built-in *"Allow other applications on this computer to communicate with Zotero"* preference. |
| Local ZotFlow IndexedDB (`zotflow-dev`) | Tier 1 read-only cache queries via indexed lookups and streaming `openCursor()`. | **100% Local browser storage** inside Obsidian. Never writes to or creates databases. | Automatic when ZotFlow is installed. |
| External Telemetry / Cloud Servers | **None.** | Bridge makes **zero** external internet requests, collects **zero** analytics, and transmits **zero** vault data. | N/A |

---

## Installation

### Option A — Install via BRAT (1-Click Auto-Updates)
1. Install **[BRAT](https://obsidian.md/plugins?id=obsidian42-brat)** from Obsidian's Community Plugins browser.
2. Open **Settings → BRAT → Add Beta plugin** and enter:
   ```text
   Asstrole/obsidian-zotlit-zotflow-bridge
   ```
   *(Recommended companion: `Asstrole/obsidian-taxonomy-notetaker`.)*
3. Enable **ZotLit + ZotFlow Bridge** under **Settings → Community plugins**.

### Option B — Manual Release Install
1. Download `main.js`, `manifest.json`, and `styles.css` from the [Latest Release](https://github.com/Asstrole/obsidian-zotlit-zotflow-bridge/releases/latest).
2. Place all three files into `<YourVault>/.obsidian/plugins/zotlit-zotflow-bridge/` and enable the plugin in Obsidian.

---

## License

[MIT](LICENSE)
