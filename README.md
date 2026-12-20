# Dependency Night Watch

Omega workflow: Scout → Remediation → Verifier. **Scout** is real: it runs `npm outdated --json --long` in the target repo.
**Verifier**: in stub mode PRs are only entries in a local file (`.night-watch/prs.json`). In real mode it re-tests every
update branch on a clean checkout (fresh `npm ci`, then `npm test`) and marks the record `verified`; PRs come later.
**Remediation** is a stub by default (changes no code). With `NIGHT_WATCH_MODE=real` it updates
each package to its `latest` version for real: in a throwaway git worktree, on its own branch
`night-watch/<name>-<version>`, it runs `npm install <name>@<version> --ignore-scripts`, runs
`npm test`, and commits `package.json` and the lockfile. If the tests fail, the branch and
worktree are removed and the attempt counts as failed. Your own checkout is never touched.
The target must be a git repo, or a folder inside one, with a committed `package.json` that has a `test` script.
An existing `night-watch/` branch is replaced only if it holds at most Night Watch's own commit; otherwise the
update is refused and the branch is left alone.

`src/verify.ts` also reads SonarQube's quality gate through `sonar quality-gate status` (`pass`, `fail` or `unknown`;
only a definite pass counts). It needs a pull request or branch that Sonar has analysed, so it is connected to the
Verifier when PRs are opened.

If the tests fail after the update, **Tirion** (headless, `--access workspace`, `fail-on-ask`, sandbox required)
gets the test output and up to two tries to fix the project's code. The tests are re-run by Night Watch,
not trusted to Tirion; the repair is committed only if they pass. A repair that changes `package.json`, a lockfile,
a test file or test runner settings (matched by common names) is rejected. Set `NIGHT_WATCH_REPAIR=off` to skip
it, and `NIGHT_WATCH_TIRION_MODELS=a,b,c` to choose the models, in order (`default` = Tirion's saved model). The default
list is three free OpenRouter models. If one is removed or rate-limited, the next is tried and the bad one is
skipped for 30 minutes; if all fail, that attempt counts as failed and the run carries on.

Needs Node 24+.

    npm install
    npm start -- <job-id>   # job id defaults to today's UTC date
    npm test                # SIGKILLs real processes and checks the resume
    npm run typecheck

Set `TARGET_REPO` to the repo to scan (default: the current directory). It needs its
dependencies installed, otherwise `current` is empty. The target and the scan result are
saved with the job, so a new scan needs a new job id.

Running the same job id again resumes it. State is kept in `.night-watch/`.

## Crash safety: what it does and does not cover

- A finished step is not run again.
- A step killed halfway **runs again from the start**. Real implementations must be
  safe to repeat: reset the working tree before updating, and look for an existing
  branch or PR before opening one.
- Remediation makes one attempt at one package per loop pass, checkpointed after each.
  Failed packages are retried up to `NIGHT_WATCH_MAX_ATTEMPTS` (default 2, fixed when
  the job starts), then skipped.
- An attempt that kills the process is not counted, so a package that always crashes it
  would be retried on every restart.
- At most 1000 attempts per job.
- Run one process per job at a time; there is no lock.
