import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { Value } from "typebox/value";
import {
  CHILD_ENV_VAR,
  envelope,
  formatDuration,
  modelFacingResult,
  readChildMetadata,
  type RunRequest,
  runChild,
  statusOf,
  structuredResult,
} from "../extensions/subagent/child.ts";
import registerSubagent, { __testing } from "../extensions/subagent/index.ts";

const fixture = path.resolve("test/fixtures/fake-pi.mjs");
const invocation = (args: string[]) => ({ command: process.execPath, args: [fixture, ...args] });

function run(t: test.TestContext, request: Partial<RunRequest> & { task: string }, invoke = invocation) {
  const agentDir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-subagent-test-"));
  t.after(() => fs.rmSync(agentDir, { recursive: true, force: true }));
  return runChild({ config: { cwd: process.cwd(), thinking: "low", tools: ["read", "bash"] }, ...request }, { agentDir, invoke });
}

const usage = (totalTokens: number, cost = 0) => ({
  input: 10, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: cost }, turns: 1,
});

test("registers two codemode-ready tools with parent guidance and the human-only viewer", () => {
  const tools: any[] = [];
  const commands: string[] = [];
  registerSubagent({
    registerTool: (tool: any) => tools.push(tool),
    registerCommand: (name: string) => commands.push(name),
    on() {},
  } as any);

  assert.deepEqual(tools.map((tool) => tool.name), ["subagent_models", "subagent"]);
  assert.deepEqual(tools.map((tool) => tool.exposure), ["direct", "direct"]);
  assert.deepEqual(commands, ["subagents", "subagent-models"]);
  assert.deepEqual(Object.keys(tools[1].parameters.properties), ["task", "label", "model", "thinking", "tools", "resources", "cwd", "timeoutMs", "resume"]);
  assert.deepEqual(Object.keys(tools[1].outputSchema.properties), ["status", "output", "error", "label", "session", "contextTokens", "contextWindow"]);
  assert.ok(tools[0].outputSchema.properties.models);
  assert.ok(tools[1].promptGuidelines.some((line: string) => line.includes("supervision checkpoint")));
  assert.ok(tools[1].promptGuidelines.some((line: string) => line.includes("Promise.all")));
  assert.ok(tools[1].promptGuidelines.some((line: string) => line.includes("compose tools.subagent")));
  assert.deepEqual(tools[1].parameters.properties.thinking.enum, ["off", "minimal", "low", "medium", "high", "xhigh", "max"]);
  assert.deepEqual(tools[1].parameters.properties.resources.enum, ["default", "none"]);
  assert.equal(Value.Check(tools[1].parameters, { task: "valid", thinking: "high" }), true);
  assert.equal(Value.Check(tools[1].parameters, { task: "valid", thinking: "invalid" }), false);
  assert.equal(Value.Check(tools[1].parameters, { task: "valid", resources: "default" }), true);
  assert.equal(Value.Check(tools[1].parameters, { task: "valid", resources: "none" }), true);
  assert.equal(Value.Check(tools[1].parameters, { task: "valid", resources: "invalid" }), false);
  assert.equal(Value.Check(tools[1].parameters, { task: "valid", resume: "" }), false);
});

