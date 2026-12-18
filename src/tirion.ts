import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runTool } from "./exec.ts";

const FIFTEEN_MINUTES = 15 * 60;

export type RepairRequest = { dir: string; name: string; from: string; to: string; failure: string };

/** Tests are run by us, not by Tirion, so the prompt carries the failure output. */
export function repairPrompt({ name, from, to, failure }: RepairRequest): string {
  return [
    `This project's dependency "${name}" was just updated${from ? ` from ${from}` : ""} to ${to}, and the project's tests now fail.`,
    "Fix the project's own source code so that it works with the new version and the tests pass.",
    "Rules: do not change the version of any dependency. Do not delete, skip or weaken tests or loosen their assertions.",
    "Do not touch files outside this folder. You cannot run the tests yourself; they are re-run after you finish.",
    "",
    "Test output (end of it):",
    failure.slice(-3000),
  ].join("\n");
}

/**
 * Runs Tirion headless inside `dir` to repair the code. Returns normally when Tirion
 * reports success; throws otherwise. `NIGHT_WATCH_TIRION_JS` points at a Node script that
 * replaces the real binary (tests); `NIGHT_WATCH_TIRION` overrides the executable path, `NIGHT_WATCH_TIRION_MODEL` the model
 * for this run (otherwise Tirion's saved default is used).
 */
export async function repairWithTirion(request: RepairRequest): Promise<void> {
  const script = process.env.NIGHT_WATCH_TIRION_JS;
  const [file, prefix] = script ? [process.execPath, [script]] : [process.env.NIGHT_WATCH_TIRION ?? "tirion", []];
  const out = mkdtempSync(join(tmpdir(), "nw-tirion-"));
  const resultFile = join(out, "result.json");
  try {
    const args = [
      ...prefix,
      "--prompt", repairPrompt(request),
      "-C", request.dir,
      "--access", "workspace",
      "--prompt-permission-mode", "fail-on-ask", // nobody is there to answer, so fail instead of guessing
      "--shell-sandbox", process.env.NIGHT_WATCH_SHELL_SANDBOX ?? "required",
      "--max-model-requests", process.env.NIGHT_WATCH_MAX_MODEL_REQUESTS ?? "40",
      "--timeout", String(FIFTEEN_MINUTES),
      "--format", "result-json",
      "--result-file", resultFile,
      "--ephemeral",
      ...(process.env.NIGHT_WATCH_TIRION_MODEL ? ["--build-base-model", process.env.NIGHT_WATCH_TIRION_MODEL] : []),
    ];
    const result = await runTool(file, args, { cwd: request.dir, timeoutMs: (FIFTEEN_MINUTES + 60) * 1000 });
    if (result.code !== 0) {
      let detail = result.stderr.trim().slice(-400);
      try {
        const report = JSON.parse(readFileSync(resultFile, "utf8")) as { outcome?: unknown; error?: string };
        const reason = report.error ?? (report.outcome ? JSON.stringify(report.outcome) : "");
        if (reason) detail = reason.slice(0, 400);
      } catch {
        // no result file: use stderr
      }
      throw new Error(`Tirion did not finish (exit ${result.code}): ${detail}`);
    }
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
}
