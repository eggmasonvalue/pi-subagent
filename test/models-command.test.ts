import assert from "node:assert/strict";
import test from "node:test";
import type { Benchmarks } from "../extensions/subagent/benchmarks.ts";
import {
  analyzeBenchmarks,
  buildCurationPrompt,
  collectCandidates,
  formatRefreshSummary,
  openFileCommand,
  parseArgs,
  registerModelsCommand,
} from "../extensions/subagent/models-command.ts";
import { parsePolicy } from "../extensions/subagent/policy.ts";
import type { Fetch } from "../extensions/subagent/refresh-benchmarks.ts";

const model = (provider: string, id: string, thinkingLevelMap?: Record<string, string | null>, reasoning = true) =>
  ({ provider, id, reasoning, ...(thinkingLevelMap ? { thinkingLevelMap } : {}) }) as any;

const luna = model("github-copilot", "gpt-6-luna", { off: "none", minimal: null, low: "low", medium: "medium", high: "high", xhigh: "xhigh", max: "max" });
const terra = model("github-copilot", "gpt-6.1-terra", { off: "none", minimal: null, low: "low", medium: "medium", high: "high", xhigh: "xhigh", max: "max" });
const sol = model("github-copilot", "gpt-6.2-sol", { off: null, minimal: null, low: "low", medium: "medium", high: "high", xhigh: "xhigh", max: "max" });
const neon = model("github-copilot", "gemini-4-neon", { off: null, minimal: null, low: "low", medium: "medium", high: "high", xhigh: "xhigh", max: null });
const opus = model("github-copilot", "claude-opus-5.5", { off: null, minimal: null, low: "low", medium: "medium", high: "high", xhigh: "xhigh", max: "max" });
const directOpus = model("anthropic", "claude-opus-5.5", { off: null, minimal: null, low: "low", medium: "medium", high: "high", xhigh: "xhigh", max: "max" });

const aaPage = (slug: string, intelligence: number, cost: number) =>
  `"slug":"${slug}","artificialAnalysisIntelligenceIndex":${intelligence},"intelligenceIndexCostPerTask":{"cost":{"total":${cost}}}`;

const respond = (body: string, ok = true): ReturnType<Fetch> =>
  Promise.resolve({ ok, status: ok ? 200 : 404, statusText: ok ? "OK" : "Not Found", text: async () => body });

test("parseArgs distinguishes silent refresh, explicit models, and prose notes", () => {
  const available = [luna, terra, neon, opus, directOpus];
  const scoped = [{ model: opus }];

  assert.deepEqual(parseArgs("refresh-benchmarks", available, available, scoped), { mode: "refresh", extraModels: [], userNote: "" });
  assert.deepEqual(parseArgs("refresh-benchmarks gemini-4-neon", available, available, scoped), { mode: "refresh", extraModels: [neon], userNote: "" });

  // Natural language (including starting with "refresh") goes to interactive curation, not silent refresh.
  const proseRefresh = parseArgs("refresh my config and add gemini-4-neon", available, available, scoped);
  assert.equal(proseRefresh.mode, "curate");
  assert.deepEqual(proseRefresh.extraModels, [neon]);
  assert.equal(proseRefresh.userNote, "refresh my config and add gemini-4-neon");

  // Bare model ID prefers scoped match over another provider with the same model ID.
  const bare = parseArgs("claude-opus-5.5", available, available, scoped, "anthropic");
  assert.equal(bare.mode, "curate");
  assert.deepEqual(bare.extraModels, [opus]);
  assert.equal(bare.userNote, "");

  // Without scoped match, bare ID prefers the active provider.
  const active = parseArgs("claude-opus-5.5", available, available, [], "anthropic");
  assert.deepEqual(active.extraModels, [directOpus]);
});

