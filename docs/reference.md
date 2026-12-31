# Reference & Architecture

## Parameters

| Parameter | Meaning |
|---|---|
| `task` | Self-contained assignment. On resume, this is the answer, correction, or next direction appended to the existing child session. |
| `label` | Optional correlation label for a fresh child. Saved with the child and returned with every result of that child, including resumes. Useful when several sibling calls run concurrently. |
| `model` | Model for a fresh run. Omit it to use `subagent.defaultModel`. With a model list in settings, it must be one of the listed `provider/id` keys; without one, any Pi model pattern works. |
| `thinking` | Thinking level for a fresh run. Omit it to use `subagent.defaultThinking`. With a model list, it must be a level the model permits; see [Models](models.md). |
| `tools` | Tools for a fresh child. Omit to inherit the parent's active tools except `subagent` and `subagent_models`; `[]` disables tools; plain names are the child's exact tool set; a list of only `+name`/`-name` entries adds to or removes from the inherited set (`["-bash"]`, `["+subagent"]`). Add `subagent` only when the child must delegate further. |
| `resources` | Resource discovery for a fresh child. `"default"` (omitted) loads normal Pi resources (skills, extensions, `AGENTS.md`, MCP, `.pi/`). `"none"` skips them for faster, lower-token, unbiased runs (parallel fan-out, blind reviews, clean-room design); omitted `tools` inherits only built-ins, and explicit extension/MCP tools are rejected (except `subagent`). |
| `cwd` | Child working directory. Omit it to inherit the parent working directory. Controls path resolution and project-resource discovery. |
| `timeoutMs` | Review horizon in milliseconds. No timeout is imposed when omitted. |
| `resume` | Exact session JSONL path returned by an earlier call. Runtime configuration comes from the saved session and must still be permitted by the current model policy. |

A child's identity and runtime configuration—`label`, `model`, `thinking`, `tools`, `resources`, and `cwd`—are fixed when it is created and replayed from saved metadata (`.subagent.json`) on resume. Start a new child when a different configuration is required.

## Natural-language usage

Normally, you ask the main agent in natural language and let it construct the tool call:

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

## Results, sessions, and output limits

A direct tool result begins with a compact envelope followed by the child's final or partial text:

```text
[label=auth-audit status=done context=42%/200k session=/.../child.jsonl]
<child output>
```

For codemode scripts, the same facts arrive as a structured object with the output uncapped:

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

- **Envelope hygiene:** Only the correlation label (when supplied), status, last-turn context fill (`context`), and resumable session path are included. Model, thinking, tool activity, and usage stay in Pi's accounting and human-facing TUI row rather than polluting the parent model's text.
- **Output cap:** Direct result text is capped at Pi's standard 50 KB / 2000-line limit (keeping the head) and points to the child session JSONL when truncated. Child built-in tools retain Pi's own truncation behavior.
- **Session files:** Child sessions live under Pi's session directory in a `subagent/<runId>/` folder alongside a `.subagent.json` runtime-metadata sidecar. After a child stops, you can also open its session directly in a separate Pi process:

  ```bash
  pi --session "/path/from/the-result.jsonl"
  ```

  Do not open a session interactively while its child process is still writing to it; use `/subagents` to watch live runs.
- **Inspecting JSONL:** Session files contain structured conversation entries and may include opaque provider reasoning data. Focus on user, assistant, and tool-result messages when reading them programmatically.

## `/subagents` browser

During a run, Pi's tool row shows live assistant progress, tool calls, elapsed time (against `timeoutMs` when set), status, model/usage stats, and session path. Expand the row with Pi's normal tool-output shortcut for more detail.

Run `/subagents` (or `/subagents <label>`, with tab completion) to browse all child sessions on the current conversation branch, including children launched from `codemode` scripts—running children first, then most recent. Opening a child renders its full transcript (including resumes and compactions) with Pi's native message and tool components, streaming live updates without polling.

| Key | Action |
|---|---|
| ↑ ↓, PgUp PgDn, Home End | Scroll |
| Ctrl+↑ Ctrl+↓ | Jump between user turns (original task and each resume) |
| Ctrl+O | Expand or collapse tool output and summaries |
| Enter | Close and copy `pi --session "<path>"` to continue the child elsewhere once stopped |
| Esc | Close |

Footer hints follow your configured keybindings. The browser is read-only and human-only; it adds nothing to the model's tools or context.

## Implementation overview

```text
parent Pi session
  └─ subagent tool call
       └─ child Pi process in JSON mode (--no-themes --offline)
            ├─ isolated model context
            ├─ scoped Pi tools and optional clean-room resources ("default" | "none")
            ├─ live events rendered in the parent TUI
            ├─ persisted child session + .subagent.json metadata
            └─ concise final or partial result returned to the parent
```

The extension relies on Pi rather than recreating it:

- Pi processes provide isolation;
- Pi JSON events provide live observation;
- Pi sessions provide persistence and resume;
- Pi tool execution provides sibling-call parallelism, and codemode provides scripted workflows;
- Pi model, tool, and resource flags configure each child;
- Pi's TUI supports compact and expanded rendering.

## Files

```text
pi-subagent/
├── package.json
├── CHANGELOG.md
├── README.md
├── docs/
│   ├── frontier-chart.png
│   ├── models.md                /subagent-models, settings.json policy, benchmarks
│   └── reference.md             parameters, sessions, /subagents keys, architecture
└── extensions/
    └── subagent/
        ├── index.ts             tool registration and rendering
        ├── child.ts             child process, results, resume metadata
        ├── policy.ts            settings.json model policy and catalog
        ├── viewer.ts            /subagents browser
        ├── models-command.ts    /subagent-models curation and refresh command
        ├── frontier-chart.ts    interactive Pareto frontier HTML/SVG chart
        ├── benchmarks.ts        benchmark cache
        └── refresh-benchmarks.ts  benchmark refresh script
```
