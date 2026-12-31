# Pi Subagent

A thin, high-leverage subagent primitive for [pi](https://pi.dev): isolated resumable child sessions, timeout-as-checkpoint supervision, first-class `codemode` composition, clean resource boundaries, live `/subagents` transcript browsing, and Pareto-frontier model curation.

## Design principles

Most subagent frameworks prescribe personas, workflow graphs, schedulers, and background mailboxes. `pi-subagent` assumes modern models are capable supervisors and gives the parent a minimal set of composable primitives instead:

- keep both parent and child contexts as clean as possible, but no cleaner than the task permits;
- leave task framing, model choice, capability selection, and follow-up decisions to the parent model;
- preserve essential observability and steerability for both model and human;
- rely on Pi for runtime mechanics and stay out of the way.

```text
delegate → observe → return
                   ↘ timeout → request checkpoint → decide whether and how to resume
```

| Need | Mechanism |
|---|---|
| Focused work off the parent's context | A fresh child Pi process |
| Independent parallel work | Sibling tool calls (Pi runs them concurrently) or `codemode` `Promise.all` |
| Clarification, correction, or follow-up | Child returns; parent steers by calling `resume` on the persisted session |
| Progress review & runaway protection | `timeoutMs` returns partial output + session handle for a checkpoint turn |
| Fast fan-out or unbiased clean-room runs | `tools` scoping + `resources: "none"` (skips skills, extensions, `AGENTS.md`, MCP, `.pi/`) |
| Human observability without prompt bloat | Live TUI tool rows + read-only `/subagents` full-transcript browser |
| Benchmark-informed model & thinking choice | `settings.json` policy + cached Artificial Analysis scores via `subagent_models` & `/subagent-models` |

### Deliberate boundaries

One synchronous child run per tool call. Intentionally **no** named-agent/persona files, workflow DSL, custom parallel scheduler, async job handles, polling, or child-to-parent mailbox.

**Why no async subagents:** Background subagents require custom job handles, polling or result injection, and lifecycle rules specific to one tool. Asynchrony is a property of tool execution in general, so it belongs in Pi—when Pi makes tool calls async, `subagent` inherits it for free. Until then, sibling calls and `codemode` `Promise.all` cover concurrency, and `timeoutMs` returns control at chosen checkpoints.

## The supervision loop

- **Return is the event:** Fresh children are instructed to return a precise question or blocker rather than guess. The parent answers by resuming the same `session` path, keeping the child's accumulated context intact.
- **Timeout is a supervision point:** When `timeoutMs` expires, the child process tree stops and returns `status=timeout` with any streamed partial text and its `session` path. The parent resumes only to request a concise progress report (completed work, current step, blockers, proposed next action)—not to continue—then decides how to steer next.
- **Human interrupt:** Pressing Escape stops a running child while preserving partial output and its session so the parent (or `pi --session "<path>"`) can continue cleanly.

## Context and capabilities

Every child is a headless Pi process (`--no-themes --offline`) started in `cwd` with two orthogonal curation controls:

- **`tools` (capabilities):** Omit to inherit the parent's active tools (excluding `subagent` and `subagent_models`); `[]` disables tools (and skips MCP startup); plain names set the exact allowlist; `+name`/`-name` entries adjust the inherited set (`["-bash"]`, `["+subagent"]`). Recursive delegation is opt-in via `subagent`.
- **`resources` (ambient Pi environment):** Omit or `"default"` to load normal workspace resources (skills, extensions, `AGENTS.md`, MCP, `.pi/`). Pass `"none"` to skip resource discovery entirely—ideal for fast, low-token parallel fan-out, blind reviews, and clean-room design free of skill or session-history bias. Under `"none"`, omitted `tools` inherits only Pi's built-in tools (`read`, `bash`, `edit`, `write`, `grep`, `find`, `ls`, `powershell`), and explicit extension/MCP tools are rejected (except `subagent`).

Both `tools` and `resources` are persisted alongside the session and replayed identically on `resume`.

## Parallelism and `codemode` workflows

Pi runs sibling `subagent` calls concurrently. Inside `codemode`, `tools.subagent()` and `tools.subagent_models()` return structured values (with uncapped `output`, and failed children resolving with `status: "failed"` instead of rejecting `Promise.all`), letting the parent script fan-out, filter, branch, or checkpoint without spending parent turns:

```js
const areas = ["api", "persistence", "tests"];
const runs = await Promise.all(areas.map((area) =>
  tools.subagent({ label: area, task: `Map the ${area} layer. Return entry points and risks.`, tools: ["read", "grep", "find"], timeoutMs: 600000 }),
));
for (const [i, run] of runs.entries()) {
  if (run.status !== "timeout") continue;
  runs[i] = await tools.subagent({ resume: run.session, task: "Report completed work, current step, blockers, and proposed next action. Do not continue." });
}
return runs.map((run) => `## ${run.label} (${run.status})\n${run.output}`).join("\n\n");
```

Set `"exposure": "codemode"` under `"subagent"` in `settings.json` to hide both tools from direct schemas while keeping a compact `<subagent>` delegation cue in the system prompt whenever `codemode` is active.

## Benchmark-informed model selection

Supervisor models have a knowledge cutoff and cannot reliably know today's intelligence/cost Pareto frontier across models and thinking levels—while static descriptions alone miss strictly dominated thinking tiers.

- **`/subagent-models`** probes Pi's live model registry for supported thinking levels, fetches fresh [Artificial Analysis](https://artificialanalysis.ai) intelligence and cost scores in parallel, renders an interactive Pareto frontier + proposal diff chart (`~/.pi/agent/pi-subagent/frontier.html`), and lets you refine `settings.json` with the agent.
- **`subagent_models`** serves the permitted models, Pi-validated thinking levels with cached scores, and your per-model qualitative `description`s on demand—zero external lookups, zero system-prompt bloat.

![Interactive Pareto frontier and proposal chart generated by /subagent-models](https://raw.githubusercontent.com/eggmasonvalue/pi-subagent/main/docs/frontier-chart.png)

See [Models & Benchmarks](https://github.com/eggmasonvalue/pi-subagent/blob/main/docs/models.md) for the full `settings.json` schema, project-override merging, and CLI benchmark refresh.

## Observability without context pollution

The parent model receives only a compact envelope (`[label=... status=... context=42%/200k session=...]`) plus the child's final or partial text—never intermediate tool traffic or accounting noise.

Meanwhile, the human sees live progress in Pi's tool row and can run **`/subagents`** (or `/subagents <label>`) to browse every child on the current branch—including children started from `codemode` scripts—rendered live with Pi's native message and tool components. The browser is read-only and human-only.

## Tool interface & Install

```ts
// Fresh child
subagent({ task, label?, model?, thinking?, tools?, resources?, cwd?, timeoutMs? })

// Continue / checkpoint
subagent({ task, resume, timeoutMs? })
```

```bash
pi install npm:@eggmasonvalue/pi-subagent   # or: pi install git:github.com/eggmasonvalue/pi-subagent
pi -e git:github.com/eggmasonvalue/pi-subagent   # try for one run
```

Restart Pi or run `/reload` after installation. *(Pi packages execute with your system permissions; review extension code before installing.)*

- Full parameter table, session/output-limit specs, `/subagents` keybindings, and architecture: **[Reference & Architecture](https://github.com/eggmasonvalue/pi-subagent/blob/main/docs/reference.md)**
- `/subagent-models`, `settings.json` policy, and benchmark cache: **[Models & Benchmarks](https://github.com/eggmasonvalue/pi-subagent/blob/main/docs/models.md)**

## License

MIT