test("analyzeBenchmarks separates global Pareto frontier, same-model waste, and cross-model dominance", () => {
  const policy = parsePolicy({
    defaultModel: "github-copilot/gpt-6.1-terra",
    defaultThinking: "high",
    models: {
      "github-copilot/gpt-6-luna": { thinking: ["medium", "high"], description: "Fast coding helper" },
      "github-copilot/gpt-6.1-terra": { thinking: ["medium", "high"] },
    },
  });
  const { candidates } = collectCandidates(policy, [luna, terra, opus], [{ model: opus }], []);
  const benchmarks: Benchmarks = {
    "github-copilot/gpt-6-luna": {
      off: { artificialAnalysis: { intelligence: 9.44, cost: 0.07 } },
      low: { artificialAnalysis: { intelligence: 9.67, cost: 0.0051 } },
      medium: { artificialAnalysis: { intelligence: 18.45, cost: 0.04 } },
      high: { artificialAnalysis: { intelligence: 21.48, cost: 0.07 } },
    },
    "github-copilot/gpt-6.1-terra": {
      low: { artificialAnalysis: { intelligence: 29.42, cost: 0.07 } },
      medium: { artificialAnalysis: { intelligence: 38.11, cost: 0.17 } },
      high: { artificialAnalysis: { intelligence: 42.54, cost: 0.26 } },
    },
    "github-copilot/claude-opus-5.5": {
      high: { artificialAnalysis: { intelligence: 51.79, cost: 3.46 } },
      max: { artificialAnalysis: { intelligence: 59.12, cost: 10.04 } },
    },
  };

  const analysis = analyzeBenchmarks(candidates, benchmarks);
  assert.deepEqual(
    analysis.frontier.map((point) => `${point.id}/${point.level}`),
    [
      "github-copilot/gpt-6-luna/low",
      "github-copilot/gpt-6-luna/medium",
      "github-copilot/gpt-6.1-terra/low",
      "github-copilot/gpt-6.1-terra/medium",
      "github-copilot/gpt-6.1-terra/high",
      "github-copilot/claude-opus-5.5/high",
      "github-copilot/claude-opus-5.5/max",
    ],
  );

  const lunaLevels = new Map(analysis.models[0].levels.map((level) => [level.level, level]));
  assert.equal(lunaLevels.get("off")?.status, "same-model-dominated");
  assert.equal(lunaLevels.get("off")?.dominatedBy?.level, "high");
  assert.equal(lunaLevels.get("high")?.status, "model-frontier");
  assert.equal(lunaLevels.get("high")?.dominatedBy?.id, "github-copilot/gpt-6.1-terra");
  assert.equal(lunaLevels.get("high")?.dominatedBy?.level, "low");
  assert.equal(lunaLevels.get("high")?.configured, true);
  assert.equal(lunaLevels.get("xhigh")?.status, "missing");
});

