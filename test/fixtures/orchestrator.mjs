import { runTool } from "../../src/exec.ts";

const [beat, file] = process.argv.slice(2);
void runTool(process.execPath, [beat, file, "parent"], { cwd: "." });
setTimeout(() => process.kill(process.pid, "SIGKILL"), 1500);
