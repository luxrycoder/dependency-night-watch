import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { runTool } from "../src/exec.ts";

const fixture = (name: string) => fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url));
const heartbeat = () => join(mkdtempSync(join(tmpdir(), "exec-")), "beat");

/** Both processes wrote something, and neither is writing any more. */
async function assertTreeStopped(file: string): Promise<void> {
  await sleep(500);
  const sizes = () => [statSync(file).size, statSync(`${file}.child`).size];
  const before = sizes();
  await sleep(1000);
  assert.deepEqual(sizes(), before);
}

test("returns a non-zero exit code instead of throwing", async () => {
  const result = await runTool(process.execPath, ["-e", "process.exit(51)"], { cwd: "." });
  assert.equal(result.code, 51);
});

test("a timeout stops the tool and what it started", async () => {
  const file = heartbeat();
  const result = await runTool(process.execPath, [fixture("beat.mjs"), file, "parent"], { cwd: ".", timeoutMs: 1500 });
  assert.equal(result.code, null);
  assert.match(result.stderr, /timed out/);
  await assertTreeStopped(file);
});

// POSIX process groups survive their parent; this needs its own handling there.
test("kill -9 of the orchestrator leaves no tool running", { skip: process.platform !== "win32" }, async () => {
  const file = heartbeat();
  spawnSync(process.execPath, [fixture("orchestrator.mjs"), fixture("beat.mjs"), file]);
  await assertTreeStopped(file);
});
