import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, before, test } from "node:test";
import { updateInWorktree } from "../src/worktree.ts";

const fakeNpm = join(import.meta.dirname, "fixtures", "fake-npm-update.mjs");
const roots: string[] = [];

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd, encoding: "utf8" });

function makeRepo(manifest: object = { scripts: { test: "x" }, dependencies: { left: "^1.0.0" } }): string {
  const repo = mkdtempSync(join(tmpdir(), "nw-wt-"));
  roots.push(repo);
  git(repo, "init", "-q");
  writeFileSync(join(repo, "package.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  git(repo, "add", ".");
  git(repo, "commit", "-q", "-m", "start");
  return repo;
}

const worktrees = (repo: string) => git(repo, "worktree", "list").trim().split("\n").length;
const branches = (repo: string) => git(repo, "branch", "--list", "night-watch/*").trim();

before(() => {
  process.env.NIGHT_WATCH_NPM_CLI = fakeNpm;
});
afterEach(() => {
  delete process.env.FAKE_TEST_EXIT;
});
after(() => {
  delete process.env.NIGHT_WATCH_NPM_CLI;
  for (const dir of roots) rmSync(dir, { recursive: true, force: true });
});

test("a passing update lands on its own branch and leaves the checkout alone", async () => {
  const repo = makeRepo();
  const { branch } = await updateInWorktree(repo, "left", "2.0.0");
  assert.equal(branch, "night-watch/left-2.0.0");
  assert.match(git(repo, "show", `${branch}:package.json`), /"left": "\^2\.0\.0"/);
  assert.equal(git(repo, "rev-list", "--count", `HEAD..${branch}`).trim(), "1");
  assert.match(readFileSync(join(repo, "package.json"), "utf8"), /"left": "\^1\.0\.0"/);
  assert.equal(worktrees(repo), 1, "the temporary worktree is removed");
});

test("failing tests leave no branch and no worktree", async () => {
  const repo = makeRepo();
  process.env.FAKE_TEST_EXIT = "1";
  await assert.rejects(updateInWorktree(repo, "left", "2.0.0"), /npm test failed/);
  assert.equal(branches(repo), "");
  assert.equal(worktrees(repo), 1);
});

test("running the same update twice is safe", async () => {
  const repo = makeRepo();
  await updateInWorktree(repo, "left", "2.0.0");
  await updateInWorktree(repo, "left", "2.0.0");
  assert.equal(git(repo, "rev-list", "--count", "night-watch/left-2.0.0").trim(), "2");
});

test("scoped package names make a valid branch", async () => {
  const repo = makeRepo({ scripts: { test: "x" }, dependencies: { "@a/b": "^1.0.0" } });
  const { branch } = await updateInWorktree(repo, "@a/b", "3.1.0");
  assert.equal(branch, "night-watch/a-b-3.1.0");
});

test("a project without a test script is refused", async () => {
  const repo = makeRepo({ dependencies: { left: "^1.0.0" } });
  await assert.rejects(updateInWorktree(repo, "left", "2.0.0"), /no test script/);
  assert.equal(branches(repo), "");
});

test("a folder that is not a git repository is refused", async () => {
  const dir = mkdtempSync(join(tmpdir(), "nw-nogit-"));
  roots.push(dir);
  await assert.rejects(updateInWorktree(dir, "left", "2.0.0"), /git repository check failed/);
});
