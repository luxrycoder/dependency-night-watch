import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { runTool } from "./exec.ts";
import { npmCommand } from "./scout.ts";
import { assertOk, git, projectDir, removeCheckout, repoPrefix, worktreeDir } from "./worktree.ts";

const TEN_MINUTES = 10 * 60_000;
const tail = (text: string) => text.trim().slice(-800);

export type Verdict = { ok: boolean; detail: string };

/**
 * Independent check of an update branch: a clean checkout of exactly what was committed,
 * a fresh install from the lockfile, and the tests. Does not trust the earlier run.
 */
export async function verifyBranch(repo: string, branch: string): Promise<Verdict> {
  const checkout = worktreeDir(repo, "verify", branch);
  await removeCheckout(repo, checkout);
  mkdirSync(join(checkout, ".."), { recursive: true });
  try {
    assertOk("git worktree add", await git(repo, ["worktree", "add", "--detach", checkout, branch]));
    const dir = projectDir(checkout, await repoPrefix(repo));
    const [npm, prefix] = npmCommand();
    const install = existsSync(join(dir, "package-lock.json")) ? "ci" : "install";
    const flags = ["--ignore-scripts", "--no-audit", "--no-fund"];
    const installed = await runTool(npm, [...prefix, install, ...flags], { cwd: dir, timeoutMs: TEN_MINUTES });
    if (installed.code !== 0) return { ok: false, detail: `npm ${install} failed: ${tail(installed.stderr || installed.stdout)}` };
    const tests = await runTool(npm, [...prefix, "test"], { cwd: dir, timeoutMs: TEN_MINUTES });
    return tests.code === 0 ? { ok: true, detail: "tests passed on a clean checkout" } : { ok: false, detail: `npm test failed: ${tail(`${tests.stdout}\n${tests.stderr}`)}` };
  } catch (error) {
    return { ok: false, detail: (error as Error).message };
  } finally {
    await removeCheckout(repo, checkout);
  }
}

export type GateTarget = { project: string; pullRequest?: number; branch?: string };
export type GateResult = { status: "pass" | "fail" | "unknown"; failing: string[]; detail: string };

/**
 * Reads SonarQube's quality gate through the Sonar CLI (`sonar quality-gate status`).
 * Exit codes per the CLI docs: 0 passed, 51 failed, 1 could not be computed. Only
 * a definite pass counts as clean: "unknown" must never be treated as a pass.
 * `NIGHT_WATCH_SONAR_JS` replaces the binary with a Node script (tests);
 * `NIGHT_WATCH_SONAR` overrides the executable path.
 */
export async function qualityGate(target: GateTarget, cwd: string): Promise<GateResult> {
  const script = process.env.NIGHT_WATCH_SONAR_JS;
  const [file, prefix] = script ? [process.execPath, [script]] : [process.env.NIGHT_WATCH_SONAR ?? "sonar", []];
  const args = [...prefix, "quality-gate", "status", "-p", target.project, "--format", "json"];
  if (target.pullRequest !== undefined) args.push("--pull-request", String(target.pullRequest));
  else if (target.branch) args.push("--branch", target.branch);

  const result = await runTool(file, args, { cwd, timeoutMs: 2 * 60_000 });
  const start = result.stdout.indexOf("{");
  let report: { qualityGate?: { status?: string; conditions?: { metric?: string; metricKey?: string; status?: string }[] } } = {};
  try {
    if (start >= 0) report = JSON.parse(result.stdout.slice(start));
  } catch {
    // reported as unknown below
  }
  const gate = report.qualityGate;
  const failing = (gate?.conditions ?? []).filter((c) => c.status !== "OK").map((c) => c.metric ?? c.metricKey ?? "unknown");

  if (result.code === 0 && gate?.status === "OK") return { status: "pass", failing: [], detail: "quality gate passed" };
  if (result.code === 51 || gate?.status === "ERROR") {
    return { status: "fail", failing, detail: `quality gate failed${failing.length ? `: ${failing.join(", ")}` : ""}` };
  }
  return { status: "unknown", failing: [], detail: `quality gate not computed (exit ${result.code}): ${tail(result.stderr || result.stdout)}` };
}
