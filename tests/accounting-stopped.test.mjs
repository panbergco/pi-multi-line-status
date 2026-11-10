import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, mkdirSync, writeFileSync, appendFileSync, statSync } from "node:fs";
import { resolve, join } from "node:path";
import { AccountingReader } from "../extensions/statusbar/accounting.mjs";

// One unreadable line stops the count, and the footer says so. That is the design and it stays.
// What it must not do is read the whole file again, from the start, on every refresh, to fail at
// the same line: one long session re-read 127 MiB three times a turn for weeks.
const scratch = resolve(".scratch");
mkdirSync(scratch, { recursive: true });
const dir = mkdtempSync(join(scratch, "accounting-stopped-test-"));
const origin = Date.now() - 120_000;
const entry = (i, cost) => JSON.stringify({ type: "message", id: "e" + i, parentId: i ? "e" + (i - 1) : null, timestamp: new Date(origin + i).toISOString(),
  message: { role: "assistant", responseId: "r" + i, provider: "example", model: "example", api: "openai-completions", content: [{ type: "text", text: "x".repeat(900) }],
    usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: cost, output: 0, cacheRead: 0, cacheWrite: 0, total: cost } }, stopReason: "stop", timestamp: origin + i } });
const header = JSON.stringify({ type: "session", version: 3, id: "stopped", cwd: dir, timestamp: new Date(origin).toISOString() });
const good = Array.from({ length: 1000 }, (_, i) => entry(i, 0.01));
const failure = (run) => { try { run(); } catch (error) { return error; } return null; };

test("a file stopped by an unreadable line is not read again from its start while that line is still there", () => {
  const path = join(dir, "stopped.jsonl");
  writeFileSync(path, [header, ...good, '{"type":"message","id":"broken', entry(1001, 0.01)].join("\n") + "\n");
  const size = statSync(path).size;
  const request = { sessionFile: path, runBoundary: size };

  const first = failure(() => new AccountingReader().read(request));
  assert.match(String(first?.message), /Invalid JSON/, "the fault is reported");
  assert.ok(first.bytesRead > size / 2, `the first read goes through the file to find it (${first.bytesRead} of ${size} bytes)`);

  // A new reader, as the worker makes after a failure, and the same file.
  const second = failure(() => new AccountingReader().read(request));
  assert.match(String(second?.message), /Invalid JSON/, "the same fault is reported again");
  assert.ok(second.bytesRead < 64 * 1024, `without reading the file again (${second.bytesRead} bytes read)`);

  // The session goes on being written after the broken line: still the same fault, still cheap.
  appendFileSync(path, entry(1002, 0.01) + "\n");
  const third = failure(() => new AccountingReader().read({ sessionFile: path, runBoundary: statSync(path).size }));
  assert.match(String(third?.message), /Invalid JSON/);
  assert.ok(third.bytesRead < 64 * 1024, `appending does not bring the full read back (${third.bytesRead} bytes read)`);

  // Repaired: the count comes back, from a real read.
  writeFileSync(path, [header, ...good].join("\n") + "\n");
  const repaired = new AccountingReader().read({ sessionFile: path, runBoundary: statSync(path).size });
  assert.equal(Math.round(repaired.usage.totalCost * 100), 1000, "1,000 entries at one cent");
});
