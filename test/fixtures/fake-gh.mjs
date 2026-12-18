// Stands in for the GitHub CLI. State lives in FAKE_GH_STATE; FAKE_GH_CHECKS picks the CI outcome.
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";

const args = process.argv.slice(2);
if (process.env.FAKE_GH_LOG) appendFileSync(process.env.FAKE_GH_LOG, `${args.join(" ").replaceAll("\n", " ")}\n`);
const file = process.env.FAKE_GH_STATE;
const state = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : { prs: [], polls: 0 };
const save = () => writeFileSync(file, JSON.stringify(state));
const flag = (name) => args[args.indexOf(name) + 1];
const [group, action] = args;

if (group === "pr" && action === "list") {
  console.log(JSON.stringify(state.prs.filter((p) => p.head === flag("--head")).slice(0, 1)));
} else if (group === "pr" && action === "create") {
  const number = state.prs.length + 1;
  state.prs.push({ number, head: flag("--head"), isDraft: true, state: process.env.FAKE_GH_PR_STATE ?? "OPEN", url: `https://example.test/pull/${number}` });
  save();
  console.log(`https://example.test/pull/${number}`);
} else if (group === "pr" && action === "checks") {
  state.polls += 1;
  save();
  const scenario = process.env.FAKE_GH_CHECKS ?? "pass";
  if (scenario === "none") console.log("[]");
  else if (scenario === "fail") console.log(JSON.stringify([{ name: "build", bucket: "fail" }, { name: "lint", bucket: "pass" }]));
  else if (scenario === "pending-then-pass" && state.polls === 1) {
    console.log(JSON.stringify([{ name: "build", bucket: "pending" }]));
    process.exit(8);
  } else console.log(JSON.stringify([{ name: "build", bucket: "pass" }, { name: "docs", bucket: "skipping" }]));
} else if (group === "pr" && action === "ready") {
  state.prs.find((p) => p.number === Number(args[2])).isDraft = false;
  save();
} else {
  console.error(`fake gh: unsupported ${args.join(" ")}`);
  process.exit(2);
}
