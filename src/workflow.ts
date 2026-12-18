import { defineWorkflow, toolStep, workflowEdge, workflowLoopEdge } from "@future-agi/omega-core";
import { remediation, scout, verifier } from "./steps.ts";

/** One pass per attempt, so this caps packages × attempts. Omega's maximum is 1000. */
export const MAX_PASSES = 1000;

export const nightWatch = defineWorkflow({
  id: "dependency-night-watch",
  name: "Dependency Night Watch",
  steps: [
    toolStep("scout", scout),
    toolStep("remediation", remediation, {
      arguments: {
        packages: "{{nodes.scout.content.packages}}",
        records: "{{nodes.remediation.content.records}}", // null on the first pass
        maxAttempts: "{{input.maxAttempts}}",
        targetRepo: "{{input.targetRepo}}",
      },
    }),
    toolStep("verifier", verifier),
  ],
  edges: [workflowEdge("scout", "remediation"),
    workflowLoopEdge("remediation", "remediation", {
      until: { path: "output.content.pending", equals: 0 },
      maxPasses: MAX_PASSES,
    }),
    workflowEdge("remediation", "verifier")],
  entryNodeIds: ["scout"],
  outputNodeId: "verifier",
});
