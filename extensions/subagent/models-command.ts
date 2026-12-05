// /subagent-models: probes Pi's live model registry (exact supported thinking levels) and fresh
// Artificial Analysis benchmarks in-process, updates benchmarks.json, and hands the resulting
// Pareto frontier and per-model curves to the agent for human-in-the-loop curation.
// `/subagent-models refresh-benchmarks` updates benchmarks.json in-process without starting an agent turn.

import * as path from "node:path";
import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import { getSupportedThinkingLevels, type Model } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionContext, ScopedModel } from "@earendil-works/pi-coding-agent";
import { agentDir, type Benchmarks, benchmarksPath, formatCost, frontierChartPath, readBenchmarks, writeBenchmarks } from "./benchmarks.ts";
import { buildChartData, type FrontierChartData, writeFrontierChart } from "./frontier-chart.ts";
import { parsePolicy, type Policy, policyIssues } from "./policy.ts";
import { type Fetch, refresh, type RefreshResult, SOURCES, type Target } from "./refresh-benchmarks.ts";

const MAX_OTHER_MODELS = 40;
const REFRESH_SUBCOMMAND = "refresh-benchmarks";

const CURATION_INSTRUCTIONS = [
	"## How to work with the user",
	"1. **Present the data and your initial proposal visually in the frontier chart artifact—do NOT dump the raw benchmark scores as a wall of text in chat.**",
	"   - Form a concrete initial proposal (kept/added models, 1–3 non-redundant Pi-supported thinking levels per model, `defaultModel`, and `defaultThinking`).",
	'   - Update the `<script id="proposal" type="application/json">` block near the top of the frontier chart HTML file (between `<!-- PROPOSAL_START -->` and `<!-- PROPOSAL_END -->`) with your proposal JSON:',
	'     `{ "summary": "1–2 sentence rationale", "defaultModel": "provider/id", "defaultThinking": "level", "models": { "provider/id": { "thinking": ["level"] } } }` (only include `"description"` if copied verbatim from the user\'s existing `settings.json` or explicitly provided by the user).',
	"   - Open the chart in the user's browser using the open command listed above (and include the file path in chat in case opening fails).",
	"   - Keep your chat message to a crisp 3–5 bullet rationale of the proposal, then ask the user how they want to refine it. Do not edit `settings.json` until the user confirms.",
	"2. Separate the two decisions:",
	"   - **Models (qualitative + personal knowledge):** Within the same model family, globally dominated models/levels are strong prune candidates. Across families, never auto-drop a globally dominated model—ask whether the user wants it for non-benchmark traits (agency, OOD creativity, coding reliability, speed, or billing/quota model).",
	"   - **Thinking levels (benchmark-informed):** For each kept model, suggest 1–3 distinct, non-redundant tiers from its Pi-supported levels above (usually dropping same-model dominated levels). Note that AA `$` reflects pay-per-token API cost; on flat/per-request plans (e.g. Copilot), higher thinking trades latency and rate-limit budget rather than per-request multiplier.",
	"3. **Do NOT invent, add, or rewrite `description` strings.** `description` is a human-only escape hatch for qualitative tendencies benchmarks don't capture. Keep existing `description`s verbatim and omit `description` on newly added models unless the user explicitly gives you text to record (never repeat AA scores or costs in `description`—`subagent_models` already shows them).",
	'4. Agree on `defaultModel` and `defaultThinking`. If the user refines the proposal before confirming, update the `<script id="proposal">` block in the chart file too so it stays in sync.',
	'5. Once confirmed, edit only the `"subagent"` key in `settings.json` (preserving all other keys and valid JSON; use only Pi-supported thinking levels listed above), then remind the user to run `/reload` (`benchmarks.json` is already updated, so no second refresh is needed).',
].join("\n");

export type CandidateSource = "configured" | "enabledModels" | "requested";

