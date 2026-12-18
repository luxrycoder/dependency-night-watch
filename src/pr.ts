import { runTool, type ExecResult } from "./exec.ts";
import { git, assertOk } from "./worktree.ts";

const tail = (text: string) => text.trim().slice(-600);

/** `NIGHT_WATCH_GH_JS` replaces the gh binary with a Node script (tests); `NIGHT_WATCH_GH` overrides its path. */
function gh(cwd: string, args: string[]): Promise<ExecResult> {
  const script = process.env.NIGHT_WATCH_GH_JS;
  return script
    ? runTool(process.execPath, [script, ...args], { cwd, timeoutMs: 2 * 60_000 })
    : runTool(process.env.NIGHT_WATCH_GH ?? "gh", args, { cwd, timeoutMs: 2 * 60_000 });
}

export type PullRequest = { number: number; url: string; isDraft: boolean; state: string };

/** The pull request for this head branch, open or not, so a merged or closed one is never reopened. */
export async function findPr(repo: string, branch: string): Promise<PullRequest | undefined> {
  const result = await gh(repo, ["pr", "list", "--head", branch, "--state", "all", "--json", "number,url,isDraft,state", "--limit", "1"]);
  if (result.code !== 0) throw new Error(`gh pr list failed: ${tail(result.stderr || result.stdout)}`);
  return (JSON.parse(result.stdout || "[]") as PullRequest[])[0];
}

export type PrText = { title: string; body: string };

/**
 * Pushes the branch and opens a draft PR, unless one already exists for it (safe to repeat
 * after a crash). Branches under night-watch/ belong to this tool, so a push may overwrite
 * a leftover from an earlier attempt.
 */
export async function ensureDraftPr(repo: string, branch: string, text: PrText): Promise<PullRequest> {
  // An existing PR means an earlier attempt already pushed this branch; it is left as it is.
  const existing = await findPr(repo, branch);
  if (existing) return existing;
  assertOk("git push", await git(repo, ["push", "--force", "origin", branch]));
  const created = await gh(repo, ["pr", "create", "--draft", "--head", branch, "--title", text.title, "--body", text.body]);
  if (created.code !== 0) throw new Error(`gh pr create failed: ${tail(created.stderr || created.stdout)}`);
  const pr = await findPr(repo, branch);
  if (!pr) throw new Error("the pull request was created but cannot be found");
  return pr;
}

export type ChecksVerdict = { status: "pass" | "fail" | "timeout" | "none"; detail: string };
type Check = { name: string; bucket: string };

/**
 * Waits for the PR's CI checks to finish. `none` means no checks ever appeared, which is
 * not a pass: a repo without CI cannot vouch for an update.
 */
export async function waitForChecks(
  repo: string,
  pr: number,
  {
    timeoutMs = Number(process.env.NIGHT_WATCH_CI_TIMEOUT_MS ?? 60 * 60_000),
    pollMs = Number(process.env.NIGHT_WATCH_CI_POLL_MS ?? 30_000),
    graceMs = Number(process.env.NIGHT_WATCH_CI_GRACE_MS ?? 3 * 60_000),
  } = {},
): Promise<ChecksVerdict> {
  const started = Date.now();
  for (;;) {
    const result = await gh(repo, ["pr", "checks", String(pr), "--json", "name,bucket"]);
    // gh exits 8 while checks are pending and 1 when some failed: the JSON is what counts.
    let checks: Check[] | undefined;
    try {
      checks = JSON.parse(result.stdout || "[]") as Check[];
    } catch {
      checks = undefined;
    }
    if (checks?.length) {
      const failed = checks.filter((c) => c.bucket === "fail" || c.bucket === "cancel").map((c) => c.name);
      if (failed.length) return { status: "fail", detail: `failed checks: ${failed.join(", ")}` };
      if (checks.every((c) => c.bucket === "pass" || c.bucket === "skipping")) {
        return { status: "pass", detail: `${checks.length} checks passed` };
      }
    } else if (checks && Date.now() - started > graceMs) {
      return { status: "none", detail: "no CI checks appeared on the pull request" };
    }
    if (Date.now() - started > timeoutMs) return { status: "timeout", detail: "CI checks did not finish in time" };
    await new Promise((done) => setTimeout(done, pollMs));
  }
}

export async function markReady(repo: string, pr: number): Promise<void> {
  const result = await gh(repo, ["pr", "ready", String(pr)]);
  if (result.code !== 0) throw new Error(`gh pr ready failed: ${tail(result.stderr || result.stdout)}`);
}
