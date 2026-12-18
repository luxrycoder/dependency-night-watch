import type { OutdatedPackage } from "./scout.ts";

export type PackageRecord = {
  name: string;
  targetVersion: string;
  status: "done" | "failed" | "skipped";
  attempts: number;
  prUrl?: string;
  error?: string;
};

export const recordKey = (name: string, targetVersion: string) => `${name}@${targetVersion}`;

/** The first package that still needs an attempt. Scout's order makes this deterministic. */
export function nextPackage(packages: OutdatedPackage[], records: PackageRecord[]): OutdatedPackage | undefined {
  const finished = new Set(
    records.filter((r) => r.status !== "failed").map((r) => recordKey(r.name, r.targetVersion)),
  );
  return packages.find((p) => !finished.has(recordKey(p.name, p.wanted)));
}

/**
 * STUB: pretends to apply the version bump. NIGHT_WATCH_FAIL="name" makes that package
 * fail every time, "name:1" only on its first attempt.
 */
function applyUpdate(pkg: OutdatedPackage, attempt: number): void {
  const [name, times] = (process.env.NIGHT_WATCH_FAIL ?? "").split(":");
  if (pkg.name === name && attempt <= Number(times || Infinity)) {
    throw new Error(`fake failure updating ${pkg.name} to ${pkg.wanted}`);
  }
}

/** Makes one attempt at one package and returns the updated records. */
export function remediateNext(
  packages: OutdatedPackage[],
  records: PackageRecord[],
  maxAttempts: number,
  onStart: (pkg: OutdatedPackage) => void = () => {},
): PackageRecord[] {
  const pkg = nextPackage(packages, records);
  if (!pkg) return records;
  const key = recordKey(pkg.name, pkg.wanted);
  const at = records.findIndex((r) => recordKey(r.name, r.targetVersion) === key);
  const attempts = (records[at]?.attempts ?? 0) + 1;
  const base = { name: pkg.name, targetVersion: pkg.wanted, attempts };

  onStart(pkg);
  let record: PackageRecord;
  try {
    applyUpdate(pkg, attempts);
    record = { ...base, status: "done" };
  } catch (error) {
    const status = attempts >= maxAttempts ? "skipped" : "failed";
    record = { ...base, status, error: (error as Error).message };
  }
  return at < 0 ? [...records, record] : records.with(at, record);
}