test("exposure: codemode defers settings lookup to session_start, switches exposure, injects prompt guidance, and keeps recursive children codemode-only", () => {
  const makeHarness = (opts: {
    settings?: Record<string, unknown>;
    activeTools?: string[];
    allTools?: string[];
  }) => {
    const tools = new Map<string, any>();
    const handlers = new Map<string, Array<(...args: any[]) => any>>();
    let active = [...(opts.activeTools ?? ["read", "bash", "codemode", "subagent_models", "subagent"])];
    const all = opts.allTools ?? ["read", "bash", "codemode", "subagent", "subagent_models"];
    let bound = false;
    const assertBound = () => {
      if (!bound) throw new Error("Extension runtime not initialized. Action methods cannot be called during extension loading.");
    };
    const pi = {
      getSettings: () => {
        assertBound();
        return opts.settings ?? {};
      },
      registerTool: (tool: any) => tools.set(tool.name, tool),
      registerCommand() {},
      getActiveTools: () => {
        assertBound();
        return [...active];
      },
      setActiveTools: (next: string[]) => {
        assertBound();
        active = [...next];
      },
      getAllTools: () => {
        assertBound();
        return all.map((name) => ({ name }));
      },
      on: (event: string, fn: (...args: any[]) => any) => {
        const list = handlers.get(event) ?? [];
        list.push(fn);
        handlers.set(event, list);
      },
    };
    // Must not call any action methods during extension loading.
    registerSubagent(pi as any);
    bound = true;
    const emit = (event: string, payload?: any) => {
      for (const fn of handlers.get(event) ?? []) fn(payload, { sessionManager: undefined });
    };
    return { tools, emit, getActive: () => [...active] };
  };

  // Direct mode (default) keeps direct exposure and never mutates sections or active tools.
  {
    const h = makeHarness({ settings: {}, activeTools: ["read", "codemode", "subagent_models", "subagent"] });
    h.emit("session_start");
    assert.equal(h.tools.get("subagent_models").exposure, "direct");
    assert.equal(h.tools.get("subagent").exposure, "direct");
    assert.deepEqual(h.getActive(), ["read", "codemode", "subagent_models", "subagent"]);
    const sections: Record<string, string> = {};
    h.emit("before_agent_start", { systemPromptOptions: { selectedTools: h.getActive(), sections } });
    assert.deepEqual(sections, {});
  }

  // Codemode exposure re-registers as codemode and deactivates direct tools on session_start,
  // then injects <subagent> only when codemode is active, subagent is registered, and not directly active.
  {
    const h = makeHarness({
      settings: { subagent: { exposure: "codemode" } },
      activeTools: ["read", "codemode", "subagent_models", "subagent"],
    });
    h.emit("session_start");
    assert.equal(h.tools.get("subagent_models").exposure, "codemode");
    assert.equal(h.tools.get("subagent").exposure, "codemode");
    assert.deepEqual(h.getActive(), ["read", "codemode"]);

    const sections: Record<string, string> = {};
    h.emit("before_agent_start", { systemPromptOptions: { selectedTools: ["read", "codemode"], sections } });
    assert.match(sections.subagent ?? "", /tools\.subagent/);
    assert.match(sections.subagent ?? "", /timeoutMs/);

    // Cleared if subagent is activated directly or codemode is disabled.
    h.emit("before_agent_start", { systemPromptOptions: { selectedTools: ["read", "codemode", "subagent"], sections } });
    assert.equal(sections.subagent, undefined);

    h.emit("before_agent_start", { systemPromptOptions: { selectedTools: ["read"], sections } });
    assert.equal(sections.subagent, undefined);
  }

  // Child without subagent registered never receives dead guidance.
  {
    const h = makeHarness({
      settings: { subagent: { exposure: "codemode" } },
      activeTools: ["read", "codemode"],
      allTools: ["read", "codemode"],
    });
    h.emit("session_start");
    const sections: Record<string, string> = {};
    h.emit("before_agent_start", { systemPromptOptions: { selectedTools: ["read", "codemode"], sections } });
    assert.equal(sections.subagent, undefined);
  }

  // Recursive child with PI_SUBAGENT_CHILD=1 deactivates direct subagent when codemode is active,
  // but leaves it direct if codemode is absent.
  const prevChildEnv = process.env[CHILD_ENV_VAR];
  try {
    process.env[CHILD_ENV_VAR] = "1";
    const childWithCodemode = makeHarness({
      settings: { subagent: { exposure: "codemode" } },
      activeTools: ["read", "codemode", "subagent", "subagent_models"],
    });
    childWithCodemode.emit("session_start");
    assert.deepEqual(childWithCodemode.getActive(), ["read", "codemode"]);

    const childWithoutCodemode = makeHarness({
      settings: { subagent: { exposure: "codemode" } },
      activeTools: ["read", "subagent"],
    });
    childWithoutCodemode.emit("session_start");
    assert.deepEqual(childWithoutCodemode.getActive(), ["read", "subagent"]);
  } finally {
    if (prevChildEnv === undefined) delete process.env[CHILD_ENV_VAR];
    else process.env[CHILD_ENV_VAR] = prevChildEnv;
  }
});

