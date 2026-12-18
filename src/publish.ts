import { ensureDraftPr, markReady, waitForChecks } from "./pr.ts";
import type { PackageRecord } from "./remediate.ts";
import { qualityGate } from "./verify.ts";

export function prText(record: PackageRecord, current: string): { title: string; body: string } {
  const lines = [
    `Updates \`${record.name}\`${current ? ` from ${current}` : ""} to ${record.targetVersion}.`,
    "",
    "- Installed with `--ignore-scripts`; the project's checks were re-run on a clean checkout of this branch.",
  ];
  if (record.repaired) {
    lines.push("- **The tests failed after the bump, so the code was changed to fit the new version. Please review those changes, not just the version number.**");
  }
  lines.push("- This pull request was opened as a draft and is marked ready only if CI passes.");
  return { title: `Update ${record.name} to ${record.targetVersion}`, body: lines.join("\n") };
}

/**
 * Opens (or finds) the draft PR for a verified record, waits for the target's CI and, if a
 * Sonar project is configured, its quality gate, and marks the PR ready only when all pass.
 * Anything else leaves it a draft and records why.
 */
export async function publish(repo: string, record: PackageRecord, current: string): Promise<PackageRecord> {
  if (record.status !== "done" || !record.verified || !record.branch) return record;
  const pr = await ensureDraftPr(repo, record.branch, prText(record, current));
  const base = { ...record, prUrl: pr.url };
  if (pr.state !== "OPEN") return { ...base, prStatus: "closed", error: `the pull request is ${pr.state.toLowerCase()}` };
  if (!pr.isDraft) return { ...base, prStatus: "ready" };

  const checks = await waitForChecks(repo, pr.number);
  if (checks.status !== "pass") return { ...base, prStatus: "draft", error: checks.detail };

  const project = process.env.NIGHT_WATCH_SONAR_PROJECT;
  if (project) {
    const gate = await qualityGate({ project, pullRequest: pr.number }, repo);
    if (gate.status !== "pass") return { ...base, prStatus: "draft", error: gate.detail };
  }
  await markReady(repo, pr.number);
  return { ...base, prStatus: "ready" };
}
