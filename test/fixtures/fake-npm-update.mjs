// Stands in for npm: `install name@version` rewrites package.json, `test` exits FAKE_TEST_EXIT.
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";

const [command, spec] = process.argv.slice(2);
if (process.env.FAKE_NPM_LOG) appendFileSync(process.env.FAKE_NPM_LOG, `${process.argv.slice(2).join(" ")}\n`);
if (command === "install") {
  const at = spec.lastIndexOf("@");
  const manifest = JSON.parse(readFileSync("package.json", "utf8"));
  manifest.dependencies[spec.slice(0, at)] = `^${spec.slice(at + 1)}`;
  writeFileSync("package.json", `${JSON.stringify(manifest, null, 2)}\n`);
  writeFileSync("package-lock.json", `{"fake":"${spec}"}\n`);
} else if (command === "run") {
  if (spec === process.env.FAKE_FAIL_SCRIPT) process.exit(1);
} else if (command === "ci") {
  // nothing to install in a fake project
} else if (command === "test") {
  console.error("fake test output");
  if (process.env.FAKE_NEED_FIX && !existsSync("fixed.txt")) process.exit(1);
  process.exit(Number(process.env.FAKE_TEST_EXIT ?? 0));
} else {
  process.exit(9);
}
