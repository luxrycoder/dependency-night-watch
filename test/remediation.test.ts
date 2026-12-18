import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { FileWorkflowRunStore } from "@future-agi/omega-core";

process.env.NIGHT_WATCH_NPM_CLI = fileURLToPath(new URL("./fixtures/fake-npm.mjs", import.meta.url));

function job(names = "a,b,c") {
  const dir = mkdtempSync(join(tmpdir(), "night-watch-"));
  const file = (name: string) => join(dir, name);
  const run = (extra: Record<string, string> = {}) =>
    spawnSync(process.execPath, ["src/run.ts", "job-1"], {
      encoding: "utf8",
      env: {
        ...process.env,
        FAKE_NPM_PACKAGES: names,
        NIGHT_WATCH_STORE: file("runs.json"),
        NIGHT_WATCH_PR_REGISTRY: file("prs.json"),
        NIGHT_WATCH_PACKAGE_TRACE: file("packages.log"),
        ...extra,
      },
    });
  const attempted = () =>
    existsSync(file("packages.log")) ? readFileSync(file("packages.log"), "utf8").trim().split("\n") : [];
  const records = async () => {
    const [saved] = await new FileWorkflowRunStore(file("runs.json")).list();
    return (saved.run.output as any).content.records as any[];
  };
  const prs = () => Object.keys(JSON.parse(readFileSync(file("prs.json"), "utf8"))).sort();
  const crash = (extra: Record<string, string>) => assert.notEqual(run(extra).status, 0);
  const finish = (extra: Record<string, string> = {}) => {
    const result = run(extra);
    assert.equal(result.status, 0, result.stderr);
  };
  return { crash, finish, attempted, records, prs };
}

const allPrs = ["a@1.0.0", "b@1.0.0", "c@1.0.0"];

test("kill during package 2, then again: finished packages are not re-run", async () => {
  const { crash, finish, attempted, records, prs } = job();
  crash({ NIGHT_WATCH_KILL_PACKAGE: "b" });
  crash({ NIGHT_WATCH_KILL_PACKAGE: "b" });
  finish();
  // b was started three times; only the last attempt completed.
  assert.deepEqual(attempted(), ["a", "b", "b", "b", "c"]);
  assert.deepEqual((await records()).map((r) => [r.name, r.status, r.attempts]), [
    ["a", "done", 1], ["b", "done", 1], ["c", "done", 1],
  ]);
  assert.deepEqual(prs(), allPrs);
});

// Superstep 0 is Scout, so superstep 1 is package a.
for (const point of ["AFTER", "BEFORE"]) {
  test(`kill just ${point.toLowerCase()} package 1's checkpoint is saved, then during package 3`, () => {
    const { crash, finish, attempted, prs } = job();
    crash({ [`NIGHT_WATCH_KILL_${point}_CHECKPOINT`]: "1" });
    assert.deepEqual(attempted(), ["a"]);
    crash({ NIGHT_WATCH_KILL_PACKAGE: "c" });
    finish();
    assert.deepEqual(attempted(), ["a", "b", "c", "c"]);
    assert.deepEqual(prs(), allPrs);
  });
}

test("a failed package is retried after a crash, then skipped at the limit", async () => {
  const { crash, finish, attempted, records, prs } = job();
  const fail = { NIGHT_WATCH_FAIL: "b" };
  crash({ ...fail, NIGHT_WATCH_KILL_AFTER_CHECKPOINT: "2" }); // b has failed once
  finish(fail);
  assert.deepEqual(attempted(), ["a", "b", "b", "c"]);
  const b = (await records())[1];
  assert.deepEqual([b.status, b.attempts, b.prUrl], ["skipped", 2, undefined]);
  assert.match(b.error, /fake failure/);
  assert.deepEqual(prs(), ["a@1.0.0", "c@1.0.0"]);
});

test("the attempt limit is configurable and a later success counts", async () => {
  const { finish, records } = job();
  finish({ NIGHT_WATCH_FAIL: "b:2", NIGHT_WATCH_MAX_ATTEMPTS: "3" });
  const b = (await records())[1];
  assert.deepEqual([b.status, b.attempts, b.error], ["done", 3, undefined]);
});

test("Verifier does not open a second PR after a kill between PRs", async () => {
  const { crash, finish, records, prs } = job();
  crash({ NIGHT_WATCH_KILL_AFTER_PR: "b@1.0.0" });
  assert.deepEqual(prs(), ["a@1.0.0", "b@1.0.0"]);
  finish(); // open() throws on a duplicate, so this proves the check
  assert.deepEqual(prs(), allPrs);
  assert.ok((await records()).every((r) => r.prUrl));
});

test("more packages than Omega's default 64 supersteps", async () => {
  const names = Array.from({ length: 70 }, (_, i) => `p${String(i).padStart(2, "0")}`);
  const { finish, records } = job(names.join(","));
  finish();
  assert.equal((await records()).filter((r) => r.status === "done").length, 70);
});
