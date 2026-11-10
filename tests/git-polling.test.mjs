import assert from "node:assert/strict";
import { test } from "node:test";
import { execFileSync, execFile } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, statSync, utimesSync, readFileSync, existsSync } from "node:fs";
import { resolve, join } from "node:path";
import { createRequire } from "node:module";

// The footer polls git in the background, in every window. A plain `git status` refreshes the index
// and holds `.git/index.lock` while it writes it; a poll killed at that moment leaves the lock behind
// and every later commit in that repository is refused. Found on one machine: 14 repositories, each
// with an empty lock file up to three months old. A poll must read the repository and never write it.
const scratch = resolve(".scratch");
mkdirSync(scratch, { recursive: true });
const repo = mkdtempSync(join(scratch, "git-polling-test-"));
const git = (...args) => execFileSync("git", args, { cwd: repo, encoding: "utf8" });
git("init", "-q", "-b", "main");
writeFileSync(join(repo, "tracked.txt"), "same bytes\n");
git("add", "tracked.txt");
git("-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", "commit", "-q", "-m", "one");

const piRequire = createRequire(import.meta.resolve("@earendil-works/pi-coding-agent"));
const { createJiti } = piRequire("jiti");
process.env.PMLS_SETTINGS_FILE = join(repo, "visibility.json");
const { readGitSnapshot } = await createJiti(import.meta.url, { moduleCache: false }).import(resolve("extensions/statusbar/index.ts"));
// The real git, through the same call the extension makes.
const pi = { exec: (command, args, options) => new Promise((done) => {
  execFile(command, args, { cwd: options.cwd, encoding: "utf8" }, (error, stdout, stderr) => done({ code: error ? (error.code ?? 1) : 0, stdout, stderr }));
}) };

test("polling a repository whose index is out of date reads it and does not write it", async () => {
  // Same content, different timestamp: exactly what makes a plain `git status` rewrite the index.
  const past = new Date(Date.now() - 3_600_000);
  utimesSync(join(repo, "tracked.txt"), past, past);
  const index = join(repo, ".git", "index");
  const before = { mtime: statSync(index).mtimeNs ?? statSync(index).mtimeMs, bytes: readFileSync(index) };
  const snapshot = await readGitSnapshot(pi, repo);
  assert.ok(snapshot, "the poll still answers");
  assert.equal(snapshot.branch, "main", "and still reads the branch");
  assert.ok(readFileSync(index).equals(before.bytes), "the index was not rewritten by a poll");
  assert.ok(!existsSync(join(repo, ".git", "index.lock")), "and no lock is left");
});