test("buildCurationPrompt includes frontier, per-model curves, stale models, and curation rules", () => {
  const policy = parsePolicy({
    models: {
      "github-copilot/gpt-6-luna": { thinking: ["medium"], description: "Fast handyman" },
      "github-copilot/retired": {},
    },
  });
  const { candidates, unknownConfigured } = collectCandidates(policy, [luna, neon], [{ model: neon }], []);
  const analysis = analyzeBenchmarks(candidates, {
    "github-copilot/gpt-6-luna": { medium: { artificialAnalysis: { intelligence: 18.45, cost: 0.04 } } },
    "github-copilot/gemini-4-neon": { xhigh: { artificialAnalysis: { intelligence: 61.55, cost: 6.44 } } },
  });
  const prompt = buildCurationPrompt({
    userSettingsFile: "/home/user/.pi/agent/settings.json",
    projectSettingsFile: "/repo/.pi/settings.json",
    cacheFile: "/home/user/.pi/agent/pi-subagent/benchmarks.json",
    chartFile: "/home/user/.pi/agent/pi-subagent/frontier.html",
    openChartCommand: "xdg-open '/home/user/.pi/agent/pi-subagent/frontier.html'",
    rawSubagent: { models: { "github-copilot/gpt-6-luna": { thinking: ["medium"] } } },
    issues: ['"github-copilot/retired" is not known to Pi.'],
    analysis,
    unknownConfigured,
    otherAvailable: [opus],
    userNote: "keep neon for OOD ideas",
  });

  assert.match(prompt, /Frontier chart artifact.*frontier\.html/);
  assert.match(prompt, /Open chart in browser: `xdg-open/);
  assert.match(prompt, /do NOT dump the raw benchmark scores as a wall of text/);
  assert.match(prompt, /Global Pareto frontier/);
  assert.match(prompt, /github-copilot\/gpt-6-luna\/medium \* — AA 18\.4, \$0\.04/);
  assert.match(prompt, /Current description: Fast handyman/);
  assert.match(prompt, /github-copilot\/retired \(not known to Pi\)/);
  assert.match(prompt, /Other available Pi models.*github-copilot\/claude-opus-5\.5/);
  assert.match(prompt, /## User note\nkeep neon for OOD ideas/);
  assert.match(prompt, /Do not edit `settings\.json` until the user confirms/);
  assert.match(prompt, /Do NOT invent, add, or rewrite `description` strings/);
  assert.match(prompt, /never repeat AA scores or costs/);
});

test("/subagent-models refresh-benchmarks updates benchmarks.json in-process using Pi's exact top effort", async () => {
  let command: any;
  let saved: Benchmarks | undefined;
  const sent: any[] = [];
  const notices: Array<[string, string | undefined]> = [];
  const statuses: Array<string | undefined> = [];

  const pages: Record<string, string> = {
    "gemini-4-neon-medium": aaPage("gemini-4-neon-medium", 54.91, 1.9),
    "gemini-4-neon": aaPage("gemini-4-neon", 61.55, 6.44),
  };
  const fetcher: Fetch = (url) => {
    const slug = url.split("/").pop() ?? "";
    return pages[slug] ? respond(pages[slug]) : respond("", false);
  };

  registerModelsCommand({
    on() {},
    getSettings: () => ({ subagent: { models: { "github-copilot/gemini-4-neon": { thinking: ["medium", "xhigh"] } } } }),
    registerCommand(_name: string, options: any) { command = options; },
    sendUserMessage: (...args: any[]) => sent.push(args),
  } as any, {
    fetcher,
    readBenchmarks: () => ({}),
    writeBenchmarks: (benchmarks) => { saved = benchmarks; },
  });

  await command.handler("refresh-benchmarks", {
    cwd: "/repo",
    hasUI: true,
    isIdle: () => true,
    scopedModels: [],
    modelRegistry: { getAll: () => [neon], getAvailable: () => [neon] },
    ui: {
      notify: (msg: string, level?: string) => notices.push([msg, level]),
      setStatus: (_key: string, text?: string) => statuses.push(text),
    },
  });

  assert.equal(sent.length, 0);
  assert.deepEqual(saved?.["github-copilot/gemini-4-neon"], {
    medium: { artificialAnalysis: { intelligence: 54.91, cost: 1.9 } },
    xhigh: { artificialAnalysis: { intelligence: 61.55, cost: 6.44 } },
  });
  assert.equal(notices[0][1], "info");
  assert.match(notices[0][0], /Refreshed 2 levels: 2 updated\./);
  assert.equal(statuses.at(-1), undefined);
});

test("/subagent-models probes all Pi-supported levels, saves benchmarks and chart, and hands off to the agent", async () => {
  let command: any;
  let sessionStart: any;
  let saved: Benchmarks | undefined;
  let savedChart: { file: string; data: any } | undefined;
  const sent: Array<[string, any]> = [];

  const pages: Record<string, string> = {
    "gpt-6-luna-low": aaPage("gpt-6-luna-low", 9.67, 0.0051),
    "gpt-6-luna-medium": aaPage("gpt-6-luna-medium", 18.45, 0.04),
    "gpt-6-luna": aaPage("gpt-6-luna", 27.86, 0.15),
    "gpt-6-2-sol-medium": aaPage("gpt-6-2-sol-medium", 52.43, 0.41),
    "gpt-6-2-sol": aaPage("gpt-6-2-sol", 57.26, 1.01),
  };
  const fetcher: Fetch = (url) => {
    const slug = url.split("/").pop() ?? "";
    return pages[slug] ? respond(pages[slug]) : respond("", false);
  };

  registerModelsCommand({
    on(event: string, fn: any) { if (event === "session_start") sessionStart = fn; },
    getSettings: () => ({ subagent: { models: { "github-copilot/gpt-6-luna": { thinking: ["medium"] } } } }),
    registerCommand(_name: string, options: any) { command = options; },
    sendUserMessage: (content: string, options?: any) => sent.push([content, options]),
  } as any, {
    fetcher,
    readBenchmarks: () => ({}),
    writeBenchmarks: (benchmarks) => { saved = benchmarks; },
    writeFrontierChart: (file, data) => { savedChart = { file, data }; },
    agentDir: () => "/agent",
    benchmarksPath: () => "/agent/pi-subagent/benchmarks.json",
    frontierChartPath: () => "/agent/pi-subagent/frontier.html",
  });

  const ctx = {
    cwd: "/repo",
    hasUI: true,
    isIdle: () => false,
    scopedModels: [{ model: sol }],
    modelRegistry: { getAll: () => [luna, sol, opus], getAvailable: () => [luna, sol, opus] },
    ui: { notify() {}, setStatus() {} },
  };
  sessionStart({}, ctx);

  // Argument completion suggests refresh-benchmarks on first token and preserves earlier tokens on subsequent ones.
  const firstCompletions = command.getArgumentCompletions("");
  assert.equal(firstCompletions[0].value, "refresh-benchmarks");
  assert.ok(firstCompletions.some((item: any) => item.value === "github-copilot/gpt-6-luna"));
  const secondCompletions = command.getArgumentCompletions("github-copilot/gpt-6-luna op");
  assert.deepEqual(secondCompletions, null);
  const thirdCompletions = command.getArgumentCompletions("github-copilot/gpt-6-luna claude");
  assert.deepEqual(thirdCompletions.map((item: any) => item.value), ["github-copilot/gpt-6-luna github-copilot/claude-opus-5.5"]);

  await command.handler("coding focus", ctx);

  assert.equal(saved?.["github-copilot/gpt-6-luna"]?.max?.artificialAnalysis?.intelligence, 27.86);
  assert.equal(saved?.["github-copilot/gpt-6.2-sol"]?.max?.artificialAnalysis?.intelligence, 57.26);
  assert.equal(savedChart?.file, "/agent/pi-subagent/frontier.html");
  assert.equal(savedChart?.data.models.length, 2);
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0][1], { deliverAs: "followUp" });
  assert.match(sent[0][0], /Frontier chart artifact.*\/agent\/pi-subagent\/frontier\.html/);
  assert.match(sent[0][0], /github-copilot\/gpt-6-luna\/low — AA 9\.7, \$0\.0051/);
  assert.match(sent[0][0], /github-copilot\/gpt-6\.2-sol\/max — AA 57\.3, \$1\.01/);
  assert.match(sent[0][0], /## User note\ncoding focus/);
});

test("/subagent-models prompts for models when neither policy nor enabledModels is set", async () => {
  let command: any;
  const sent: string[] = [];
  let prompted = 0;

  registerModelsCommand({
    on() {},
    getSettings: () => ({}),
    registerCommand(_name: string, options: any) { command = options; },
    sendUserMessage: (content: string) => sent.push(content),
  } as any, {
    fetcher: () => respond("", false),
    readBenchmarks: () => ({}),
    writeBenchmarks() {},
    agentDir: () => "/agent",
    benchmarksPath: () => "/agent/pi-subagent/benchmarks.json",
  });

  // Cancelling the prompt exits without sending a turn.
  await command.handler("", {
    cwd: "/repo",
    hasUI: true,
    isIdle: () => true,
    scopedModels: [],
    modelRegistry: { getAll: () => [luna], getAvailable: () => [luna] },
    ui: { notify() {}, setStatus() {}, input: async () => { prompted++; return undefined; } },
  });
  assert.equal(prompted, 1);
  assert.equal(sent.length, 0);

  // Submitting blank hands the available models with their Pi-supported levels to the agent.
  await command.handler("", {
    cwd: "/repo",
    hasUI: true,
    isIdle: () => true,
    scopedModels: [],
    modelRegistry: { getAll: () => [luna], getAvailable: () => [luna] },
    ui: { notify() {}, setStatus() {}, input: async () => "" },
  });
  assert.equal(sent.length, 1);
  assert.match(sent[0], /No candidate models probed yet/);
  assert.match(sent[0], /github-copilot\/gpt-6-luna \(off, low, medium, high, xhigh, max\)/);
});

test("openFileCommand formats cross-platform browser launch commands safely", () => {
  assert.equal(
    openFileCommand("C:\\Users\\O'Brien\\.pi\\frontier.html", "win32"),
    `powershell.exe -NoProfile -Command "Start-Process -FilePath 'C:\\Users\\O''Brien\\.pi\\frontier.html'"`,
  );
  assert.equal(openFileCommand("/tmp/frontier.html", "darwin"), "open '/tmp/frontier.html'");
  assert.equal(openFileCommand("/tmp/frontier.html", "linux"), "xdg-open '/tmp/frontier.html'");
});

test("formatRefreshSummary condenses counts and warnings", () => {
  assert.deepEqual(
    formatRefreshSummary({ benchmarks: {}, report: ["+ a", "= b"], warnings: [] }),
    { text: "Refreshed 2 levels: 1 updated, 1 unchanged.", level: "info" },
  );
  assert.deepEqual(
    formatRefreshSummary({ benchmarks: {}, report: ["! a"], warnings: ["Artificial Analysis a: no result"] }),
    { text: "Refreshed 1 level: 1 not found. Warnings: Artificial Analysis a: no result", level: "warning" },
  );
});