export interface Candidate {
	id: string;
	model: Model<any>;
	supported: ThinkingLevel[];
	/** Explicitly configured thinking levels, or undefined when omitted / not configured. */
	configuredThinking?: ThinkingLevel[];
	inPolicy: boolean;
	description?: string;
	sources: CandidateSource[];
}

export interface ParsedArgs {
	mode: "refresh" | "curate";
	extraModels: Model<any>[];
	userNote: string;
}

export interface ScoredLevel {
	id: string;
	level: ThinkingLevel;
	intelligence: number;
	cost: number;
}

export interface LevelAnalysis {
	level: ThinkingLevel;
	configured: boolean;
	aa?: { intelligence?: number; cost?: number };
	status: "frontier" | "same-model-dominated" | "model-frontier" | "missing";
	dominatedBy?: ScoredLevel;
}

export interface ModelAnalysis {
	candidate: Candidate;
	levels: LevelAnalysis[];
}

export interface FrontierAnalysis {
	frontier: ScoredLevel[];
	models: ModelAnalysis[];
}

export interface ModelsCommandDeps {
	fetcher?: Fetch;
	readBenchmarks?: () => Benchmarks;
	writeBenchmarks?: (benchmarks: Benchmarks) => void;
	writeFrontierChart?: (file: string, data: FrontierChartData) => void;
	agentDir?: () => string;
	benchmarksPath?: () => string;
	frontierChartPath?: () => string;
}

export function openFileCommand(filePath: string, platform: NodeJS.Platform = process.platform): string {
	if (platform === "win32") return `powershell.exe -NoProfile -Command "Start-Process -FilePath '${filePath.replace(/'/g, "''")}'"`;
	const quoted = `'${filePath.replace(/'/g, "'\\''")}'`;
	return platform === "darwin" ? `open ${quoted}` : `xdg-open ${quoted}`;
}

