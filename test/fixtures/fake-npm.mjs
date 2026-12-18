import { appendFileSync } from "node:fs";

const { FAKE_NPM_LOG, FAKE_NPM_EXIT = "1", FAKE_NPM_LATEST = "2.0.0" } = process.env;
if (FAKE_NPM_LOG) appendFileSync(FAKE_NPM_LOG, "call\n");
if (FAKE_NPM_EXIT === "1") {
  const entry = { current: "1.0.0", wanted: "1.0.0", latest: FAKE_NPM_LATEST, type: "dependencies" };
  const names = (process.env.FAKE_NPM_PACKAGES ?? "example").split(",");
  process.stdout.write(JSON.stringify(Object.fromEntries(names.map((name) => [name, entry]))));
}
process.exitCode = Number(FAKE_NPM_EXIT);
