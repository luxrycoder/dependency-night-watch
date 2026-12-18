import type { OutdatedPackage } from "./scout.ts";

export type PackageRecord = {
  name: string;
  targetVersion: string;
  status: "done" | "failed" | "skipped";
  attempts: number;
  /** Branch holding the update commit (real mode). */
  branch?: string;
  /** True when Tirion had to change code to make the tests pass. */
  repaired?: boolean;
  /** Set by the Verifier: the branch re-passed its tests on a clean checkout. */
  verified?: boolean;
  prUrl?: string;
  /** ready: CI (and Sonar, if configured) passed. draft: left as a draft, `error` says why. */
  prStatus?: "ready" | "draft" | "closed";
  error?: string;
};

export const recordKey = (name: string, targetVersion: string) => `${name}@${targetVersion}`;

/** Which version to move a package to. Stub mode keeps `wanted`; real mode goes to `latest`. */
export type TargetOf = (pkg: OutdatedPackage) => string;
export const wantedTarget: TargetOf = (p) => p.wanted;
export const latestTarget: TargetOf = (p) => p.latest;

/** The first package that still needs an attempt. Scout's order makes this deterministic. */
export function nextPackage(
  packages: OutdatedPackage[],
  records: PackageRecord[],
  target: TargetOf = wantedTarget,
): OutdatedPackage | undefined {
  const finished = new Set(
    records.filter((r) => r.status !== "failed").map((r) => recordKey(r.name, r.targetVersion)),
  );
  return packages.find((p) => !finished.has(recordKey(p.name, target(p))));
}

export type UpdateFn = (pkg: OutdatedPackage, target: string, attempt: number) => Promise<{ branch?: string; repaired?: boolean } | void>;

/**
 * STUB: pretends to apply the version bump. NIGHT_WATCH_FAIL="name" makes that package
 * fail every time, "name:1" only on its first attempt.
 */

export const stubUpdate: UpdateFn = async (pkg, target, attempt) => {
  const [name, times] = (process.env.NIGHT_WATCH_FAIL ?? "").split(":");
  if (pkg.name === name && attempt <= Number(times || Infinity)) {
    throw new Error(`fake failure updating ${pkg.name} to ${target}`);
  }
};

/** Makes one attempt at one package and returns the updated records. */
export async function remediateNext(
  packages: OutdatedPackage[],
  records: PackageRecord[],
  maxAttempts: number,
  onStart: (pkg: OutdatedPackage) => void = () => {},
  update: UpdateFn = stubUpdate,
  targetOf: TargetOf = wantedTarget,
): Promise<PackageRecord[]> {
  const pkg = nextPackage(packages, records, targetOf);
  if (!pkg) return records;
  const target = targetOf(pkg);
  const key = recordKey(pkg.name, target);
  const at = records.findIndex((r) => recordKey(r.name, r.targetVersion) === key);
  const attempts = (records[at]?.attempts ?? 0) + 1;
  const base = { name: pkg.name, targetVersion: target, attempts };

  onStart(pkg);
  let record: PackageRecord;
  try {
    const result = await update(pkg, target, attempts);
    record = { ...base, status: "done", ...(result?.branch ? { branch: result.branch } : {}), ...(result?.repaired ? { repaired: true } : {}) };
  } catch (error) {
    const status = attempts >= maxAttempts ? "skipped" : "failed";
    record = { ...base, status, error: (error as Error).message };
  }
  return at < 0 ? [...records, record] : records.with(at, record);
}