const modelId = (model: Pick<Model<any>, "provider" | "id">): string => `${model.provider}/${model.id}`;
const trimPunctuation = (token: string): string => token.replace(/^[(["']+|[),;:"']+$/g, "");

function matchModels(
	tokens: readonly string[],
	available: readonly Model<any>[],
	all: readonly Model<any>[],
	scoped: readonly ScopedModel[],
	activeProvider?: string,
): { extraModels: Model<any>[]; hasUnmatched: boolean } {
	const byFullAvailable = new Map<string, Model<any>>();
	const byShortAvailable = new Map<string, Model<any>[]>();
	for (const model of available) {
		byFullAvailable.set(modelId(model).toLowerCase(), model);
		const key = model.id.toLowerCase();
		const list = byShortAvailable.get(key) ?? [];
		list.push(model);
		byShortAvailable.set(key, list);
	}
	const byFullAll = new Map<string, Model<any>>(all.map((model) => [modelId(model).toLowerCase(), model]));
	const scopedIds = new Set(scoped.map((entry) => modelId(entry.model).toLowerCase()));

	const extraModels: Model<any>[] = [];
	const seen = new Set<string>();
	let hasUnmatched = false;
	const add = (model: Model<any>) => {
		const key = modelId(model);
		if (seen.has(key)) return;
		seen.add(key);
		extraModels.push(model);
	};

	for (const raw of tokens) {
		const token = trimPunctuation(raw).toLowerCase();
		if (!token) continue;
		const exact = byFullAvailable.get(token) ?? byFullAll.get(token);
		if (exact) {
			add(exact);
			continue;
		}
		const shortMatches = byShortAvailable.get(token);
		if (shortMatches?.length) {
			const inScoped = shortMatches.filter((model) => scopedIds.has(modelId(model).toLowerCase()));
			const inActive = activeProvider ? shortMatches.filter((model) => model.provider === activeProvider) : [];
			for (const model of inScoped.length ? inScoped : inActive.length ? inActive : shortMatches) add(model);
			continue;
		}
		hasUnmatched = true;
	}
	return { extraModels, hasUnmatched };
}

/** Parse `/subagent-models ...` into mode (`refresh` vs `curate`), matched models, and any prose note. */
export function parseArgs(
	rawArgs: string,
	available: readonly Model<any>[],
	all: readonly Model<any>[],
	scoped: readonly ScopedModel[],
	activeProvider?: string,
): ParsedArgs {
	const trimmed = rawArgs.trim();
	const tokens = trimmed ? trimmed.split(/\s+/) : [];
	if (tokens[0]?.toLowerCase() === REFRESH_SUBCOMMAND) {
		const matched = matchModels(tokens.slice(1), available, all, scoped, activeProvider);
		// Only run silent refresh when the args are strictly "refresh-benchmarks" plus optional model IDs;
		// natural-language notes go to interactive curation.
		if (!matched.hasUnmatched) return { mode: "refresh", extraModels: matched.extraModels, userNote: "" };
		return { mode: "curate", extraModels: matched.extraModels, userNote: trimmed };
	}
	const matched = matchModels(tokens, available, all, scoped, activeProvider);
	return { mode: "curate", extraModels: matched.extraModels, userNote: matched.hasUnmatched ? trimmed : "" };
}

/** Collect deduplicated candidate models in priority order: configured policy, scoped models, then explicit args. */
export function collectCandidates(
	policy: Policy,
	all: readonly Model<any>[],
	scoped: readonly ScopedModel[],
	extraModels: readonly Model<any>[],
): { candidates: Candidate[]; unknownConfigured: string[] } {
	const byId = new Map<string, Model<any>>(all.map((model) => [modelId(model), model]));
	const candidates = new Map<string, Candidate>();
	const unknownConfigured: string[] = [];

	const upsert = (model: Model<any>, source: CandidateSource) => {
		const id = modelId(model);
		const existing = candidates.get(id);
		if (existing) {
			if (!existing.sources.includes(source)) existing.sources.push(source);
			return;
		}
		const entry = policy.models?.get(id);
		candidates.set(id, {
			id,
			model,
			supported: getSupportedThinkingLevels(model) as ThinkingLevel[],
			configuredThinking: entry?.thinking,
			inPolicy: Boolean(entry),
			description: entry?.description,
			sources: [source],
		});
	};

	for (const id of policy.models?.keys() ?? []) {
		const model = byId.get(id);
		if (model) upsert(model, "configured");
		else unknownConfigured.push(id);
	}
	for (const entry of scoped) upsert(entry.model, "enabledModels");
	for (const model of extraModels) upsert(model, "requested");

	return { candidates: [...candidates.values()], unknownConfigured };
}

// ── Pareto frontier analysis ─────────────────────────────────────────────────────────────────────

const dominates = (a: ScoredLevel, b: ScoredLevel): boolean =>
	a.cost <= b.cost && a.intelligence >= b.intelligence && (a.cost < b.cost || a.intelligence > b.intelligence);

function bestDominator(target: ScoredLevel, pool: readonly ScoredLevel[]): ScoredLevel | undefined {
	let best: ScoredLevel | undefined;
	for (const candidate of pool) {
		if (!dominates(candidate, target)) continue;
		if (!best || candidate.intelligence > best.intelligence || (candidate.intelligence === best.intelligence && candidate.cost < best.cost)) {
			best = candidate;
		}
	}
	return best;
}

/** Classify every Pi-supported level of each candidate against both its own model and the global Pareto frontier. */
export function analyzeBenchmarks(candidates: readonly Candidate[], benchmarks: Benchmarks): FrontierAnalysis {
	const allPoints: ScoredLevel[] = [];
	const byModel = new Map<string, ScoredLevel[]>();
	for (const candidate of candidates) {
		const list: ScoredLevel[] = [];
		for (const level of candidate.supported) {
			const aa = benchmarks[candidate.id]?.[level]?.artificialAnalysis;
			if (typeof aa?.intelligence === "number" && typeof aa?.cost === "number") {
				const point: ScoredLevel = {
					id: candidate.id,
					level,
					intelligence: aa.intelligence,
					cost: aa.cost,
				};
				list.push(point);
				allPoints.push(point);
			}
		}
		byModel.set(candidate.id, list);
	}

	const frontier: ScoredLevel[] = [];
	const models: ModelAnalysis[] = candidates.map((candidate) => {
		const sameModelPoints = byModel.get(candidate.id) ?? [];
		const levels: LevelAnalysis[] = candidate.supported.map((level) => {
			const configured = candidate.inPolicy && (!candidate.configuredThinking || candidate.configuredThinking.includes(level));
			const aa = benchmarks[candidate.id]?.[level]?.artificialAnalysis;
			const point = sameModelPoints.find((entry) => entry.level === level);
			if (!point) return { level, configured, aa, status: "missing" };
			const globalDominator = bestDominator(point, allPoints);
			if (!globalDominator) {
				frontier.push(point);
				return { level, configured, aa, status: "frontier" };
			}
			const sameModelDominator = bestDominator(point, sameModelPoints);
			if (sameModelDominator) return { level, configured, aa, status: "same-model-dominated", dominatedBy: sameModelDominator };
			return { level, configured, aa, status: "model-frontier", dominatedBy: globalDominator };
		});
		return { candidate, levels };
	});

	frontier.sort((a, b) => a.cost - b.cost || a.intelligence - b.intelligence);
	return { frontier, models };
}

// ── Prompt & status formatting ───────────────────────────────────────────────────────────────────

function formatScore(aa: { intelligence?: number; cost?: number }): string {
	const intelligence = typeof aa.intelligence === "number" ? `AA ${aa.intelligence.toFixed(1)}` : undefined;
	const cost = typeof aa.cost === "number" ? formatCost(aa.cost) : undefined;
	return [intelligence, cost].filter(Boolean).join(", ");
}

export interface CurationPromptInput {
	userSettingsFile: string;
	projectSettingsFile: string;
	cacheFile: string;
	chartFile?: string;
	openChartCommand?: string;
	rawSubagent: unknown;
	policyError?: string;
	issues: string[];
	analysis: FrontierAnalysis;
	unknownConfigured: string[];
	otherAvailable: Model<any>[];
	userNote: string;
}

export function buildCurationPrompt(input: CurationPromptInput): string {
	const lines: string[] = [
		"Configure Pi subagent models and thinking levels using the live Pi metadata and fresh Artificial Analysis benchmarks below.",
		"",
		`User settings: ${input.userSettingsFile}`,
		`Project settings (only if the user asks for a project override): ${input.projectSettingsFile}`,
		`Benchmark cache (already updated with all probed scores below): ${input.cacheFile}`,
	];
	if (input.chartFile) {
		lines.push(`Frontier chart artifact (already populated with all probed scores; edit its \`<script id="proposal">\` JSON block with your proposal and open it): ${input.chartFile}`);
		if (input.openChartCommand) lines.push(`Open chart in browser: \`${input.openChartCommand}\``);
	}

	if (input.policyError) {
		lines.push("", `Current subagent policy is invalid: ${input.policyError}`);
	} else if (input.rawSubagent === undefined) {
		lines.push("", "Current subagent policy: none (unrestricted).");
	} else {
		lines.push("", "Current subagent policy:", "```json", JSON.stringify(input.rawSubagent, null, 2), "```");
	}
	if (input.issues.length) lines.push("", "Current policy issues:", ...input.issues.map((issue) => `- ${issue}`));

	if (input.analysis.models.length > 0) {
		const configuredSet = new Set(
			input.analysis.models.flatMap(({ candidate, levels }) =>
				levels.filter((level) => level.configured).map((level) => `${candidate.id}/${level.level}`)),
		);
		lines.push("", "## Global Pareto frontier (AA intelligence / cost per task)");
		if (input.analysis.frontier.length === 0) {
			lines.push("- No candidate levels had both AA intelligence and cost data.");
		} else {
			for (const point of input.analysis.frontier) {
				const mark = configuredSet.has(`${point.id}/${point.level}`) ? " *" : "";
				lines.push(`- ${point.id}/${point.level}${mark} — ${formatScore(point)}`);
			}
		}

		lines.push("", "## Candidate models (Pi-supported thinking levels only; * = currently configured)");
		for (const { candidate, levels } of input.analysis.models) {
			lines.push("", `### ${candidate.id} [${candidate.sources.join(", ")}]`);
			if (candidate.description) lines.push(`Current description: ${candidate.description}`);
			for (const entry of levels) {
				const mark = entry.configured ? " *" : "";
				if (entry.status === "missing") {
					const partial = entry.aa ? formatScore(entry.aa) : "";
					lines.push(`- ${entry.level}${mark}: ${partial ? `${partial} (incomplete AA data)` : "no AA data"}`);
				} else if (entry.status === "frontier") {
					lines.push(`- ${entry.level}${mark}: ${formatScore(entry.aa!)} — frontier`);
				} else if (entry.status === "same-model-dominated") {
					lines.push(`- ${entry.level}${mark}: ${formatScore(entry.aa!)} — dominated by same-model ${entry.dominatedBy!.level} (${formatScore(entry.dominatedBy!)})`);
				} else {
					lines.push(`- ${entry.level}${mark}: ${formatScore(entry.aa!)} — model-frontier (globally behind ${entry.dominatedBy!.id}/${entry.dominatedBy!.level}: ${formatScore(entry.dominatedBy!)})`);
				}
			}
		}
	} else {
		lines.push("", "## No candidate models probed yet");
		lines.push("Neither `subagent.models` nor `enabledModels` is configured, and no model names were passed.");
		if (input.otherAvailable.length > 0) {
			lines.push("Available Pi models (with Pi-supported thinking levels):");
			for (const model of input.otherAvailable.slice(0, MAX_OTHER_MODELS)) {
				const levels = getSupportedThinkingLevels(model).join(", ");
				lines.push(`- ${modelId(model)} (${levels})`);
			}
			if (input.otherAvailable.length > MAX_OTHER_MODELS) {
				lines.push(`- ... and ${input.otherAvailable.length - MAX_OTHER_MODELS} more`);
			}
		}
	}

	if (input.unknownConfigured.length) {
		lines.push("", "## Unknown models currently in settings.json", ...input.unknownConfigured.map((id) => `- ${id} (not known to Pi)`));
	}

	if (input.analysis.models.length > 0 && input.otherAvailable.length > 0) {
		const shown = input.otherAvailable.slice(0, MAX_OTHER_MODELS).map(modelId);
		const extra = input.otherAvailable.length > MAX_OTHER_MODELS ? ` (+${input.otherAvailable.length - MAX_OTHER_MODELS} more)` : "";
		lines.push("", `Other available Pi models (run \`/subagent-models <model>\` to probe them): ${shown.join(", ")}${extra}`);
	}

	if (input.userNote) lines.push("", "## User note", input.userNote);

	lines.push("", CURATION_INSTRUCTIONS);

	return lines.join("\n");
}

export function formatRefreshSummary(result: RefreshResult): { text: string; level: "info" | "warning" } {
	let updated = 0;
	let unchanged = 0;
	let missing = 0;
	for (const line of result.report) {
		if (line.startsWith("+")) updated++;
		else if (line.startsWith("=")) unchanged++;
		else if (line.startsWith("!")) missing++;
	}
	const parts = [
		updated && `${updated} updated`,
		unchanged && `${unchanged} unchanged`,
		missing && `${missing} not found`,
	].filter(Boolean);
	const base = `Refreshed ${result.report.length} level${result.report.length === 1 ? "" : "s"}${parts.length ? `: ${parts.join(", ")}` : ""}.`;
	if (result.warnings.length === 0) return { text: base, level: "info" };
	const sample = result.warnings.slice(0, 3).join("; ");
	const more = result.warnings.length > 3 ? ` (+${result.warnings.length - 3} more)` : "";
	return { text: `${base} Warnings: ${sample}${more}`, level: "warning" };
}

// ── Command registration ─────────────────────────────────────────────────────────────────────────

export function registerModelsCommand(pi: ExtensionAPI, deps: ModelsCommandDeps = {}): void {
	const fetcher = deps.fetcher ?? fetch;
	const loadBenchmarks = deps.readBenchmarks ?? (() => readBenchmarks());
	const saveBenchmarks = deps.writeBenchmarks ?? ((benchmarks: Benchmarks) => writeBenchmarks(benchmarks));
	const saveChart = deps.writeFrontierChart ?? writeFrontierChart;
	const getAgentDir = deps.agentDir ?? agentDir;
	const getBenchmarksPath = deps.benchmarksPath ?? benchmarksPath;
	const getChartPath = deps.frontierChartPath ?? frontierChartPath;

	let latestCtx: ExtensionContext | undefined;
	pi.on("session_start", (_event, ctx) => {
		latestCtx = ctx;
	});

	pi.registerCommand("subagent-models", {
		description: "Configure subagent models and thinking levels from live benchmarks, or 'refresh-benchmarks' to update benchmarks.json only",
		getArgumentCompletions(prefix) {
			const match = prefix.match(/^(.*\s)?(\S*)$/);
			const head = match?.[1] ?? "";
			const token = (match?.[2] ?? "").toLowerCase();
			const used = new Set(head.trim().split(/\s+/).filter(Boolean).map((item) => item.toLowerCase()));
			const items: { value: string; label: string; description?: string }[] = [];

			if (!head && REFRESH_SUBCOMMAND.startsWith(token)) {
				items.push({ value: REFRESH_SUBCOMMAND, label: REFRESH_SUBCOMMAND, description: "Update benchmarks.json for configured models without starting an agent turn" });
			}
			const models = latestCtx?.modelRegistry.getAvailable() ?? [];
			for (const model of models) {
				const id = modelId(model);
				const lower = id.toLowerCase();
				if (used.has(lower)) continue;
				if (lower.startsWith(token) || model.id.toLowerCase().startsWith(token)) {
					items.push({ value: `${head}${id}`, label: id });
				}
			}
			return items.length ? items : null;
		},
		async handler(args, ctx) {
			latestCtx = ctx;
			const rawSubagent = (pi.getSettings() as { subagent?: unknown }).subagent;
			let policy: Policy = {};
			let policyError: string | undefined;
			try {
				policy = parsePolicy(rawSubagent);
			} catch (error) {
				policyError = error instanceof Error ? error.message : String(error);
			}

			const all = ctx.modelRegistry.getAll();
			const available = ctx.modelRegistry.getAvailable();
			let parsed = parseArgs(args, available, all, ctx.scopedModels, ctx.model?.provider);

			if (parsed.mode === "refresh") {
				if (policyError && parsed.extraModels.length === 0) {
					ctx.ui.notify(policyError, "error");
					return;
				}
				const byId = new Map<string, Model<any>>(all.map((model) => [modelId(model), model]));
				const targets: Target[] = [];
				const unknown: string[] = [];
				if (parsed.extraModels.length > 0) {
					for (const model of parsed.extraModels) {
						const id = modelId(model);
						const supported = getSupportedThinkingLevels(model) as ThinkingLevel[];
						const configured = policy.models?.get(id)?.thinking;
						const levels = configured ? supported.filter((level) => configured.includes(level)) : supported;
						if (levels.length) targets.push({ id, levels, topLevel: supported.at(-1) });
					}
				} else {
					for (const [id, entry] of policy.models ?? []) {
						const model = byId.get(id);
						if (!model) {
							unknown.push(id);
							continue;
						}
						const supported = getSupportedThinkingLevels(model) as ThinkingLevel[];
						const levels = entry.thinking ? supported.filter((level) => entry.thinking!.includes(level)) : supported;
						if (levels.length) targets.push({ id, levels, topLevel: supported.at(-1) });
					}
				}
				if (targets.length === 0) {
					const detail = unknown.length ? ` Unknown to Pi: ${unknown.join(", ")}.` : "";
					ctx.ui.notify(`No models to refresh.${detail} Run /subagent-models to configure them.`, "info");
					return;
				}

				ctx.ui.setStatus("subagent-models", "Refreshing subagent benchmarks...");
				try {
					const result = await refresh(targets, loadBenchmarks(), SOURCES, fetcher);
					saveBenchmarks(result.benchmarks);
					const summary = formatRefreshSummary(result);
					const suffix = unknown.length ? ` Skipped unknown: ${unknown.join(", ")}.` : "";
					ctx.ui.notify(`${summary.text}${suffix}`, unknown.length ? "warning" : summary.level);
				} finally {
					ctx.ui.setStatus("subagent-models", undefined);
				}
				return;
			}

			let { candidates, unknownConfigured } = collectCandidates(policy, all, ctx.scopedModels, parsed.extraModels);
			if (candidates.length === 0 && !parsed.userNote && ctx.hasUI) {
				const input = await ctx.ui.input(
					"Models to evaluate (leave blank to browse available models)",
					"e.g. gpt-6-luna, claude-opus-5.5, gemini-4-neon",
				);
				if (input === undefined) return;
				if (input.trim()) {
					const entered = matchModels(input.trim().split(/\s+/), available, all, ctx.scopedModels, ctx.model?.provider);
					parsed = { mode: "curate", extraModels: entered.extraModels, userNote: entered.hasUnmatched ? input.trim() : "" };
					({ candidates, unknownConfigured } = collectCandidates(policy, all, ctx.scopedModels, parsed.extraModels));
				}
			}

			let benchmarks = loadBenchmarks();
			if (candidates.length > 0) {
				const targets: Target[] = candidates
					.filter((candidate) => candidate.supported.length > 0)
					.map((candidate) => ({
						id: candidate.id,
						levels: candidate.supported,
						topLevel: candidate.supported.at(-1),
					}));
				ctx.ui.setStatus("subagent-models", `Fetching benchmarks for ${targets.length} model${targets.length === 1 ? "" : "s"}...`);
				try {
					const result = await refresh(targets, benchmarks, SOURCES, fetcher);
					benchmarks = result.benchmarks;
					saveBenchmarks(benchmarks);
				} finally {
					ctx.ui.setStatus("subagent-models", undefined);
				}
			}

			const analysis = analyzeBenchmarks(candidates, benchmarks);
			let chartFile: string | undefined;
			if (candidates.length > 0) {
				chartFile = getChartPath();
				saveChart(chartFile, buildChartData(analysis, policy));
			}

			const candidateIds = new Set(candidates.map((candidate) => candidate.id));
			const prompt = buildCurationPrompt({
				userSettingsFile: path.join(getAgentDir(), "settings.json"),
				projectSettingsFile: path.join(ctx.cwd, ".pi", "settings.json"),
				cacheFile: getBenchmarksPath(),
				chartFile,
				openChartCommand: chartFile ? openFileCommand(chartFile) : undefined,
				rawSubagent,
				policyError,
				issues: policyError ? [] : policyIssues(policy, ctx.modelRegistry),
				analysis,
				unknownConfigured,
				otherAvailable: available.filter((model) => !candidateIds.has(modelId(model))),
				userNote: parsed.userNote,
			});

			if (ctx.isIdle()) pi.sendUserMessage(prompt);
			else pi.sendUserMessage(prompt, { deliverAs: "followUp" });
		},
	});
}
