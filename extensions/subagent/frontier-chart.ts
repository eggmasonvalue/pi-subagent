// Self-contained interactive HTML/SVG scatter chart for /subagent-models.
// Plots every Pi-supported model/thinking level (log/linear cost vs. AA intelligence), draws the
// global Pareto frontier, and overlays the agent's proposal from the editable `<script id="proposal">`
// JSON block near the top of the file. Zero external dependencies; works offline.

import * as fs from "node:fs";
import * as path from "node:path";
import type { FrontierAnalysis } from "./models-command.ts";
import type { Policy } from "./policy.ts";

export interface ChartModelData {
	id: string;
	shortName: string;
	contextWindow?: number;
	sources: string[];
	inPolicy: boolean;
	description?: string;
	levels: {
		level: string;
		configured: boolean;
		intelligence?: number;
		cost?: number;
		status: "frontier" | "same-model-dominated" | "model-frontier" | "missing";
		dominatedBy?: { id: string; level: string; intelligence: number; cost: number };
	}[];
}

export interface FrontierChartData {
	generatedAt: string;
	current: {
		defaultModel?: string;
		defaultThinking?: string;
		models: Record<string, { thinking?: string[]; description?: string }>;
	};
	frontier: { id: string; level: string; intelligence: number; cost: number }[];
	models: ChartModelData[];
}

export function buildChartData(analysis: FrontierAnalysis, policy: Policy, now = new Date()): FrontierChartData {
	const currentModels: FrontierChartData["current"]["models"] = {};
	for (const [id, entry] of policy.models ?? []) {
		currentModels[id] = {
			...(entry.thinking ? { thinking: [...entry.thinking] } : {}),
			...(entry.description ? { description: entry.description } : {}),
		};
	}
	return {
		generatedAt: now.toISOString(),
		current: {
			...(policy.defaultModel ? { defaultModel: policy.defaultModel } : {}),
			...(policy.defaultThinking ? { defaultThinking: policy.defaultThinking } : {}),
			models: currentModels,
		},
		frontier: analysis.frontier.map(({ id, level, intelligence, cost }) => ({ id, level, intelligence, cost })),
		models: analysis.models.map(({ candidate, levels }) => ({
			id: candidate.id,
			shortName: candidate.id.split("/").pop() ?? candidate.id,
			...(typeof candidate.model.contextWindow === "number" && candidate.model.contextWindow > 0
				? { contextWindow: candidate.model.contextWindow }
				: {}),
			sources: [...candidate.sources],
			inPolicy: candidate.inPolicy,
			...(candidate.description ? { description: candidate.description } : {}),
			levels: levels.map((entry) => ({
				level: entry.level,
				configured: entry.configured,
				...(typeof entry.aa?.intelligence === "number" ? { intelligence: entry.aa.intelligence } : {}),
				...(typeof entry.aa?.cost === "number" ? { cost: entry.aa.cost } : {}),
				status: entry.status,
				...(entry.dominatedBy
					? {
						dominatedBy: {
							id: entry.dominatedBy.id,
							level: entry.dominatedBy.level,
							intelligence: entry.dominatedBy.intelligence,
							cost: entry.dominatedBy.cost,
						},
					}
					: {}),
			})),
		})),
	};
}

/** Escape `<` so embedded JSON can never close its enclosing `<script>` tag. */
const safeJson = (value: unknown): string => JSON.stringify(value).replace(/</g, "\\u003c");

