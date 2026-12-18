import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, before, test } from "node:test";
import { repairWithTirion } from "../src/tirion.ts";
import { qualityGate, verifyBranch } from "../src/verify.ts";
import { updateInWorktree } from "../src/worktree.ts";

const fixtures = join(import.meta.dirname, "fixtures");
const roots: string[] = [];
const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd, encoding: "utf8" });

function makeRepo(): string {
  const repo = mkdtempSync(join(tmpdir(), "nw-verify-"));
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
  process.env.NIGHT_WATCH_SONAR_JS = join(fixtures, "fake-sonar.mjs");
});
afterEach(() => {
  for (const v of ["FAKE_NEED_FIX", "FAKE_TEST_EXIT", "FAKE_SONAR_STATUS", "FAKE_SONAR_EXIT", "FAKE_SONAR_FAILING", "FAKE_SONAR_GARBAGE", "FAKE_SONAR_LOG"]) {
    delete process.env[v];
  }
});
after(() => {
  for (const v of ["NIGHT_WATCH_NPM_CLI", "NIGHT_WATCH_TIRION_JS", "NIGHT_WATCH_SONAR_JS"]) delete process.env[v];
  for (const dir of roots) rmSync(dir, { recursive: true, force: true });
});

test("a repaired branch re-passes on a clean checkout, because the repair was committed", async () => {
  const repo = makeRepo();
  process.env.FAKE_NEED_FIX = "1";
  const { branch } = await updateInWorktree(repo, "left", "2.0.0", { repair: repairWithTirion });
  const verdict = await verifyBranch(repo, branch);
  assert.deepEqual(verdict, { ok: true, detail: "tests passed on a clean checkout" });
  assert.equal(git(repo, "worktree", "list").trim().split("\n").length, 1);
});

test("a branch whose tests fail on the clean checkout is not verified", async () => {
  const repo = makeRepo();
  const { branch } = await updateInWorktree(repo, "left", "2.0.0");
  process.env.FAKE_TEST_EXIT = "1";
  const verdict = await verifyBranch(repo, branch);
  assert.equal(verdict.ok, false);
  assert.match(verdict.detail, /npm test failed/);
  assert.equal(git(repo, "worktree", "list").trim().split("\n").length, 1);
});

test("a missing branch is reported, not thrown", async () => {
  const verdict = await verifyBranch(makeRepo(), "night-watch/nope-1.0.0");
  assert.equal(verdict.ok, false);
  assert.match(verdict.detail, /git worktree add failed/);
});

test("quality gate: a pass is a pass", async () => {
  process.env.FAKE_SONAR_STATUS = "OK";
  const log = join(mkdtempSync(join(tmpdir(), "nw-sonar-")), "args.log");
  roots.push(join(log, ".."));
  process.env.FAKE_SONAR_LOG = log;
  const gate = await qualityGate({ project: "proj", pullRequest: 7 }, process.cwd());
  assert.equal(gate.status, "pass");
  const args = JSON.parse(readFileSync(log, "utf8").trim()) as string[];
  assert.deepEqual(args, ["quality-gate", "status", "-p", "proj", "--format", "json", "--pull-request", "7"]);
});

test("quality gate: a failure lists the failing conditions (exit 51)", async () => {
  process.env.FAKE_SONAR_STATUS = "ERROR";
  process.env.FAKE_SONAR_EXIT = "51";
  process.env.FAKE_SONAR_FAILING = "new_coverage,new_security_rating";
  const gate = await qualityGate({ project: "proj", branch: "main" }, process.cwd());
  assert.equal(gate.status, "fail");
  assert.deepEqual(gate.failing, ["new_coverage", "new_security_rating"]);
});

test("quality gate: anything unclear is unknown, never a pass", async () => {
  for (const env of [{ FAKE_SONAR_EXIT: "1" }, { FAKE_SONAR_GARBAGE: "1" }, { FAKE_SONAR_STATUS: "NONE" }]) {
    Object.assign(process.env, env);
    assert.equal((await qualityGate({ project: "proj" }, process.cwd())).status, "unknown", JSON.stringify(env));
    for (const key of Object.keys(env)) delete process.env[key];
  }
});
