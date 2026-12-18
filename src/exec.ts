import { execFile } from "node:child_process";
import { join } from "node:path";

export type ExecResult = { code: number | string | null; stdout: string; stderr: string };

/** Kills a process and everything it started. */
function killTree(pid: number): void {
  if (process.platform === "win32") {
    execFile(join(process.env.SystemRoot ?? "C:\\Windows", "System32", "taskkill.exe"), ["/pid", String(pid), "/t", "/f"], () => {});
  } else {
    try {
      process.kill(-pid, "SIGKILL"); // the process group
    } catch {
      // already gone
    }
  }
}

/**
 * Runs an external tool without a shell. A non-zero exit is returned, not thrown, so each
 * caller decides what its tool's codes mean. `code` is null after a timeout.
 */
export function runTool(
  file: string,
  args: string[],
  { cwd, timeoutMs = 5 * 60_000 }: { cwd: string; timeoutMs?: number },
): Promise<ExecResult> {
  return new Promise((resolve) => {
    let timedOut = false;
    const child = execFile(
      file,
      args,
      // `detached` gives POSIX a process group to kill. On Windows it would let the child
      // outlive a killed orchestrator, so it stays off there.
      { cwd, shell: false, maxBuffer: 16 * 1024 * 1024, windowsHide: true, detached: process.platform !== "win32" } as object,
      (error, stdout, stderr) => {
        clearTimeout(timer);
        const code = timedOut ? null : error ? (error.code ?? null) : 0;
        const note = timedOut ? `timed out after ${timeoutMs} ms` : (error?.message ?? "");
        resolve({ code, stdout: String(stdout), stderr: String(stderr) || note });
      },
    );
    const timer = setTimeout(() => {
      timedOut = true;
      if (child.pid) killTree(child.pid);
    }, timeoutMs);
  });
}
