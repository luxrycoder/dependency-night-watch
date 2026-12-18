import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { FileWorkflowRunStore } from "@future-agi/omega-core";
import { fileURLToPath } from "node:url";

// Keeps these tests offline and lets them count npm calls.
process.env.NIGHT_WATCH_NPM_CLI = fileURLToPath(new URL("./fixtures/fake-npm.mjs", import.meta.url));

for (const killIn of ["scout", "remediation", "verifier"]) {
  test(`SIGKILL during ${killIn} resumes without repeating finished steps`, () => {
    const dir = mkdtempSync(join(tmpdir(), "night-watch-"));
    const log = join(dir, "trace.log");
    const run = (extra: Record<string, string>) =>
      spawnSync(process.execPath, ["src/run.ts", "job-1"], {
        encoding: "utf8",
        env: { ...process.env, NIGHT_WATCH_STORE: join(dir, "runs.json"), NIGHT_WATCH_TRACE: log, ...extra },
      });

    const crashed = run({ NIGHT_WATCH_KILL_IN: killIn });
    assert.notEqual(crashed.status, 0);
    const resumed = run({});
    assert.equal(resumed.status, 0, resumed.stderr);
    assert.match(run({}).stdout, /already finished/);

    const steps = ["scout", "remediation", "verifier"];
    const expected = steps.flatMap((s) => (s === killIn ? [s, s] : [s]));
    assert.deepEqual(readFileSync(log, "utf8").trim().split("\n"), expected);
  });
}

test("survives a second SIGKILL during a resumed run", () => {
  const dir = mkdtempSync(join(tmpdir(), "night-watch-"));
  const log = join(dir, "trace.log");
  const run = (killIn: string) =>
    spawnSync(process.execPath, ["src/run.ts", "job-1"], {
      encoding: "utf8",
      env: {
        ...process.env,
        NIGHT_WATCH_STORE: join(dir, "runs.json"),
        NIGHT_WATCH_TRACE: log,
        NIGHT_WATCH_KILL_IN: killIn,
      },
    });

  run("remediation");
  run("verifier");
  const last = run("");
  assert.equal(last.status, 0, last.stderr);
  assert.deepEqual(readFileSync(log, "utf8").trim().split("\n"), [
    "scout", "remediation", "remediation", "verifier", "verifier",
  ]);
});

function job() {
  const dir = mkdtempSync(join(tmpdir(), "night-watch-"));
  const calls = join(dir, "npm-calls.log");
  const run = (extra: Record<string, string> = {}) =>
    spawnSync(process.execPath, ["src/run.ts", "job-1"], {
      encoding: "utf8",
      env: { ...process.env, NIGHT_WATCH_STORE: join(dir, "runs.json"), FAKE_NPM_LOG: calls, ...extra },
    });
  const npmCalls = () => readFileSync(calls, "utf8").trim().split("\n").length;
  return { dir, run, npmCalls };
}

for (const killIn of ["remediation", "verifier"]) {
  test(`Scout result survives a SIGKILL in ${killIn} without running npm again`, async () => {
    const { dir, run, npmCalls } = job();
    run({ NIGHT_WATCH_KILL_IN: killIn, FAKE_NPM_LATEST: "2.0.0" });
    // npm would now answer differently, so a second scan would be visible.
    const resumed = run({ FAKE_NPM_LATEST: "9.9.9" });
    assert.equal(resumed.status, 0, resumed.stderr);
    assert.equal(npmCalls(), 1);
    const [record] = await new FileWorkflowRunStore(join(dir, "runs.json")).list();
    // The Verifier's output is the run's output: the list came through both later steps.
    const stored = JSON.stringify(record.run.output);
    assert.match(stored, /"latest":"2.0.0"/);
    assert.doesNotMatch(stored, /9\.9\.9/);
  });
}

test("a failed scan is reported and retried by the next run", () => {
  const { run, npmCalls } = job();
  const failed = run({ FAKE_NPM_EXIT: "2" });
  assert.equal(failed.status, 1);
  assert.match(failed.stderr, /exit code 2/);
  const retried = run();
  assert.equal(retried.status, 0, retried.stderr);
  assert.equal(npmCalls(), 2);
});
