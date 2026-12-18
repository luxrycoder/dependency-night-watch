import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, before, test } from "node:test";
import { publish } from "../src/publish.ts";
import type { PackageRecord } from "../src/remediate.ts";
import { updateInWorktree } from "../src/worktree.ts";

const fixtures = join(import.meta.dirname, "fixtures");
const roots: string[] = [];
const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd, encoding: "utf8" });

const ENV = ["FAKE_GH_CHECKS", "FAKE_GH_PR_STATE", "FAKE_GH_LOG", "FAKE_GH_STATE", "FAKE_SONAR_STATUS", "FAKE_SONAR_EXIT", "NIGHT_WATCH_SONAR_PROJECT", "NIGHT_WATCH_CHECKS", "FAKE_FAIL_SCRIPT", "FAKE_NPM_LOG"];

function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), "nw-pub-"));
  roots.push(dir);
  return dir;
}

/** A repo with a local bare "origin", a pushed-nowhere update branch, and fake gh state. */
async function setup(): Promise<{ repo: string; remote: string; record: PackageRecord; log: string }> {
  const remote = scratch();
  git(remote, "init", "-q", "--bare");
  const repo = scratch();
  git(repo, "init", "-q");
  writeFileSync(join(repo, "package.json"), JSON.stringify({ scripts: { test: "x", lint: "x" }, dependencies: { left: "^1.0.0" } }));
  git(repo, "add", ".");
  git(repo, "commit", "-q", "-m", "start");
  git(repo, "remote", "add", "origin", remote);
  const { branch } = await updateInWorktree(repo, "left", "2.0.0");
  const dir = scratch();
  process.env.FAKE_GH_STATE = join(dir, "gh.json");
  process.env.FAKE_GH_LOG = join(dir, "gh.log");
  const record: PackageRecord = { name: "left", targetVersion: "2.0.0", status: "done", attempts: 1, branch, verified: true };
  return { repo, remote, record, log: process.env.FAKE_GH_LOG };
}

const calls = (log: string) => (readFileSync(log, "utf8").trim().split("\n"));

before(() => {
  process.env.NIGHT_WATCH_NPM_CLI = join(fixtures, "fake-npm-update.mjs");
  process.env.NIGHT_WATCH_GH_JS = join(fixtures, "fake-gh.mjs");
  process.env.NIGHT_WATCH_SONAR_JS = join(fixtures, "fake-sonar.mjs");
  process.env.NIGHT_WATCH_CI_POLL_MS = "20";
  process.env.NIGHT_WATCH_CI_GRACE_MS = "80";
});
afterEach(() => {
  for (const v of ENV) delete process.env[v];
});
after(() => {
  for (const v of ["NIGHT_WATCH_NPM_CLI", "NIGHT_WATCH_GH_JS", "NIGHT_WATCH_SONAR_JS", "NIGHT_WATCH_CI_POLL_MS", "NIGHT_WATCH_CI_GRACE_MS"]) delete process.env[v];
  for (const dir of roots) rmSync(dir, { recursive: true, force: true });
});

test("green CI: the branch is pushed, a draft PR opened, then marked ready", async () => {
  const { repo, remote, record, log } = await setup();
  const out = await publish(repo, record, "^1.0.0");
  assert.equal(out.prStatus, "ready");
  assert.equal(out.prUrl, "https://example.test/pull/1");
  assert.match(git(remote, "branch", "--list", "night-watch/*"), /night-watch\/left-2\.0\.0/);
  const lines = calls(log);
  assert.ok(lines.some((l) => l.startsWith("pr create --draft --head night-watch/left-2.0.0")));
  assert.ok(lines.some((l) => l === "pr ready 1"));
});

test("the PR text names the version change and flags a repair", async () => {
  const { repo, record, log } = await setup();
  await publish(repo, { ...record, repaired: true }, "^1.0.0");
  const create = calls(log).find((l) => l.startsWith("pr create")) ?? "";
  assert.match(create, /--title Update left to 2\.0\.0/);
  assert.match(create, /from \^1\.0\.0 to 2\.0\.0/);
  assert.match(create, /code was changed to fit the new version/);
});

