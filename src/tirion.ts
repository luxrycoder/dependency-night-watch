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
    "Rules: do not edit package.json or any lockfile. Do not add, change or delete test files or test runner settings. A repair that does is rejected.",
    "Do not touch files outside this folder. You cannot run the tests yourself; they are re-run after you finish.",
    "",
    "Test output (end of it):",
    failure.slice(-3000),
  ].join("\n");
}

/** Free OpenRouter models that Tirion lists with tool support, in the order to try them. */
export const DEFAULT_MODELS = [
  "nvidia/nemotron-3-ultra-550b-a55b:free",
  "z-ai/glm-5.3:free",
  "google/gemma-4-31b-it:free",
  "nvidia/nemotron-3.5-lightning:free",
  "prime-intellect/intellect-4:free",
  "recursive/flint-v1.1:free",
  "nvidia/nemotron-3.5-super-vl:free",
  "google/gemma-4-26b-a4b-it:free",
  "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free",
  "scaledown/toolcall:free",
];
const COOLDOWN_MS = 30 * 60_000;
/**
 * Tirion only reads and edits: Night Watch runs the checks. Without a shell or network tool there
 * is nothing to ask permission for. Names are from `tirion permissions tools`.
 */
export const REPAIR_TOOLS = ["read_slice", "list_dir", "tree_view", "grep", "glob", "apply_patch", "write_file"];
const unavailableUntil = new Map<string, number>();
export const resetModelCooldowns = () => unavailableUntil.clear();

/**
 * NIGHT_WATCH_TIRION_MODELS="a,b,c" in order of preference ("default" means Tirion's saved
 * default model), else the single NIGHT_WATCH_TIRION_MODEL, else DEFAULT_MODELS.
 */
function modelList(): string[] {
  const list = process.env.NIGHT_WATCH_TIRION_MODELS ?? process.env.NIGHT_WATCH_TIRION_MODEL;
  return list ? list.split(",").map((m) => m.trim()).filter(Boolean) : DEFAULT_MODELS;
}

class ProviderProblem extends Error {}

/** The model or provider is the problem (removed, rate-limited, out of quota), not the repair. */
const isProviderProblem = (text: string, code: unknown) =>
  code === 75 || /provider request failed|rate.?limit|quota|unavailable for free|too many requests/i.test(text);

/**
 * Runs Tirion headless inside `dir` to repair the code. Returns normally when Tirion
 * reports success; throws otherwise. If a model is gone or rate-limited, the next one in the
 * list is tried, and the bad one is skipped for 30 minutes.
 * `NIGHT_WATCH_TIRION_JS` points at a Node script that replaces the real binary (tests);
 * `NIGHT_WATCH_TIRION` overrides the executable path.
 */
export async function repairWithTirion(request: RepairRequest): Promise<void> {
  const tried: string[] = [];
  let last: Error | undefined;
  for (const model of modelList()) {
    if ((unavailableUntil.get(model) ?? 0) > Date.now()) continue;
    try {
      return await runOnce(request, model);
    } catch (error) {
      if (!(error instanceof ProviderProblem)) throw error;
      // OpenRouter's daily cap covers every free model, so trying the others only wastes minutes.
      const capped = /free-models-per-day/.test(error.message);
      for (const m of capped ? modelList().filter((m) => m.endsWith(":free")) : [model]) {
        unavailableUntil.set(m, Date.now() + COOLDOWN_MS);
      }
      tried.push(model);
      last = error;
    }
  }
  throw new Error(
    tried.length
      ? `No Tirion model was usable (tried ${tried.join(", ")}). Last error: ${last?.message}`
      : "No Tirion model is available right now: all are cooling down after errors",
  );
}

async function runOnce(request: RepairRequest, model: string): Promise<void> {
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
      ...REPAIR_TOOLS.flatMap((tool) => ["--allow-tool", tool]),
      ...(model === "default" ? [] : ["--build-base-model", model]),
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
      // Tirion names what it wanted to do on a `permission:` line; keep it, or the refusal is a mystery.
      const asked = result.stderr.split("\n").filter((l) => l.includes("permission:")).join(" ").trim().slice(0, 300);
      if (asked) detail = `${asked} | ${detail}`;
      const message = `Tirion did not finish (exit ${result.code}, model ${model}): ${detail}`;
      throw isProviderProblem(detail, result.code) ? new ProviderProblem(message) : new Error(message);
    }
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
}
