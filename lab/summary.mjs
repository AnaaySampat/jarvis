// The results of one or more runs as one table: node lab/summary.mjs <folder with latest.json files>
import { readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";

const folder = resolve(process.argv[2] ?? join(import.meta.dirname,"results"));
const runs = readdirSync(folder,{recursive:true}).filter(f=>/(^|[\\/])latest\.json$/.test(f))
  .map(f=>JSON.parse(readFileSync(join(folder,f),"utf8")));
const rows = runs.flatMap(r=>r.scenarios).sort((a,b)=>a.verdict.localeCompare(b.verdict) || a.id.localeCompare(b.id));
const by = verdict => rows.filter(r=>r.verdict === verdict);
const checks = list => new Set(list.flatMap(r=>r.checks));
// A check counts as passed only when every scenario that claims it passed.
const bad = checks(rows.filter(r=>r.verdict !== "passed"));
const passed = [...checks(by("passed"))].filter(c=>!bad.has(c));
const cell = s => String(s).replaceAll("|","\\|").replace(/\s+/g," ").slice(0,300);

console.log(`## Lab: ${by("passed").length} passed, ${by("failed").length} failed, ${by("blocked").length} blocked\n`);
console.log(`${passed.length} checks passed, of ${checks(rows).size} these scenarios cover. An emulator pass is not a pass on a real phone.\n`);
console.log("| Scenario | Result | Seconds | Why |\n|---|---|---|---|");
for (const r of rows) console.log(`| ${r.id} | ${r.verdict} | ${Math.round(r.ms/1000)} | ${cell(r.failures.join(" · "))} |`);