test("failing CI leaves a draft and says which check failed", async () => {
  const { repo, record, log } = await setup();
  process.env.FAKE_GH_CHECKS = "fail";
  const out = await publish(repo, record, "");
  assert.equal(out.prStatus, "draft");
  assert.match(out.error ?? "", /failed checks: build/);
  assert.ok(!calls(log).some((l) => l.startsWith("pr ready")));
});

test("checks that are still running are waited for", async () => {
  const { repo, record } = await setup();
  process.env.FAKE_GH_CHECKS = "pending-then-pass";
  assert.equal((await publish(repo, record, "")).prStatus, "ready");
});

test("a repo with no CI is never trusted", async () => {
  const { repo, record } = await setup();
  process.env.FAKE_GH_CHECKS = "none";
  const out = await publish(repo, record, "");
  assert.equal(out.prStatus, "draft");
  assert.match(out.error ?? "", /no CI checks appeared/);
});

test("repeating after a crash opens no second PR", async () => {
  const { repo, record, log } = await setup();
  await publish(repo, record, "");
  const again = await publish(repo, record, "");
  assert.equal(again.prStatus, "ready");
  assert.equal(calls(log).filter((l) => l.startsWith("pr create")).length, 1);
});

test("a merged or closed PR is not reopened", async () => {
  const { repo, record, log } = await setup();
  process.env.FAKE_GH_PR_STATE = "MERGED";
  await publish(repo, record, "");
  const out = await publish(repo, record, "");
  assert.equal(out.prStatus, "closed");
  assert.equal(calls(log).filter((l) => l.startsWith("pr create")).length, 1);
});

test("a failing Sonar gate keeps the PR a draft even when CI is green", async () => {
  const { repo, record, log } = await setup();
  process.env.NIGHT_WATCH_SONAR_PROJECT = "proj";
  process.env.FAKE_SONAR_STATUS = "ERROR";
  process.env.FAKE_SONAR_EXIT = "51";
  const out = await publish(repo, record, "");
  assert.equal(out.prStatus, "draft");
  assert.match(out.error ?? "", /quality gate failed/);
  assert.ok(!calls(log).some((l) => l.startsWith("pr ready")));
});

test("a passing Sonar gate lets it through", async () => {
  const { repo, record } = await setup();
  process.env.NIGHT_WATCH_SONAR_PROJECT = "proj";
  process.env.FAKE_SONAR_STATUS = "OK";
  assert.equal((await publish(repo, record, "")).prStatus, "ready");
});

test("unverified or failed records are never published", async () => {
  const { repo, record, log } = await setup();
  const out = await publish(repo, { ...record, verified: false }, "");
  assert.equal(out.prUrl, undefined);
  assert.throws(() => readFileSync(log, "utf8"));
});

test("configured checks all run, in order, and a failing one blocks the update", async () => {
  const dir = scratch();
  const repo = scratch();
  git(repo, "init", "-q");
  writeFileSync(join(repo, "package.json"), JSON.stringify({ scripts: { test: "x", lint: "x" }, dependencies: { left: "^1.0.0" } }));
  git(repo, "add", ".");
  git(repo, "commit", "-q", "-m", "start");
  process.env.NIGHT_WATCH_CHECKS = "lint,test";
  process.env.FAKE_NPM_LOG = join(dir, "npm.log");
  await updateInWorktree(repo, "left", "2.0.0");
  assert.deepEqual(readFileSync(process.env.FAKE_NPM_LOG, "utf8").trim().split("\n").slice(-2), ["run lint", "test"]);

  process.env.FAKE_FAIL_SCRIPT = "lint";
  await assert.rejects(updateInWorktree(repo, "left", "3.0.0"), /npm run lint failed/);
  process.env.NIGHT_WATCH_CHECKS = "lint,nope";
  await assert.rejects(updateInWorktree(repo, "left", "4.0.0"), /no "nope" script/);
});
