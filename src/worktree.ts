import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { runTool, type ExecResult } from "./exec.ts";
import { missingChecks, runChecks } from "./checks.ts";
import { npmCommand } from "./scout.ts";
import type { RepairRequest } from "./tirion.ts";

const EMAIL = "night-watch@users.noreply.github.com";
const IDENTITY = ["-c", "user.name=Dependency Night Watch", "-c", `user.email=${EMAIL}`];
const LOCKFILES = ["package-lock.json", "npm-shrinkwrap.json"];
const TEN_MINUTES = 10 * 60_000;

export const safe = (text: string) => text.replace(/[^A-Za-z0-9._-]/g, "-").replace(/^-+/, "");
const tail = (text: string) => text.trim().slice(-800);
/** Test folders, test files and test runner settings: a repair must leave these alone. */
const TEST_PATHS = /(^|\/)(tests?|__tests__|__mocks__|__snapshots__|spec|e2e)\/|[._-](test|spec)\.[^/]+$|(^|\/)((jest|vitest|playwright|cypress|karma|ava)\.(config|setup|workspace)\b|\.mocharc)[^/]*$/i;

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

/** Where `repo` sits inside its git repository: "" at the root, else e.g. "packages/app/". */
export async function repoPrefix(repo: string): Promise<string> {
  const result = await git(repo, ["rev-parse", "--show-prefix"]);
  assertOk("git repository check", result);
  return result.stdout.trim();
}

/** The target project inside a checkout. npm would silently use a parent's manifest, so insist on one. */
export function projectDir(checkout: string, prefix: string): string {
  const dir = join(checkout, prefix);
  if (!existsSync(join(dir, "package.json"))) throw new Error(`no committed package.json in ${prefix || "the repository root"}`);
  return dir;
}

/**
 * A branch may be replaced only if it holds nothing but Night Watch's own single commit
 * (or nothing at all). Anything else may be someone's work.
 */
async function assertReplaceable(repo: string, branch: string): Promise<void> {
  if ((await git(repo, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`])).code !== 0) return;
  const log = await git(repo, ["log", "--format=%ae %ce", `HEAD..refs/heads/${branch}`]);
  assertOk("git log", log);
  const commits = log.stdout.split("\n").filter(Boolean);
  if (commits.length > 1 || commits.some((c) => c !== `${EMAIL} ${EMAIL}`)) {
    throw new Error(`branch ${branch} has commits that Night Watch cannot safely replace; merge, rename or delete it first`);
  }
}

/** Stages everything in the checkout and returns the tree, to compare against later. */
async function snapshot(dir: string): Promise<string> {
  assertOk("git add", await git(dir, ["add", "-A"]));
  const tree = await git(dir, ["write-tree"]);
  assertOk("git write-tree", tree);
  return tree.stdout.trim();
}

/** Throws if anything changed since `before` that a repair is not allowed to change. */
async function assertRepairAllowed(dir: string, before: string): Promise<void> {
  const after = await snapshot(dir);
  const diff = await git(dir, ["diff", "--name-only", "--no-renames", "-z", before, after]);
  assertOk("git diff", diff);
  const banned = diff.stdout
    .split("\0")
    .filter((f) => /(^|\/)(package\.json|package-lock\.json|npm-shrinkwrap\.json)$/.test(f) || TEST_PATHS.test(f));
  if (banned.length) throw new Error(`the repair was rejected because it changed protected files: ${banned.join(", ")}`);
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
 * `repo` may be a subfolder of a git repository; the update then happens in that folder.
 *
 * Success: the branch `night-watch/<name>-<target>` holds one commit; the worktree is gone.
 * Failure: it throws, and both worktree and branch are removed.
 * An existing branch with other people's commits is left alone, and the update is refused.
 * Safe to run again after a crash: it starts by clearing anything a killed attempt left.
 */
export async function updateInWorktree(
  repo: string,
  name: string,
  target: string,
  { repair, rounds = 2 }: { repair?: Repair; rounds?: number } = {},
): Promise<{ branch: string; repaired: boolean }> {
  const subfolder = await repoPrefix(repo);
  const branch = branchName(name, target);
  const checkout = worktreeDir(repo, name, target);

  await removeCheckout(repo, checkout);
  await assertReplaceable(repo, branch);
  await git(repo, ["branch", "-D", branch]); // a leftover from an earlier attempt; fine if absent
  mkdirSync(join(checkout, ".."), { recursive: true });
  assertOk("git worktree add", await git(repo, ["worktree", "add", "-b", branch, checkout, "HEAD"]));

  let repaired = false;
  try {
    const dir = projectDir(checkout, subfolder);
    const current = installedVersion(dir, name);
    const [npm, prefix] = npmCommand();
    // --ignore-scripts: install scripts of new versions are not run unattended.
    const install = await runTool(npm, [...prefix, "install", `${name}@${target}`, "--ignore-scripts", "--no-audit", "--no-fund"], {
      cwd: dir,
      timeoutMs: TEN_MINUTES,
    });
    assertOk(`npm install ${name}@${target}`, install);

    const manifest = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as { scripts?: Record<string, string> };
    const missing = missingChecks(manifest.scripts);
    if (missing.length) throw new Error(`the project has no ${missing.map((m) => `"${m}"`).join(", ")} script, so the update cannot be verified`);
    const runTests = () => runChecks(dir);
    let tests = await runTests();
    for (let round = 1; tests.code !== 0 && repair && round <= rounds; round++) {
      const failure = `${tests.stdout}\n${tests.stderr}`.trim().slice(-3000);
      const before = await snapshot(dir);
      try {
        await repair({ dir, name, from: current, to: target, failure });
      } catch (error) {
        // Keep why the update failed: the repair's own trouble is the less useful half.
        const why = failure.split("\n").find((line) => /\berror\b/i.test(line))?.trim().slice(0, 160);
        throw new Error(`${tests.label} failed${why ? ` (${why})` : ""}, and it could not be repaired: ${(error as Error).message}`);
      }
      await assertRepairAllowed(dir, before); // before the tests, so a tampered test script never runs
      repaired = true;
      tests = await runTests();
    }
    assertOk(tests.label, tests);

    if (repaired) {
      assertOk("git add", await git(dir, ["add", "-A"]));
      const staged = (await git(dir, ["diff", "--cached", "--name-only"])).stdout;
      if (/(^|\/)node_modules\//m.test(staged)) throw new Error("the repair would commit node_modules");
    } else {
      // In a workspace the lockfile is at the repository root, not beside the manifest.
      const lockfiles = [dir, checkout].flatMap((d) => LOCKFILES.map((f) => join(d, f))).filter((f) => existsSync(f));
      const files = ["package.json", ...new Set(lockfiles)];
      assertOk("git add", await git(dir, ["add", "--", ...files]));
    }
    if ((await git(dir, ["diff", "--cached", "--quiet"])).code === 0) throw new Error("the update changed no files");
    assertOk("git commit", await git(dir, [...IDENTITY, "commit", "-m", repaired ? `Update ${name} to ${target} (code repaired by Tirion)` : `Update ${name} to ${target}`]));
  } catch (error) {
    await removeCheckout(repo, checkout);
    await git(repo, ["branch", "-D", branch]);
    throw error;
  }
  await removeCheckout(repo, checkout);
  return { branch, repaired };
}
