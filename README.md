# ZotLit ↔ ZotFlow Unified Bridge & Deep-Link Copier (`v2.7.0`)

An Obsidian desktop plugin that brings **Zotero 7 PDF Reader ↔ Note parity** into Obsidian alongside **ZotLit** and **ZotFlow**—enabling native drag/drop/paste of PDF highlights and text selections into notes, an in-reader `📥 Add to Note` pill and right-click menus, adjacent-pane PDF navigation with exact highlight spotlights, fuzzy inter-note heading deep-scrolling, a floating 1–9 taxonomy color swatch bar, and one-click **Copy Z-Link (`Ctrl+Shift+Z`)**.

*Vibe-coded open-source utility released under the MIT License.*

## Key Features

1. **Zotero 7 Parity: PDF Reader ↔ Note Bridge (`v2.7.0`)**
   - Hooks ZotFlow's embedded Zotero 7 Reader `<iframe>` (`_reader`) to inject a clickable + draggable **`📥 Add to Note`** and **`🔗 Copy Z-Link`** pill directly into the text-selection popover, a compact **`📥`** insert button on every sidebar annotation card, and **`📥 Add to Note`** / **`🔗 Copy Quote + Z-Link`** / **`🔗 Copy Z-Link`** entries into the Reader's annotation and canvas right-click menus.
   - Wraps `_onSetDataTransferAnnotations` and handles capture-phase `dragover`, `drop`, and `paste` so dragging or copying PDF highlights or unsaved text selections into any Markdown note or standalone Zotero child-note tab inserts Zotero-native `<span class="highlight" data-annotation="...">` + `<span class="citation">` markup that round-trips cleanly back to Zotero 7 (eliminating forbidden drop cursors and broken `^undefined` wikilinks). Hold `Shift`/`Ctrl`/`Alt` while dropping to fall back to ZotFlow's native citation drop.
   - Auto-detects the active Zotero library ID from ZotFlow (with an optional override in Settings).
2. **Adjacent-Pane PDF Navigation & Edge-Case Link Audit (`v2.7.0`)**
   - Routes `obsidian://zotflow?type=open-annotation`, `type=open-attachment`, `zotero://open-pdf/...`, and raw `<span data-annotation>` clicks into the adjacent split pane (reusing an existing Reader tab when open) while preserving full `position.rects` highlight spotlights.
   - Intercepts internal wikilinks and `#^BLOCKID` links clicked inside standalone `zotflow-note-editor-view` tabs so target Markdown notes open and scroll in a separate tab without replacing the standalone note editor.
   - Uses token/stem fuzzy heading matching (`findBestHeadingLine`) with surrounding heading context so inter-note links resolve accurately even when target headings contain inline `<span class="highlight">` markup or slight wording variations.
3. **Floating Taxonomy Color Swatch Bar + 10-Shortcut Inline Coloring (`v2.7.0`)**
   - Toggleable floating pill bar appearing above 3+ character selections in Markdown and standalone Zotero child-note editors with `1..9` circular color dots (click for font color, `Shift+Click` for background highlight), `🔤` large blue headword formatting, and `🧹` clear.
   - Pairs with `Alt+1`..`Alt+9`, `Alt+Shift+5`, `Alt+Shift+8`, and `Alt+0` hotkeys.
4. **Native Port of Zotero `Copy Z-Item` / `Copy Z-Link` (`Ctrl+Shift+Z`)**
   - Works inside Markdown notes, standalone Zotero child-note tabs, and directly inside ZotFlow's PDF Reader iframe—reading the live selection or selected annotation to copy clean APA Markdown deep links (`[Author, Year, p. X](zotero://open-pdf/library/items/KEY?page=P&annotation=ANNO)`) or full quote + link.
5. **Deduplicated Child-Note & Visual-Book Jump Bar + Media/Snapshot Launcher**
   - Injects a top pill bar on synced literature notes and standalone child-note tabs for 1-click PDF/note/Visual-Book jumping and Z-Link copying.
   - Routes `.wav`/`.mp3`/`.m4a` audio attachments and local `.html` snapshots cleanly to host OS applications (Linux & Flatpak compatible) instead of crashing PDF reader tabs.

## Installation

Copy `main.js`, `manifest.json`, and `styles.css` into `<YourVault>/.obsidian/plugins/zotlit-zotflow-bridge/` and enable the plugin in **Settings → Community plugins**.
