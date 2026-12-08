# ZotLit ↔ ZotFlow Unified Bridge & Deep-Link Copier (`v2.4.0`)

An Obsidian desktop plugin that bridges **ZotLit** and **ZotFlow** into a single cohesive academic reading and synthesis workflow—eliminating split child-note modes, restoring one-click **Copy Zotero Deep Links (`Ctrl+Shift+Z`)** to exact PDF annotations, and adding fast inline 10-color semantic text highlighting.

*Vibe-coded open-source utility released under the MIT License.*

## Key Features

1. **Unified Aggregate Literature Note Routing**
   - Intercepts `zotero://note/...` (including Better Notes `?section=...` anchors) and `obsidian://zotflow?type=open-item-note` links so clicks always open and deep-scroll the unified Aggregate Literature Note—preserving working PDF-region jump links and the top navigation bar.
2. **Native Port of Zotero `Copy Z-Item` / `Copy Z-Link` (`Ctrl+Shift+Z` & Context Menu)**
   - Extracts `data-annotation` JSON metadata (`attachmentKey`, `annotationKey`, `pageIndex`, `pageLabel`) and frontmatter creators/year to copy clean APA Markdown deep links (`[Author, Year, p. X](zotero://open-pdf/library/items/KEY?page=P&annotation=ANNO)`)—or full quote + link—directly from Literature Notes or ZotFlow's PDF Reader.
   - Plain-clicking `zotero://open-pdf/...` links inside Obsidian opens the exact highlight inside ZotFlow's built-in PDF Reader; `Shift+Click` opens external Zotero Desktop.
3. **Race-Free Child-Note & Excalidraw Visual-Book Jump Bar**
   - Injects a deduplicated pill bar at the top of synced `_Literature_Notes/` tabs for instant 1-click scrolling across multi-note Zotero items, copying Z-Links, and launching paired `.excalidraw.md` visual summaries.
4. **Audio/Podcast Attachment Interceptor (Linux / Flatpak Ready)**
   - Prevents `.wav`/`.mp3`/`.m4a` Zotero attachments (e.g., NotebookLM Deep Dive podcasts) from crashing PDF reader views by forwarding them cleanly to the host OS media player via `xdg-open` / `flatpak-spawn --host`.
5. **10-Shortcut Inline Semantic Text Coloring (`Alt+1`..`Alt+9`, `Alt+0`)**
   - Fast OneNote/Zotero-style inline `<span style="color: ...">` coloring and `<mark>` highlights with recursive clean-strip (`Alt+0`).

## Installation

Copy `main.js`, `manifest.json`, and `styles.css` into `<YourVault>/.obsidian/plugins/zotlit-zotflow-bridge/` and enable the plugin in **Settings → Community plugins**.
