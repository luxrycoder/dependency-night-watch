// Stands in for Tirion: "fixes" the project by writing fixed.txt in the -C folder.
import { appendFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const args = process.argv.slice(2);
if (process.env.FAKE_TIRION_LOG) appendFileSync(process.env.FAKE_TIRION_LOG, `${JSON.stringify(args)}\n`);
const model = args[args.indexOf("--build-base-model") + 1];
if ((process.env.FAKE_TIRION_BAD_MODELS ?? "").split(",").includes(model)) {
  console.error("provider request failed: OpenRouter 404 Not Found");
  process.exit(1);
}
if (process.env.FAKE_TIRION_DAILY_LIMIT) {
  console.error("provider request failed: OpenRouter 429: Rate limit exceeded: free-models-per-day");
  process.exit(1);
}
const dir = args[args.indexOf("-C") + 1];
if (process.env.FAKE_TIRION_EXIT) {
  console.error("provider unavailable");
  process.exit(Number(process.env.FAKE_TIRION_EXIT));
}
if (!process.env.FAKE_TIRION_NOOP) writeFileSync(join(dir, "fixed.txt"), "fixed\n");
