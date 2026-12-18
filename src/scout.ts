import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { runTool, type ExecResult } from "./exec.ts";

const TYPES = ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"] as const;

export type OutdatedPackage = {
  name: string;
  /** Empty when the package is declared but not installed. */
  current: string;
  wanted: string;
  latest: string;
  type: (typeof TYPES)[number] | "unknown";
};

export type NpmOutdated = (cwd: string) => Promise<ExecResult>;

/**
 * On Windows `npm` is a .cmd file, which cannot be started without a shell.
 * Run npm's JavaScript entry point with Node instead.
 */
export function npmCommand(): [string, string[]] {
  const override = process.env.NIGHT_WATCH_NPM_CLI; // used by tests
  if (override) return [process.execPath, [override]];
  if (process.platform !== "win32") return ["npm", []];
  const cli = join(dirname(process.execPath), "node_modules", "npm", "bin", "npm-cli.js");
  if (!existsSync(cli)) throw new Error(`Cannot find npm at ${cli}`);
  return [process.execPath, [cli]];
}

export const runNpmOutdated: NpmOutdated = (cwd) => {
  const [file, prefix] = npmCommand();
  // --long is what makes npm report the dependency type.
  return runTool(file, [...prefix, "outdated", "--json", "--long"], { cwd });
};

/** npm exits 0 with `{}` for a broken or missing manifest, so check it ourselves. */
function assertManifest(cwd: string): void {
  const path = join(cwd, "package.json");
  try {
    JSON.parse(readFileSync(path, "utf8").replace(/^﻿/, ""));
  } catch (cause) {
    throw new Error(`Scout needs a readable, valid ${path}: ${(cause as Error).message}`, { cause });
  }
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

export function normalizeOutdated(report: unknown): OutdatedPackage[] {
  if (!isObject(report)) throw new Error("npm outdated returned JSON that is not an object");

  // npm also exits 1 when it fails, and reports that as {"error": {...}}.
  const failure = report.error;
  if (isObject(failure) && failure.wanted === undefined && (failure.code !== undefined || failure.summary !== undefined)) {
    throw new Error(`npm outdated failed: ${failure.code ?? ""} ${failure.summary ?? ""}`.trim());
  }

  const packages = Object.entries(report).flatMap(([name, value]) =>
    // In workspaces one name can have several entries.
    (Array.isArray(value) ? value : [value]).map((entry): OutdatedPackage => {
      if (!isObject(entry) || typeof entry.wanted !== "string" || typeof entry.latest !== "string") {
        throw new Error(`npm outdated returned an unexpected entry for "${name}"`);
      }
      return {
        name,
        current: typeof entry.current === "string" ? entry.current : "",
        wanted: entry.wanted,
        latest: entry.latest,
        type: TYPES.find((t) => t === entry.type) ?? "unknown",
      };
    }),
  );

  // Code-unit order, not localeCompare, so every machine sorts the same way.
  const key = (p: OutdatedPackage) => [p.name, p.type, p.current, p.wanted, p.latest].join("\0");
  return packages.sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
}

export async function scoutPackages(cwd: string, npm: NpmOutdated = runNpmOutdated): Promise<OutdatedPackage[]> {
  assertManifest(cwd);
  const { code, stdout, stderr } = await npm(cwd);
  if (code === 0) return [];
  if (code !== 1) throw new Error(`npm outdated failed with exit code ${code}: ${stderr.trim().slice(0, 500)}`);
  let report: unknown;
  try {
    report = JSON.parse(stdout);
  } catch (cause) {
    throw new Error(`npm outdated returned invalid JSON: ${stdout.slice(0, 200) || stderr.slice(0, 200)}`, { cause });
  }
  return normalizeOutdated(report);
}
