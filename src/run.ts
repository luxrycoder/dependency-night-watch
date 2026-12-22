import { dirname, join, resolve } from "node:path";
import {
  AgentWorkflowRunner,
  FileWorkflowRunStore,
  OmegaRuntime,
  ToolRegistry,
  workflowRunStoreToolJournal,
  type AgentWorkflowRunInput,
} from "@future-agi/omega-core";
import { logEvent, readEvents, safeJobId, writeReport, type ReportRun } from "./report.ts";
import { killIf } from "./steps.ts";
import { MAX_PASSES, nightWatch } from "./workflow.ts";

// The job id stays the same across restarts. Re-running the same job resumes it.
const jobId = safeJobId(process.argv[2] ?? new Date().toISOString().slice(0, 10));
const storePath = process.env.NIGHT_WATCH_STORE;
const store = new FileWorkflowRunStore(storePath ?? ".night-watch/runs.json");
// runs/ holds the shareable report and log; a custom store keeps its own beside it.
const runsDir = process.env.NIGHT_WATCH_RUNS_DIR ?? (storePath ? join(dirname(storePath), "runs") : "runs");
const events = join(runsDir, `${jobId}.jsonl`);
process.env.NIGHT_WATCH_EVENTS = events;
const { workflow, tools } = nightWatch;

const maxAttempts = Number(process.env.NIGHT_WATCH_MAX_ATTEMPTS || 2);
if (!Number.isInteger(maxAttempts) || maxAttempts < 1) throw new Error("NIGHT_WATCH_MAX_ATTEMPTS must be a positive integer");
const registry = new ToolRegistry();
for (const tool of tools) registry.register(tool);

const saved = (await store.list()).find((r) => r.metadata?.jobId === jobId);

/** A report that cannot be written must not turn a finished run into a failed one. */
function report(run: ReportRun, input: AgentWorkflowRunInput): void {
  try {
    const targetRepo = String((input.input as { targetRepo?: unknown }).targetRepo ?? "");
    console.log(`Morning Report: ${writeReport(runsDir, { jobId, targetRepo, run, events: readEvents(events) })}`);
  } catch (error) {
    console.error(`Could not write the Morning Report: ${(error as Error).message}`);
  }
}

if (saved?.status === "succeeded") {
  console.log(`Job ${jobId} already finished.`);
  report(saved.run, saved.input);
} else {
  const input: AgentWorkflowRunInput = saved?.input ?? {
    // Saved with the job, so a resume keeps the same target.
    input: { jobId, targetRepo: resolve(process.env.TARGET_REPO || process.cwd()), maxAttempts },
  };
  const metadata = { jobId };
  let isFirst = !saved;
  // A resumed run gets a new run id. Keep writing to the original record.
  let recordId = saved?.id;

  const runner = new AgentWorkflowRunner({
    runtime: new OmegaRuntime({ tools: registry }),
    journal: workflowRunStoreToolJournal(store, jobId),
    // The default of 64 is too few for one superstep per package.
    maxSupersteps: MAX_PASSES + 10,
    onCheckpoint: async (checkpoint, context) => {
      killIf("NIGHT_WATCH_KILL_BEFORE_CHECKPOINT", String(checkpoint.superstep));
      await store.appendCheckpoint({
        workflow,
        input,
        metadata,
        checkpoint,
        isFirst,
        runId: (recordId ??= context.workflowRunId),
        workflowId: context.workflowId,
        traceId: context.traceId,
        status: "failed", // unfinished until the final save below
        startedAt: saved?.startedAt ?? checkpoint.createdAt,
        endedAt: checkpoint.createdAt,
        supersteps: checkpoint.superstep + 1,
      });
      isFirst = false;
      logEvent("checkpoint", { superstep: checkpoint.superstep });
      killIf("NIGHT_WATCH_KILL_AFTER_CHECKPOINT", String(checkpoint.superstep));
    },
  });

  const last = saved?.run.checkpoints.at(-1);
  console.log(last ? `Resuming job ${jobId}.` : `Starting job ${jobId}.`);
  logEvent(last ? "resume" : "start", { jobId });
  const run =
    saved && last
      ? await runner.resume(workflow, input, {
          checkpoint: last,
          previousSteps: saved.run.steps,
          previousCheckpoints: saved.run.checkpoints,
          runId: saved.id,
        })
      : await runner.run(workflow, input);

  await store.save({ workflow, input, metadata, createdAt: saved?.createdAt, run: { ...run, id: recordId ?? run.id } });
  logEvent("finish", { status: run.status });
  console.log(`Job ${jobId}: ${run.status}`);
  report(run, input);
  if (run.status !== "succeeded") {
    for (const step of run.steps) if (step.error) console.error(`${step.nodeId}: ${step.error}`);
    process.exitCode = 1;
  }
}
