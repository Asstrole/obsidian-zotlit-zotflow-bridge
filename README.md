# ZotLit + ZotFlow Bridge

Unifies **[ZotLit](https://github.com/PKM-er/obsidian-zotlit)** (fast local Zotero SQLite browsing & `@citekey` citations) and **[ZotFlow](https://github.com/duanxianpi/obsidian-zotflow)** (bidirectional Markdown/Zotero note sync & embedded Zotero 7 PDF Reader) into a seamless side-by-side Zotero 7 research environment inside Obsidian.

> **Complete Zotero 7 ⇄ Obsidian Research Suite:**
> - **[Taxonomy Note-Taker for Obsidian](https://github.com/Asstrole/obsidian-taxonomy-notetaker)** — standalone 3-mode floating semantic palette (`[A]` Text · `[🖍]` Highlight · `[U]` Colored Underline), `Aa` formatting, `🔊` pronunciation, and colored `[!tnt-1..9]` summary boxes for Notes, ZotLit & ZotFlow PDFs.
> - **[Taxonomy Note-Taker for Zotero 7](https://github.com/Asstrole/zotero-taxonomy-notetaker)** — identical semantic palette, note fonts (`F`), colored summary notes, and 1-click Obsidian launch inside Zotero Desktop.
> - **[Taxonomy PDF Triage for Obsidian](https://github.com/Asstrole/obsidian-taxonomy-triage)** & **[for Zotero 7](https://github.com/Asstrole/zotero-taxonomy-triage)** — optional verbatim-grounded AI first-pass PDF highlighter and colored summary builder (Gemini BYOK or 100% local Ollama).

![ZotLit + ZotFlow Bridge Unified Ecosystem](docs/ecosystem.svg)

---

## Feature Summary

| Feature | What it does |
|---|---|
| **2-Way PDF → Note Drag, Drop & Paste** | Dragging or copying a PDF highlight—or unsaved text selection—from ZotFlow's embedded PDF Reader into an adjacent note inserts genuine Zotero `<span class="highlight" data-annotation="...">` + `<span class="citation" data-citation="...">` markup (preserving printed `pageLabel` and `position.rects`) that syncs back into Zotero 7 as a live, clickable PDF link. |
| **Clickable & Draggable `📥 Add to Note` Pill** | Injected directly into the PDF Reader's text-selection popover, annotation sidebar cards, and right-click context menu for one-click quote insertion into the adjacent note. |
| **Autonomous Standalone Child-Note Tabs** | Clicking a Zotero child note in ZotLit (`zotero://note/...`) or an inter-note link (`open-item-note`) opens ZotFlow's standalone child-note editor tab directly (`Alt+Click` opens the combined literature note; `Shift+Click` opens Zotero Desktop) with automatic fuzzy deep-scroll to `#` / `##` / `###` headings. |
| **Smart Adjacent Split-Pane PDF Routing** | Clicking any PDF link (`open-attachment`, `open-annotation`, or raw `<span data-annotation>` quote) opens the PDF in the **adjacent split pane** and spotlights the exact highlight `rects` so your active note stays open side-by-side. |
| **Inline Citation Popover & `Copy Z-Link` (`Ctrl+Shift+Z`)** | Clicking any `(Author, Year, p. X)` citation opens a Zotero-style mini-bar: **`📄 Open PDF (p. X)`** · **`📝 Overview`** · **`📚 Show in Zotero`** · **`🔗 Copy Z-Link`**. Press `Ctrl+Shift+Z` (or right-click) to copy `[Author, Year, p. X](zotero://open-pdf/...)` deep links. |
| **Media, HTML Snapshot, Excalidraw & OneNote Rescuers** | Opens `.wav` / `.mp3` Zotero audio files and `.html` snapshots in your system player/browser instead of crashing the PDF reader, opens linked Excalidraw Visual Books from ZotLit in 1 click, and repairs OneNote-mangled `http://zotero://...` URLs automatically. |

---

## How-To Workflows

### Side-by-Side PDF Reading & Note-Taking
1. Open any literature note or standalone Zotero child note in Obsidian.
2. Click any PDF link (`open-attachment`, `open-annotation`, or citation popover **`📄 Open PDF`**) — the PDF opens cleanly in the adjacent split pane without replacing your note.
3. Highlight a passage in the PDF and drag it (or click **`📥 Add to Note`**) straight into your note. The inserted quote retains full Zotero metadata so it stays linked both in Obsidian and inside Zotero 7.

### Opening Child Notes From ZotLit
- **Regular Click** on a child note link → opens ZotFlow's standalone child-note editor tab (ready for instant color-coding with [Taxonomy Note-Taker](https://github.com/Asstrole/obsidian-taxonomy-notetaker)).
- **`Alt+Click`** → opens the parent Markdown literature note.
- **`Shift+Click`** → reveals the note directly in Zotero Desktop.

---

## Installation

### Option A — Install via BRAT (1-Click Auto-Updates)
1. Install **[BRAT](https://obsidian.md/plugins?id=obsidian42-brat)** from Obsidian's Community Plugins browser.
2. Open **Settings → BRAT → Add Beta plugin** and enter:
   ```text
   Asstrole/obsidian-zotlit-zotflow-bridge
   ```
   *(Recommended companions: `Asstrole/obsidian-taxonomy-notetaker` and `Asstrole/obsidian-taxonomy-triage`.)*
3. Enable **ZotLit + ZotFlow Bridge** under **Settings → Community plugins**.

### Option B — Manual Release Install
1. Download `main.js`, `manifest.json`, and `styles.css` from the [Latest Release](https://github.com/Asstrole/obsidian-zotlit-zotflow-bridge/releases/latest).
2. Place all three files into `<YourVault>/.obsidian/plugins/zotlit-zotflow-bridge/` and enable the plugin in Obsidian.

---

## License

[MIT](LICENSE)