test("fresh child streams, persists runtime metadata, and reports usage", async (t) => {
  const updates: string[] = [];
  const result = await run(t, { task: "finish", label: "smoke", onUpdate: (live) => updates.push(live.partialText) });

  assert.equal(statusOf(result), "done");
  assert.equal(result.model, "test-provider/test-model");
  assert.equal(result.usage.turns, 1);
  assert.equal(result.usage.cost.total, 0.033);
  assert.ok(updates.includes("finished"));
  assert.ok(result.sessionFile && fs.existsSync(result.sessionFile));
  const metadata = readChildMetadata(result.sessionFile!);
  assert.deepEqual(metadata.tools, ["read", "bash"]);
  assert.equal(metadata.thinking, "low");
  assert.equal(metadata.label, "smoke");
});

test("timeout returns streamed partial text and a resumable session", async (t) => {
  const result = await run(t, { task: "hang", timeoutMs: 500 });

  assert.equal(statusOf(result), "timeout");
  assert.equal(result.partialText, "partial checkpoint");
  assert.equal(result.usage.cost.total, 0.033);
  assert.ok(result.sessionFile && fs.existsSync(result.sessionFile));
  assert.match(modelFacingResult(result), /status=timeout/);
  assert.match(modelFacingResult(result), /partial checkpoint/);
  assert.deepEqual(structuredResult(result), {
    status: "timeout",
    output: "partial checkpoint",
    session: result.sessionFile,
    contextTokens: 18,
  });
});

test("abort returns partial text instead of throwing", async (t) => {
  const controller = new AbortController();
  setTimeout(() => controller.abort(), 500);
  const result = await run(t, { task: "hang", signal: controller.signal });

  assert.equal(statusOf(result), "aborted");
  assert.equal(result.partialText, "partial checkpoint");
  assert.ok(result.sessionFile && fs.existsSync(result.sessionFile));
});

test("a run that fails mid-stream keeps its streamed usage", async (t) => {
  const result = await run(t, { task: "midstream-error" });
  assert.equal(statusOf(result), "failed");
  assert.equal(result.usage.totalTokens, 18);
  assert.equal(result.usage.cost.total, 0.033);
});

test("a child that exits non-zero fails and reports its stderr to scripts", async (t) => {
  const result = await run(t, { task: "crash" });
  assert.equal(statusOf(result), "failed");
  assert.match(structuredResult(result).error ?? "", /boom/);
});

test("resume keeps the session and saved runtime configuration", async (t) => {
  const first = await run(t, { task: "finish" });
  const { version: _, label: __, ...saved } = readChildMetadata(first.sessionFile!);
  let args: string[] = [];
  const resumed = await run(t, { config: saved, task: "continue", resume: first.sessionFile }, (childArgs) => {
    args = childArgs;
    return invocation(childArgs);
  });

  assert.equal(resumed.resumed, true);
  assert.equal(resumed.sessionFile, first.sessionFile);
  assert.equal(args[args.indexOf("--model") + 1], "test-provider/test-model");
  assert.equal(args[args.indexOf("--thinking") + 1], "low");
  assert.equal(args[args.indexOf("--tools") + 1], "read,bash");
  assert.match(modelFacingResult(resumed), /resumed result/);
});

test("recursive delegation is loaded only when explicitly requested", async (t) => {
  let args: string[] = [];
  await run(t, { config: { cwd: process.cwd(), tools: ["subagent"] }, task: "finish" }, (childArgs) => {
    args = childArgs;
    return invocation(childArgs);
  });
  assert.ok(args.includes("--extension"));
  assert.equal(args[args.indexOf("--tools") + 1], "subagent");
});

