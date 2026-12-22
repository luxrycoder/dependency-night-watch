import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, before, test } from "node:test";
import { repairWithTirion, resetModelCooldowns } from "../src/tirion.ts";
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
  resetModelCooldowns();
  for (const v of ["NIGHT_WATCH_TIRION_MODELS", "FAKE_TIRION_BAD_MODELS", "FAKE_TIRION_DAILY_LIMIT", "FAKE_NEED_FIX", "FAKE_TIRION_EXIT", "FAKE_TIRION_NOOP", "FAKE_TIRION_LOG"]) delete process.env[v];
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
  const allowed = args.filter((_, i) => args[i - 1] === "--allow-tool");
  assert.ok(allowed.includes("apply_patch") && !allowed.includes("shell"), allowed.join());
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
  await assert.rejects(updateInWorktree(repo, "left", "2.0.0", { repair: repairWithTirion }), /npm test failed.*could not be repaired: Tirion did not finish/s);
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

const modelsTried = (log: string) =>
  readFileSync(log, "utf8").trim().split("\n").map((line) => {
    const args = JSON.parse(line) as string[];
    return args[args.indexOf("--build-base-model") + 1];
  });

function logFile(): string {
  const log = join(mkdtempSync(join(tmpdir(), "nw-log-")), "args.log");
  roots.push(join(log, ".."));
  process.env.FAKE_TIRION_LOG = log;
  return log;
}

const request = () => ({ dir: makeRepo(), name: "left", from: "^1.0.0", to: "2.0.0", failure: "x" });

test("a removed model falls through to the next one and is skipped afterwards", async () => {
  process.env.NIGHT_WATCH_TIRION_MODELS = "gone:free, good:free";
  process.env.FAKE_TIRION_BAD_MODELS = "gone:free";
  const log = logFile();
  await repairWithTirion(request());
  await repairWithTirion(request());
  assert.deepEqual(modelsTried(log), ["gone:free", "good:free", "good:free"]);
});

test("when every model is unusable the error says which were tried", async () => {
  process.env.NIGHT_WATCH_TIRION_MODELS = "a:free,b:free";
  process.env.FAKE_TIRION_BAD_MODELS = "a:free,b:free";
  const log = logFile();
  await assert.rejects(repairWithTirion(request()), /No Tirion model was usable \(tried a:free, b:free\)/);
  assert.deepEqual(modelsTried(log), ["a:free", "b:free"]);
  await assert.rejects(repairWithTirion(request()), /all are cooling down/);
});

test("a failure that is not the model being unavailable does not try other models", async () => {
  process.env.NIGHT_WATCH_TIRION_MODELS = "a:free,b:free";
  process.env.FAKE_TIRION_EXIT = "1";
  const log = logFile();
  await assert.rejects(repairWithTirion(request()), /Tirion did not finish/);
  assert.deepEqual(modelsTried(log), ["a:free"]);
});

test("the word default uses Tirion's saved model", async () => {
  process.env.NIGHT_WATCH_TIRION_MODELS = "default";
  const log = logFile();
  await repairWithTirion(request());
  assert.ok(!readFileSync(log, "utf8").includes("--build-base-model"));
});

test("the daily free cap stops at the first free model", async () => {
  process.env.NIGHT_WATCH_TIRION_MODELS = "a:free,b:free";
  process.env.FAKE_TIRION_DAILY_LIMIT = "1";
  const log = logFile();
  await assert.rejects(repairWithTirion(request()), /No Tirion model was usable \(tried a:free\)/);
  assert.deepEqual(modelsTried(log), ["a:free"]);
});
