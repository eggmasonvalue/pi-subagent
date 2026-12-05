import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { artificialAnalysis, type Fetch, readTargets, refresh, slugsFor } from "../extensions/subagent/refresh-benchmarks.ts";

const respond = (body: string, ok = true): ReturnType<Fetch> =>
  Promise.resolve({ ok, status: ok ? 200 : 404, statusText: ok ? "OK" : "Not Found", text: async () => body });

const fetcher: Fetch = (url) => {
  if (url.endsWith("model-low")) return respond('"slug":"model-low","artificialAnalysisIntelligenceIndex":61.234,"intelligenceIndexCostPerTask":{"cost":{"total":0.00456}}');
  return respond("", false);
};

test("targets are the models in settings.json that list thinking levels", (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "pi-subagent-settings-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const file = path.join(directory, "settings.json");
  fs.writeFileSync(file, JSON.stringify({ theme: "dark", subagent: { models: { "provider/model": { thinking: ["low", "high"] }, "provider/unlisted": {} } } }));
  assert.deepEqual(readTargets(file), { targets: [{ id: "provider/model", levels: ["low", "high"] }], skipped: ["provider/unlisted"] });
});

test("a refresh updates found levels and keeps values it could not refresh", async () => {
  const previous = {
    "provider/model": {
      low: { artificialAnalysis: { intelligence: 1, custom: 7 } as any },
      high: { artificialAnalysis: { intelligence: 40 } },
    },
  };
  const { benchmarks, report, warnings } = await refresh(
    [{ id: "provider/model", levels: ["low", "high"] }],
    previous,
    [artificialAnalysis],
    fetcher,
  );

  assert.deepEqual(benchmarks["provider/model"].low, { artificialAnalysis: { intelligence: 61.23, cost: 0.0046, custom: 7 } });
  assert.deepEqual(benchmarks["provider/model"].high, { artificialAnalysis: { intelligence: 40 } });
  assert.equal(previous["provider/model"].low.artificialAnalysis.intelligence, 1, "the input is not mutated");
  assert.deepEqual(report, [
    "+ Artificial Analysis provider/model/low: intelligence 1 -> 61.23; cost missing -> 0.0046",
    "! Artificial Analysis provider/model/high: not found",
  ]);
  assert.equal(warnings.length, 1);
});

test("slug resolution maps each model's top effort to the bare slug and off to -non-reasoning", async () => {
  assert.deepEqual(slugsFor("gemini-4-neon", "xhigh", "xhigh"), ["gemini-4-neon-xhigh", "gemini-4-neon"]);
  assert.deepEqual(slugsFor("gemini-4-neon", "high", "xhigh"), ["gemini-4-neon-high"]);
  assert.deepEqual(slugsFor("gpt-6-luna", "off", "max"), ["gpt-6-luna-non-reasoning", "gpt-6-luna-off"]);
  assert.deepEqual(slugsFor("gpt-4o", "off", "off"), ["gpt-4o", "gpt-4o-non-reasoning", "gpt-4o-off"]);

  const pages: Record<string, string> = {
    "gemini-4-neon": '"slug":"gemini-4-neon","artificialAnalysisIntelligenceIndex":61.55,"intelligenceIndexCostPerTask":{"cost":{"total":6.44}}',
    "gpt-6-luna-non-reasoning": '"slug":"gpt-6-luna-non-reasoning","artificialAnalysisIntelligenceIndex":9.44,"intelligenceIndexCostPerTask":{"cost":{"total":0.07}}',
    "gpt-6-luna": '"slug":"gpt-6-luna","artificialAnalysisIntelligenceIndex":27.86,"intelligenceIndexCostPerTask":{"cost":{"total":0.15}}',
  };
  const liveFetcher: Fetch = (url) => {
    const slug = url.split("/").pop() ?? "";
    return pages[slug] ? respond(pages[slug]) : respond("", false);
  };

  const { benchmarks, report, warnings } = await refresh(
    [
      { id: "github-copilot/gemini-4-neon", levels: ["xhigh"], topLevel: "xhigh" },
      { id: "github-copilot/gpt-6-luna", levels: ["off", "max"], topLevel: "max" },
    ],
    {},
    [artificialAnalysis],
    liveFetcher,
  );

  assert.equal(warnings.length, 0);
  assert.deepEqual(benchmarks["github-copilot/gemini-4-neon"].xhigh, { artificialAnalysis: { intelligence: 61.55, cost: 6.44 } });
  assert.deepEqual(benchmarks["github-copilot/gpt-6-luna"].off, { artificialAnalysis: { intelligence: 9.44, cost: 0.07 } });
  assert.deepEqual(benchmarks["github-copilot/gpt-6-luna"].max, { artificialAnalysis: { intelligence: 27.86, cost: 0.15 } });
  assert.deepEqual(report.map((line) => line.split(":")[0]), [
    "+ Artificial Analysis github-copilot/gemini-4-neon/xhigh",
    "+ Artificial Analysis github-copilot/gpt-6-luna/off",
    "+ Artificial Analysis github-copilot/gpt-6-luna/max",
  ]);
});
