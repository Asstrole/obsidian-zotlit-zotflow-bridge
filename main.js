const { Plugin, ItemView, MarkdownRenderer, Notice, PluginSettingTab, Setting } = require("obsidian");
const { spawn, spawnSync } = require("child_process");
const fs = require("fs");
const path = require("path");
const os = require("os");

const VIEW_TYPE_AGY = "antigravity-vault-agent-view";
const AGY_BIN = path.join(os.homedir(), ".gemini", "bin", "agy");
const GEMINI_SETTINGS_PATH = path.join(os.homedir(), ".gemini", "settings.json");
const GEMINI_ACCOUNTS_PATH = path.join(os.homedir(), ".gemini", "google_accounts.json");
const IS_FLATPAK = Boolean(process.env.FLATPAK_ID || fs.existsSync("/.flatpak-info"));
const FLATPAK_SETUP_CMD = "flatpak override --user --talk-name=org.freedesktop.Flatpak md.obsidian.Obsidian && gemini-login";

function resolveGeminiHostBin() {
  const candidates = [
    "/usr/local/bin/gemini",
    path.join(os.homedir(), ".local", "bin", "gemini"),
    "/usr/bin/gemini",
  ];
  if (!IS_FLATPAK) {
    for (const p of candidates) {
      if (fs.existsSync(p)) return p;
    }
  }
  return "/usr/local/bin/gemini";
}

function canFlatpakSpawnHost() {
  if (!IS_FLATPAK) return true;
  try {
    const res = spawnSync("flatpak-spawn", ["--host", "true"], { timeout: 2500 });
    return res.status === 0;
  } catch (_) {
    return false;
  }
}

const AGY_MODELS = [
  { value: "gemini-4-hydrogen-low", label: "Hydrogen · Low (Pool Saver)" },
  { value: "gemini-4-hydrogen-medium", label: "Hydrogen · Med (Balanced)" },
  { value: "gemini-4-hydrogen-high", label: "Hydrogen · High" },
  { value: "gemini-4-neon-medium", label: "Neon · Med (Fast Frontier)" },
  { value: "gemini-4-carbon-medium", label: "Carbon · Med (Synthesis)" },
  { value: "gemini-4-carbon-high", label: "Carbon · High (Max Rigor)" },
];

// Google restricts Gemini 4 (Hydrogen/Neon/Carbon) to the Antigravity backend (🚀 AGY);
// Gemini CLI v0.72 exposes Auto (2.5 Pro + 3.5 Flash, 65k output) at 0% AGY pool cost.
const GEMINI_MODELS = [
  { value: "auto", label: "Auto (2.5 Pro + 3.5 Flash · 65k)" },
  { value: "gemini-2.5-pro", label: "2.5 Pro (Reasoning · 65k)" },
  { value: "gemini-3.5-flash", label: "3.5 Flash (Fast Housekeeping)" },
  { value: "gemini-3.1-flash-lite", label: "3.1 Flash-Lite (Ultra-Light)" },
];

const DEFAULT_SETTINGS = {
  defaultEngine: "agy",
  defaultAgyModel: "gemini-4-hydrogen-medium",
  defaultGeminiModel: "auto",
  defaultMode: "write",
  geminiApiKey: "",
  injectVaultGuardrails: true,
  bridgeZotLitNotesToZotFlow: true,
  zoteroLibraryId: "",
};

