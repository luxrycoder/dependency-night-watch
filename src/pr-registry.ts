import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/** Local stand-in for the Git host. A real one would search for an open PR by branch name. */
export class FakePrRegistry {
  private readonly path: string;
  constructor(path: string) {
    this.path = path;
  }

  private read(): Record<string, string> {
    return existsSync(this.path) ? JSON.parse(readFileSync(this.path, "utf8")) : {};
  }

  find(key: string): string | undefined {
    return this.read()[key];
  }

  open(key: string): string {
    const all = this.read();
    if (all[key]) throw new Error(`A PR already exists for ${key}`);
    all[key] = `fake://pr/${encodeURIComponent(key)}`;
    mkdirSync(dirname(this.path), { recursive: true });
    // Write then rename, so a kill cannot leave a half-written file.
    writeFileSync(`${this.path}.tmp`, JSON.stringify(all, null, 2));
    renameSync(`${this.path}.tmp`, this.path);
    return all[key];
  }
}
