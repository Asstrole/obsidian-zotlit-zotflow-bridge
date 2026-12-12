# ZotLit + ZotFlow Bridge

Unifies **[ZotLit](https://github.com/PKM-er/obsidian-zotlit)** (fast local Zotero SQLite browsing & `@citekey` citations) and **[ZotFlow](https://github.com/duanxianpi/obsidian-zotflow)** (bidirectional Markdown/Zotero note sync & embedded Zotero 7 PDF Reader) into a seamless side-by-side Zotero 7 research environment inside Obsidian.

> **Companion Zotero 7 Desktop Plugin:** Pair with **[Taxonomy Note-Taker for Zotero 7](https://github.com/Asstrole/zotero-taxonomy-notetaker)** so the 3-mode floating taxonomy palette (`A` Text · `🖍` Highlight · `U` Colored Underline), `Aa` text formatting dropdown, `🔊` studio audio pronunciation, `Alt+1..9` shortcuts, and 1-click Obsidian bridge buttons match 1-to-1 across Zotero 7 and Obsidian.

---

## Key Features (`v2.8.0`)

1. **Zotero-Native PDF → Note Drag, Drop & Paste (Two-Way Round-Trip to Zotero 7)**
   - Dragging or copying a PDF highlight—or an unsaved text selection—from ZotFlow's embedded PDF Reader into an adjacent note inserts genuine Zotero `<span class="highlight" data-annotation="...">` + `<span class="citation" data-citation="...">` markup (with printed `pageLabel` and `position.rects`) that syncs back into Zotero 7 as a live, clickable PDF link.
   - Injects a clickable & draggable **`📥 Add to Note`** pill directly into the PDF Reader's selection popover, annotation sidebar headers, and right-click context menu.
2. **Autonomous Standalone Child-Note Tabs & Fuzzy Heading Deep-Scroll**
   - Clicking a Zotero child note in ZotLit (`zotero://note/...`) or an inter-note link (`open-item-note`) opens ZotFlow's standalone child-note editor tab (`Alt+Click` opens the combined parent literature note; `Shift+Click` opens Zotero Desktop) and fuzzy-scrolls directly to target `#` / `##` / `###` headings even when wrapped in `<span class="highlight">`.
   - Clicking PDF links (`open-attachment`, `open-annotation`, or raw `<span data-annotation>` quotes) opens the PDF in the **adjacent split pane** with exact highlight `rects` spotlighting so your note stays visible side-by-side.
3. **Inline Citation Popover & `Copy Z-Link` (`Ctrl+Shift+Z`)**
   - Clicking any `(Author, Year, p. X)` citation pops up a Zotero-style mini-bar: **`📄 Open PDF (p. X)`** · **`📝 Overview`** · **`📚 Show in Zotero`** · **`🔗 Copy Z-Link`**.
   - Press `Ctrl+Shift+Z` (or right-click in any note or PDF Reader) to copy formatted `[Author, Year, p. X](zotero://open-pdf/...)` deep links.
4. **3-Mode Floating Taxonomy Palette (`A` Text · `🖍` Highlight · `U` Colored Underline) + `Aa` Format + `🔊` Pronunciation**
   - Full parity with **[Taxonomy Note-Taker for Zotero 7](https://github.com/Asstrole/zotero-taxonomy-notetaker)**: select 3+ characters in any Markdown note or standalone ZotFlow note editor to reveal the floating pill with:
     - **3-mode segmented switcher:** `A` Text Color (`<span style="color: …">`), `🖍` Background Highlight (`<mark class="hl-…">` in Markdown notes, or native `<span style="background-color: #hex80">` inside ZotFlow synced child-note editors), and `U` Colored Underline (`<u style="text-decoration-color: …">`, syncing cleanly into Zotero 7's native underline mark).
     - Optional shortcut digits (`1..9`) inside dots + explicit Soft Gray (`#B0B4BC`) swatch.
     - **`Aa` Text Formatting dropdown** (Bold, Italic, Underline, Strikethrough, Sub/Superscript, Inline Code, Headings 1–3, Paragraph, Bulleted / To-do / Numbered Lists, Block Quote).
     - **`🔤` Large Sky-Blue Headword** (`Alt+Shift+5`, clean without forced underline), **`🧹` Clear** (`Alt+0`, clears color, highlight & colored underline), and **`🔊` Studio Audio Pronunciation** (5-tier live US audio + offline fallback).
5. **Media, Snapshot & OneNote Link Rescuers**
   - Launches `.wav` / `.mp3` Zotero audio attachments and `.html` snapshots in your system player/browser instead of crashing the PDF reader, launches linked Excalidraw Visual Books from ZotLit in 1 click, and repairs OneNote-mangled `http://zotero://...` links automatically.

---

## Installation

### Option A — Install via BRAT (1-Click Auto-Updates)
1. Install **[BRAT](https://obsidian.md/plugins?id=obsidian42-brat)** from Obsidian's Community Plugins browser.
2. Open **Settings → BRAT → Add Beta plugin** and enter:
   ```text
   Asstrole/obsidian-zotlit-zotflow-bridge
   ```
3. Enable **ZotLit + ZotFlow Bridge** under **Settings → Community plugins**.

### Option B — Manual Release Install
1. Download `main.js`, `manifest.json`, and `styles.css` from the [Latest Release](https://github.com/Asstrole/obsidian-zotlit-zotflow-bridge/releases/latest).
2. Place all three files into `<YourVault>/.obsidian/plugins/zotlit-zotflow-bridge/` and enable the plugin in Obsidian.

---

## License

[MIT](LICENSE)
