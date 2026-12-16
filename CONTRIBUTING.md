# Contributing to ZotLit + ZotFlow Bridge

Thank you for contributing to **ZotLit + ZotFlow Bridge**! Because this plugin bridges two independently maintained upstream Obsidian plugins (**ZotLit** and **ZotFlow**) alongside **Zotero 7**, pull requests must follow the dependency hardening, privacy, and code-hygiene standards below.

---

## Development Setup

1. Clone the repository and verify you are running **Node.js 20+** (built-in `node --test` runner is used with zero external test framework dependencies):
   ```bash
   git clone https://github.com/Asstrole/obsidian-zotlit-zotflow-bridge.git
   cd obsidian-zotlit-zotflow-bridge
   ```
2. Edit `src/main.js` and `styles.css`, then build `main.js`:
   ```bash
   npm run build
   ```
3. Verify syntax and run the unit & upstream contract test suites:
   ```bash
   node --check src/main.js
   node --check main.js
   npm test
   ```
4. To also validate upstream ZotFlow and ZotLit bundle contracts against your local Obsidian vault plugins directory:
   ```bash
   OBSIDIAN_PLUGINS_DIR="/path/to/your/vault/.obsidian/plugins" node --test test/upstream-contract.test.mjs
   ```

---

## Mandatory Architectural Standards

1. **Strict Adapter Isolation:**
   - All interactions with ZotFlow internals (IndexedDB stores, commands, Reader iframe/bridge, settings) must live inside `ZotFlowAdapter`.
   - All interactions with ZotLit internals (workspace events `zotlit:*`, DOM action bars) must live inside `ZotLitAdapter`.
   - Never call unindexed bulk loads on IndexedDB object stores — always use indexed `.get()` or streaming `openCursor()`.
2. **Zotero 7 Official Local API Only:**
   - All Tier 2 Local API requests must target `http://localhost:23119/api/...` with `{ "Zotero-Allowed-Request": "1", "Zotero-API-Version": "3" }`. Never hardcode `127.0.0.1` or make external network calls.
3. **Crash-Isolated Subsystems:**
   - Wrap every new feature in `this.runSafeFeature(name, settingKey, fn)` with a Settings toggle and guaranteed cleanup in `onunload()`.
4. **Obsidian Plugin Review & CSS Hygiene:**
   - Zero deprecated `workspace.activeLeaf` calls (use `getMostRecentLeaf()` / `getActiveViewOfType()`).
   - Zero `!important` overrides or invalid CSS declarations in `styles.css`.
   - Keep `manifest.json` description concise (`<= 250` characters) and release tags free of a `v` prefix (e.g., `3.0.0`).
   - Use true-color circular dot indicators (`<span style="color: #HEX;">●</span>` or CSS dots) for taxonomy colors.
5. **Strict Privacy & Zero-PII Hygiene:**
   - Never commit personal paths, local vault names, library IDs, or private credentials in code, tests, or documentation.
   - If you run a local PII scan script before opening a PR, pass your private pattern file via an untracked environment variable (`PII_PATTERNS_FILE`) rather than committing patterns into the repository.

---

## Submitting a Pull Request

- Keep PRs focused on a single bug fix or feature.
- Add or update unit tests in `test/bridge.test.mjs` covering your changes.
- Include output from `npm test` and, for UI or Reader changes, a short note describing tested Obsidian + ZotFlow + ZotLit versions (using **Settings → Copy Diagnostics**).
