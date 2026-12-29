# Pi Subagent

A small, high-leverage subagent extension for [pi](https://pi.dev).

Each `subagent` call starts a focused child Pi process with its own context window. The parent waits for a final or partial result while the human sees live progress. Every child session is persisted, so the parent can inspect it, resume it with new direction, or recover useful work after an interrupt or timeout.

## Design principles

This package is not trying to be the most feature-rich subagent framework. It assumes modern models are capable supervisors and gives the parent agent a small set of powerful mechanisms instead of prescribing an orchestration system.

The design follows four priorities:

- keep both parent and child contexts as clean as possible, but no cleaner than the task permits;
- leave task framing, model choice, capability selection, and follow-up decisions to the parent model whenever it has enough information;
- preserve the essential observability and steerability needed by both the model and the human;
- prefer a few composable primitives over specialized workflows and lifecycle machinery.

The result is intentionally thin rather than universally comprehensive. It is designed for users who want the model to orchestrate, Pi to provide the underlying runtime capabilities, and the extension to stay out of the way.

The control model is deliberately simple:

```text
delegate → observe → return
                   ↘ timeout → request checkpoint → decide whether and how to resume
```

That small loop covers completion, clarification, supervision, recovery, and iterative work without a background-job system or a separate messaging protocol.

## Small surface, broad capability

Thin does not mean limited. Most useful subagent behavior falls out of a few composable mechanisms:

| Need | Mechanism |
|---|---|
| Focused work without consuming the parent's context | A fresh child Pi process |
| Independent investigations | Multiple sibling calls, executed concurrently by Pi |
| Scripted workflows | Codemode scripts that call `subagent` and branch on its structured result |
| Clarification | The child returns its question; the parent resumes with an answer |
| Progress review | A task-specific timeout returns control to the parent |
| Correction or follow-up | Resume the same persisted child session |
| Interrupt recovery | Abort flushes partial output and preserves the session |
| Human observability | Live TUI updates, a `/subagents` transcript browser, and a durable session receipt |
| Benchmark-informed model & thinking control | Enforced `settings.json` model/thinking policy, cached Artificial Analysis scores served on demand by `subagent_models`, and `/subagent-models` for Pareto-frontier curation |

Together these cover the common delegation lifecycle without requiring background jobs, polling, mailboxes, workflow graphs, or a custom scheduler. The extension stays small while the parent model composes the primitives according to the task.

### Clean context boundaries

The child receives a self-contained task in a fresh Pi context. Its intermediate tool traffic stays out of the parent model's context; only its concise result returns to the parent.

### Return is the event

A child does not need a mailbox or lifecycle protocol. It returns when it finishes or when it needs clarification, a decision, or missing information. The parent answers by resuming the same session.

### Timeout is a supervision point

`timeoutMs` is not merely a hang guard. It defines when the parent should regain control and review progress. If the child is still working, any assistant text it has already emitted and its session path are preserved. After a timeout, the parent resumes the same session only to request a concise progress report covering completed work, current step, blockers, and proposed next action. It does not ask the child to continue in that turn. Once the report returns, the parent decides whether to resume the child and steers any further work based on that report.

### Resume is steering

A resumed child keeps the context it accumulated previously. Corrections, answers, and follow-up work become the next user turn in that same session instead of forcing another child to rediscover the task.

### Pi provides parallelism

For independent work, the parent emits multiple sibling `subagent` tool calls in one turn. Pi executes sibling tool calls concurrently and waits for all of them before returning their results to the parent model.

With [codemode](#codemode-workflows), a script does the same with `Promise.all`, and can branch, retry, or chain children on their structured results without spending parent turns.

The extension therefore does not need its own task-array syntax, scheduler, workflow language, or parallel-result protocol.

### Receipts without context pollution

The human sees live child activity in Pi's TUI. The parent receives a compact result with a session path. The complete Pi session remains available for diagnosis or direct continuation without being copied into the parent's context by default.

### Benchmark-informed delegation

Supervisor models have a knowledge cutoff and cannot know today's intelligence/cost Pareto frontier across current models and thinking levels—and most humans don't know it offhand either. Looking up an external leaderboard before every delegation is slow and wasteful, while hand-written descriptions alone leave the model guessing about thinking effort and cost.

`pi-subagent` separates the objective curve from qualitative judgment: `/subagent-models` pulls live Pi-supported thinking levels and fresh Artificial Analysis scores to help you curate models and thinking tiers from the Pareto frontier, caches the scores locally, and `subagent_models` hands the parent both the cached per-level scores and your per-model qualitative `description` on demand—no web lookups, no system-prompt bloat.

## Deliberate boundaries

This extension provides one synchronous child run per tool call. It intentionally does not add:

- named-agent or persona files;
- a chain/workflow language;
- a custom parallel scheduler;
- asynchronous job handles;
- polling, heartbeats, or background result delivery;
- a separate child-to-parent messaging system.

Pi skills and prompt templates can provide reusable delegation patterns. Pi's native parallel tool execution and codemode scripts handle fan-out and workflows. Return, timeout, persisted sessions, and resume provide the control loop.

### Why no async subagents

A subagent that runs in the background while the parent keeps working would need its own job handles, polling or result injection, and lifecycle rules, all of it specific to this one tool. Asynchrony is a property of tool execution in general, so it belongs in Pi. Async subagents are waiting on Pi making all tool calls async; when it does, `subagent` will inherit that for free instead of reinventing it. Until then, sibling calls and codemode `Promise.all` cover concurrency, and `timeoutMs` returns control to the parent at chosen checkpoints.

## Install

```bash
# Git
pi install git:github.com/eggmasonvalue/pi-subagent

# npm
pi install npm:@eggmasonvalue/pi-subagent

# Try it for one run
pi -e git:github.com/eggmasonvalue/pi-subagent
```

Restart Pi or run `/reload` after installation or local edits.

> Pi packages execute with your system permissions. Review third-party extension code before installing it.

## Using it

Normally, you ask the main agent in natural language and let it construct the tool call.

```text
Delegate an isolated investigation of the authentication flow. Return the relevant files,
control flow, and unresolved questions.
```

```text
Use separate subagents in parallel to inspect the API layer, persistence layer, and test
coverage. Give each one only the tools it needs.
```

```text
Give a subagent two minutes to investigate this intermittent failure. If it times out,
resume it for a concise status report before deciding what to try next.
```

The parent can specify the expected output directly in `task`, including a role, constraints, definition of done, or a structured response format. There is no separate persona or system-prompt parameter.

## Tool interface

A fresh run uses:

```ts
subagent {
  task: string;
  label?: string;
  model?: string;
  thinking?: string;
  tools?: string[];
  cwd?: string;
  timeoutMs?: number;
}
```

A continuation uses:

```ts
subagent {
  task: string;
  resume: string;
  timeoutMs?: number;
}
```

### Parameters

| Parameter | Meaning |
|---|---|
| `task` | Self-contained assignment. On resume, this is the answer, correction, or next direction appended to the existing child session. |
| `label` | Optional correlation label for a fresh child. It is saved with the child and returned with every result of that child, including resumes. Useful when several sibling calls run concurrently. |
| `model` | Model for a fresh run. Omit it to use `subagent.defaultModel`. With a model list in settings, it must be one of the listed `provider/id` keys; without one, any Pi model pattern works. |
| `thinking` | Thinking level for a fresh run. Omit it to use `subagent.defaultThinking`. With a model list, it must be a level the model permits; see [Models](#models-and-benchmark-informed-selection). |
| `tools` | Tools for a fresh child. Omit to inherit the parent's active tools except `subagent` and `subagent_models`; `[]` disables tools; plain names are the child's exact tool set; a list of only `+name`/`-name` entries adds to or removes from the inherited set (`["-bash"]`, `["+subagent"]`). Add `subagent` only when the child must delegate further. |
| `cwd` | Child working directory. Omit it to inherit the parent working directory. Setting it at startup controls path resolution and project-resource discovery. |
| `timeoutMs` | Review horizon in milliseconds. No timeout is imposed when omitted. |
| `resume` | Exact session JSONL path returned by an earlier call. Runtime configuration comes from the saved session and must still be permitted by the current model policy. |

A child's identity and runtime configuration, namely `label`, `model`, `thinking`, `tools`, and `cwd`, are fixed when it is created and come from the saved session on resume. Start a new child when a different configuration is required.

## The supervision loop

### Normal completion

The child returns its final answer. The parent uses it directly or delegates follow-up work.

### Clarification or blocker

Every fresh child is told to return rather than guess when it cannot proceed reliably without clarification, a decision, or missing information.

The parent resumes it with the answer:

```ts
subagent {
  resume: "<session path from the prior result>",
  task: "Use the internal OAuth provider; backward compatibility with API keys is not required. Continue.",
  timeoutMs: 120000
}
```

### Timeout

When the review horizon expires, the child process tree is stopped and the parent receives one result with `status=timeout`. It includes any assistant text already streamed and the child session path when Pi has persisted a session. Reported usage remains available to Pi's accounting and human-facing tool row rather than being added to the parent model's result text. There is no background result.

After a timeout:

1. Resume the same session only to request a concise progress report covering completed work, current step, blockers, and proposed next action. Do not ask it to continue in that turn.
2. Once the report returns, decide whether to resume the child and steer any further work based on that report.

### Human intervention

Press Escape to interrupt a running delegation. Completed work and the child session are retained where possible. The human can then ask the parent to resume with new direction instead of waiting for the original timeout.

After the child is no longer running, its session can also be opened directly in a separate Pi process:

```bash
pi --session "/path/from/the-result.jsonl"
```

Use the exact returned path. Do not open the same session interactively while its worker process is still writing to it. To watch a running child, use `/subagents` instead.

## Parallel work

Parallelism is expressed through ordinary Pi tool calls, not a special subagent mode. The parent should issue multiple sibling calls when tasks are independent.

Each call has its own:

- task and label;
- model and thinking level;
- tool allowlist;
- timeout;
- result and session receipt.

Pi runs the calls concurrently, streams each tool row independently, and sends all finalized results to the parent model before its next turn.

Avoid assigning overlapping file edits to concurrent children unless the work has been explicitly partitioned.

## Codemode workflows

With Pi's codemode active, a script can call `tools.subagent()` and `tools.subagent_models()` directly. Both tools declare an output schema, so a script receives structured values instead of text:

```ts
tools.subagent(args): Promise<{
  status: "done" | "failed" | "timeout" | "aborted";
  output: string;          // final text, or partial text after a timeout or abort; never truncated
  error?: string;
  label?: string;
  session?: string;        // pass as `resume` to continue this child
  contextTokens?: number;  // tokens in the child's context after its last turn
  contextWindow?: number;
}>
```

A failed child resolves with `status: "failed"` instead of rejecting, so `Promise.all` keeps the other results. Invalid arguments and policy violations still reject.

Supervision patterns become code the parent writes once per task:

```js
const areas = ["api", "persistence", "tests"];
const runs = await Promise.all(areas.map((area) =>
  tools.subagent({ label: area, task: `Map the ${area} layer. Return its entry points and risks.`, tools: ["read", "grep", "find"], timeoutMs: 600000 }),
));
for (const [i, run] of runs.entries()) {
  if (run.status !== "timeout") continue;
  // Checkpoint, then decide: the same loop as for direct calls.
  runs[i] = await tools.subagent({ resume: run.session, task: "Report completed work, current step, blockers, and proposed next action. Do not continue." });
}
return runs.map((run) => `## ${run.label} (${run.status})\n${run.output}`).join("\n\n");
```

Only what the script returns reaches the parent model. Each child still persists its session and appears in `/subagents`, and the codemode row shows the script's calls.

To hide `subagent` and `subagent_models` from direct tool declarations while keeping your other tools direct, set `"exposure": "codemode"` under `"subagent"` in `settings.json` (default `"direct"`). When `codemode` is active, both tools are exposed only through `codemode` scripts and a compact `<subagent>` prompt section keeps delegation and supervision guidance visible without paying full tool-schema overhead on every turn. (With `codemode.mode: "only"` in Pi's settings, all active tools are hidden behind scripts.)

## Models and benchmark-informed selection

Most subagent setups either leave child model choice unconstrained or rely solely on static text descriptions. That misses two practical realities:

- **Supervisor models have a knowledge cutoff.** A parent model cannot reliably know the current intelligence/cost Pareto frontier for newly released models or their thinking levels, and asking it to search external leaderboards before delegating is expensive and slow.
- **Even humans rarely know the thinking-level frontier offhand.** You usually know *which models* you trust—and why (agency, out-of-distribution creativity, coding discipline, speed, or billing/quota model)—but not which thinking levels sit on the Pareto frontier versus which are strictly dominated (for instance, a smaller model at `high` or `max` costing more than a larger sibling at `low` for worse quality).

`pi-subagent` splits those two concerns cleanly:

- **Benchmarks inform thinking levels and cost tiers.** `/subagent-models` probes Pi's live model registry for exact supported thinking levels, fetches fresh [Artificial Analysis](https://artificialanalysis.ai) intelligence and cost-per-task scores in parallel, computes both the global Pareto frontier and per-model thinking curves, and caches all probed scores in `~/.pi/agent/pi-subagent/benchmarks.json`.
- **Human judgment informs models and per-model `description`s.** Because benchmarks don't capture qualitative traits like agency, creativity, or coding reliability, `description` lives per model—not per thinking level—as the escape hatch for tendencies benchmarks miss.

Child models are also configured separately from the main agent's. The model you talk to and the models it delegates to do different jobs, so the main agent's `defaultModel`, `defaultThinkingLevel`, and `modelThinkingLevels` settings never become subagent defaults under a model list.

At delegation time, the zero-argument `subagent_models` tool serves the permitted models, their Pi-validated thinking levels with cached benchmark scores, your per-model descriptions, and the subagent defaults—instantly from local state, with no external lookups and without injecting the catalog into every system prompt:

```text
Defaults: github-copilot/gpt-6.1-terra, thinking medium.
Pass a model id below as subagent.model and one of its levels as subagent.thinking. Scores: Artificial Analysis intelligence index (0-100, higher is better) and relative USD per benchmark task.

github-copilot/gpt-6-luna [1M ctx]
  low (9.7, $0.0051)

github-copilot/claude-haiku-5.5 [1M ctx]
  low (18.6, $0.04)

github-copilot/gpt-6.1-terra [1.1M ctx]
  low (29.4, $0.07) · medium (38.1, $0.17) · high (42.5, $0.26)

github-copilot/gpt-6.1-sol [1.1M ctx]
  low (34.8, $0.16) · medium (46.4, $0.36) · xhigh (52.4, $0.76)

github-copilot/gemini-4-neon [1M ctx]: Strong at out-of-distribution ideas and creative exploration; use when Sol gets tunnel-visioned.
  high (59.8, $3.74)
```

The parent should normally call `subagent_models` once when model choice matters and reuse the result. In the TUI, its row collapses to a one-line summary with any configuration issues; expand it to see the full catalog.

### Configure with `/subagent-models`

Run `/subagent-models` inside Pi to curate your subagent policy from live data without editing JSON by hand:

```text
/subagent-models
/subagent-models github-copilot/gemini-4-neon add neon for out-of-distribution brainstorming
/subagent-models refresh-benchmarks
```

- `/subagent-models [models or notes]` collects your current `subagent.models`, `enabledModels` (`scopedModels`), and any models you name, fetches fresh Artificial Analysis scores across every Pi-supported thinking level in parallel, updates `benchmarks.json`, writes an interactive Pareto frontier chart to `~/.pi/agent/pi-subagent/frontier.html`, and hands the analysis to the agent. The agent plots its initial proposal onto the chart and opens it in your browser so you can visually inspect the frontier and thinking curves, refine models, thinking levels, and per-model `description`s, let the agent update `settings.json`, and run `/reload`.
- `/subagent-models refresh-benchmarks [models...]` refreshes `benchmarks.json` in-process for your configured models (or only the named models) without starting an agent turn.

![Interactive Pareto frontier and proposal chart generated by /subagent-models](https://raw.githubusercontent.com/eggmasonvalue/pi-subagent/main/docs/frontier-chart.png)

You can also edit the `subagent` key directly in Pi's `settings.json` (`~/.pi/agent/settings.json`, or a trusted project's `.pi/settings.json`):

```json
{
  "subagent": {
    "defaultModel": "github-copilot/gpt-6.1-terra",
    "defaultThinking": "medium",
    "models": {
      "github-copilot/gpt-6-luna": { "thinking": ["low"] },
      "github-copilot/claude-haiku-5.5": { "thinking": ["low"] },
      "github-copilot/gpt-6.1-terra": { "thinking": ["low", "medium", "high"] },
      "github-copilot/gpt-6.1-sol": { "thinking": ["low", "medium", "xhigh"] },
      "github-copilot/gemini-4-neon": {
        "thinking": ["high"],
        "description": "Strong at out-of-distribution ideas and creative exploration; use when Sol gets tunnel-visioned."
      }
    }
  }
}
```

| Field | Meaning |
|---|---|
| `exposure` | Tool exposure for `subagent` and `subagent_models`: `"direct"` (default) or `"codemode"` (callable only from `codemode` scripts, with a compact `<subagent>` system-prompt cue while `codemode` is active). |
| `models` | Permitted child models, keyed by exact `provider/id`. Omit it to permit any model Pi accepts. |
| `models[id].thinking` | Permitted thinking levels. Pi's model metadata narrows them to the levels the model supports. Omit it to permit every supported level. |
| `models[id].description` | Guidance shown to the parent by `subagent_models`. |
| `defaultModel` | Model for fresh children that pass no `model`. With `models`, it must be one of them. |
| `defaultThinking` | Thinking level for fresh children that pass no `thinking`, when the selected model permits it. |

With a model list, every child runs with an explicit, permitted model and thinking level. An omitted value comes from the subagent defaults, or from the only level a model permits; otherwise the call fails and names the permitted values. Without a model list, omitted values fall back to the subagent defaults and then to the child Pi's own configuration.

Project settings merge into user settings key by key, so a project can add models, change defaults, or withdraw a user-level model with `"provider/id": null`. Run `/reload` after editing settings.

A model Pi no longer knows, or a level it no longer supports, is reported by `subagent_models` but blocks only the calls that select it. A resume is rejected when its saved model or thinking level is no longer permitted.

### Benchmarks

Optional benchmark scores live in a generated cache, `~/.pi/agent/pi-subagent/benchmarks.json`, not in your settings. Run `/subagent-models refresh-benchmarks` inside Pi, or refresh from the command line for every model in `subagent.models` that lists `thinking` levels:

```bash
bun extensions/subagent/refresh-benchmarks.ts
```

Scores come from [Artificial Analysis](https://artificialanalysis.ai). A failed lookup keeps the previous values. The CLI script exits non-zero when any lookup fails or comes back incomplete. `PI_CODING_AGENT_DIR` replaces `~/.pi/agent` for both the settings it reads and the cache it writes.

Benchmark values inform model choice; Pi's model metadata remains authoritative for capability validation. Descriptions alone are enough if you prefer your own judgement.

## Context and capabilities

A child is a normal Pi process. It starts in the selected working directory and receives Pi's applicable project context and resources.

Use `tools` to remove capabilities that are unnecessary for the delegated task. Omission inherits the parent's currently active tools except `subagent` and `subagent_models`; an empty array starts the child without tools; plain names replace inheritance and become the exact child tool set; a list of only `+name`/`-name` entries adjusts the inherited set instead. The two forms cannot be mixed. The names must be tools available to the child Pi process.

Recursive delegation is not enabled for children by default. Add `subagent` alongside any other required tools only when the child genuinely needs to orchestrate further isolated work. A list containing only `subagent` grants delegation but no file, shell, or editing tools.

The goal is not to disable resources indiscriminately. Resources that do not affect the model's context or capabilities need no special treatment; relevant project instructions and skills should remain available.

## Results and sessions

A result begins with a compact envelope followed by the child's final or partial text:

```text
[label=auth-audit status=done context=42%/200k session=/.../child.jsonl]
<child output>
```

For codemode scripts, the same facts arrive as a [structured value](#codemode-workflows) with the output uncapped. Possible statuses include:

- `done`
- `failed`
- `timeout`
- `aborted`

The model-facing envelope contains only the correlation label when supplied, status, context fill, and resumable session path when available. `context` is the child's last-turn token count as a share of its model's context window (just the token count when the window is unknown). It helps the parent decide whether to resume a child or start a fresh one. Model, thinking, activity, and usage details remain available to Pi's accounting and human-facing tool row without being copied into the parent model's result text. The child's payload is otherwise returned without imposing a universal report format.

Child sessions are stored beneath Pi's session directory in a `subagent` run directory. The returned `session` path is both the resume handle and the diagnostic receipt.

Session JSONL is intended primarily for debugging and verification. It contains structured conversation entries and may contain opaque provider reasoning data. When inspecting it programmatically, focus on user, assistant, and tool-result messages rather than attempting to interpret encrypted reasoning fields.

## Human-visible output

During a run, Pi's tool row shows useful child activity without adding that stream to the parent model's context:

- assistant progress;
- tool calls;
- elapsed time, against the timeout when one is set;
- completion or failure state;
- model and usage information;
- session path.

Expand the tool row with Pi's normal tool-output control for more detail. The persisted session is the authoritative complete record.

### Browsing child sessions

`/subagents` lists the child sessions of the current conversation branch, including children started by codemode scripts, one row per child, with running children first and then the most recent. Each row shows the child's label (or the start of its task), status, elapsed time, model, thinking level, and context fill. `/subagents <label>` opens a child directly, and labels tab-complete.

Opening a child shows its full transcript, rendered with Pi's own message and tool components so it reads like the main conversation. This includes earlier resumes and compactions. While the child runs, the transcript updates live as the child appends to its session, with in-progress text streamed underneath. Nothing is polled.

| Key | Action |
|---|---|
| ↑ ↓, PgUp PgDn, Home End | Scroll |
| Ctrl+↑ Ctrl+↓ | Jump between user turns: the original task and each resume |
| Ctrl+O | Expand or collapse tool output and summaries |
| Enter | Close and copy `pi --session "<path>"` for continuing the child elsewhere once it has stopped |
| Esc | Close |

Footer hints follow your configured keybindings. The browser is read-only and human-only: it adds nothing to the model's tools or context.

## Output limits

The extension caps the result text sent to the parent at Pi's standard 50 KB or 2000-line limit, keeping the beginning. If the cap is reached, the result points the main agent to the last assistant message in the child session JSONL; it does not create a separate full-output log. Child built-in tools retain Pi's own output-truncation behavior.

## Implementation overview

```text
parent Pi session
  └─ subagent tool call
       └─ child Pi process in JSON mode
            ├─ isolated model context
            ├─ normal Pi tools and project resources
            ├─ live events rendered in the parent TUI
            ├─ persisted child session
            └─ concise final or partial result returned to the parent
```

The extension relies on Pi rather than recreating it:

- Pi processes provide isolation;
- Pi JSON events provide live observation;
- Pi sessions provide persistence and resume;
- Pi tool execution provides sibling-call parallelism, and codemode provides scripted workflows;
- Pi model and tool flags configure each child;
- Pi's TUI supports compact and expanded rendering.

The extension supplies the thin control layer connecting those capabilities.

## Files

```text
pi-subagent/
├── package.json
├── CHANGELOG.md
├── README.md
└── extensions/
    └── subagent/
        ├── index.ts               tool registration and rendering
        ├── child.ts               child process, results, resume metadata
        ├── policy.ts              settings.json model policy and catalog
        ├── viewer.ts              /subagents browser
        ├── models-command.ts      /subagent-models curation and refresh command
        ├── frontier-chart.ts      interactive Pareto frontier HTML/SVG chart
        ├── benchmarks.ts          benchmark cache
        └── refresh-benchmarks.ts  benchmark refresh script
```

## License

MIT
