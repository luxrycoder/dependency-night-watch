import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { runTool, type ExecResult } from "./exec.ts";
import { npmCommand } from "./scout.ts";
import type { RepairRequest } from "./tirion.ts";

const IDENTITY = ["-c", "user.name=Dependency Night Watch", "-c", "user.email=night-watch@users.noreply.github.com"];
const LOCKFILES = ["package-lock.json", "npm-shrinkwrap.json"];
const TEN_MINUTES = 10 * 60_000;

export const safe = (text: string) => text.replace(/[^A-Za-z0-9._-]/g, "-").replace(/^-+/, "");
const tail = (text: string) => text.trim().slice(-800);

export const branchName = (name: string, version: string) => `night-watch/${safe(name)}-${safe(version)}`;

export function worktreeDir(repo: string, ...parts: string[]): string {
  const id = createHash("sha1").update(resolve(repo)).digest("hex").slice(0, 8);
  return join(tmpdir(), "night-watch", [`${safe(basename(repo))}-${id}`, ...parts.map(safe)].join("-"));
}

/** The version the manifest asks for before the update (a range, shown to Tirion for context). */
function installedVersion(dir: string, name: string): string {
  try {
    const m = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as Record<string, Record<string, string> | undefined>;
    return m.dependencies?.[name] ?? m.devDependencies?.[name] ?? m.optionalDependencies?.[name] ?? "";
  } catch {
    return "";
  }
}

export const git = (cwd: string, args: string[]) => runTool("git", args, { cwd });

export function assertOk(label: string, result: ExecResult): void {
  if (result.code !== 0) {
    throw new Error(`${label} failed (exit ${result.code}): ${tail(result.stderr || result.stdout)}`);
  }
}

/** Removes the checkout (not the branch). Safe to call when nothing exists. */
export async function removeCheckout(repo: string, dir: string): Promise<void> {
  await git(repo, ["worktree", "remove", "--force", dir]);
  rmSync(dir, { recursive: true, force: true });
  await git(repo, ["worktree", "prune"]);
}

export type Repair = (request: RepairRequest) => Promise<void>;

/**
 * Updates one package to `target` on its own branch in a throwaway git worktree, runs the
 * project's tests there, and commits. The user's checkout is never touched.
 *
 * If the tests fail and `repair` is given, it gets up to `rounds` tries to fix the code.
 *
 * Success: the branch `night-watch/<name>-<target>` holds one commit; the worktree is gone.
 * Failure: it throws, and both worktree and branch are removed.
 * Safe to run again after a crash: it starts by clearing anything a killed attempt left.
 */
export async function updateInWorktree(
  repo: string,
  name: string,
  target: string,
  { repair, rounds = 2 }: { repair?: Repair; rounds?: number } = {},
): Promise<{ branch: string; repaired: boolean }> {
  assertOk("git repository check", await git(repo, ["rev-parse", "--git-dir"]));
  const branch = branchName(name, target);
  const dir = worktreeDir(repo, name, target);

  await removeCheckout(repo, dir);
  await git(repo, ["branch", "-D", branch]); // a leftover from a killed attempt; fine if absent
  mkdirSync(join(dir, ".."), { recursive: true });
  assertOk("git worktree add", await git(repo, ["worktree", "add", "-b", branch, dir, "HEAD"]));

  let repaired = false;
  const current = installedVersion(dir, name);
  try {
    const [npm, prefix] = npmCommand();
    // --ignore-scripts: install scripts of new versions are not run unattended.
    const install = await runTool(npm, [...prefix, "install", `${name}@${target}`, "--ignore-scripts", "--no-audit", "--no-fund"], {
      cwd: dir,
      timeoutMs: TEN_MINUTES,
    });
    assertOk(`npm install ${name}@${target}`, install);

    const manifest = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as { scripts?: Record<string, string> };
    if (!manifest.scripts?.test) throw new Error("the project has no test script, so the update cannot be verified");
    const runTests = () => runTool(npm, [...prefix, "test"], { cwd: dir, timeoutMs: TEN_MINUTES });
    let tests = await runTests();
    for (let round = 1; tests.code !== 0 && repair && round <= rounds; round++) {
      const failure = `${tests.stdout}\n${tests.stderr}`.trim().slice(-3000);
      await repair({ dir, name, from: current, to: target, failure });
      repaired = true;
      tests = await runTests();
    }
    assertOk("npm test", tests);

    if (repaired) {
      assertOk("git add", await git(dir, ["add", "-A"]));
      const staged = (await git(dir, ["diff", "--cached", "--name-only"])).stdout;
      if (/(^|\/)node_modules\//m.test(staged)) throw new Error("the repair would commit node_modules");
    } else {
      const files = ["package.json", ...LOCKFILES.filter((f) => existsSync(join(dir, f)))];
      assertOk("git add", await git(dir, ["add", "--", ...files]));
    }
    if ((await git(dir, ["diff", "--cached", "--quiet"])).code === 0) throw new Error("the update changed no files");
    assertOk("git commit", await git(dir, [...IDENTITY, "commit", "-m", repaired ? `Update ${name} to ${target} (code repaired by Tirion)` : `Update ${name} to ${target}`]));
  } catch (error) {
    await removeCheckout(repo, dir);
    await git(repo, ["branch", "-D", branch]);
    throw error;
  }
  await removeCheckout(repo, dir);
  return { branch, repaired };
}