/** Render a standalone interactive HTML chart with an editable proposal block at the top. */
export function renderFrontierChart(data: FrontierChartData): string {
	return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Pi Subagent — Model &amp; Thinking Frontier</title>
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&family=JetBrains+Mono:wght@400;500;600&display=swap" rel="stylesheet">
<!-- PROPOSAL_START -->
<script id="proposal" type="application/json">
{}
</script>
<!-- PROPOSAL_END -->
<script id="frontier-data" type="application/json">${safeJson(data)}</script>
<style>
:root {
  --bg: #0e1116;
  --surface: #161b22;
  --surface-2: #1d2430;
  --border: #2a3342;
  --text: #e6edf3;
  --muted: #8b949e;
  --accent: #f0b429;
  --good: #3fb950;
  --bad: #f85149;
  --grid: rgba(139, 148, 158, 0.16);
  --shadow: 0 12px 32px rgba(0, 0, 0, 0.45);
  --font-sans: "Inter", ui-sans-serif, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  --font-mono: "JetBrains Mono", ui-monospace, "Cascadia Code", SFMono-Regular, Menlo, Consolas, monospace;
}
@media (prefers-color-scheme: light) {
  :root {
    --bg: #f6f8fa;
    --surface: #ffffff;
    --surface-2: #f0f3f7;
    --border: #d0d7de;
    --text: #1f2328;
    --muted: #59636e;
    --accent: #b87400;
    --good: #1a7f37;
    --bad: #cf222e;
    --grid: rgba(89, 99, 110, 0.16);
    --shadow: 0 10px 28px rgba(31, 35, 40, 0.14);
  }
}
* { box-sizing: border-box; }
body {
  margin: 0;
  padding: 20px clamp(16px, 3vw, 36px) 48px;
  background: var(--bg);
  color: var(--text);
  font: 14px/1.5 var(--font-sans);
  -webkit-font-smoothing: antialiased;
  -moz-osx-font-smoothing: grayscale;
  text-rendering: optimizeLegibility;
}
.wrap { max-width: 1120px; margin: 0 auto; }
header { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: 12px; margin-bottom: 16px; }
h1 { margin: 0; font-size: 20px; font-weight: 600; letter-spacing: -0.02em; }
.subtitle { color: var(--muted); font-size: 13px; }
.toolbar {
  display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 10px;
  margin-bottom: 12px;
}
.btn-group { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
button, .chip {
  font: inherit; font-size: 12px; font-weight: 500; color: var(--text);
  background: var(--surface); border: 1px solid var(--border);
  border-radius: 6px; padding: 4px 10px; cursor: pointer;
  display: inline-flex; align-items: center; gap: 6px;
  transition: border-color .15s, opacity .15s, background .15s;
}
button:hover, .chip:hover { border-color: var(--muted); }
button.active { background: var(--surface-2); border-color: var(--accent); color: var(--accent); font-weight: 600; }
.chip.off { opacity: 0.42; }
.swatch { width: 9px; height: 9px; border-radius: 50%; flex: none; }
.panel {
  background: var(--surface); border: 1px solid var(--border);
  border-radius: 10px; padding: 14px 16px; margin-bottom: 16px;
}
.chart-box { position: relative; }
svg { display: block; width: 100%; height: auto; overflow: visible; }
.axis-label { fill: var(--muted); font-family: var(--font-sans); font-size: 11px; font-weight: 500; }
.tick-label { fill: var(--muted); font-family: var(--font-mono); font-size: 10.5px; font-variant-numeric: tabular-nums; }
.pt-label { font-family: var(--font-mono); font-size: 10.5px; font-weight: 500; paint-order: stroke; stroke: var(--surface); stroke-width: 3.5px; stroke-linejoin: round; pointer-events: none; }
.legend-row {
  display: flex; flex-wrap: wrap; gap: 14px; align-items: center;
  margin-top: 10px; padding-top: 10px; border-top: 1px solid var(--border);
  font-size: 12px; color: var(--muted);
}
.legend-item { display: inline-flex; align-items: center; gap: 6px; }
.dot { width: 10px; height: 10px; border-radius: 50%; display: inline-block; }
.dot.proposed { background: var(--text); box-shadow: 0 0 0 2px var(--surface), 0 0 0 3.5px var(--accent); }
.dot.dropped { border: 2px dashed var(--bad); background: transparent; }
.dot.other { background: var(--muted); opacity: 0.45; width: 8px; height: 8px; }
.line-sample { width: 18px; height: 0; border-top: 2px dashed var(--accent); display: inline-block; }
.tooltip {
  position: fixed; z-index: 20; pointer-events: none; opacity: 0;
  background: var(--surface-2); border: 1px solid var(--border);
  border-radius: 8px; padding: 9px 12px; box-shadow: var(--shadow);
  font-size: 12px; max-width: 320px; transition: opacity .08s;
}
.tooltip.show { opacity: 1; }
.tooltip .tt-title { font-weight: 600; margin-bottom: 3px; }
.tooltip .tt-meta { color: var(--muted); font-family: var(--font-mono); font-size: 11px; font-variant-numeric: tabular-nums; }
.tooltip .tt-note { margin-top: 4px; color: var(--text); }
.banner {
  border-left: 3px solid var(--accent); background: var(--surface-2);
  padding: 10px 14px; border-radius: 6px; margin-bottom: 14px;
}
.banner.error { border-left-color: var(--bad); color: var(--bad); }
.banner .defaults { margin-top: 6px; font-size: 12px; color: var(--muted); }
.banner code { font-family: var(--font-mono); font-size: 11.5px; color: var(--text); }
.cards { display: grid; grid-template-columns: repeat(auto-fill, minmax(300px, 1fr)); gap: 12px; }
.card {
  background: var(--surface-2); border: 1px solid var(--border);
  border-radius: 8px; padding: 12px 14px;
}
.card.removed { opacity: 0.65; border-style: dashed; }
.card-head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 6px 8px; margin-bottom: 6px; }
.card-title { font-weight: 600; letter-spacing: -0.01em; display: inline-flex; align-items: center; gap: 7px; }
.card-provider { font-size: 11px; color: var(--muted); font-weight: 500; }
.badge {
  font-size: 11px; font-weight: 500; padding: 1px 7px; border-radius: 999px;
  border: 1px solid var(--border); color: var(--muted); white-space: nowrap;
}
.badge.add { color: var(--good); border-color: var(--good); }
.badge.drop { color: var(--bad); border-color: var(--bad); }
.badge.def { color: var(--accent); border-color: var(--accent); }
.desc { margin: 4px 0 8px; font-size: 13px; color: var(--muted); }
.pills { display: flex; flex-wrap: wrap; gap: 6px; }
.pill {
  font-family: var(--font-mono); font-size: 11.5px; font-variant-numeric: tabular-nums;
  padding: 2px 8px; border-radius: 6px; border: 1px solid var(--border);
  background: var(--surface);
}
.pill.add { border-color: var(--good); color: var(--good); }
.pill.drop { border-color: var(--bad); color: var(--bad); text-decoration: line-through; opacity: 0.8; }
.pill.def { border-color: var(--accent); font-weight: 600; }
details summary { cursor: pointer; font-weight: 600; color: var(--muted); user-select: none; }
table { width: 100%; border-collapse: collapse; margin-top: 10px; font-size: 12px; font-variant-numeric: tabular-nums; }
th, td { text-align: left; padding: 6px 8px; border-bottom: 1px solid var(--border); }
th { color: var(--muted); font-weight: 600; }
</style>
</head>
<body>
<div class="wrap">
  <header>
    <div>
      <h1>Pi Subagent — Model &amp; Thinking Frontier</h1>
      <div class="subtitle" id="subtitle"></div>
    </div>
    <div class="btn-group">
      <button id="scale-log" class="active" type="button">Log cost</button>
      <button id="scale-lin" type="button">Linear cost</button>
      <button id="toggle-labels" type="button">All labels</button>
      <button id="filter-all" type="button">All models</button>
      <button id="filter-proposed" type="button" style="display:none">Proposed only</button>
    </div>
  </header>

  <div class="toolbar"><div class="btn-group" id="model-chips"></div></div>

  <div class="panel chart-box">
    <svg id="chart" viewBox="0 0 960 470" role="img" aria-label="Cost vs Artificial Analysis intelligence scatter plot"></svg>
    <div class="legend-row" id="legend"></div>
  </div>

  <div class="panel" id="proposal-panel"></div>

  <div class="panel">
    <details>
      <summary>All probed models &amp; thinking levels</summary>
      <div id="raw-table"></div>
    </details>
  </div>
</div>
<div class="tooltip" id="tooltip"></div>
<script>
(() => {
  const LIGHT_PALETTE = ["#0284c7", "#059669", "#db2777", "#7c3aed", "#ea580c", "#0d9488", "#b45309", "#dc2626"];
  const DARK_PALETTE = ["#38bdf8", "#34d399", "#f472b6", "#a78bfa", "#fb923c", "#2dd4bf", "#facc15", "#f87171"];
  const PALETTE = window.matchMedia && window.matchMedia("(prefers-color-scheme: light)").matches ? LIGHT_PALETTE : DARK_PALETTE;
  const LEVEL_SHORT = { off: "off", minimal: "min", low: "low", medium: "med", high: "high", xhigh: "xhigh", max: "max" };
  const data = JSON.parse(document.getElementById("frontier-data").textContent || "{}");
  let proposal = null;
  let proposalError = null;
  try {
    const raw = (document.getElementById("proposal").textContent || "").trim();
    const parsed = raw ? JSON.parse(raw) : {};
    if (parsed && typeof parsed === "object" && parsed.models && Object.keys(parsed.models).length > 0) proposal = parsed;
  } catch (err) {
    proposalError = err instanceof Error ? err.message : String(err);
  }

  const fmtCost = (c) => "$" + (c < 0.01 ? c.toFixed(4) : c.toFixed(2));
  const fmtCtx = (n) => !n ? "" : n < 1e6 ? Math.round(n / 1e3) + "k ctx" : (n / 1e6).toFixed(1).replace(/\\.0$/, "") + "M ctx";
  const colorOf = new Map(data.models.map((m, i) => [m.id, PALETTE[i % PALETTE.length]]));
  const visible = new Set(data.models.map((m) => m.id));
  let scaleMode = "log";
  let showAllLabels = false;

  const isProposed = (id, level) => {
    const entry = proposal?.models?.[id];
    if (!entry) return false;
    return !Array.isArray(entry.thinking) || entry.thinking.includes(level);
  };
  const isDefault = (id, level) => {
    const dm = proposal ? proposal.defaultModel : data.current.defaultModel;
    const dt = proposal ? proposal.defaultThinking : data.current.defaultThinking;
    return dm === id && dt === level;
  };
  const isHighlighted = (id, level, configured) => proposal ? isProposed(id, level) : configured;

  const el = (tag, attrs = {}, text = "") => {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
    if (text) node.textContent = text;
    return node;
  };
  const svgEl = (tag, attrs = {}, text = "") => {
    const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
    if (text) node.textContent = text;
    return node;
  };

  const subtitle = document.getElementById("subtitle");
  subtitle.textContent = data.models.length + " candidate models · " + data.frontier.length + " global Pareto frontier points" + (proposal ? " · showing agent proposal" : " · showing current settings");

  const filterProposedBtn = document.getElementById("filter-proposed");
  if (proposal) filterProposedBtn.style.display = "";

  const chipsEl = document.getElementById("model-chips");
  const renderChips = () => {
    chipsEl.innerHTML = "";
    for (const m of data.models) {
      const chip = el("button", { type: "button", class: "chip" + (visible.has(m.id) ? "" : " off") });
      chip.append(el("span", { class: "swatch", style: "background:" + colorOf.get(m.id) }));
      chip.append(document.createTextNode(m.shortName));
      if (proposal?.models?.[m.id]) chip.append(el("span", { class: "badge add" }, "proposed"));
      else if (m.inPolicy) chip.append(el("span", { class: "badge" }, "current"));
      chip.onclick = () => {
        if (visible.has(m.id) && visible.size > 1) visible.delete(m.id);
        else visible.add(m.id);
        renderChips();
        renderChart();
      };
      chipsEl.append(chip);
    }
  };

  const tooltip = document.getElementById("tooltip");
  const showTip = (ev, m, lv) => {
    tooltip.innerHTML = "";
    const ctx = fmtCtx(m.contextWindow);
    tooltip.append(el("div", { class: "tt-title" }, m.id + " / " + lv.level + (ctx ? " (" + ctx + ")" : "")));
    tooltip.append(el("div", { class: "tt-meta" }, "AA Intelligence " + lv.intelligence.toFixed(1) + " · " + fmtCost(lv.cost) + " / task"));
    const statusText = lv.status === "frontier"
      ? "On the global Pareto frontier"
      : lv.status === "same-model-dominated"
        ? "Dominated by same-model " + lv.dominatedBy.level + " (" + lv.dominatedBy.intelligence.toFixed(1) + ", " + fmtCost(lv.dominatedBy.cost) + ")"
        : "Model-frontier · behind " + lv.dominatedBy.id.split("/").pop() + "/" + lv.dominatedBy.level + " (" + lv.dominatedBy.intelligence.toFixed(1) + ", " + fmtCost(lv.dominatedBy.cost) + ")";
    tooltip.append(el("div", { class: "tt-note" }, statusText));
    const tags = [];
    if (isDefault(m.id, lv.level)) tags.push(proposal ? "Proposed default" : "Current default");
    if (proposal) {
      const p = isProposed(m.id, lv.level);
      if (p && lv.configured) tags.push("Kept");
      else if (p && !lv.configured) tags.push("Proposed (+add)");
      else if (!p && lv.configured) tags.push("Current (-remove)");
    } else if (lv.configured) tags.push("Currently configured");
    if (tags.length) tooltip.append(el("div", { class: "tt-meta", style: "margin-top:4px" }, tags.join(" · ")));
    tooltip.classList.add("show");
    moveTip(ev);
  };
  const moveTip = (ev) => {
    const pad = 14;
    const x = Math.min(window.innerWidth - tooltip.offsetWidth - pad, ev.clientX + pad);
    const y = Math.min(window.innerHeight - tooltip.offsetHeight - pad, ev.clientY + pad);
    tooltip.style.left = Math.max(pad, x) + "px";
    tooltip.style.top = Math.max(pad, y) + "px";
  };
  const hideTip = () => tooltip.classList.remove("show");

  const svg = document.getElementById("chart");
  const renderChart = () => {
    svg.innerHTML = "";
    const W = 960, H = 470, pad = { top: 24, right: 32, bottom: 52, left: 58 };
    const pw = W - pad.left - pad.right, ph = H - pad.top - pad.bottom;

    const shownModels = data.models.filter((m) => visible.has(m.id));
    const points = [];
    for (const m of shownModels) {
      for (const lv of m.levels) {
        if (typeof lv.intelligence === "number" && typeof lv.cost === "number") points.push({ m, lv });
      }
    }
    if (points.length === 0) {
      svg.append(svgEl("text", { x: W / 2, y: H / 2, "text-anchor": "middle", class: "axis-label" }, "No scored levels to plot."));
      return;
    }

    const costs = points.map((p) => p.lv.cost);
    const positiveCosts = costs.filter((c) => c > 0);
    const useLog = scaleMode === "log" && positiveCosts.length > 0;
    const minC = useLog ? Math.min(...positiveCosts) * 0.72 : 0;
    const maxC = Math.max(...costs) * (useLog ? 1.35 : 1.08);
    const minI = Math.max(0, Math.floor((Math.min(...points.map((p) => p.lv.intelligence)) - 4) / 5) * 5);
    const maxI = Math.min(100, Math.ceil((Math.max(...points.map((p) => p.lv.intelligence)) + 4) / 5) * 5);

    const xOf = (c) => {
      if (!useLog) return pad.left + ((c - minC) / Math.max(1e-9, maxC - minC)) * pw;
      const safe = Math.max(minC, c);
      return pad.left + ((Math.log10(safe) - Math.log10(minC)) / Math.max(1e-9, Math.log10(maxC) - Math.log10(minC))) * pw;
    };
    const yOf = (iq) => pad.top + ph - ((iq - minI) / Math.max(1, maxI - minI)) * ph;

    // Gridlines & Y ticks
    const yStep = maxI - minI <= 25 ? 5 : 10;
    for (let v = minI; v <= maxI; v += yStep) {
      const y = yOf(v);
      svg.append(svgEl("line", { x1: pad.left, x2: W - pad.right, y1: y, y2: y, stroke: "var(--grid)" }));
      svg.append(svgEl("text", { x: pad.left - 8, y: y + 4, "text-anchor": "end", class: "tick-label" }, String(v)));
    }

    // X ticks
    const xTicks = [];
    if (useLog) {
      const loExp = Math.floor(Math.log10(minC));
      const hiExp = Math.ceil(Math.log10(maxC));
      for (let e = loExp; e <= hiExp; e++) {
        for (const mult of [1, 2, 5]) {
          const v = mult * Math.pow(10, e);
          if (v >= minC * 0.99 && v <= maxC * 1.01) xTicks.push(v);
        }
      }
    } else {
      for (let i = 0; i <= 5; i++) xTicks.push(minC + ((maxC - minC) * i) / 5);
    }
    for (const v of xTicks) {
      const x = xOf(v);
      svg.append(svgEl("line", { x1: x, x2: x, y1: pad.top, y2: pad.top + ph, stroke: "var(--grid)" }));
      svg.append(svgEl("text", { x, y: pad.top + ph + 18, "text-anchor": "middle", class: "tick-label" }, fmtCost(v)));
    }

    // Axis titles
    svg.append(svgEl("text", { x: pad.left + pw / 2, y: H - 10, "text-anchor": "middle", class: "axis-label" }, "Cost per AA benchmark task (" + (useLog ? "log scale" : "linear scale") + ")"));
    svg.append(svgEl("text", { x: 16, y: pad.top + ph / 2, "text-anchor": "middle", transform: "rotate(-90 16 " + (pad.top + ph / 2) + ")", class: "axis-label" }, "AA Intelligence Index (higher is better)"));

    // Global Pareto frontier line (restricted to visible points)
    const visFrontier = data.frontier.filter((f) => visible.has(f.id));
    if (visFrontier.length >= 2) {
      const d = visFrontier.map((f, i) => (i ? "L" : "M") + xOf(f.cost).toFixed(1) + "," + yOf(f.intelligence).toFixed(1)).join(" ");
      svg.append(svgEl("path", { d, fill: "none", stroke: "var(--accent)", "stroke-width": 2, "stroke-dasharray": "6 4", opacity: 0.9 }));
    }

    // Per-model thinking trajectories
    for (const m of shownModels) {
      const scored = m.levels.filter((lv) => typeof lv.intelligence === "number" && typeof lv.cost === "number");
      if (scored.length < 2) continue;
      const d = scored.map((lv, i) => (i ? "L" : "M") + xOf(lv.cost).toFixed(1) + "," + yOf(lv.intelligence).toFixed(1)).join(" ");
      svg.append(svgEl("path", { d, fill: "none", stroke: colorOf.get(m.id), "stroke-width": 1.6, opacity: 0.45 }));
    }

    // Points (draw unselected first, highlighted on top)
    const ordered = [...points].sort((a, b) => Number(isHighlighted(a.m.id, a.lv.level, a.lv.configured)) - Number(isHighlighted(b.m.id, b.lv.level, b.lv.configured)));
    const labels = [];
    for (const { m, lv } of ordered) {
      const cx = xOf(lv.cost), cy = yOf(lv.intelligence), color = colorOf.get(m.id);
      const hi = isHighlighted(m.id, lv.level, lv.configured);
      const dropped = Boolean(proposal && lv.configured && !isProposed(m.id, lv.level));
      const def = isDefault(m.id, lv.level);

      const g = svgEl("g", { style: "cursor:pointer" });
      if (def) g.append(svgEl("circle", { cx, cy, r: 11.5, fill: "none", stroke: "var(--accent)", "stroke-width": 2 }));
      if (dropped) {
        g.append(svgEl("circle", { cx, cy, r: 6.5, fill: "var(--surface)", stroke: "var(--bad)", "stroke-width": 2, "stroke-dasharray": "3 2" }));
      } else if (hi) {
        g.append(svgEl("circle", { cx, cy, r: 7, fill: color, stroke: "var(--text)", "stroke-width": 2 }));
      } else {
        g.append(svgEl("circle", { cx, cy, r: 4.5, fill: color, opacity: 0.52 }));
      }
      g.onmouseenter = (ev) => showTip(ev, m, lv);
      g.onmousemove = moveTip;
      g.onmouseleave = hideTip;
      svg.append(g);

      if (showAllLabels || hi || dropped || (!proposal && lv.status === "frontier")) {
        labels.push({
          x: cx + (cx > W - 150 ? -10 : 10),
          y: cy + 4,
          anchor: cx > W - 150 ? "end" : "start",
          text: m.shortName + "/" + (LEVEL_SHORT[lv.level] || lv.level) + (def ? " ★" : dropped ? " −" : ""),
          color: dropped ? "var(--bad)" : hi ? color : "var(--muted)",
          priority: hi ? 1 : 0,
        });
      }
    }

    // Light greedy vertical de-overlap for labels
    labels.sort((a, b) => a.y - b.y);
    for (let i = 1; i < labels.length; i++) {
      for (let j = 0; j < i; j++) {
        if (Math.abs(labels[i].x - labels[j].x) < 110 && Math.abs(labels[i].y - labels[j].y) < 13) {
          labels[i].y = labels[j].y + 13;
        }
      }
    }
    for (const lb of labels) {
      svg.append(svgEl("text", { x: lb.x, y: Math.min(pad.top + ph - 2, lb.y), "text-anchor": lb.anchor, fill: lb.color, class: "pt-label" }, lb.text));
    }
  };

  const renderLegend = () => {
    const leg = document.getElementById("legend");
    leg.innerHTML = "";
    const addItem = (node, label) => {
      const span = el("span", { class: "legend-item" });
      span.append(node, document.createTextNode(label));
      leg.append(span);
    };
    addItem(el("span", { class: "line-sample" }), "Global Pareto frontier");
    addItem(el("span", { class: "dot proposed" }), proposal ? "Proposed (★ = default)" : "Currently configured (★ = default)");
    if (proposal) addItem(el("span", { class: "dot dropped" }), "Current (removed in proposal)");
    addItem(el("span", { class: "dot other" }), "Other Pi-supported levels");
  };

  const renderProposal = () => {
    const box = document.getElementById("proposal-panel");
    box.innerHTML = "";
    if (proposalError) {
      box.append(el("div", { class: "banner error" }, "Could not parse proposal JSON: " + proposalError));
      return;
    }
    const heading = el("h2", { style: "margin:0 0 10px;font-size:15px" }, proposal ? "Proposed subagent configuration" : "Current subagent configuration");
    box.append(heading);

    const active = proposal || data.current;
    const banner = el("div", { class: "banner" });
    banner.append(el("div", {}, proposal?.summary || (proposal ? "Review the proposed models, thinking levels, and per-model descriptions below." : "No proposal written yet — showing your current settings.json policy.")));
    const defs = el("div", { class: "defaults" });
    const dm = active.defaultModel || "(unset)", dt = active.defaultThinking || "(unset)";
    defs.append("Defaults: ", el("code", {}, dm), " · thinking ", el("code", {}, dt));
    if (proposal && (data.current.defaultModel !== proposal.defaultModel || data.current.defaultThinking !== proposal.defaultThinking)) {
      defs.append(" (was ", el("code", {}, (data.current.defaultModel || "unset") + " / " + (data.current.defaultThinking || "unset")), ")");
    }
    banner.append(defs);
    box.append(banner);

    const cards = el("div", { class: "cards" });
    const byId = new Map(data.models.map((m) => [m.id, m]));
    const activeIds = Object.keys(active.models || {});
    const removedIds = proposal ? Object.keys(data.current.models || {}).filter((id) => !proposal.models[id]) : [];

    for (const id of [...activeIds, ...removedIds]) {
      const removed = removedIds.includes(id);
      const entry = removed ? data.current.models[id] : active.models[id];
      const cur = data.current.models?.[id];
      const meta = byId.get(id);
      const card = el("div", { class: "card" + (removed ? " removed" : "") });

      const head = el("div", { class: "card-head" });
      const title = el("span", { class: "card-title" });
      if (colorOf.has(id)) title.append(el("span", { class: "swatch", style: "background:" + colorOf.get(id) }));
      const slash = id.indexOf("/");
      if (slash > 0) {
        title.append(document.createTextNode(id.slice(slash + 1)), el("span", { class: "card-provider" }, id.slice(0, slash)));
      } else {
        title.append(document.createTextNode(id));
      }
      head.append(title);

      const badges = el("span", { class: "btn-group" });
      if (meta?.contextWindow) badges.append(el("span", { class: "badge" }, fmtCtx(meta.contextWindow)));
      if (removed) badges.append(el("span", { class: "badge drop" }, "removed"));
      else if (proposal && !cur) badges.append(el("span", { class: "badge add" }, "added"));
      else if (proposal) badges.append(el("span", { class: "badge" }, "kept"));
      if (!removed && active.defaultModel === id) badges.append(el("span", { class: "badge def" }, "default"));
      head.append(badges);
      card.append(head);

      if (entry?.description) card.append(el("div", { class: "desc" }, entry.description));

      const pills = el("div", { class: "pills" });
      const chosen = Array.isArray(entry?.thinking) ? entry.thinking : (meta ? meta.levels.map((l) => l.level) : []);
      const curLevels = Array.isArray(cur?.thinking) ? cur.thinking : (cur && meta ? meta.levels.map((l) => l.level) : []);
      const allLevels = removed ? curLevels : [...new Set([...chosen, ...(proposal ? curLevels : [])])];
      for (const lvName of allLevels) {
        const score = meta?.levels.find((l) => l.level === lvName);
        const text = lvName + (typeof score?.intelligence === "number" && typeof score?.cost === "number" ? " (" + score.intelligence.toFixed(1) + ", " + fmtCost(score.cost) + ")" : "");
        const droppedLv = removed || (proposal && !chosen.includes(lvName));
        const addedLv = !removed && proposal && chosen.includes(lvName) && !curLevels.includes(lvName);
        const defLv = !droppedLv && isDefault(id, lvName);
        const cls = "pill" + (droppedLv ? " drop" : addedLv ? " add" : "") + (defLv ? " def" : "");
        pills.append(el("span", { class: cls }, (addedLv ? "+ " : droppedLv ? "− " : "") + text));
      }
      card.append(pills);
      cards.append(card);
    }
    if (!activeIds.length && !removedIds.length) {
      box.append(el("div", { class: "subtitle" }, "No models configured yet."));
    } else {
      box.append(cards);
    }
  };

  const renderRawTable = () => {
    const wrap = document.getElementById("raw-table");
    const table = el("table");
    const thead = el("thead");
    const tr = el("tr");
    for (const h of ["Model", "Level", "AA Intelligence", "Cost / task", "Status"]) tr.append(el("th", {}, h));
    thead.append(tr);
    table.append(thead);
    const tbody = el("tbody");
    for (const m of data.models) {
      for (const lv of m.levels) {
        const row = el("tr");
        row.append(
          el("td", {}, m.id),
          el("td", {}, lv.level + (lv.configured ? " *" : "")),
          el("td", {}, typeof lv.intelligence === "number" ? lv.intelligence.toFixed(1) : "—"),
          el("td", {}, typeof lv.cost === "number" ? fmtCost(lv.cost) : "—"),
          el("td", {}, lv.status === "frontier" ? "Pareto frontier" : lv.status === "missing" ? "No AA data" : lv.status === "same-model-dominated" ? "Behind same-model " + lv.dominatedBy.level : "Behind " + lv.dominatedBy.id.split("/").pop() + "/" + lv.dominatedBy.level),
        );
        tbody.append(row);
      }
    }
    table.append(tbody);
    wrap.innerHTML = "";
    wrap.append(table);
  };

  document.getElementById("scale-log").onclick = () => {
    scaleMode = "log";
    document.getElementById("scale-log").classList.add("active");
    document.getElementById("scale-lin").classList.remove("active");
    renderChart();
  };
  document.getElementById("scale-lin").onclick = () => {
    scaleMode = "lin";
    document.getElementById("scale-lin").classList.add("active");
    document.getElementById("scale-log").classList.remove("active");
    renderChart();
  };
  document.getElementById("toggle-labels").onclick = (ev) => {
    showAllLabels = !showAllLabels;
    ev.currentTarget.classList.toggle("active", showAllLabels);
    renderChart();
  };
  document.getElementById("filter-all").onclick = () => {
    for (const m of data.models) visible.add(m.id);
    renderChips();
    renderChart();
  };
  filterProposedBtn.onclick = () => {
    if (!proposal) return;
    visible.clear();
    for (const id of Object.keys(proposal.models)) if (colorOf.has(id)) visible.add(id);
    if (visible.size === 0) for (const m of data.models) visible.add(m.id);
    renderChips();
    renderChart();
  };

  renderChips();
  renderLegend();
  renderChart();
  renderProposal();
  renderRawTable();
})();
</script>
</body>
</html>
`;
}

export function writeFrontierChart(file: string, data: FrontierChartData): void {
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.writeFileSync(file, renderFrontierChart(data), "utf8");
}
