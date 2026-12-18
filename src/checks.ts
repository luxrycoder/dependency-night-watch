import { runTool, type ExecResult } from "./exec.ts";
import { npmCommand } from "./scout.ts";

const TEN_MINUTES = 10 * 60_000;

/** npm scripts that must pass. NIGHT_WATCH_CHECKS="lint,test:unit" (default: "test"). */
export function checkNames(): string[] {
  const names = (process.env.NIGHT_WATCH_CHECKS ?? "test").split(",").map((n) => n.trim()).filter(Boolean);
  return names.length ? names : ["test"];
}

/** The configured checks the project has no script for. */
export const missingChecks = (scripts: Record<string, string> | undefined): string[] =>
  checkNames().filter((name) => !scripts?.[name]);

export type CheckResult = ExecResult & { label: string };

/** Runs each check in order and stops at the first failure, which is what is returned. */
export async function runChecks(dir: string): Promise<CheckResult> {
  const [npm, prefix] = npmCommand();
  let last: CheckResult = { code: 0, stdout: "", stderr: "", label: "npm test" };
  for (const name of checkNames()) {
    const args = name === "test" ? ["test"] : ["run", name];
    const result = await runTool(npm, [...prefix, ...args], { cwd: dir, timeoutMs: TEN_MINUTES });
    last = { ...result, label: `npm ${args.join(" ")}` };
    if (result.code !== 0) return last;
  }
  return last;
}
