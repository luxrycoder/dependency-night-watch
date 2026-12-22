import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import type { PackageRecord } from "./remediate.ts";

/**
 * The Morning Report (`runs/<job>.md`) and the timestamped log it sits beside (`runs/<job>.jsonl`).
 * Both are meant to be shared, so local paths are removed from everything written.
 */

/** A job id names files, so it may not contain anything that could leave the folder. */
export function safeJobId(jobId: string): string {
  const name = basename(jobId);
  if (name !== jobId || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name)) {
    throw new Error(`Invalid job id "${jobId}": use letters, digits, ".", "_" and "-"`);
  }
  return name;
}

/** ISO timestamps in order. */
const byTime = (a: string, b: string) => a.localeCompare(b);

/** Removes this machine's folders (and so the user's name) and keeps one short line. */
export function scrub(text: string): string {
  let out = text.replace(/\u001b\[[0-9;]*m/g, "");
  for (const [dir, label] of [[tmpdir(), "<tmp>"], [homedir(), "~"]] as const) {
    for (const form of [dir, dir.replaceAll("\\", "/"), dir.replaceAll("\\", "\\\\")]) out = out.replaceAll(form, label);
  }
  return out.replace(/\s+/g, " ").trim();
}

export type Event = { time: string; type: string; [key: string]: unknown };

/** Appends one line to the job's log. Does nothing when no log is configured. */
export function logEvent(type: string, data: Record<string, unknown> = {}, path = process.env.NIGHT_WATCH_EVENTS): void {
  if (!path) return;
  mkdirSync(dirname(path), { recursive: true });
  const clean = Object.fromEntries(Object.entries(data).map(([k, v]) => [k, typeof v === "string" ? scrub(v).slice(0, 500) : v]));
  appendFileSync(path, `${JSON.stringify({ time: new Date().toISOString(), type, ...clean })}\n`);
}

export function readEvents(path: string): Event[] {
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8").split("\n").flatMap((line) => {
    try {
      return line ? [JSON.parse(line) as Event] : [];
    } catch {
      return []; // a line cut off by a kill
    }
  });
}

type Step = { nodeId: string; startedAt?: string; endedAt?: string; error?: unknown; output?: unknown };
export type ReportRun = { status: string; steps: readonly Step[] };

/** The newest package records any step produced. */
function recordsOf(run: ReportRun): PackageRecord[] {
  for (const step of [...run.steps].reverse()) {
    const records = (step.output as { content?: { records?: PackageRecord[] } } | undefined)?.content?.records;
    if (records) return records;
  }
  return [];
}

const RESULTS = ["PR ready", "PR left as draft", "PR closed or merged", "Branch verified", "Updated", "Not verified", "Skipped", "Failed"] as const;

function resultOf(r: PackageRecord): (typeof RESULTS)[number] {
  if (r.status === "skipped") return "Skipped";
  if (r.status === "failed") return "Failed";
  if (r.verified === false) return "Not verified";
  if (r.prStatus === "ready") return "PR ready";
  if (r.prStatus === "draft") return "PR left as draft";
  if (r.prStatus === "closed") return "PR closed or merged";
  return r.verified ? "Branch verified" : "Updated";
}

const cell = (text: string) => scrub(text).replaceAll("|", "/").slice(0, 220);
const link = (r: PackageRecord) => (r.prUrl ? `[pull request](${r.prUrl})` : r.branch ? `\`${r.branch}\`` : "");

function duration(from: string, to: string): string {
  const minutes = Math.round((Date.parse(to) - Date.parse(from)) / 60_000);
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

export function morningReport({ jobId, targetRepo, run, events = [] }: { jobId: string; targetRepo: string; run: ReportRun; events?: Event[] }): string {
  const records = recordsOf(run);
  const count = (result: string) => records.filter((r) => resultOf(r) === result).length;
  const summary = RESULTS.filter((result) => count(result)).map((result) => `${count(result)} ${result.toLowerCase()}`);
  const starts = [events[0]?.time, ...run.steps.map((s) => s.startedAt)].filter((t): t is string => !!t).sort(byTime);
  const ends = [events.at(-1)?.time, ...run.steps.map((s) => s.endedAt)].filter((t): t is string => !!t).sort(byTime);
  const resumes = events.filter((e) => e.type === "resume").length;

  const lines = [
    `# Morning Report: ${jobId}`,
    "",
    `Project: \`${basename(targetRepo)}\`. Run **${run.status}**. ${records.length ? `${records.length} packages: ${summary.join(", ")}.` : "No packages needed updating."}`,
  ];

  const attention = records.filter((r) => r.repaired || !["PR ready", "Branch verified"].includes(resultOf(r)));
  const stepErrors = run.steps.filter((s) => s.error).map((s) => `- Step \`${s.nodeId}\` failed: ${cell(String(s.error))}`);
  if (attention.length || stepErrors.length) {
    lines.push("", "## Needs you", "", ...stepErrors);
    for (const r of attention) {
      const why = [r.repaired ? "code was changed to fit the new version, so review it" : "", r.error ? cell(r.error) : ""].filter(Boolean).join("; ");
      lines.push(`- **${r.name} ${r.targetVersion}** (${resultOf(r).toLowerCase()})${why ? `: ${why}` : ""}`);
    }
  }

  if (records.length) {
    lines.push("", "## All packages", "", "| Package | Version | Result | Tries | Where |", "|---|---|---|---|---|");
    for (const r of records) {
      lines.push(`| ${r.name} | ${r.targetVersion} | ${resultOf(r)}${r.repaired ? " (repaired)" : ""} | ${r.attempts} | ${link(r)} |`);
    }
  }

  lines.push("", "## Run", "");
  if (starts.length && ends.length) {
    lines.push(`- Started ${starts[0]}, finished ${ends.at(-1)} (${duration(starts[0], ends.at(-1)!)}).`);
  }
  if (events.length) lines.push(`- Resumed after an interruption ${resumes} time${resumes === 1 ? "" : "s"}. Full log: \`${jobId}.jsonl\`.`);
  lines.push("- Nothing was merged.", "");
  return lines.join("\n");
}

export function writeReport(dir: string, args: Parameters<typeof morningReport>[0]): string {
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `${safeJobId(args.jobId)}.md`);
  writeFileSync(path, morningReport(args));
  return path;
}