function stripAnsi(str) {
  return (str || "").replace(/\x1B\[[0-9;]*[A-Za-z]|\r/g, "");
}

function cleanGeminiNoise(str) {
  return (str || "")
    .split("\n")
    .filter((line) => {
      const t = line.trim();
      if (t.startsWith("Warning: Basic terminal detected")) return false;
      if (t.startsWith("Warning: 256-color support not detected")) return false;
      if (t === "Ripgrep is not available. Falling back to GrepTool.") return false;
      if (t === "Loaded cached credentials.") return false;
      return true;
    })
    .join("\n");
}

class DualEngineSidebarView extends ItemView {
  constructor(leaf, plugin) {
    super(leaf);
    this.plugin = plugin;
    this.activeProc = null;
    this.engine = plugin.settings.defaultEngine || "agy";
    this.agyModel = plugin.settings.defaultAgyModel || "gemini-4-hydrogen-medium";
    this.geminiModel = plugin.settings.defaultGeminiModel || "auto";
    this.hasAgySession = false;
    this.hasGeminiSession = false;
    this.lastEngine = null;
    this.turnHistory = [];
    this.includeActiveNote = true;
  }

  getViewType() {
    return VIEW_TYPE_AGY;
  }

  getDisplayText() {
    return "AGY + Gemini";
  }

  getIcon() {
    return "rocket";
  }

  async onOpen() {
    const root = this.containerEl.children[1];
    root.empty();
    root.addClass("agy-sidebar-container");

    const topbar = root.createDiv({ cls: "agy-topbar" });

    const switchWrap = topbar.createDiv({ cls: "agy-engine-switch" });
    this.agyBtn = switchWrap.createEl("button", {
      cls: "agy-engine-btn",
      text: "🚀 AGY",
      attr: { title: "Antigravity CLI (Gemini 4 Hydrogen/Neon/Carbon · Zotero MCP · Ultra Pool)" },
    });
    this.gemBtn = switchWrap.createEl("button", {
      cls: "agy-engine-btn",
      text: "✨ Gemini",
      attr: { title: "Gemini CLI v0.72 (Auto 2.5 Pro/3.5 Flash · 0% AGY Pool · Housekeeping)" },
    });

    this.agyBtn.addEventListener("click", () => this.setEngine("agy"));
    this.gemBtn.addEventListener("click", () => this.setEngine("gemini"));

    const rightWrap = topbar.createDiv({ cls: "agy-topbar-right" });
    this.quotaPill = rightWrap.createDiv({
      cls: "agy-quota-pill",
      text: "AGY: …",
      attr: { title: "Click to refresh Antigravity Ultra pool quota" },
    });
    this.quotaPill.addEventListener("click", () => this.refreshQuota(true));

    const authBtn = rightWrap.createEl("button", {
      cls: "agy-icon-btn",
      text: "🔑",
      attr: { title: "Check / Re-run Gemini CLI Google OAuth Login" },
    });
    authBtn.addEventListener("click", () => this.launchGeminiOAuthKonsole());

    const newBtn = rightWrap.createEl("button", {
      cls: "agy-icon-btn",
      text: "＋",
      attr: { title: "Start New Chat Session" },
    });
    newBtn.addEventListener("click", () => {
      this.hasAgySession = false;
      this.hasGeminiSession = false;
      this.lastEngine = null;
      this.turnHistory = [];
      this.messagesEl.empty();
      this.appendSystemHint("New unified chat started. Switch freely between 🚀 AGY (Gemini 4 + Zotero MCP) and ✨ Gemini (0% AGY pool).");
    });

    const controls = root.createDiv({ cls: "agy-controls" });

    this.modelSelect = controls.createEl("select", { cls: "agy-select-model" });
    this.modelSelect.addEventListener("change", () => {
      if (this.engine === "agy") {
        this.agyModel = this.modelSelect.value;
      } else {
        this.geminiModel = this.modelSelect.value;
      }
    });

    this.modeSelect = controls.createEl("select", { cls: "agy-select-mode" });
    this.modeSelect.createEl("option", { value: "write", text: "✏️ Write" });
    this.modeSelect.createEl("option", { value: "plan", text: "🔒 Plan" });
    this.modeSelect.value = this.plugin.settings.defaultMode || "write";

    this.ctxChip = controls.createDiv({
      cls: "agy-ctx-chip is-on",
      text: "📎 Note",
      attr: { title: "Toggle passing active Obsidian note path & selected text" },
    });
    this.ctxChip.addEventListener("click", () => {
      this.includeActiveNote = !this.includeActiveNote;
      this.ctxChip.toggleClass("is-on", this.includeActiveNote);
      this.updateActiveFileHint();
    });

    this.messagesEl = root.createDiv({ cls: "agy-messages" });
    this.appendSystemHint(
      "🚀 AGY runs Gemini 4 (Hydrogen/Neon/Carbon) + Zotero MCP. ✨ Gemini runs Gemini CLI v0.72 (Auto 2.5 Pro/3.5 Flash) at 0% AGY pool cost."
    );

    const inputArea = root.createDiv({ cls: "agy-input-area" });
    this.textarea = inputArea.createEl("textarea", {
      cls: "agy-textarea",
    });

    this.textarea.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        this.sendPrompt();
      }
    });

    const btnRow = inputArea.createDiv({ cls: "agy-btn-row" });
    this.fileHintEl = btnRow.createDiv({ cls: "agy-hint-file", text: "" });

    const btnGroup = btnRow.createDiv({ cls: "agy-btn-group" });
    this.stopBtn = btnGroup.createEl("button", { text: "Stop" });
    this.stopBtn.disabled = true;
    this.stopBtn.addEventListener("click", () => {
      if (this.activeProc) {
        this.activeProc.kill("SIGTERM");
        new Notice("Stopped running task.");
      }
    });

    this.sendBtn = btnGroup.createEl("button", { cls: "mod-cta", text: "Send ↵" });
    this.sendBtn.addEventListener("click", () => this.sendPrompt());

    this.registerEvent(
      this.app.workspace.on("file-open", () => this.updateActiveFileHint())
    );

    this.setEngine(this.engine);
    this.updateActiveFileHint();
    this.refreshQuota(false);
  }

  setEngine(engine) {
    this.engine = engine === "agy" ? "agy" : "gemini";
    this.agyBtn.toggleClass("is-active-agy", this.engine === "agy");
    this.gemBtn.toggleClass("is-active-gemini", this.engine === "gemini");

    this.modelSelect.empty();
    const list = this.engine === "agy" ? AGY_MODELS : GEMINI_MODELS;
    for (const item of list) {
      this.modelSelect.createEl("option", { value: item.value, text: item.label });
    }
    const targetVal = this.engine === "agy" ? this.agyModel : this.geminiModel;
    this.modelSelect.value = list.some((m) => m.value === targetVal) ? targetVal : list[0].value;

    if (this.textarea) {
      this.textarea.placeholder =
        this.engine === "agy"
          ? "Ask 🚀 Antigravity (Gemini 4 Hydrogen/Neon/Carbon + Zotero MCP)… Ctrl+Enter"
          : "Ask ✨ Gemini v0.72 (Vault housekeeping, frontmatter, summaries — 0% AGY pool)… Ctrl+Enter";
    }
  }

  updateActiveFileHint() {
    if (!this.fileHintEl) return;
    if (!this.includeActiveNote) {
      this.fileHintEl.setText("📎 Context off");
      return;
    }
    const f = this.app.workspace.getActiveFile();
    this.fileHintEl.setText(f ? `📎 ${f.basename}` : "📎 No active note");
    if (f) this.fileHintEl.setAttr("title", f.path);
  }

  appendSystemHint(text) {
    const el = this.messagesEl.createDiv({ cls: "agy-msg agy-msg-system" });
    el.setText(text);
  }

  refreshQuota(notifyUser) {
    if (!fs.existsSync(AGY_BIN)) {
      this.quotaPill.setText("AGY: n/a");
      return;
    }
    if (notifyUser) this.quotaPill.setText("AGY: ↻");
    const env = Object.assign({}, process.env, {
      PATH: `${path.join(os.homedir(), ".gemini", "bin")}:/usr/local/bin:/usr/bin:/bin`,
    });
    let out = "";
    try {
      const p = spawn(AGY_BIN, ["usage"], { env });
      p.stdout.on("data", (d) => (out += d.toString()));
      p.stderr.on("data", (d) => (out += d.toString()));
      p.on("close", () => {
        const clean = stripAnsi(out);
        const m5 = clean.match(/Gemini Models\s+Five Hour Limit Remaining\s+(\d+%)\s+([^\n]+)/);
        const mW = clean.match(/Gemini Models\s+Weekly Limit Remaining\s+(\d+%)\s+([^\n]+)/);
        if (m5 && mW) {
          this.quotaPill.setText(`AGY ${m5[1]} 5h · ${mW[1]} wk`);
          this.quotaPill.setAttr(
            "title",
            `Antigravity Gemini Pool\n5-Hour: ${m5[1]} (resets ${m5[2].trim()})\nWeekly: ${mW[1]} (resets ${mW[2].trim()})\nClick to refresh`
          );
          if (notifyUser) new Notice(`AGY Gemini Pool: ${m5[1]} (5h) · ${mW[1]} (weekly)`);
        } else {
          this.quotaPill.setText("AGY Pool");
        }
      });
    } catch (_) {
      this.quotaPill.setText("AGY Pool");
    }
  }

  checkGeminiPrerequisites() {
    if (IS_FLATPAK && !canFlatpakSpawnHost()) {
      return {
        kind: "flatpak",
        reason:
          "Quit and reopen Obsidian once (File → Quit) so your newly granted Flatpak host permission activates.",
      };
    }

    const apiKey = (this.plugin.settings.geminiApiKey || "").trim();
    if (apiKey) return null;

    try {
      if (fs.existsSync(GEMINI_SETTINGS_PATH)) {
        const cfg = JSON.parse(fs.readFileSync(GEMINI_SETTINGS_PATH, "utf8"));
        if (cfg?.security?.auth?.selectedType === "vertex-ai") {
          return {
            kind: "oauth",
            reason: "Gemini CLI is still set to 'vertex-ai' instead of Google OAuth.",
          };
        }
      }
      if (fs.existsSync(GEMINI_ACCOUNTS_PATH)) {
        const acc = JSON.parse(fs.readFileSync(GEMINI_ACCOUNTS_PATH, "utf8"));
        if (!acc.active) {
          return {
            kind: "oauth",
            reason: "Gemini CLI has no active Google OAuth login yet.",
          };
        }
      }
    } catch (_) {}
    return null;
  }

  ensureOAuthSelectedInSettings() {
    let cfg = {};
    if (fs.existsSync(GEMINI_SETTINGS_PATH)) {
      fs.copyFileSync(GEMINI_SETTINGS_PATH, `${GEMINI_SETTINGS_PATH}.bak`);
      try {
        cfg = JSON.parse(fs.readFileSync(GEMINI_SETTINGS_PATH, "utf8"));
      } catch (_) {
        cfg = {};
      }
    }
    if (!cfg.security) cfg.security = {};
    if (!cfg.security.auth) cfg.security.auth = {};
    cfg.security.auth.selectedType = "oauth-personal";
    fs.writeFileSync(GEMINI_SETTINGS_PATH, JSON.stringify(cfg, null, 2) + "\n", "utf8");
  }

  launchGeminiOAuthKonsole() {
    try {
      this.ensureOAuthSelectedInSettings();

      if (IS_FLATPAK && !canFlatpakSpawnHost()) {
        const bubble = this.messagesEl.createDiv({ cls: "agy-msg agy-msg-gemini" });
        this.renderFlatpakBridgeCard(
          bubble,
          "Restart Obsidian fully (File → Quit, then reopen) to activate your Flatpak host permission."
        );
        this.messagesEl.scrollTop = this.messagesEl.scrollHeight;
        return;
      }

      const gemBin = resolveGeminiHostBin();
      const innerCmd = `env -u GOOGLE_API_KEY -u GEMINI_API_KEY -u GOOGLE_GENAI_USE_VERTEXAI -u GOOGLE_CLOUD_PROJECT "${gemBin}"`;
      const spawnBin = IS_FLATPAK ? "flatpak-spawn" : "konsole";
      const spawnArgs = IS_FLATPAK
        ? ["--host", "konsole", "-e", "bash", "-lc", `echo '=== Gemini CLI Google OAuth Check (type /quit when ready) ==='; ${innerCmd}`]
        : ["-e", "bash", "-lc", `echo '=== Gemini CLI Google OAuth Check (type /quit when ready) ==='; ${innerCmd}`];

      const child = spawn(spawnBin, spawnArgs, { detached: true, stdio: "ignore" });
      let failed = false;
      child.on("error", (err) => {
        failed = true;
        new Notice("Could not open Konsole (" + err.message + "). Run 'gemini-login' in Konsole.");
      });
      child.unref();
      setTimeout(() => {
        if (!failed) {
          new Notice("Opened Konsole — type /quit once verified.");
        }
      }, 250);
    } catch (err) {
      new Notice("Could not launch Konsole: " + err.message);
    }
  }

  renderFlatpakBridgeCard(container, reason) {
    container.empty();
    const wrap = container.createDiv({ cls: "agy-auth-callout" });
    wrap.createEl("strong", { text: "🔄 Full Restart of Obsidian Needed Once" });
    wrap.createDiv({ text: reason });
    const copyBtn = wrap.createEl("button", {
      cls: "mod-cta",
      text: "📋 Copy Setup Command (If Not Already Run)",
    });
    copyBtn.addEventListener("click", () => {
      navigator.clipboard.writeText(FLATPAK_SETUP_CMD);
      new Notice("Copied! If you already ran flatpak override, simply File → Quit Obsidian and reopen.");
    });
    wrap.createEl("small", {
      text: "🚀 AGY works immediately without restarting.",
    });
  }

  renderGeminiAuthCard(container, reason) {
    container.empty();
    const wrap = container.createDiv({ cls: "agy-auth-callout" });
    wrap.createEl("strong", { text: "🔑 One-Time Gemini CLI Sign-In Needed" });
    wrap.createDiv({ text: reason });
    if (IS_FLATPAK && !canFlatpakSpawnHost()) {
      this.renderFlatpakBridgeCard(container, reason);
      return;
    }
    const btn = wrap.createEl("button", {
      cls: "mod-cta",
      text: "🔑 Open Konsole & Sign in with Google",
    });
    btn.addEventListener("click", () => this.launchGeminiOAuthKonsole());
    wrap.createEl("small", {
      text: "Or run 'gemini-login' in any Konsole window.",
    });
  }

  buildPromptPayload(rawPrompt, engine) {
    const parts = [];

    const isFirstTurnForEngine = engine === "agy" ? !this.hasAgySession : !this.hasGeminiSession;
    if (isFirstTurnForEngine && this.plugin.settings.injectVaultGuardrails && this.plugin.settings.customGuardrailPrompt) {
      parts.push(`[Vault Guardrails: ${this.plugin.settings.customGuardrailPrompt}]`);
    }

    if (this.lastEngine && this.lastEngine !== engine && this.turnHistory.length > 0) {
      const recent = this.turnHistory.slice(-2);
      const summary = recent
        .map(
          (t) =>
            `User (${t.engine.toUpperCase()}): ${t.prompt.slice(0, 400)}\nAssistant (${t.engine.toUpperCase()}): ${t.reply.slice(0, 800)}`
        )
        .join("\n---\n");
      parts.push(`[Recent Shared Chat Context]:\n${summary}`);
    }

    const activeFile = this.app.workspace.getActiveFile();
    if (this.includeActiveNote && activeFile) {
      parts.push(`[Active Obsidian File: ${activeFile.path}]`);
      const editor = this.app.workspace.activeEditor && this.app.workspace.activeEditor.editor;
      if (editor) {
        const sel = editor.getSelection();
        if (sel && sel.trim().length > 0) {
          parts.push(`[Selected Text]:\n${sel.trim()}`);
        }
      }
    }

    parts.push(rawPrompt);
    return { fullPrompt: parts.join("\n\n"), activeFile };
  }

  async sendPrompt() {
    if (this.activeProc) {
      new Notice("A task is still running — click Stop first.");
      return;
    }
    const rawPrompt = this.textarea.value.trim();
    if (!rawPrompt) return;

    const runEngine = this.engine;
    const runMode = this.modeSelect.value;
    const runModel = this.modelSelect.value;

    if (runEngine === "gemini") {
      const issue = this.checkGeminiPrerequisites();
      if (issue) {
        const warnBubble = this.messagesEl.createDiv({ cls: "agy-msg agy-msg-gemini" });
        if (issue.kind === "flatpak") {
          this.renderFlatpakBridgeCard(warnBubble, issue.reason);
        } else {
          this.renderGeminiAuthCard(warnBubble, issue.reason);
        }
        this.messagesEl.scrollTop = this.messagesEl.scrollHeight;
        return;
      }
    }

    this.textarea.value = "";

    const userBubble = this.messagesEl.createDiv({ cls: "agy-msg agy-msg-user" });
    userBubble.setText(rawPrompt);

    const agentBubble = this.messagesEl.createDiv({
      cls: `agy-msg ${runEngine === "agy" ? "agy-msg-agy" : "agy-msg-gemini"}`,
    });
    const metaRow = agentBubble.createDiv({ cls: "agy-msg-meta" });
    const badgeLabel =
      runEngine === "agy"
        ? `🚀 AGY · ${runModel.replace("gemini-4-", "")}`
        : `✨ Gemini · ${runModel.replace("gemini-", "")}`;
    const metaText = metaRow.createSpan({ text: `${badgeLabel} · running…` });

    const bodyEl = agentBubble.createDiv();
    const streamPre = bodyEl.createDiv({
      cls: "agy-msg-stream",
      text: runEngine === "agy" ? "Running Antigravity…" : "Running Gemini…",
    });
    this.messagesEl.scrollTop = this.messagesEl.scrollHeight;

    const { fullPrompt, activeFile } = this.buildPromptPayload(rawPrompt, runEngine);
    const vaultPath = this.app.vault.adapter.basePath;

    let bin = AGY_BIN;
    let args = [];
    const env = Object.assign({}, process.env, {
      PATH: `${path.join(os.homedir(), ".gemini", "bin")}:${path.join(os.homedir(), ".local", "bin")}:/app/bin:/usr/local/bin:/usr/bin:/bin:${process.env.PATH || ""}`,
      TERM: "xterm-256color",
      COLORTERM: "truecolor",
    });

    if (runEngine === "agy") {
      bin = AGY_BIN;
      args = [
        "-p",
        fullPrompt,
        "--mode",
        runMode === "write" ? "accept-edits" : "plan",
        "--dangerously-skip-permissions",
        "--model",
        runModel,
      ];
      if (this.hasAgySession) {
        args.push("-c");
      }
    } else {
      const gemBin = resolveGeminiHostBin();
      delete env.GOOGLE_API_KEY;
      delete env.GOOGLE_GENAI_USE_VERTEXAI;
      delete env.GOOGLE_CLOUD_PROJECT;
      delete env.GOOGLE_CLOUD_LOCATION;

      const customKey = (this.plugin.settings.geminiApiKey || "").trim();
      if (customKey) {
        env.GEMINI_API_KEY = customKey;
      } else {
        delete env.GEMINI_API_KEY;
      }

      const gemArgs = [
        "-p",
        fullPrompt,
        "-m",
        runModel,
        "--approval-mode",
        runMode === "write" ? "auto_edit" : "plan",
        "--skip-trust",
      ];
      if (this.hasGeminiSession) {
        gemArgs.push("-r", "latest");
      }

      if (IS_FLATPAK) {
        bin = "flatpak-spawn";
        const hostEnvArgs = [
          "--host",
          "env",
          "-u", "GOOGLE_API_KEY",
          "-u", "GOOGLE_GENAI_USE_VERTEXAI",
          "-u", "GOOGLE_CLOUD_PROJECT",
          "-u", "GOOGLE_CLOUD_LOCATION",
        ];
        if (customKey) {
          hostEnvArgs.push(`GEMINI_API_KEY=${customKey}`);
        } else {
          hostEnvArgs.push("-u", "GEMINI_API_KEY");
        }
        args = [...hostEnvArgs, gemBin, ...gemArgs];
      } else {
        bin = gemBin;
        args = gemArgs;
      }
    }

    this.sendBtn.disabled = true;
    this.stopBtn.disabled = false;
    const t0 = Date.now();

    let stdoutBuf = "";
    let stderrBuf = "";

    try {
      const proc = spawn(bin, args, { cwd: vaultPath, env });
      this.activeProc = proc;

      proc.stdout.on("data", (chunk) => {
        stdoutBuf += chunk.toString();
        const display = runEngine === "gemini" ? cleanGeminiNoise(stdoutBuf) : stripAnsi(stdoutBuf);
        streamPre.setText(display || "Working…");
        this.messagesEl.scrollTop = this.messagesEl.scrollHeight;
      });

      proc.stderr.on("data", (chunk) => {
        stderrBuf += chunk.toString();
      });

      proc.on("error", (err) => {
        this.activeProc = null;
        this.sendBtn.disabled = false;
        this.stopBtn.disabled = true;
        metaText.setText(`${badgeLabel} · launch error`);
        streamPre.setText(`Failed to launch ${bin}: ${err.message}`);
      });

      proc.on("close", async (code) => {
        this.activeProc = null;
        this.sendBtn.disabled = false;
        this.stopBtn.disabled = true;
        const elapsed = ((Date.now() - t0) / 1000).toFixed(1);

        const cleanOut = (runEngine === "gemini" ? cleanGeminiNoise(stdoutBuf) : stripAnsi(stdoutBuf)).trim();
        const cleanErr = (runEngine === "gemini" ? cleanGeminiNoise(stderrBuf) : stripAnsi(stderrBuf)).trim();

        if (code === 0 && cleanOut) {
          if (runEngine === "agy") {
            this.hasAgySession = true;
            this.refreshQuota(false);
          } else {
            this.hasGeminiSession = true;
          }
          this.lastEngine = runEngine;
          this.turnHistory.push({ engine: runEngine, prompt: rawPrompt, reply: cleanOut });

          metaText.setText(`${badgeLabel} · ${elapsed}s`);
          const copyBtn = metaRow.createEl("button", { cls: "agy-msg-copy", text: "Copy" });
          copyBtn.addEventListener("click", () => {
            navigator.clipboard.writeText(cleanOut);
            new Notice("Copied response");
          });

          bodyEl.empty();
          await MarkdownRenderer.render(
            this.app,
            cleanOut,
            bodyEl,
            activeFile ? activeFile.path : "",
            this
          );
        } else {
          metaText.setText(`${badgeLabel} · error (${elapsed}s)`);
          const combined = `${cleanOut}\n${cleanErr}`.trim();
          if (
            runEngine === "gemini" &&
            /UNAUTHENTICATED|401|API key not valid|ACCESS_TOKEN_TYPE_UNSUPPORTED|Login with Google/i.test(combined)
          ) {
            this.renderGeminiAuthCard(
              bodyEl,
              "Gemini CLI needs Google OAuth re-authentication (or an AI Studio key in Settings)."
            );
          } else {
            streamPre.setText(combined || `Process exited with code ${code}`);
          }
        }
        this.messagesEl.scrollTop = this.messagesEl.scrollHeight;
      });
    } catch (err) {
      this.activeProc = null;
      this.sendBtn.disabled = false;
      this.stopBtn.disabled = true;
      streamPre.setText(`Failed to launch ${bin}: ${err.message}`);
    }
  }

  async onClose() {
    if (this.activeProc) {
      this.activeProc.kill("SIGTERM");
    }
  }
}

