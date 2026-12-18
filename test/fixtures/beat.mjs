import { spawn } from "node:child_process";
import { appendFileSync } from "node:fs";

// Writes a heartbeat for up to 20 s. With "parent", also starts a grandchild.
const [file, role] = process.argv.slice(2);
if (role === "parent") spawn(process.execPath, [process.argv[1], `${file}.child`], { stdio: "ignore" });
let beats = 0;
const timer = setInterval(() => {
  appendFileSync(file, ".");
  if (++beats === 200) clearInterval(timer);
}, 100);
