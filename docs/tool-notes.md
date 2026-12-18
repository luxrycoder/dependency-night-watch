# Tirion and Sonar CLI notes

Checked on Windows on 2026-12-17: Tirion 0.5.0.983, SonarQube CLI 1.14.0.

| | Path |
|---|---|
| Tirion | `%LOCALAPPDATA%\Programs\tirion\tirion.exe` |
| Sonar | `%LOCALAPPDATA%\sonarqube-cli\bin\sonar.exe` |

## Tirion headless

`tirion --prompt "<task>"`, with `--format result-json|jsonl`, `--result-file`, `--timeout <s>`,
`--max-model-requests <n>`, `--access`, `--allow-tool`, `--deny-tool`, `--allow-network=<hosts>`,
`--shell-sandbox`, `--prompt-permission-mode`, `-C <dir>`, `--ephemeral`.

- Default permission mode is `allow-and-record`. `fail-on-ask` only fails on an Ask; it does not
  by itself make the access level stricter.
- With no provider configured: exit 1, and `result-json` has `outcome.status: "failed"`.
- Guides: `tirion help headless`, `tirion help vortex`.

- Model per run: `--build-base-model <MODEL>`. Run Tirion from a normal terminal, not from inside the Claude
  desktop app: the app redirects `%LOCALAPPDATA%`, and Tirion then fails on its workspace storage path.
- 2026-12-18: `openrouter/qwen/qwen3-coder:free` returns 404 (no longer free). `nvidia/nemotron-3-ultra-550b-a55b:free`
  fixed a one-line bug in 49 s with these flags.

- 2026-12-18: fallback tested for real: a dead model (`qwen/qwen3-coder:free`, 404) then Nemotron; repaired the bug
  in 154 s in total.

## Vortex inside Tirion

Off by default. For headless runs: `tirion vortex setup` (token on stdin), then
`tirion vortex status --json` (exit 1 while off). Without saved setup, headless runs
continue without it, so check the status before relying on it.

## Sonar CLI

`sonar analyze agentic [--file|--staged|--base] [--format json]`
`sonar quality-gate status [--branch|--pull-request] [--format json]`

- `quality-gate status -p <project> --format json` works with this account and returns `{qualityGate:{status,project,branch,conditions}}`; `conditions` lists only failing ones unless `--all`.
- `analyze agentic` (Vortex) answers `forbidden: Vortex analysis is not available on this connection` on 2026-12-18. Not used.
- Not signed in: exit 1.
- **Not yet verified here:** exit 0 (clean) and 51 (issues). Those come from Sonar's docs and
  need a signed-in account.

## Account (2026-12-17)

Signed in to SonarQube Cloud EU, organisation `nitrobytes`, Free plan. The pricing page lists
Vortex only as an add-on under Enterprise, so plan on `sonar analyze agentic` not being
available unless the hackathon sponsors grant it. Whether Free gives pull request analysis on
public repos is not stated there; check it on the real project.
