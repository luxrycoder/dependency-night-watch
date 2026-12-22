# Dependency Night Watch

Updates outdated npm packages overnight, one branch per package, and only keeps an update if the tests still pass. If it is killed halfway, running the same job again picks up where it stopped.

## Why

Dependency updates are dull, easy to postpone and risky to do in bulk. Night Watch does them one at a time, away from your checkout, so each change can be reviewed and tested on its own.

## How it works

It is an [Omega](https://www.npmjs.com/package/@future-agi/omega-core) workflow with three steps:

| Step | What it does |
|---|---|
| **Scout** | Lists outdated packages with `npm outdated --json --long`. |
| **Remediation** | Takes one package per pass. In a throwaway git worktree, on branch `night-watch/<name>-<version>`, it installs the latest version with `--ignore-scripts`, runs `npm test` and commits `package.json` and the lockfile. A failing update is removed. |
| **Verifier** | Re-tests each branch on a clean checkout with a fresh `npm ci`, and marks it `verified`. Can then open a pull request. |

Your own checkout is never touched. An existing `night-watch/` branch is replaced only if it holds at most Night Watch's own commit; otherwise the update is refused and the branch is left alone.

### When tests fail

[Tirion](src/tirion.ts), a headless coding agent running sandboxed, gets the test output and up to two tries to fix the code, with read, search and edit tools only (no shell or network). Night Watch re-runs the tests itself, and commits the repair only if they pass. A repair that changes `package.json`, a lockfile, a test file or test runner settings (matched by common names) is rejected.

## Status

- **Working:** scouting, updating in worktrees, repair, verification and draft pull requests (real mode). The pull request flow is tested against a stand-in for `gh`, not yet against GitHub.
- In the default stub mode, no code changes and "PRs" are entries in `.night-watch/prs.json`.

### Pull requests

Off by default. With `NIGHT_WATCH_OPEN_PRS=1` (`gh` signed in, `origin` pushable) each verified branch is pushed and opened as a **draft** pull request, or the existing one is found, so a restart never opens a second. It is marked **ready** only if every CI check of the target repository passes and, when `NIGHT_WATCH_SONAR_PROJECT` is set, so does the SonarQube quality gate. Otherwise it stays a draft and the record says why. Nothing is ever merged. A pull request whose code was changed by the repair says so.

## Run it

Needs Node 24+. The target must be a git repository, or a folder inside one, with a committed `package.json` that has the check scripts (by default `test`), and its dependencies installed.

```bash
npm install
TARGET_REPO=/path/to/project NIGHT_WATCH_MODE=real npm start -- my-job
```

Leave out `NIGHT_WATCH_MODE` for a dry, stubbed run. The job id defaults to today's UTC date; run the same id again to resume. State is kept in `.night-watch/`.

| Variable | Default | Purpose |
|---|---|---|
| `TARGET_REPO` | current directory | Project to scan. Saved with the job. |
| `NIGHT_WATCH_MODE` | stub | `real` changes code. |
| `NIGHT_WATCH_MAX_ATTEMPTS` | `2` | Tries per package before it is skipped. |
| `NIGHT_WATCH_CHECKS` | `test` | npm scripts that must pass, in order, e.g. `lint,test:unit`. |
| `NIGHT_WATCH_REPAIR` | on | `off` skips Tirion. |
| `NIGHT_WATCH_TIRION_MODELS` | ten free OpenRouter models | Models to try, in order. A failing one is skipped for 30 minutes. |
| `NIGHT_WATCH_OPEN_PRS` | off | `1` pushes branches and opens draft pull requests. |
| `NIGHT_WATCH_SONAR_PROJECT` | none | Sonar project key whose quality gate the pull request must pass. |
| `NIGHT_WATCH_CI_TIMEOUT_MS` | 60 minutes | How long to wait for CI. |

## Morning Report

Every run writes `runs/<job>.md` (what was updated, what needs a person, and why) and `runs/<job>.jsonl`, a timestamped log that survives restarts. Local paths are removed from both. Re-running a finished job rewrites its report. `NIGHT_WATCH_RUNS_DIR` changes the folder.

## Tests

```bash
npm test            # includes tests that SIGKILL real processes and check the resume
npm run typecheck
```

CI runs both, with coverage and a SonarQube scan.

## Crash safety: the limits

- A finished step is not run again.
- A step killed halfway runs again from the start, so each one must be safe to repeat.
- An attempt that kills the process is not counted, so a package that always crashes it is retried on every restart.
- At most 1000 attempts per job.
- Run one process per job at a time; there is no lock.

## Licence

[Apache-2.0](LICENSE)