class DualEngineSettingTab extends PluginSettingTab {
  constructor(app, plugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display() {
    const { containerEl } = this;
    containerEl.empty();
    containerEl.createEl("h3", { text: "Antigravity & Gemini Vault Chat (v2.2)" });

    new Setting(containerEl)
      .setName("Default Engine on Startup")
      .setDesc("🚀 Antigravity runs Gemini 4 (Hydrogen/Neon/Carbon) + Zotero MCP; ✨ Gemini runs Gemini CLI v0.72 at 0% AGY pool cost.")
      .addDropdown((dd) =>
        dd
          .addOption("agy", "🚀 Antigravity CLI (Gemini 4 + Zotero MCP)")
          .addOption("gemini", "✨ Gemini CLI v0.72 (Zero AGY Pool)")
          .setValue(this.plugin.settings.defaultEngine)
          .onChange(async (val) => {
            this.plugin.settings.defaultEngine = val;
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("Default Antigravity Model")
      .setDesc("Hydrogen · Low uses the smallest fraction of your Antigravity pool; Carbon · High is for deep reasoning.")
      .addDropdown((dd) => {
        for (const m of AGY_MODELS) dd.addOption(m.value, m.label);
        dd.setValue(this.plugin.settings.defaultAgyModel).onChange(async (val) => {
          this.plugin.settings.defaultAgyModel = val;
          await this.plugin.saveSettings();
        });
      });

    new Setting(containerEl)
      .setName("Default Gemini CLI Model")
      .setDesc("Auto routes dynamically between 2.5 Pro and 3.5 Flash (1M context, 65k output).")
      .addDropdown((dd) => {
        for (const m of GEMINI_MODELS) dd.addOption(m.value, m.label);
        dd.setValue(this.plugin.settings.defaultGeminiModel).onChange(async (val) => {
          this.plugin.settings.defaultGeminiModel = val;
          await this.plugin.saveSettings();
        });
      });

    new Setting(containerEl)
      .setName("Bridge ZotLit zotero:// Note Clicks Into ZotFlow Editor")
      .setDesc("Intercepts zotero://note/... links inside Obsidian and opens the editable Markdown note in _Literature_Notes/ via ZotFlow instead of launching Zotero's desktop editor.")
      .addToggle((tg) =>
        tg.setValue(this.plugin.settings.bridgeZotLitNotesToZotFlow).onChange(async (val) => {
          this.plugin.settings.bridgeZotLitNotesToZotFlow = val;
          await this.plugin.saveSettings();
        })
      );

    new Setting(containerEl)
      .setName("Enforce PhD Vault Safety Guardrails")
      .setDesc("Automatically reminds both engines that _Archive_OneNote_PhD/ is read-only and your 2020 MFA thesis remains private/uncited.")
      .addToggle((tg) =>
        tg.setValue(this.plugin.settings.injectVaultGuardrails).onChange(async (val) => {
          this.plugin.settings.injectVaultGuardrails = val;
          await this.plugin.saveSettings();
        })
      );
  }
}

module.exports = class AntigravityVaultPlugin extends Plugin {
  async onload() {
    await this.loadSettings();

    this.registerView(VIEW_TYPE_AGY, (leaf) => new DualEngineSidebarView(leaf, this));

    this.addRibbonIcon("rocket", "Open Antigravity & Gemini Vault Chat", () => {
      this.activateView();
    });

    this.addCommand({
      id: "open-antigravity-vault-agent",
      name: "Open Antigravity & Gemini Vault Chat",
      callback: () => this.activateView(),
    });

    this.addCommand({
      id: "toggle-vault-chat-engine",
      name: "Toggle Engine (🚀 Antigravity ↔ ✨ Gemini)",
      callback: async () => {
        await this.activateView();
        const leaves = this.app.workspace.getLeavesOfType(VIEW_TYPE_AGY);
        if (leaves.length > 0 && leaves[0].view instanceof DualEngineSidebarView) {
          const v = leaves[0].view;
          v.setEngine(v.engine === "agy" ? "gemini" : "agy");
          new Notice(`Switched Vault Chat to ${v.engine === "agy" ? "🚀 Antigravity" : "✨ Gemini"}`);
        }
      },
    });

    const dedupZotFlowTreeLeaves = () => {
      try {
        const leaves = this.app.workspace.getLeavesOfType("zotflow-tree-view");
        if (leaves.length > 1) {
          for (let i = 1; i < leaves.length; i++) {
            leaves[i].detach();
          }
        }
      } catch (_) {}
    };

    this.addCommand({
      id: "open-zotflow-tree-and-edit",
      name: "Open Zotero Notes Browser Inside Obsidian (ZotFlow Tree View — Deduplicated)",
      callback: () => {
        const leaves = this.app.workspace.getLeavesOfType("zotflow-tree-view");
        if (leaves.length > 0) {
          dedupZotFlowTreeLeaves();
          this.app.workspace.revealLeaf(leaves[0]);
        } else {
          this.app.commands.executeCommandById("zotflow:open-tree-view");
        }
      },
    });

    // =========================================================================
    // 1. Custom OneNote & Zotero Inline Text-Color / Highlight Taxonomy (v2.4.0)
    // =========================================================================
    const TAXONOMY_COLORS = [
      { id: "yellow",  num: "1", emoji: "🟡", name: "Yellow — Noteworthy / Emphasis / Directive",        hex: "#FFD400", mark: "hl-yellow" },
      { id: "orange",  num: "2", emoji: "🟠", name: "Orange — Questions / Ethics / Conflict / Doubt",    hex: "#F19837", mark: "hl-orange" },
      { id: "red",     num: "3", emoji: "🔴", name: "Red — Consequential Emphasis / Imperative",         hex: "#FF6666", mark: "hl-red" },
      { id: "green",   num: "4", emoji: "🟢", name: "Green — Results / Findings / Symptoms / Effects",   hex: "#5FB236", mark: "hl-green" },
      { id: "blue",    num: "5", emoji: "🔵", name: "Blue — Framework / Theories / Concepts / Terms",    hex: "#2EA8E5", mark: "hl-blue" },
      { id: "violet",  num: "6", emoji: "🟣", name: "Deep Violet — Purpose / Methods / RQs / Experiments",hex: "#9956BE", mark: "hl-violet" },
      { id: "magenta", num: "7", emoji: "🌸", name: "Bright Magenta — Knowledge Gaps / Further Research",hex: "#E56EEE", mark: "hl-magenta" },
      { id: "gray",    num: "8", emoji: "⚫", name: "Slate Gray — Manavelins / Literature Abstracts",    hex: "#7E8386", mark: "hl-gray" },
      { id: "white",   num: "9", emoji: "⚪", name: "Pure White — Crisp White Standout Emphasis",        hex: "#FFFFFF", mark: "hl-white" },
    ];

    const stripColorMarkup = (s) => {
      let prev = "";
      let cur = s || "";
      while (cur !== prev) {
        prev = cur;
        cur = cur
          .replace(/<span\s+style=["'][^"']*color:\s*[^"']+["']\s*>([\s\S]*?)<\/span>/gi, "$1")
          .replace(/<font\s+color=["'][^"']+["']\s*>([\s\S]*?)<\/font>/gi, "$1")
          .replace(/<mark(?:\s+[^>]*)?>([\s\S]*?)<\/mark>/gi, "$1");
      }
      return cur;
    };

    const applyFontColor = (editor, hex) => {
      const sel = editor.getSelection();
      if (!sel) {
        new Notice("Select words first to apply OneNote-style taxonomy font color.");
        return;
      }
      const clean = stripColorMarkup(sel);
      editor.replaceSelection(`<span style="color: ${hex}">${clean}</span>`);
    };

    const applyBgHighlight = (editor, markCls) => {
      const sel = editor.getSelection();
      if (!sel) {
        new Notice("Select words first to apply taxonomy highlight.");
        return;
      }
      const clean = stripColorMarkup(sel);
      editor.replaceSelection(`<mark class="${markCls}">${clean}</mark>`);
    };

    for (const tc of TAXONOMY_COLORS) {
      this.addCommand({
        id: `taxonomy-fontcolor-${tc.id}`,
        name: `Taxonomy Font Color (${tc.num}): ${tc.emoji} ${tc.name}`,
        hotkeys: [{ modifiers: ["Alt"], key: tc.num }],
        editorCallback: (editor) => applyFontColor(editor, tc.hex),
      });
      this.addCommand({
        id: `taxonomy-highlight-${tc.id}`,
        name: `Taxonomy Background Highlight: ${tc.emoji} ${tc.name}`,
        editorCallback: (editor) => applyBgHighlight(editor, tc.mark),
      });
    }

    this.addCommand({
      id: "taxonomy-fontcolor-default-gray",
      name: "Taxonomy Font Color: 🩶 Default Soft Light-Gray (#B0B4BC)",
      hotkeys: [{ modifiers: ["Alt", "Shift"], key: "8" }],
      editorCallback: (editor) => applyFontColor(editor, "#B0B4BC"),
    });

    this.addCommand({
      id: "taxonomy-clear-color",
      name: "Taxonomy Color: 🧹 Clear Inline Color / Highlight Back to Default Gray",
      hotkeys: [{ modifiers: ["Alt"], key: "0" }],
      editorCallback: (editor) => {
        const sel = editor.getSelection();
        if (sel) editor.replaceSelection(stripColorMarkup(sel));
      },
    });

    // =========================================================================
    // 1B. Native Port of Zotero "Copy Z-Item v10" / "Copy Z-Link Obs" (Ctrl+Shift+Z)
    // =========================================================================
    const formatApaAuthorYear = (fm, fallbackTitle) => {
      const rawCreators = Array.isArray(fm?.creators)
        ? fm.creators
        : Array.isArray(fm?.authors)
        ? fm.authors
        : fm?.author
        ? [fm.author]
        : [];
      const lastNames = rawCreators
        .map((c) => {
          const s = String(c || "").trim();
          if (!s) return "";
          if (s.includes(",")) return s.split(",")[0].trim();
          const parts = s.split(/\s+/);
          return parts[parts.length - 1];
        })
        .filter(Boolean);
      const yrMatch = String(fm?.year || fm?.date || "").match(/(?:18|19|20|21)\d{2}/);
      const yr = yrMatch ? yrMatch[0] : "n.d.";
      if (lastNames.length === 1) return `${lastNames[0]}, ${yr}`;
      if (lastNames.length === 2) return `${lastNames[0]} & ${lastNames[1]}, ${yr}`;
      if (lastNames.length >= 3) return `${lastNames[0]} et al., ${yr}`;
      return `${String(fm?.title || fallbackTitle || "Zotero Item").slice(0, 45)}, ${yr}`;
    };

    const escapeMdLinkLabel = (s) =>
      String(s || "")
        .replace(/\\/g, "\\\\")
        .replace(/\[/g, "\\[")
        .replace(/\]/g, "\\]");

    const extractZLinkDataFromLineOrFile = (file, txt, lineIdx) => {
      const fm = (file && this.app.metadataCache.getFileCache(file)?.frontmatter) || {};
      const baseApa = formatApaAuthorYear(fm, file?.basename);
      const lines = (txt || "").split("\n");
      const curLine = lines[lineIdx] || "";

      // 1. Check ZotFlow data-annotation JSON on current line (or nearby 2 lines)
      const searchWindow = [curLine, lines[lineIdx - 1] || "", lines[lineIdx + 1] || ""];
      for (const cand of searchWindow) {
        const mAnno = cand.match(/data-annotation="([^"]+)"/);
        if (mAnno) {
          try {
            const decoded = JSON.parse(decodeURIComponent(mAnno[1]));
            const attUri = String(decoded.attachmentURI || "");
            const attKey = (attUri.split("/").pop() || "").toUpperCase();
            const annoKey = String(decoded.annotationKey || "").toUpperCase();
            const pageIdx =
              decoded.position && typeof decoded.position.pageIndex === "number"
                ? decoded.position.pageIndex + 1
                : 1;
            const pageLabel = String(decoded.pageLabel || decoded.citationItem?.locator || pageIdx);
            const zoteroUri = attKey
              ? `zotero://open-pdf/library/items/${attKey}?page=${pageIdx}${annoKey ? `&annotation=${annoKey}` : ""}`
              : "";
            const plainText = cand
              .replace(/<span class="citation"[\s\S]*$/i, "")
              .replace(/<[^>]+>/g, "")
              .replace(/^>\s*/, "")
              .replace(/\s+/g, " ")
              .trim();
            if (zoteroUri) {
              const citeLabel = `${baseApa}, p. ${pageLabel}`;
              return {
                kind: "annotation",
                uri: zoteroUri,
                citeMd: `[${escapeMdLinkLabel(citeLabel)}](${zoteroUri})`,
                quoteMd: plainText
                  ? `${plainText} [${escapeMdLinkLabel(citeLabel)}](${zoteroUri})`
                  : `[${escapeMdLinkLabel(citeLabel)}](${zoteroUri})`,
              };
            }
          } catch (_) {}
        }

        // 2. Check explicit zotero://open-pdf or obsidian://zotflow?type=open-attachment on line
        const mDirectZot = cand.match(/(zotero:\/\/open-pdf\/library\/items\/[A-Z0-9]{8}[^\s)"']*)/i);
        if (mDirectZot) {
          const uri = mDirectZot[1];
          const pm = uri.match(/page=(\d+)/i);
          const citeLabel = pm ? `${baseApa}, p. ${pm[1]}` : baseApa;
          return {
            kind: "pdf",
            uri,
            citeMd: `[${escapeMdLinkLabel(citeLabel)}](${uri})`,
            quoteMd: `[${escapeMdLinkLabel(citeLabel)}](${uri})`,
          };
        }
        const mZfAtt = cand.match(
          /obsidian:\/\/zotflow\?type=open-attachment[^)"'\s]*key=([A-Z0-9]{8})(?:[^)"'\s]*navigation=([^)"'\s&]+))?/i
        );
        if (mZfAtt) {
          const attKey = mZfAtt[1].toUpperCase();
          let annoKey = "";
          if (mZfAtt[2]) {
            try {
              const nav = JSON.parse(decodeURIComponent(mZfAtt[2].replace(/&#x26;/g, "&")));
              annoKey = nav.annotationID || "";
            } catch (_) {}
          }
          const uri = `zotero://open-pdf/library/items/${attKey}${annoKey ? `?page=1&annotation=${annoKey}` : ""}`;
          return {
            kind: "pdf",
            uri,
            citeMd: `[${escapeMdLinkLabel(baseApa)}](${uri})`,
            quoteMd: `[${escapeMdLinkLabel(baseApa)}](${uri})`,
          };
        }
      }

      // 3. Check if cursor is inside a specific <!-- ZF_NOTE_BEG_<KEY> --> child-note block
      let enclosingNoteKey = "";
      let enclosingNoteHeading = "";
      for (let i = Math.min(lineIdx, lines.length - 1); i >= 0; i--) {
        if (/<!--\s*ZF_NOTE_END_/.test(lines[i]) && i < lineIdx) break;
        const mBeg = lines[i].match(/<!--\s*ZF_NOTE_BEG_([A-Z0-9]{8})\s*-->/);
        if (mBeg) {
          enclosingNoteKey = mBeg[1].toUpperCase();
          for (let j = i + 1; j < Math.min(i + 10, lines.length); j++) {
            const l = lines[j].trim();
            if (!l || l.startsWith("<!--")) continue;
            enclosingNoteHeading = l
              .replace(/<[^>]+>/g, "")
              .replace(/^[\\#>*\s“"']+/, "")
              .trim()
              .slice(0, 55);
            break;
          }
          break;
        }
      }

      // 4. Find first PDF attachment in ## Attachments if available, plus parent item key
      const mFirstPdf = (txt || "").match(
        /\[[^\]]+\.pdf\]\(obsidian:\/\/zotflow\?type=open-attachment[^)]*key=([A-Z0-9]{8})\)/i
      );
      const pdfAttKey = mFirstPdf ? mFirstPdf[1].toUpperCase() : "";
      const parentKey = String(fm["zotero-key"] || fm["zotero_key"] || "").toUpperCase();

      if (enclosingNoteKey) {
        const noteUri = `zotero://note/u/${enclosingNoteKey}/`;
        const noteLabel = enclosingNoteHeading ? `${enclosingNoteHeading} (${baseApa})` : baseApa;
        return {
          kind: "note",
          uri: noteUri,
          citeMd: `[${escapeMdLinkLabel(noteLabel)}](${noteUri})`,
          quoteMd: pdfAttKey
            ? `[${escapeMdLinkLabel(baseApa)}](zotero://open-pdf/library/items/${pdfAttKey})`
            : `[${escapeMdLinkLabel(noteLabel)}](${noteUri})`,
        };
      }

      if (pdfAttKey) {
        const uri = `zotero://open-pdf/library/items/${pdfAttKey}`;
        return {
          kind: "item-pdf",
          uri,
          citeMd: `[${escapeMdLinkLabel(baseApa)}](${uri})`,
          quoteMd: `[${escapeMdLinkLabel(baseApa)}](${uri})`,
        };
      }

      if (parentKey) {
        const uri = `zotero://select/library/items/${parentKey}`;
        return {
          kind: "item",
          uri,
          citeMd: `[${escapeMdLinkLabel(baseApa)}](${uri})`,
          quoteMd: `[${escapeMdLinkLabel(baseApa)}](${uri})`,
        };
      }

      return null;
    };

    const copyTextToClipboard = async (text, msg) => {
      try {
        await navigator.clipboard.writeText(text);
        new Notice(msg || `🔗 Copied Zotero link: ${text.slice(0, 72)}`);
      } catch (e) {
        new Notice(`Clipboard error: ${e.message}`);
      }
    };

    this.addCommand({
      id: "copy-zotero-deep-link",
      name: "Copy Z-Link (Copy Z-Item v10 — Exact PDF Region / Note / Item Link)",
      hotkeys: [{ modifiers: ["Mod", "Shift"], key: "z" }],
      callback: async () => {
        // A. Check if active view is ZotFlow PDF Reader!
        const activeLeaf = this.app.workspace.activeLeaf;
        const viewType = activeLeaf?.view?.getViewType?.() || "";
        if (viewType === "zotflow-zotero-reader-view") {
          const st = activeLeaf.view?.getState?.() || {};
          const attKey = String(st.itemKey || activeLeaf.view?.attachmentItem?.key || "").toUpperCase();
          const pageIdx = (typeof st.primaryViewState?.pageIndex === "number" ? st.primaryViewState.pageIndex : 0) + 1;
          const selText = (window.getSelection()?.toString() || "").replace(/\s+/g, " ").trim();
          if (attKey) {
            const uri = `zotero://open-pdf/library/items/${attKey}?page=${pageIdx}`;
            const title = activeLeaf.view?.containerEl?.querySelector(".view-header-title")?.textContent?.trim() || "PDF";
            const shortCite = title.replace(/\.pdf$/i, "").slice(0, 48);
            const md = selText
              ? `“${selText}” [${escapeMdLinkLabel(shortCite)}, p. ${pageIdx}](${uri})`
              : `[${escapeMdLinkLabel(shortCite)}, p. ${pageIdx}](${uri})`;
            await copyTextToClipboard(md, `🔗 Copied PDF Z-Link (p. ${pageIdx})!`);
            return;
          }
        }

        // B. Check active Markdown editor / file
        const file = this.app.workspace.getActiveFile();
        if (!file) {
          new Notice("Open a Zotero Literature Note or PDF Reader tab first to copy its Z-Link.");
          return;
        }
        const mdView = activeLeaf?.view;
        const editor = mdView?.editor;
        const txt = editor ? editor.getValue() : await this.app.vault.cachedRead(file);
        const lineIdx = editor ? editor.getCursor().line : 0;
        const res = extractZLinkDataFromLineOrFile(file, txt, lineIdx);
        if (!res) {
          new Notice("No Zotero item or PDF annotation metadata found on this note/line.");
          return;
        }
        await copyTextToClipboard(res.citeMd, `🔗 Copied Z-Link: ${res.citeMd}`);
      },
    });

    this.addCommand({
      id: "copy-zotero-quote-and-deep-link",
      name: "Copy Quote + Z-Link (Copy Z-Link Obs Full Quote & PDF Region)",
      editorCallback: async (editor, ctx) => {
        const file = ctx?.file || this.app.workspace.getActiveFile();
        const res = extractZLinkDataFromLineOrFile(file, editor.getValue(), editor.getCursor().line);
        if (!res) {
          new Notice("No Zotero highlight or item metadata found on this line.");
          return;
        }
        await copyTextToClipboard(res.quoteMd, `🔗 Copied Quote + Z-Link!`);
      },
    });

    this.registerEvent(
      this.app.workspace.on("editor-menu", (menu, editor, info) => {
        const file = info?.file || this.app.workspace.getActiveFile();
        const zres = file ? extractZLinkDataFromLineOrFile(file, editor.getValue(), editor.getCursor().line) : null;
        if (zres) {
          menu.addSeparator();
          menu.addItem((item) => {
            item
              .setTitle("🔗 Copy Z-Link — APA Citation → PDF Region / Item (Ctrl+Shift+Z)")
              .onClick(() => copyTextToClipboard(zres.citeMd, `🔗 Copied Z-Link: ${zres.citeMd}`));
          });
          if (zres.kind === "annotation" && zres.quoteMd !== zres.citeMd) {
            menu.addItem((item) => {
              item
                .setTitle("🔗 Copy Quote + Z-Link (Full Highlight + APA PDF Link)")
                .onClick(() => copyTextToClipboard(zres.quoteMd, "🔗 Copied Quote + Z-Link!"));
            });
          }
          menu.addItem((item) => {
            item
              .setTitle("🔗 Copy Raw zotero:// URI Only")
              .onClick(() => copyTextToClipboard(zres.uri, `🔗 Copied raw URI: ${zres.uri}`));
          });
        }

        if (!editor.getSelection()) return;
        menu.addSeparator();
        for (const tc of TAXONOMY_COLORS) {
          menu.addItem((item) => {
            item
              .setTitle(`🎨 Text ${tc.emoji} ${tc.name.split("—")[0].trim()} (Alt+${tc.num})`)
              .onClick(() => applyFontColor(editor, tc.hex));
          });
        }
        menu.addItem((item) => {
          item
            .setTitle("🎨 Text 🩶 Default Soft Gray (Alt+Shift+8)")
            .onClick(() => applyFontColor(editor, "#B0B4BC"));
        });
        menu.addItem((item) => {
          item
            .setTitle("🧹 Clear Inline Color Back to Default Gray (Alt+0)")
            .onClick(() => editor.replaceSelection(stripColorMarkup(editor.getSelection())));
        });
      })
    );

    // Right-click support on rendered Reading View / ZotLit links / ZotFlow PDF Reader highlights!
    this.registerDomEvent(document, "contextmenu", (evt) => {
      const anchor = evt.target?.closest?.("a[href^='zotero://'], a[href^='obsidian://zotflow']");
      const annoSpan = evt.target?.closest?.("[data-annotation], [data-annotation-id], .annotationLayer section");
      if (!anchor && !annoSpan) return;

      // Only handle non-editor clicks with Alt+RightClick OR inside ZotLit / ZotFlow Reader
      const inReader = evt.target?.closest?.("[data-type='zotflow-zotero-reader-view']");
      const inZotLit = evt.target?.closest?.("[data-type*='zotero'], .zotlit");
      if (!inReader && !inZotLit && !evt.altKey) return;

      let mdOut = "";
      if (anchor) {
        const href = anchor.getAttribute("href") || "";
        const label = (anchor.textContent || "Zotero Link").replace(/\s+/g, " ").trim();
        if (href.startsWith("zotero://")) {
          mdOut = `[${escapeMdLinkLabel(label)}](${href})`;
        } else if (href.includes("type=open-attachment")) {
          const km = href.match(/[?&]key=([A-Z0-9]{8})/i);
          const nm = href.match(/[?&]navigation=([^&]+)/i);
          let annoId = "";
          if (nm) {
            try {
              annoId = JSON.parse(decodeURIComponent(nm[1])).annotationID || "";
            } catch (_) {}
          }
          if (km) {
            const zUri = `zotero://open-pdf/library/items/${km[1].toUpperCase()}${annoId ? `?page=1&annotation=${annoId}` : ""}`;
            mdOut = `[${escapeMdLinkLabel(label)}](${zUri})`;
          }
        }
      } else if (inReader) {
        const activeLeaf = this.app.workspace.activeLeaf;
        const st = activeLeaf?.view?.getState?.() || {};
        const attKey = String(st.itemKey || activeLeaf?.view?.attachmentItem?.key || "").toUpperCase();
        const pageIdx = (typeof st.primaryViewState?.pageIndex === "number" ? st.primaryViewState.pageIndex : 0) + 1;
        const annoId =
          annoSpan?.getAttribute?.("data-annotation-id") ||
          annoSpan?.id?.replace(/^pdfjs_internal_id_/, "") ||
          "";
        if (attKey) {
          const zUri = `zotero://open-pdf/library/items/${attKey}?page=${pageIdx}${
            /^[A-Z0-9]{8}$/i.test(annoId) ? `&annotation=${annoId.toUpperCase()}` : ""
          }`;
          const title = (
            activeLeaf?.view?.containerEl?.querySelector(".view-header-title")?.textContent || "PDF"
          )
            .replace(/\.pdf$/i, "")
            .trim()
            .slice(0, 48);
          const sel = (window.getSelection()?.toString() || "").replace(/\s+/g, " ").trim();
          mdOut = sel
            ? `“${sel}” [${escapeMdLinkLabel(title)}, p. ${pageIdx}](${zUri})`
            : `[${escapeMdLinkLabel(title)}, p. ${pageIdx}](${zUri})`;
        }
      }

      if (mdOut) {
        copyTextToClipboard(mdOut, `🔗 Auto-copied Z-Link to clipboard: ${mdOut}`);
      }
    });

    // =========================================================================
    // 2. Zotero Storage Audio/Media Launcher (Fixes ZotFlow .WAV Reader Error)
    // =========================================================================
    const ZOTERO_STORAGE = path.join(os.homedir(), "Zotero", "storage");
    const MEDIA_EXT_RE = /\.(wav|mp3|m4a|ogg|flac|aac|opus|mp4|mkv|webm)$/i;

    const launchOnHost = (targetUrlOrPath) => {
      try {
        if (IS_FLATPAK) {
          const p = spawn("flatpak-spawn", ["--host", "xdg-open", targetUrlOrPath], {
            detached: true,
            stdio: "ignore",
          });
          p.unref();
        } else {
          const p = spawn("xdg-open", [targetUrlOrPath], { detached: true, stdio: "ignore" });
          p.unref();
        }
        return true;
      } catch (e) {
        new Notice(`Failed to launch host app: ${e.message}`);
        return false;
      }
    };

    const findMediaInZoteroStorage = (itemKey) => {
      if (!itemKey || !/^[A-Z0-9]{8}$/i.test(itemKey)) return null;
      const dir = path.join(ZOTERO_STORAGE, itemKey.toUpperCase());
      try {
        if (!fs.existsSync(dir)) return null;
        const entries = fs.readdirSync(dir);
        const media = entries.find((name) => MEDIA_EXT_RE.test(name));
        return media ? path.join(dir, media) : null;
      } catch (_) {
        return null;
      }
    };

    const findMediaByFilename = (filename) => {
      if (!filename || !MEDIA_EXT_RE.test(filename)) return null;
      try {
        if (!fs.existsSync(ZOTERO_STORAGE)) return null;
        for (const sub of fs.readdirSync(ZOTERO_STORAGE)) {
          const candidate = path.join(ZOTERO_STORAGE, sub, filename);
          if (fs.existsSync(candidate)) return candidate;
        }
      } catch (_) {}
      return null;
    };

    const rescueAudioReaderLeaves = () => {
      const leaves = this.app.workspace.getLeavesOfType("zotflow-zotero-reader-view");
      for (const leaf of leaves) {
        try {
          const st = leaf.view && typeof leaf.view.getState === "function" ? leaf.view.getState() : {};
          const key = st?.itemKey || leaf.view?.attachmentItem?.key || "";
          const headerTitle =
            leaf.view?.containerEl?.querySelector(".view-header-title")?.textContent?.trim() || "";
          const mediaPath = findMediaInZoteroStorage(key) || findMediaByFilename(headerTitle);
          if (mediaPath) {
            leaf.detach();
            launchOnHost(mediaPath);
            new Notice(`🎧 Playing podcast in Fedora media player: ${path.basename(mediaPath)}`);
          }
        } catch (_) {}
      }
    };

    this.registerEvent(
      this.app.workspace.on("active-leaf-change", () => {
        rescueAudioReaderLeaves();
        dedupZotFlowTreeLeaves();
        this.decorateActiveLitNoteAndZotLit();
      })
    );
    this.registerEvent(
      this.app.workspace.on("layout-change", () => {
        rescueAudioReaderLeaves();
        dedupZotFlowTreeLeaves();
        this.decorateActiveLitNoteAndZotLit();
      })
    );

    // =========================================================================
    // 3. Visual Book Lookup + Unified Aggregate Literature Note Bridge (v2.4.0)
    // =========================================================================
    this.findVisualBooksForCitekey = (citekey) => {
      if (!citekey) return { artwork: null, classic: null };
      const ckClean = String(citekey).replace(/^@/, "").trim();
      if (!ckClean) return { artwork: null, classic: null };
      const needle = `(${ckClean}).excalidraw`;
      let artwork = null;
      let classic = null;
      for (const f of this.app.vault.getMarkdownFiles()) {
        if (f.path.startsWith("_Visual_Summaries_Artwork/") && f.name.includes(needle)) artwork = f;
        else if (f.path.startsWith("_Visual_Summaries/") && f.name.includes(needle)) classic = f;
      }
      return { artwork, classic };
    };

    this.scrollToLineInMarkdownLeaf = (leaf, targetLine) => {
      setTimeout(() => {
        try {
          const view = leaf?.view;
          const editor = view?.editor;
          if (!editor) return;
          const total = editor.lineCount();
          const safeLine = Math.max(0, Math.min(targetLine, total - 1));
          editor.setCursor({ line: safeLine, ch: 0 });
          editor.scrollIntoView(
            {
              from: { line: Math.max(0, safeLine - 2), ch: 0 },
              to: { line: Math.min(total - 1, safeLine + 14), ch: 0 },
            },
            true
          );
          editor.focus();
        } catch (_) {}
      }, 90);
    };

    this.findNoteLineForMarker = (txt, marker, sectionHint) => {
      const lines = txt.split("\n");
      const idx = lines.findIndex((l) => l.includes(marker));
      if (idx === -1) return 0;
      let contentLine = idx + 1;
      while (contentLine < lines.length && lines[contentLine].trim().startsWith("<!--")) {
        contentLine++;
      }
      if (sectionHint) {
        const cleanHint = sectionHint.replace(/\s+/g, " ").trim().toLowerCase();
        if (cleanHint.length >= 3) {
          for (let j = contentLine; j < lines.length; j++) {
            if (/<!--\s*ZF_NOTE_END_/.test(lines[j])) break;
            const plain = lines[j].replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim().toLowerCase();
            if (/^#{1,6}\s/.test(lines[j].trim()) && plain.includes(cleanHint)) {
              return j;
            }
          }
        }
      }
      return Math.min(contentLine, lines.length - 1);
    };

    this.resolveZoteroNoteOrItem = async (keyUp, sectionHint) => {
      const files = this.app.vault.getMarkdownFiles().filter((f) => f.path.startsWith("_Literature_Notes/"));
      const noteMarker = `ZF_NOTE_BEG_${keyUp}`;
      const annoMarker = `ZF_ANNO_BEG_${keyUp}`;
      for (const f of files) {
        const txt = await this.app.vault.cachedRead(f);
        if (txt.includes(noteMarker)) {
          return {
            kind: "child-note",
            file: f,
            line: this.findNoteLineForMarker(txt, noteMarker, sectionHint),
          };
        }
        if (txt.includes(annoMarker)) {
          return { kind: "annotation", file: f, line: this.findNoteLineForMarker(txt, annoMarker) };
        }
      }
      for (const f of files) {
        const fm = this.app.metadataCache.getFileCache(f)?.frontmatter;
        if (fm && String(fm["zotero-key"] || fm["zotero_key"] || "").toUpperCase() === keyUp) {
          return { kind: "parent-item", file: f, line: 0 };
        }
      }
      return null;
    };

    // Intercept clicks on zotero:// links AND obsidian://zotflow links (unifying Two-Note Modes!)
    this.registerDomEvent(
      document,
      "click",
      async (evt) => {
        const anchor =
          evt.target && evt.target.closest
            ? evt.target.closest("a[href^='zotero://'], a[href^='obsidian://zotflow']")
            : null;
        if (!anchor) return;
        const href = (anchor.getAttribute("href") || "").replace(/&#x26;/g, "&");
        const anchorLabel = (anchor.textContent || "").trim();

        // A1. Intercept ZotFlow open-attachment links for .wav/.mp3 audio before ZoteroReaderView crashes
        if (href.startsWith("obsidian://zotflow") && href.includes("type=open-attachment")) {
          const km = href.match(/[?&]key=([A-Z0-9]{8})/i);
          const mediaPath = km ? findMediaInZoteroStorage(km[1]) : null;
          if (mediaPath) {
            evt.preventDefault();
            evt.stopPropagation();
            launchOnHost(mediaPath);
            new Notice(`🎧 Playing podcast in Fedora media player: ${path.basename(mediaPath)}`);
            return;
          }
        }

        // A2. Intercept obsidian://zotflow?type=open-item-note&key=<NOTE_KEY> (Routes child-note links into unified Aggregate Note)
        if (
          this.settings.bridgeZotLitNotesToZotFlow &&
          href.startsWith("obsidian://zotflow") &&
          href.includes("type=open-item-note") &&
          !evt.shiftKey
        ) {
          const km = href.match(/[?&]key=([A-Z0-9]{8})/i);
          if (km) {
            const resolved = await this.resolveZoteroNoteOrItem(km[1].toUpperCase(), anchorLabel);
            if (resolved) {
              evt.preventDefault();
              evt.stopPropagation();
              const leaf = this.app.workspace.getLeaf(false);
              await leaf.openFile(resolved.file);
              this.scrollToLineInMarkdownLeaf(leaf, resolved.line);
              new Notice(`📝 Jumped in Unified Note (${resolved.file.basename}) — PDF region links active!`);
              return;
            }
          }
        }

        if (!this.settings.bridgeZotLitNotesToZotFlow || !href.startsWith("zotero://")) return;

        // B1. Smart zotero://open-pdf/library/items/<ATT_KEY>?page=<P>&annotation=<ANNO_KEY> routing!
        // Plain Click -> Opens directly inside Obsidian's ZotFlow PDF Reader at exact annotation/page!
        // Shift+Click -> Opens external Zotero Desktop PDF Reader!
        const pdfMatch = href.match(/zotero:\/\/open-pdf\/[^/]+\/items\/([A-Z0-9]{8})(?:\?([^\s#]+))?/i);
        if (pdfMatch && !evt.shiftKey) {
          const attKey = pdfMatch[1].toUpperCase();
          const mediaPath = findMediaInZoteroStorage(attKey);
          if (mediaPath) {
            evt.preventDefault();
            evt.stopPropagation();
            launchOnHost(mediaPath);
            return;
          }
          const qs = new URLSearchParams(pdfMatch[2] || "");
          const annoId = qs.get("annotation") || "";
          const pageNum = parseInt(qs.get("page") || "1", 10);
          const navObj = annoId
            ? { annotationID: annoId.toUpperCase() }
            : { position: { pageIndex: Math.max(0, pageNum - 1) } };
          const zfUri = `obsidian://zotflow?type=open-attachment&libraryID=${encodeURIComponent(this.settings.zoteroLibraryId || '0')}&key=${attKey}&navigation=${encodeURIComponent(
            JSON.stringify(navObj)
          )}`;
          evt.preventDefault();
          evt.stopPropagation();
          window.open(zfUri);
          return;
        }

        const keyMatch =
          href.match(/zotero:\/\/note\/[^/]+\/([A-Z0-9]{8})/i) ||
          href.match(/zotero:\/\/(?:select|open|open-pdf)\/[^/]+\/items\/([A-Z0-9]{8})/i);
        const keyUp = keyMatch ? keyMatch[1].toUpperCase() : null;
        if (!keyUp) return;

        // Extract ?section=... from Better Notes zotero://note/u/<KEY>/?section=...
        let secHint = anchorLabel;
        const secMatch = href.match(/[?&]section=([^&#]+)/i);
        if (secMatch) {
          try {
            secHint = decodeURIComponent(secMatch[1]);
          } catch (_) {}
        }

        const mediaPath = findMediaInZoteroStorage(keyUp);
        if (mediaPath) {
          evt.preventDefault();
          evt.stopPropagation();
          launchOnHost(mediaPath);
          new Notice(`🎧 Playing podcast in Fedora media player: ${path.basename(mediaPath)}`);
          return;
        }

        const resolved = await this.resolveZoteroNoteOrItem(keyUp, secHint);

        if (resolved && (resolved.kind === "child-note" || resolved.kind === "annotation") && !evt.shiftKey) {
          evt.preventDefault();
          evt.stopPropagation();
          const leaf = this.app.workspace.getLeaf(false);
          await leaf.openFile(resolved.file);
          this.scrollToLineInMarkdownLeaf(leaf, resolved.line);
          new Notice(`📝 Scrolled directly to section in ${resolved.file.basename}`);
          return;
        }

        if (resolved && resolved.kind === "parent-item" && evt.altKey) {
          evt.preventDefault();
          evt.stopPropagation();
          const leaf = this.app.workspace.getLeaf(false);
          await leaf.openFile(resolved.file);
          new Notice(`📝 Opened editable ZotFlow note: ${resolved.file.basename}`);
          return;
        }

        if (IS_FLATPAK && href.startsWith("zotero://")) {
          evt.preventDefault();
          evt.stopPropagation();
          launchOnHost(href);
        }
      },
      true
    );

    // =========================================================================
    // 4. Race-Free Deduplicated Pill Jump Bar + [🔗 Copy Z-Link] + ZotLit Button
    // =========================================================================
    this._decoratingLitNotes = false;
    this.decorateActiveLitNoteAndZotLit = async () => {
      if (this._decoratingLitNotes) return;
      this._decoratingLitNotes = true;
      try {
        for (const leaf of this.app.workspace.getLeavesOfType("markdown")) {
          const file = leaf.view?.file;
          const container = leaf.view?.containerEl;
          if (!container) continue;
          const existingBars = Array.from(container.querySelectorAll(".agy-litnote-jumpbar"));
          if (!file || !file.path.startsWith("_Literature_Notes/")) {
            existingBars.forEach((b) => b.remove());
            continue;
          }
          if (existingBars.length === 1 && existingBars[0].getAttribute("data-path") === file.path) {
            continue;
          }
          existingBars.forEach((b) => b.remove());

          const txt = await this.app.vault.cachedRead(file);
          // Re-remove any bars inserted concurrently during await
          container.querySelectorAll(".agy-litnote-jumpbar").forEach((b) => b.remove());

          const fm = this.app.metadataCache.getFileCache(file)?.frontmatter || {};
          const ck = fm.citekey || fm.citationKey || file.basename.replace(/^@/, "");
          const vbooks = this.findVisualBooksForCitekey(ck);

          const noteBlocks = [];
          const lines = txt.split("\n");
          for (let i = 0; i < lines.length; i++) {
            const m = lines[i].match(/<!--\s*ZF_NOTE_BEG_([A-Z0-9]{8})\s*-->/);
            if (m) {
              let cLine = i + 1;
              while (cLine < lines.length && (lines[cLine].trim().startsWith("<!--") || !lines[cLine].trim())) {
                cLine++;
              }
              const rawPreview = (lines[cLine] || "Note")
                .replace(/<[^>]+>/g, "")
                .replace(/^[\\#>*\s“"']+/, "")
                .trim()
                .slice(0, 34);
              noteBlocks.push({ key: m[1], line: cLine, label: rawPreview || `Note ${noteBlocks.length + 1}` });
            }
          }

          const zItemLink = extractZLinkDataFromLineOrFile(file, txt, 0);
          if (noteBlocks.length === 0 && !vbooks.artwork && !vbooks.classic && !zItemLink) continue;

          const bar = document.createElement("div");
          bar.className = "agy-litnote-jumpbar";
          bar.setAttribute("data-path", file.path);

          if (vbooks.artwork) {
            const vb = document.createElement("button");
            vb.className = "agy-jump-pill is-visual-book";
            vb.textContent = "🎨 Visual Book";
            vb.title = `Open ${vbooks.artwork.basename}`;
            vb.addEventListener("click", () => this.app.workspace.getLeaf("tab").openFile(vbooks.artwork));
            bar.appendChild(vb);
          }
          if (vbooks.classic) {
            const cb = document.createElement("button");
            cb.className = "agy-jump-pill";
            cb.textContent = "📋 Classic Card";
            cb.title = `Open ${vbooks.classic.basename}`;
            cb.addEventListener("click", () => this.app.workspace.getLeaf("tab").openFile(vbooks.classic));
            bar.appendChild(cb);
          }
          if (zItemLink) {
            const zb = document.createElement("button");
            zb.className = "agy-jump-pill is-zlink";
            zb.textContent = "🔗 Copy Z-Link";
            zb.title = "Copy Z-Link for cursor line or PDF/Item (Ctrl+Shift+Z)";
            zb.addEventListener("click", () => {
              const curLine = leaf.view?.editor ? leaf.view.editor.getCursor().line : 0;
              const curRes = extractZLinkDataFromLineOrFile(file, leaf.view?.editor?.getValue() || txt, curLine) || zItemLink;
              copyTextToClipboard(curRes.citeMd, `🔗 Copied Z-Link: ${curRes.citeMd}`);
            });
            bar.appendChild(zb);
          }
          if (noteBlocks.length > 0) {
            const lbl = document.createElement("span");
            lbl.className = "agy-litnote-jumplabel";
            lbl.textContent = `📑 Jump (${noteBlocks.length}):`;
            bar.appendChild(lbl);
            noteBlocks.forEach((nb, idx) => {
              const p = document.createElement("button");
              p.className = "agy-jump-pill";
              p.textContent = `${idx + 1}. ${nb.label}`;
              p.title = `Scroll directly to child note ${nb.key}`;
              p.addEventListener("click", () => this.scrollToLineInMarkdownLeaf(leaf, nb.line));
              bar.appendChild(p);
            });
          }

          const headerEl = container.querySelector(".view-header");
          if (headerEl && headerEl.parentNode) {
            headerEl.parentNode.insertBefore(bar, headerEl.nextSibling);
          }
        }

        // B. Inject [🎨 Visual Book] button inside ZotLit's Item Details pane beside [Open literature note]
        document.querySelectorAll("button").forEach((btn) => {
          if ((btn.textContent || "").trim() !== "Open literature note") return;
          const parentBar = btn.parentElement;
          if (!parentBar) return;
          const panelRoot = btn.closest(".view-content") || parentBar.parentElement?.parentElement;
          if (!panelRoot) return;
          const panelText = panelRoot.textContent || "";
          const ckMatch = panelText.match(/@([A-Za-z0-9_-]{6,80})/);
          const ck = ckMatch ? ckMatch[1] : "";
          const existing = parentBar.querySelector(".agy-zotlit-visual-btn");
          if (existing && existing.getAttribute("data-ck") === ck) return;
          if (existing) existing.remove();
          if (!ck) return;
          const vbooks = this.findVisualBooksForCitekey(ck);
          if (!vbooks.artwork) return;

          const vBtn = document.createElement("button");
          vBtn.className = "agy-zotlit-visual-btn";
          vBtn.setAttribute("data-ck", ck);
          vBtn.textContent = "🎨 Visual Book";
          vBtn.title = `Open Artwork Visual Book (${vbooks.artwork.basename})`;
          vBtn.addEventListener("click", (e) => {
            e.preventDefault();
            e.stopPropagation();
            this.app.workspace.getLeaf("tab").openFile(vbooks.artwork);
          });
          parentBar.insertBefore(vBtn, btn.nextSibling);
        });
      } finally {
        this._decoratingLitNotes = false;
      }
    };

    setTimeout(() => {
      dedupZotFlowTreeLeaves();
      this.decorateActiveLitNoteAndZotLit();
    }, 800);

    this.addSettingTab(new DualEngineSettingTab(this.app, this));
  }

  async loadSettings() {
    this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData());
  }

  async saveSettings() {
    await this.saveData(this.settings);
  }

  async activateView() {
    const { workspace } = this.app;
    let leaf = null;
    const leaves = workspace.getLeavesOfType(VIEW_TYPE_AGY);
    if (leaves.length > 0) {
      leaf = leaves[0];
    } else {
      leaf = workspace.getRightLeaf(false);
      await leaf.setViewState({ type: VIEW_TYPE_AGY, active: true });
    }
    workspace.revealLeaf(leaf);
  }

  onunload() {
    this.app.workspace.detachLeavesOfType(VIEW_TYPE_AGY);
  }
};
