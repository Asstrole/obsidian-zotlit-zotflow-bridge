# ZotLit + ZotFlow Bridge

Unifies **[ZotLit](https://github.com/PKM-er/obsidian-zotlit)** (fast local Zotero SQLite browsing & `@citekey` citations) and **[ZotFlow](https://github.com/duanxianpi/obsidian-zotflow)** (bidirectional Markdown/Zotero note sync & embedded Zotero 7 PDF Reader) into a seamless side-by-side Zotero 7 research environment inside Obsidian.

> **Companion Taxonomy Palette Suite (Recommended):**
> - **[Taxonomy Note-Taker for Obsidian](https://github.com/Asstrole/obsidian-taxonomy-notetaker)** — standalone 3-mode floating taxonomy palette (`[A]` Text · `[🖍]` Highlight · `[U]` Colored Underline), `Aa` text formatting menu, `🔊` studio audio pronunciation, and `Alt+1..9` shortcuts (split out in `2.9.0` so non-Zotero Obsidian users can install and customize it independently, while automatically adapting highlight markup inside ZotFlow child-note tabs).
> - **[Taxonomy Note-Taker for Zotero 7](https://github.com/Asstrole/zotero-taxonomy-notetaker)** — identical semantic palette, note fonts, colored underlines, `Aa` formatting, pronunciation, and 1-click Obsidian launch buttons inside Zotero Desktop.

---

## Key Features (`v2.9.0`)

1. **Zotero-Native PDF → Note Drag, Drop & Paste (Two-Way Round-Trip to Zotero 7)**
   - Dragging or copying a PDF highlight—or an unsaved text selection—from ZotFlow's embedded PDF Reader into an adjacent note inserts genuine Zotero `<span class="highlight" data-annotation="...">` + `<span class="citation" data-citation="...">` markup (with printed `pageLabel` and `position.rects`) that syncs back into Zotero 7 as a live, clickable PDF link.
   - Injects a clickable & draggable **`📥 Add to Note`** pill directly into the PDF Reader's selection popover, annotation sidebar headers, and right-click context menu.
2. **Autonomous Standalone Child-Note Tabs & Fuzzy Heading Deep-Scroll**
   - Clicking a Zotero child note in ZotLit (`zotero://note/...`) or an inter-note link (`open-item-note`) opens ZotFlow's standalone child-note editor tab (`Alt+Click` opens the combined parent literature note; `Shift+Click` opens Zotero Desktop) and fuzzy-scrolls directly to target `#` / `##` / `###` headings even when wrapped in `<span class="highlight">`.
   - Clicking PDF links (`open-attachment`, `open-annotation`, or raw `<span data-annotation>` quotes) opens the PDF in the **adjacent split pane** with exact highlight `rects` spotlighting so your note stays visible side-by-side.
3. **Inline Citation Popover & `Copy Z-Link` (`Ctrl+Shift+Z`)**
   - Clicking any `(Author, Year, p. X)` citation pops up a Zotero-style mini-bar: **`📄 Open PDF (p. X)`** · **`📝 Overview`** · **`📚 Show in Zotero`** · **`🔗 Copy Z-Link`**.
   - Press `Ctrl+Shift+Z` (or right-click in any note or PDF Reader) to copy formatted `[Author, Year, p. X](zotero://open-pdf/...)` deep links.
4. **Media, Snapshot & OneNote Link Rescuers**
   - Launches `.wav` / `.mp3` Zotero audio attachments and `.html` snapshots in your system player/browser instead of crashing the PDF reader, launches linked Excalidraw Visual Books from ZotLit in 1 click, and repairs OneNote-mangled `http://zotero://...` links automatically.

---

## Installation

### Option A — Install via BRAT (1-Click Auto-Updates)
1. Install **[BRAT](https://obsidian.md/plugins?id=obsidian42-brat)** from Obsidian's Community Plugins browser.
2. Open **Settings → BRAT → Add Beta plugin** and enter:
   ```text
   Asstrole/obsidian-zotlit-zotflow-bridge
   ```
   *(Optionally also add `Asstrole/obsidian-taxonomy-notetaker` for the matching floating taxonomy palette.)*
3. Enable **ZotLit + ZotFlow Bridge** under **Settings → Community plugins**.

### Option B — Manual Release Install
1. Download `main.js`, `manifest.json`, and `styles.css` from the [Latest Release](https://github.com/Asstrole/obsidian-zotlit-zotflow-bridge/releases/latest).
2. Place all three files into `<YourVault>/.obsidian/plugins/zotlit-zotflow-bridge/` and enable the plugin in Obsidian.

---

## License

[MIT](LICENSE)
