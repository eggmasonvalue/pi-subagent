# Changelog

## [3.3.1] - 2026-12-31

### Changed

- `/subagents` session picker now refreshes live while open (event-driven via `LiveRuns` plus a 1s elapsed-time tick while any child is running), keeps selection pinned by session file across updates, and re-reads fresh child state on confirm.
- `/subagents` transcript viewer now delegates tool call rendering directly to Pi's native `ToolExecutionComponent` (showing the command/args and compact preview by default; press `Ctrl+O` to expand).

## [3.3.0] - 2026-12-31

### Added

- Optional `resources` parameter (`"default"` | `"none"`, default `"default"`) on fresh `subagent` calls. Passing `"none"` skips Pi resource discovery (`--no-skills`, `--no-extensions`, `--no-context-files`, `--no-mcp`, `--no-prompt-templates`, `--no-approve`) for faster, lower-token fan-out workers, blind reviews, and clean-room runs. Omitted `tools` inherits only Pi's built-in tools, explicit extension/MCP tools fail fast (except `subagent`/`subagent_models`), and the setting is persisted in `.subagent.json` and replayed on `resume`.

### Changed

- Headless child processes now always pass `--no-themes` and `--offline`, and pass `--no-mcp` when `tools` is `[]`.
- Upgraded `/subagent-models` frontier chart typography (`Inter` + `JetBrains Mono` with graceful offline system fallbacks) and refreshed `docs/frontier-chart.png`.
- Restructured documentation: tightened `README.md` into a high-signal thesis and primitive overview and moved full model/benchmark policy and reference/architecture details into `docs/models.md` and `docs/reference.md`.

## [3.2.1] - 2026-12-29

### Fixed

- Deferred `pi.getSettings()` lookup for `subagent.exposure` from extension load time to `session_start` (Pi forbids calling action methods while loading extensions). Tools register with default `"direct"` exposure at load time and switch to `"codemode"` on `session_start` when configured.

## [3.2.0] - 2026-12-29

### Added

- Optional `subagent.exposure` setting (`"direct"` | `"codemode"`, default `"direct"`) in `settings.json`. When set to `"codemode"`, `subagent` and `subagent_models` register with `exposure: "codemode"` (omitted from direct tool schemas), inject a compact `<subagent>` system-prompt section while `codemode` is active and `subagent` is registered, and keep recursive children (`tools: ["+subagent"]`) codemode-only when `codemode` is active. Default `"direct"` behavior is unchanged.

## [3.1.3] - 2026-12-29

### Changed

- Added a concise `subagent` prompt guideline highlighting that `tools.subagent` can be composed with other tools and code inside `codemode` (fan-out, filtering, branching, chaining, or resuming on structured results) while keeping intermediate traffic out of the parent context.

## [3.1.2] - 2026-12-05

### Fixed

- `/subagents` now hides tool output by default. Press `Ctrl+O` (or your configured tool-output shortcut) to show or hide it.

## [3.1.0] - 2026-12-05

### Added

- `/subagent-models [models or notes]`: probes Pi's live model registry for exact supported thinking levels across `subagent.models`, `scopedModels` (`enabledModels`), and any extra models you pass, fetches fresh Artificial Analysis benchmarks in parallel, updates `benchmarks.json`, generates an interactive Pareto frontier + proposal HTML chart (`~/.pi/agent/pi-subagent/frontier.html`), and hands the data to the agent to plot its proposal and refine models, thinking levels, per-model `description`s, and `settings.json` with you.
- `/subagent-models refresh-benchmarks [models...]`: refreshes `benchmarks.json` in-process for configured (or named) models without starting an agent turn or requiring `bun`.

### Changed

- `subagent_models` now includes each model's context window (`[1M ctx]`, `[200k ctx]`, plus `contextWindow` in structured output), formats per-level scores cleanly (`high (54.8, $0.56)`), shows the score legend only when benchmarks are present, and displays context windows and scores in the expanded TUI row.
- Artificial Analysis benchmark lookups run concurrently.
- Dropped the discontinued Artificial Analysis `coding` index from benchmark fetching, cache types, and `subagent_models` output (keeping intelligence index and cost per task).

### Fixed

- Artificial Analysis top-effort bare-slug fallback now uses each model's highest Pi-supported thinking level (e.g. `xhigh` on models without `max`) instead of hardcoding `max`, and maps `off` to `-non-reasoning`.

## [3.0.0] - 2026-11-28

### ⚠️ Breaking: the model policy moved to settings.json

**`~/.pi/agent/pi-subagent/models-allowlist.json` is no longer read.** Without action, children run unrestricted on the child Pi's default model. Move the policy into a `subagent` key in Pi's `settings.json`:

```jsonc
"subagent": {
  "defaultModel": "provider/model",     // was "default"
  "defaultThinking": "high",            // unchanged
  "models": {                           // was the "allowed" array
    "provider/model": {
      "thinking": ["medium", "high"],   // was the keys of "levels"
      "description": "When to use it"
    }
  }
}
```

- `enabled` is gone: the policy applies whenever `models` is present.
- Benchmark scores moved out of the policy into the generated cache `~/.pi/agent/pi-subagent/benchmarks.json`, keyed by model and then thinking level.
- `refresh-aa-benchmarks.ts` became `refresh-benchmarks.ts`. It reads `settings.json` and never writes to it; `--config` is gone.
- DeepSWE is dropped: it stopped updating. `refresh-deepswe-benchmarks.ts` and the `deepSWE` scores are gone.
- Under a model list, an omitted `thinking` no longer falls through to the child Pi's default: it comes from `defaultThinking` when the model permits it, or from the model's only permitted level, and fails otherwise.
- `subagent_models` returns a readable text catalog for the model and a structured catalog for scripts, instead of compact JSON rows.
- `/subagents` lists children from `subagent-run` session entries, so children started by 2.x are no longer listed. Their sessions still resume.

### Added

- Codemode support. `subagent` and `subagent_models` declare output schemas, so `tools.subagent()` in a script resolves to `{ status, output, error?, label?, session?, contextTokens?, contextWindow? }` with the output untruncated. A failed child resolves with `status: "failed"` rather than rejecting, so `Promise.all` keeps its siblings.
- `/subagents` lists children started from codemode scripts, live and finished.
- Projects can withdraw a model the user settings permit with `"provider/id": null`.

### Changed

- A failed child is reported to the parent as an error result.
- `/subagents` key hints follow the user's keybindings.
- The extension is split into `child.ts`, `policy.ts`, and `index.ts`.

### Fixed

- A child killed by an outside signal was reported as `done`.
- Compiled Pi binaries on Windows (`B:/~BUN/root/...`) passed their virtual entry path to the child.
- Type errors against Pi 1.6: `StringEnum` from pi-ai no longer produces a TypeBox schema.
