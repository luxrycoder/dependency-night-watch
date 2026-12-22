import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { appendFileSync, mkdtempSync, readFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { logEvent, morningReport, readEvents, safeJobId, scrub } from "../src/report.ts";

const run = (records: object[], status = "succeeded") => ({
  status,
  steps: [{ nodeId: "verifier", startedAt: "2026-01-01T00:00:00.000Z", endedAt: "2026-01-01T06:30:00.000Z", output: { content: { records } } }],
});

test("the report leads with what needs a person", () => {
  const text = morningReport({
    jobId: "night-1",
    targetRepo: join(homedir(), "code", "shop"),
    run: run([
      { name: "a", targetVersion: "2.0.0", status: "done", attempts: 1, verified: true, prStatus: "ready", prUrl: "https://example.test/1" },
      { name: "b", targetVersion: "3.0.0", status: "done", attempts: 2, verified: true, prStatus: "ready", repaired: true, prUrl: "https://example.test/2" },
      { name: "c", targetVersion: "7.0.0", status: "skipped", attempts: 2, error: `lint failed in ${join(homedir(), "x")} | boom` },
    ]),
  });
  assert.match(text, /3 packages: 2 pr ready, 1 skipped/);
  assert.match(text, /6 h 30 min/);
  const needs = text.slice(text.indexOf("## Needs you"), text.indexOf("## All packages"));
  assert.match(needs, /\*\*b 3\.0\.0\*\*.*review it/);
  assert.match(needs, /\*\*c 7\.0\.0\*\* \(skipped\): lint failed/);
  assert.ok(!needs.includes("**a 2.0.0**"));
  assert.ok(!text.includes(homedir()), "no local paths in a shareable report");
  assert.match(text, /Project: `shop`/);
});

test("a failed run still reports the step that failed", () => {
  const text = morningReport({ jobId: "n", targetRepo: "shop", run: { status: "failed", steps: [{ nodeId: "scout", error: "npm outdated failed" }] } });
  assert.match(text, /Run \*\*failed\*\*/);
  assert.match(text, /Step `scout` failed: npm outdated failed/);
});

test("the log survives a half-written last line", () => {
  const path = join(mkdtempSync(join(tmpdir(), "nw-report-")), "job.jsonl");
  logEvent("start", { where: join(homedir(), "repo") }, path);
  appendFileSync(path, '{"time":"2026');
  const events = readEvents(path);
  assert.equal(events.length, 1);
  assert.equal(events[0].where, scrub(join(homedir(), "repo")));
  assert.ok(!String(events[0].where).includes(homedir()));
});

test("a killed and resumed job writes a report that says so", () => {
  const dir = mkdtempSync(join(tmpdir(), "nw-report-run-"));
  const start = (extra: Record<string, string>) =>
    spawnSync(process.execPath, ["src/run.ts", "job-1"], {
      encoding: "utf8",
      env: {
        ...process.env,
        NIGHT_WATCH_NPM_CLI: fileURLToPath(new URL("./fixtures/fake-npm.mjs", import.meta.url)),
        NIGHT_WATCH_STORE: join(dir, "runs.json"),
        NIGHT_WATCH_PR_REGISTRY: join(dir, "prs.json"),
        ...extra,
      },
    });

  assert.notEqual(start({ NIGHT_WATCH_KILL_IN: "verifier" }).status, 0);
  const resumed = start({});
  assert.equal(resumed.status, 0, resumed.stderr);
  const report = readFileSync(join(dir, "runs", "job-1.md"), "utf8");
  assert.match(report, /Run \*\*succeeded\*\*/);
  assert.match(report, /Resumed after an interruption 1 time\./);
  const types = readEvents(join(dir, "runs", "job-1.jsonl")).map((e) => e.type);
  assert.equal(types[0], "start");
  assert.ok(types.includes("package") && types.includes("resume") && types.at(-1) === "finish", types.join());
});

test("a job id cannot point outside the runs folder", () => {
  assert.equal(safeJobId("night-1.b_2"), "night-1.b_2");
  for (const bad of ["../x", "a/b", "a\\b", "..", ".hidden", ""]) assert.throws(() => safeJobId(bad), /Invalid job id/, bad);
});
