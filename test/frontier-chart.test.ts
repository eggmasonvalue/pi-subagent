import assert from "node:assert/strict";
import test from "node:test";
import { buildChartData, renderFrontierChart } from "../extensions/subagent/frontier-chart.ts";
import { analyzeBenchmarks, collectCandidates } from "../extensions/subagent/models-command.ts";
import { parsePolicy } from "../extensions/subagent/policy.ts";

const model = (provider: string, id: string, contextWindow: number, thinkingLevelMap?: Record<string, string | null>) =>
  ({ provider, id, reasoning: true, contextWindow, ...(thinkingLevelMap ? { thinkingLevelMap } : {}) }) as any;

test("renderFrontierChart produces valid standalone HTML/JS with editable proposal block and safe JSON", () => {
  const luna = model("github-copilot", "gpt-6-luna", 1_000_000, { off: "none", minimal: null, low: "low", medium: "medium", high: "high", xhigh: "xhigh", max: "max" });
  const terra = model("github-copilot", "gpt-6.1-terra", 1_100_000, { off: "none", minimal: null, low: "low", medium: "medium", high: "high", xhigh: "xhigh", max: "max" });
  const policy = parsePolicy({
    defaultModel: "github-copilot/gpt-6.1-terra",
    defaultThinking: "high",
    models: {
      "github-copilot/gpt-6-luna": { thinking: ["medium"], description: "Watch </script> safely" },
      "github-copilot/gpt-6.1-terra": { thinking: ["medium", "high"] },
    },
  });
  const { candidates } = collectCandidates(policy, [luna, terra], [], []);
  const analysis = analyzeBenchmarks(candidates, {
    "github-copilot/gpt-6-luna": {
      low: { artificialAnalysis: { intelligence: 9.67, cost: 0.0051 } },
      medium: { artificialAnalysis: { intelligence: 18.45, cost: 0.04 } },
    },
    "github-copilot/gpt-6.1-terra": {
      low: { artificialAnalysis: { intelligence: 29.42, cost: 0.07 } },
      medium: { artificialAnalysis: { intelligence: 38.11, cost: 0.17 } },
      high: { artificialAnalysis: { intelligence: 42.54, cost: 0.26 } },
    },
  });

  const data = buildChartData(analysis, policy, new Date("2026-12-05T00:00:00Z"));
  const html = renderFrontierChart(data);

  assert.match(html, /<!-- PROPOSAL_START -->\n<script id="proposal" type="application\/json">\n\{\}\n<\/script>\n<!-- PROPOSAL_END -->/);
  assert.doesNotMatch(html, /Watch <\/script> safely/, "raw </script> must be escaped inside embedded JSON");
  assert.match(html, /Watch \\u003c\/script> safely/);

  const embedded = html.match(/<script id="frontier-data" type="application\/json">([\s\S]*?)<\/script>/)?.[1];
  assert.ok(embedded);
  const parsed = JSON.parse(embedded);
  assert.equal(parsed.current.defaultModel, "github-copilot/gpt-6.1-terra");
  assert.equal(parsed.models[0].contextWindow, 1_000_000);
  assert.equal(parsed.frontier.length, 5);

  // Verify the inline browser script parses cleanly as valid JavaScript.
  const scriptMatches = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
  assert.equal(scriptMatches.length, 1);
  assert.doesNotThrow(() => new Function(scriptMatches[0][1]));
});
