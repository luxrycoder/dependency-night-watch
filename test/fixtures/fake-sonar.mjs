// Stands in for the Sonar CLI's `quality-gate status`.
import { appendFileSync } from "node:fs";

if (process.env.FAKE_SONAR_LOG) appendFileSync(process.env.FAKE_SONAR_LOG, `${JSON.stringify(process.argv.slice(2))}\n`);
const status = process.env.FAKE_SONAR_STATUS;
if (process.env.FAKE_SONAR_GARBAGE) console.log("not json");
else if (status) {
  const conditions = (process.env.FAKE_SONAR_FAILING ?? "").split(",").filter(Boolean).map((metric) => ({ metric, status: "ERROR" }));
  console.log(`banner line\n${JSON.stringify({ qualityGate: { status, project: "p", conditions } })}`);
}
process.exit(Number(process.env.FAKE_SONAR_EXIT ?? 0));
