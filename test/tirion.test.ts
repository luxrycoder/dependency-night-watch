import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, before, test } from "node:test";
import { repairWithTirion } from "../src/tirion.ts";
import { updateInWorktree } from "../src/worktree.ts";

const fixtures = join(import.meta.dirname, "fixtures");
const roots: string[] = [];
const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd, encoding: "utf8" });

function makeRepo(): string {
  const repo = mkdtempSync(join(tmpdir(), "nw-tirion-repo-"));
  roots.push(repo);
  git(repo, "init", "-q");
  writeFileSync(join(repo, "package.json"), JSON.stringify({ scripts: { test: "x" }, dependencies: { left: "^1.0.0" } }));
  git(repo, "add", ".");
  git(repo, "commit", "-q", "-m", "start");
  return repo;
}

before(() => {
  process.env.NIGHT_WATCH_NPM_CLI = join(fixtures, "fake-npm-update.mjs");
  process.env.NIGHT_WATCH_TIRION_JS = join(fixtures, "fake-tirion.mjs");
});
afterEach(() => {
  for (const v of ["FAKE_NEED_FIX", "FAKE_TIRION_EXIT", "FAKE_TIRION_NOOP", "FAKE_TIRION_LOG"]) delete process.env[v];
});
after(() => {
  delete process.env.NIGHT_WATCH_NPM_CLI;
  delete process.env.NIGHT_WATCH_TIRION_JS;
  for (const dir of roots) rmSync(dir, { recursive: true, force: true });
});

test("Tirion repairs a failing update and the repair is committed", async () => {
  const repo = makeRepo();
  process.env.FAKE_NEED_FIX = "1";
  const log = join(mkdtempSync(join(tmpdir(), "nw-log-")), "args.log");
  roots.push(join(log, ".."));
  process.env.FAKE_TIRION_LOG = log;
  const result = await updateInWorktree(repo, "left", "2.0.0", { repair: repairWithTirion });
  assert.equal(result.repaired, true);
  assert.equal(git(repo, "show", `${result.branch}:fixed.txt`).trim(), "fixed");
  assert.match(git(repo, "log", "-1", "--format=%s", result.branch), /repaired by Tirion/);

  const args = JSON.parse(readFileSync(log, "utf8").trim().split("\n")[0]) as string[];
  const flag = (name: string) => args[args.indexOf(name) + 1];
  assert.equal(flag("--access"), "workspace");
  assert.equal(flag("--prompt-permission-mode"), "fail-on-ask");
  assert.ok(args.includes("--ephemeral"));
  assert.match(flag("--prompt"), /left/);
});

test("an update that already passes never calls Tirion", async () => {
  const repo = makeRepo();
  process.env.FAKE_TIRION_EXIT = "1";
  const result = await updateInWorktree(repo, "left", "2.0.0", { repair: repairWithTirion });
  assert.equal(result.repaired, false);
});

test("when Tirion fails the update fails and nothing is left behind", async () => {
  const repo = makeRepo();
  process.env.FAKE_NEED_FIX = "1";
  process.env.FAKE_TIRION_EXIT = "1";
  await assert.rejects(updateInWorktree(repo, "left", "2.0.0", { repair: repairWithTirion }), /Tirion did not finish/);
  assert.equal(git(repo, "branch", "--list", "night-watch/*").trim(), "");
  assert.equal(git(repo, "worktree", "list").trim().split("\n").length, 1);
});

test("a repair that does not fix the tests is rejected after the allowed rounds", async () => {
  const repo = makeRepo();
  process.env.FAKE_NEED_FIX = "1";
  process.env.FAKE_TIRION_NOOP = "1";
  const log = join(mkdtempSync(join(tmpdir(), "nw-log-")), "args.log");
  roots.push(join(log, ".."));
  process.env.FAKE_TIRION_LOG = log;
  await assert.rejects(updateInWorktree(repo, "left", "2.0.0", { repair: repairWithTirion, rounds: 2 }), /npm test failed/);
  assert.equal(readFileSync(log, "utf8").trim().split("\n").length, 2);
  assert.equal(git(repo, "branch", "--list", "night-watch/*").trim(), "");
});
