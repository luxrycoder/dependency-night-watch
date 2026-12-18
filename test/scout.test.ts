import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { scoutPackages, type NpmOutdated } from "../src/scout.ts";

const repo = mkdtempSync(join(tmpdir(), "scout-"));
writeFileSync(join(repo, "package.json"), "{}");
const npm = (code: number, stdout: string): NpmOutdated => async () => ({ code, stdout, stderr: "boom" });
const entry = (type: string) => ({ current: "1.0.0", wanted: "1.1.0", latest: "2.0.0", type });

test("exit 0 with empty stdout gives an empty list", async () => {
  assert.deepEqual(await scoutPackages(repo, npm(0, "")), []);
});

test("exit 1 with dependencies and devDependencies is normalized and sorted by name", async () => {
  const report = { zod: { ...entry("devDependencies"), location: "x" }, axios: entry("dependencies") };
  const version = { current: "1.0.0", wanted: "1.1.0", latest: "2.0.0" };
  assert.deepEqual(await scoutPackages(repo, npm(1, JSON.stringify(report))), [
    { name: "axios", ...version, type: "dependencies" },
    { name: "zod", ...version, type: "devDependencies" },
  ]);
});

test("missing type and current, and workspace arrays", async () => {
  const report = { a: [{ wanted: "1.0.0", latest: "2.0.0" }, entry("dependencies")] };
  const found = await scoutPackages(repo, npm(1, JSON.stringify(report)));
  assert.deepEqual(found.map((p) => [p.current, p.type]), [["1.0.0", "dependencies"], ["", "unknown"]]);
});

test("exit 1 with malformed JSON throws", async () => {
  await assert.rejects(scoutPackages(repo, npm(1, "{oops")), /invalid JSON/);
});

test("exit 1 with an npm error report throws", async () => {
  const report = { error: { code: "ECONNREFUSED", summary: "registry unreachable" } };
  await assert.rejects(scoutPackages(repo, npm(1, JSON.stringify(report))), /ECONNREFUSED/);
});

test("exit 2 throws", async () => {
  await assert.rejects(scoutPackages(repo, npm(2, "")), /exit code 2: boom/);
});

test("a directory without package.json throws", async () => {
  await assert.rejects(scoutPackages(join(repo, "nope"), npm(0, "")), /package\.json/);
});
