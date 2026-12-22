import { appendFileSync } from "node:fs";
import { defineTool, type JsonObject } from "@future-agi/omega-core";
import { FakePrRegistry } from "./pr-registry.ts";
import { latestTarget, nextPackage, recordKey, remediateNext, stubUpdate, wantedTarget, type PackageRecord } from "./remediate.ts";
import { scoutPackages, type OutdatedPackage } from "./scout.ts";
import { repairWithTirion } from "./tirion.ts";
import { publish } from "./publish.ts";
import { logEvent } from "./report.ts";
import { verifyBranch } from "./verify.ts";
import { updateInWorktree } from "./worktree.ts";

/**
 * NIGHT_WATCH_MODE=real updates packages for real in git worktrees; the default is the stub.
 * In real mode Tirion repairs failing tests unless NIGHT_WATCH_REPAIR=off.
 */
const real = () => process.env.NIGHT_WATCH_MODE === "real";

/** Test hooks: record executions and SIGKILL the process at a chosen point. */
function append(log: string | undefined, line: string): void {
  if (log) appendFileSync(log, `${line}\n`);
}

export function killIf(variable: string, value: string): void {
  if (process.env[variable] === value) process.kill(process.pid, "SIGKILL");
}

function trace(step: string): void {
  append(process.env.NIGHT_WATCH_TRACE, step);
  killIf("NIGHT_WATCH_KILL_IN", step);
}

/** A tool step receives the previous step's whole tool result; its output is under `content`. */
export function packagesFrom(input: JsonObject): OutdatedPackage[] {
  const packages = (input.content as JsonObject | undefined)?.packages;
  if (!Array.isArray(packages)) throw new Error("The previous step passed no package list");
  return packages as unknown as OutdatedPackage[];
}

/** Lists outdated packages. Its output is checkpointed and becomes Remediation's input. */
export const scout = defineTool({
  name: "scout",
  description: "Find outdated npm packages.",
  inputSchema: { type: "object", required: ["targetRepo"], properties: { targetRepo: { type: "string" } } },
  annotations: { readOnly: true, idempotent: true },
  execute: async (input: JsonObject): Promise<JsonObject> => {
    trace("scout");
    return { packages: await scoutPackages(String(input.targetRepo)) };
  },
});

/**
 * One loop pass: one attempt at one package (STUB update). The returned records are
 * checkpointed after the pass and come back as input to the next one.
 */
export const remediation = defineTool({
  name: "remediation",
  description: "Update the next package.",
  inputSchema: { type: "object" },
  // Each real update has to earn `idempotent`: a killed attempt runs again.
  annotations: { readOnly: false, idempotent: true },
  execute: async (input: JsonObject): Promise<JsonObject> => {
    trace("remediation");
    const packages = input.packages as unknown as OutdatedPackage[];
    const targetRepo = String(input.targetRepo ?? ".");
    const records = await remediateNext(
      packages,
      (input.records ?? []) as unknown as PackageRecord[],
      Number(input.maxAttempts),
      (pkg) => {
        append(process.env.NIGHT_WATCH_PACKAGE_TRACE, pkg.name);
        killIf("NIGHT_WATCH_KILL_PACKAGE", pkg.name);
      },
      real() ? (pkg, target) => updateInWorktree(targetRepo, pkg.name, target, {
            repair: process.env.NIGHT_WATCH_REPAIR === "off" ? undefined : repairWithTirion,
          }) : stubUpdate,
      real() ? latestTarget : wantedTarget,
    );
    const latest = records.find((r, i) => r !== (input.records as unknown as PackageRecord[] | null)?.[i]);
    if (latest) logEvent("package", { name: latest.name, version: latest.targetVersion, status: latest.status, attempts: latest.attempts, error: latest.error });
    const pending = nextPackage(packages, records, real() ? latestTarget : wantedTarget) ? 1 : 0;
    return { packages, records, pending, targetRepo } as unknown as JsonObject;
  },
});

/**
 * Stub mode: opens at most one (fake) PR per name@targetVersion.
 * Real mode: re-tests each update branch on a clean checkout and marks it `verified`.
 */
export const verifier = defineTool({
  name: "verifier",
  description: "Open a PR for each updated package.",
  inputSchema: { type: "object" },
  annotations: { readOnly: false, idempotent: true },
  execute: async (input: JsonObject): Promise<JsonObject> => {
    trace("verifier");
    const result = input.content as unknown as { records: PackageRecord[]; pending: number; targetRepo: string };
    if (result.pending !== 0) throw new Error("Remediation hit its pass limit with packages left over");
    if (real()) {
      // Real mode: re-test every update branch on a clean checkout, then (opt-in) open draft PRs.
      const records: PackageRecord[] = [];
      for (const record of result.records) {
        if (record.status !== "done" || !record.branch) {
          records.push(record);
          continue;
        }
        const verdict = await verifyBranch(result.targetRepo, record.branch);
        const verified = verdict.ok ? { ...record, verified: true } : { ...record, verified: false, error: verdict.detail };
        // Touching GitHub is opt-in: NIGHT_WATCH_OPEN_PRS=1.
        const current = packagesFrom(input).find((p) => p.name === record.name)?.current ?? "";
        const final = verdict.ok && process.env.NIGHT_WATCH_OPEN_PRS === "1" ? await publish(result.targetRepo, verified, current) : verified;
        logEvent("verified", { name: final.name, verified: final.verified, pr: final.prUrl, prStatus: final.prStatus, error: final.error });
        records.push(final);
      }
      return { implemented: false, packages: packagesFrom(input), records } as unknown as JsonObject;
    }
    const registry = new FakePrRegistry(process.env.NIGHT_WATCH_PR_REGISTRY ?? ".night-watch/prs.json");
    const records = result.records.map((record) => {
      if (record.status !== "done") return record;
      const key = recordKey(record.name, record.targetVersion);
      const prUrl = registry.find(key) ?? registry.open(key);
      killIf("NIGHT_WATCH_KILL_AFTER_PR", key);
      return { ...record, prUrl };
    });
    return { implemented: false, packages: packagesFrom(input), records } as unknown as JsonObject;
  },
});
