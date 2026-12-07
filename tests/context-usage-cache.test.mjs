import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { resolve, join } from "node:path";
import { createRequire } from "node:module";
import { SessionManager } from "@earendil-works/pi-coding-agent";

const scratch = resolve(".scratch");
mkdirSync(scratch, { recursive: true });
const dir = mkdtempSync(join(scratch, "ctx-usage-cache-"));
process.env.PMLS_SETTINGS_FILE = join(dir, "visibility.json");
process.env.PMLS_FETCH = "0";
process.env.PMLS_AUTO_REFRESH_MS = "0";
process.env.PMLS_DISABLE_PROMPT_ESTIMATE = "1";

const piRequire = createRequire(import.meta.resolve("@earendil-works/pi-coding-agent"));
const { createJiti } = piRequire("jiti");
const statusbar = await createJiti(import.meta.url, { moduleCache: false }).import(resolve("extensions/statusbar/index.ts"));
const footerExtension = statusbar.default;

test("footer render caches getContextUsage across frames and refreshes on leaf, model, or lifecycle changes", async () => {
  try {
    const file = join(dir, "session.jsonl");
    const origin = Date.now() - 10_000;
    const header = { type: "session", version: 3, id: "cache-test", cwd: dir, timestamp: new Date(origin).toISOString() };
    const entry = {
      type: "message", id: "e0", parentId: null, timestamp: new Date(origin + 1000).toISOString(),
      message: { role: "user", content: "hi", timestamp: origin + 1000 },
    };
    writeFileSync(file, `${JSON.stringify(header)}\n${JSON.stringify(entry)}\n`);
    const sm = SessionManager.open(file, dir);

    const handlers = new Map();
    let footer;
    const theme = { fg: (_t, text) => text, bold: (text) => text };
    const pi = {
      on: (name, handler) => handlers.set(name, handler),
      registerCommand() {},
      registerShortcut() {},
      exec: async () => ({ code: 1, stdout: "", stderr: "" }),
      getThinkingLevel: () => "off",
      getActiveTools: () => [],
      getAllTools: () => [],
    };

    let usageCalls = 0;
    let currentTokens = 10_000;
    const model = { provider: "anthropic", id: "m1", name: "M1", contextWindow: 200_000, reasoning: false };
    const ctx = {
      cwd: dir,
      hasUI: true,
      mode: "tui",
      model,
      sessionManager: sm,
      getContextUsage: () => {
        usageCalls += 1;
        return { tokens: currentTokens, contextWindow: ctx.model.contextWindow, percent: (currentTokens / ctx.model.contextWindow) * 100 };
      },
      modelRegistry: { isUsingOAuth: () => false },
      getSystemPrompt: () => "",
      ui: {
        theme,
        notify() {},
        setStatus() {},
        setFooter(factory) {
          footer = factory?.({ requestRender() {} }, theme, {
            onBranchChange: () => () => {},
            getGitBranch: () => null,
            getAvailableProviderCount: () => 1,
            getExtensionStatuses: () => new Map(),
          });
        },
      },
    };

    footerExtension(pi);
    await handlers.get("session_start")?.({}, ctx);
    assert.ok(footer, "footer registered");

    // 1. Repeated renders (keystrokes / spinner frames) call getContextUsage only once.
    for (let i = 0; i < 20; i += 1) footer.render(140);
    assert.equal(usageCalls, 1, "unchanged leaf and model should hit cache across renders");

    // 2. Advancing the session leaf invalidates automatically on the next render.
    sm.appendMessage({ role: "user", content: "next", timestamp: Date.now() });
    currentTokens = 25_000;
    const afterAppend = footer.render(140).join("\n");
    assert.equal(usageCalls, 2, "new leafId should recompute getContextUsage");
    assert.match(afterAppend, /25k\/200k/);

    // 3. Switching models invalidates automatically on the next render.
    ctx.model = { provider: "anthropic", id: "m2", name: "M2", contextWindow: 1_000_000, reasoning: false };
    footer.render(140);
    assert.equal(usageCalls, 3, "model change should recompute getContextUsage");
    footer.render(140);
    assert.equal(usageCalls, 3, "subsequent render with new model hits cache");

    // 4. Explicit lifecycle event (session_compact) invalidates even if leafId is unchanged.
    handlers.get("session_compact")?.({}, ctx);
    footer.render(140);
    assert.equal(usageCalls, 4, "session_compact should clear cached context usage");

    await handlers.get("session_shutdown")?.({}, ctx);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