test("headless children pass --no-themes/--offline, skip MCP on --no-tools, and persist resources: none across resume", async (t) => {
  let defaultArgs: string[] = [];
  await run(t, { task: "finish" }, (childArgs) => {
    defaultArgs = childArgs;
    return invocation(childArgs);
  });
  assert.ok(defaultArgs.includes("--no-themes"));
  assert.ok(defaultArgs.includes("--offline"));
  for (const flag of ["--no-skills", "--no-extensions", "--no-context-files", "--no-mcp", "--no-prompt-templates", "--no-approve"]) {
    assert.equal(defaultArgs.includes(flag), false, `default run should not include ${flag}`);
  }

  let noToolsArgs: string[] = [];
  await run(t, { config: { cwd: process.cwd(), tools: [] }, task: "finish" }, (childArgs) => {
    noToolsArgs = childArgs;
    return invocation(childArgs);
  });
  assert.ok(noToolsArgs.includes("--no-tools"));
  assert.ok(noToolsArgs.includes("--no-mcp"));
  assert.equal(noToolsArgs.includes("--no-skills"), false);

  let cleanArgs: string[] = [];
  const first = await run(
    t,
    { config: { cwd: process.cwd(), tools: ["read", "subagent"], resources: "none" }, task: "finish" },
    (childArgs) => {
      cleanArgs = childArgs;
      return invocation(childArgs);
    },
  );
  for (const flag of ["--no-themes", "--offline", "--no-skills", "--no-extensions", "--no-context-files", "--no-mcp", "--no-prompt-templates", "--no-approve"]) {
    assert.ok(cleanArgs.includes(flag), `resources: none run should include ${flag}`);
  }
  assert.ok(cleanArgs.includes("--extension"), "explicit subagent extension still loads with --no-extensions");
  assert.equal(cleanArgs[cleanArgs.indexOf("--tools") + 1], "read,subagent");

  const saved = readChildMetadata(first.sessionFile!);
  assert.equal(saved.resources, "none");

  let resumedArgs: string[] = [];
  const { version: _, label: __, ...resumeConfig } = saved;
  await run(t, { config: resumeConfig, task: "continue", resume: first.sessionFile }, (childArgs) => {
    resumedArgs = childArgs;
    return invocation(childArgs);
  });
  for (const flag of ["--no-skills", "--no-extensions", "--no-context-files", "--no-mcp", "--no-prompt-templates", "--no-approve"]) {
    assert.ok(resumedArgs.includes(flag), `resumed resources: none child should replay ${flag}`);
  }

  // Invalid resources value in saved metadata is rejected; legacy v2 metadata without resources stays valid.
  const metaFile = `${first.sessionFile!}.subagent.json`;
  const parsed = JSON.parse(fs.readFileSync(metaFile, "utf8"));
  delete parsed.resources;
  fs.writeFileSync(metaFile, JSON.stringify(parsed));
  assert.equal(readChildMetadata(first.sessionFile!).resources, undefined);

  fs.writeFileSync(metaFile, JSON.stringify({ ...parsed, resources: "bogus" }));
  assert.throws(() => readChildMetadata(first.sessionFile!), /Invalid subagent runtime metadata/);
});

test("resume rejects resources alongside other fresh-only parameters", async () => {
  const tools: any[] = [];
  registerSubagent({
    registerTool: (tool: any) => tools.push(tool),
    registerCommand() {},
    getSettings: () => ({}),
    on() {},
  } as any);
  const subagent = tools.find((tool) => tool.name === "subagent");
  await assert.rejects(
    () => subagent.execute("call-1", { task: "continue", resume: "/tmp/nonexistent.jsonl", resources: "none" }, undefined, undefined, { cwd: process.cwd(), modelRegistry: { getAll: () => [] } }),
    /accepts only task, resume, and timeoutMs/,
  );
});

test("live tool execution events and the session path surface while running", async (t) => {
  const states: string[][] = [];
  const sessions: (string | undefined)[] = [];
  const result = await run(t, {
    task: "activity",
    onUpdate(live) {
      states.push(live.toolActivity.map((item) => item.status));
      if (live.exitCode === -1) sessions.push(live.sessionFile);
    },
  });
  assert.ok(states.some((state) => state.includes("running")));
  assert.equal(result.toolActivity[0].status, "done");
  assert.ok(sessions.includes(result.sessionFile));
});

test("task text is transported over stdin and UTF-8 chunks are decoded safely", async (t) => {
  for (const task of ["--looks-like-a-flag", "@looks-like-a-file", "unicode"]) {
    let args: string[] = [];
    const result = await run(t, { task }, (childArgs) => {
      args = childArgs;
      return invocation(childArgs);
    });
    assert.equal(args.includes(task), false);
    assert.equal(statusOf(result), "done");
    if (task === "unicode") assert.match(modelFacingResult(result), /नमस्ते🙂/);
  }
});

test("tools inherit, replace, or adjust the inherited set", () => {
  const inherited = ["read", "bash", "edit", "codemode", "todo"];
  const resolve = __testing.resolveChildTools;
  assert.deepEqual(resolve(inherited, undefined), inherited);
  assert.deepEqual(resolve(inherited, []), []);
  assert.deepEqual(resolve(inherited, ["read", "read"]), ["read"]);
  assert.deepEqual(resolve(inherited, ["-bash", "+subagent"]), ["read", "edit", "codemode", "todo", "subagent"]);
  assert.throws(() => resolve(inherited, ["read", "-bash"]), /not a mix/);
  assert.throws(() => resolve(inherited, ["+"]), /Invalid tools entry/);

  // resources: "none" restricts inherited defaults to built-ins and rejects explicit extension/MCP tools.
  assert.deepEqual(resolve(inherited, undefined, "none"), ["read", "bash", "edit"]);
  assert.deepEqual(resolve(inherited, [], "none"), []);
  assert.deepEqual(resolve(inherited, ["read", "grep", "subagent"], "none"), ["read", "grep", "subagent"]);
  assert.deepEqual(resolve(inherited, ["-bash", "+subagent"], "none"), ["read", "edit", "subagent"]);
  assert.deepEqual(resolve(inherited, ["-codemode"], "none"), ["read", "bash", "edit"]);
  assert.throws(() => resolve(inherited, ["read", "codemode"], "none"), /unavailable: codemode/);
  assert.throws(() => resolve(inherited, ["mcp__browse__*"], "none"), /unavailable: mcp__browse__\*/);
  assert.throws(() => resolve(inherited, ["+codemode"], "none"), /unavailable: codemode/);
});

test("durations and elapsed badges are compact", () => {
  assert.deepEqual([750, 1_500, 59_960, 125_000, 3_599_000, 3_900_000].map(formatDuration), ["750ms", "1.5s", "1m", "2m 5s", "59m 59s", "1h 5m"]);
  assert.equal(__testing.elapsedBadge({ startedAt: 1_000 }, 6_000), "[⏱ 5s]");
  assert.equal(__testing.elapsedBadge({ startedAt: 1_000, timeoutMs: 120_000 }, 6_000), "[⏱ 5s / 2m]");
  assert.equal(__testing.elapsedBadge({ startedAt: 1_000, endedAt: 3_000 }, 60_000), "[⏱ 2s]");
});

test("the model-facing envelope keeps orchestration fields and excludes accounting details", () => {
  const result: any = {
    task: "done", label: "parallel-a", resumed: true, timeoutMs: 1000, exitCode: 0, model: "provider/model",
    contextWindow: 200_000, thinking: "high", stopReason: "stop", sessionFile: "/tmp/child.jsonl",
    toolActivity: [], messages: [], partialText: "finished", stderr: "", usage: usage(84_000, 0.25),
  };
  const output = modelFacingResult(result);
  assert.match(output, /^\[label=parallel-a status=done context=42%\/200k session=\/tmp\/child\.jsonl\]/);
  assert.match(envelope({ ...result, contextWindow: undefined }), /context=84k /);
  assert.doesNotMatch(envelope({ ...result, usage: usage(0) }), /context=/);
  assert.doesNotMatch(output, /model=|thinking=|turns=|cost=|timeoutMs=|resumed=|exit=/);
});

test("model-facing output is capped while scripts get it whole", () => {
  const text = "x".repeat(70_000);
  const result: any = {
    task: "large", resumed: false, exitCode: 0, toolActivity: [], partialText: "", stderr: "", usage: usage(0),
    messages: [{ role: "assistant", content: [{ type: "text", text }], stopReason: "stop" }],
  };
  const output = modelFacingResult(result);
  assert.ok(Buffer.byteLength(output) < 53_000);
  assert.match(output, /Output truncated/);
  assert.equal(structuredResult(result).output, text);
});
