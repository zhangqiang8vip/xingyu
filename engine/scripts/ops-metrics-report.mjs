#!/usr/bin/env node
// Ops metrics sampler + load-test aggregator for GET /api/v1/ops/metrics.
//
// Polls the engine's JSON metrics snapshot N times over a window and turns the delta between
// the first and last sample into a Markdown/JSON report: per-route request counts, RPS, error
// rate, average latency and bucket-estimated P50/P95 (10/50/250/1000ms buckets, same estimator
// as the engine; the >1000ms bucket reports max(1000, mean)). Optionally fires a few read-only
// probes (`--probe=N`) across the window so deltas are non-zero without external load.
//
// Usage:
//   XINGYU_PAT=... node engine/scripts/ops-metrics-report.mjs --base=https://host/api/engine/api/v1 \
//     --samples=6 --interval=500 --probe=30 --out=docs/performance/ops-report.md
//   node engine/scripts/ops-metrics-report.mjs --pat-file=C:/Users/zhang/.xingyu/config.json --json=out.json

import fs from "node:fs";

function arg(name, def) {
  const hit = process.argv.find((a) => a === `--${name}` || a.startsWith(`--${name}=`));
  if (!hit) return def;
  if (hit === `--${name}`) return true;
  return hit.slice(name.length + 3);
}
const base = String(arg("base", "https://zhangwansen.click/api/engine/api/v1")).replace(/\/+$/, "");
const samples = Math.max(2, Number(arg("samples", 6)));
const intervalMs = Math.max(50, Number(arg("interval", 500)));
const probeCount = Math.max(0, Number(arg("probe", 0)));
const top = Math.max(1, Number(arg("top", 20)));
const outPath = arg("out", "");
const jsonPath = arg("json", "");
let pat = process.env.XINGYU_PAT || "";
const patFile = arg("pat-file", "");
if (!pat && patFile) {
  const cfg = JSON.parse(fs.readFileSync(String(patFile), "utf8"));
  pat = cfg.pat || "";
}
if (!pat) {
  console.error("missing PAT: set XINGYU_PAT or pass --pat-file=<config.json with .pat>");
  process.exit(2);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const BOUNDS = [10, 50, 250, 1000];

function histQuantile(q, count, sumMs, b) {
  if (count <= 0) return 0;
  const target = q * count;
  let cum = 0;
  let lower = 0;
  for (let i = 0; i < 4; i++) {
    const c = b[i];
    if (c > 0 && cum + c >= target) {
      let pos = (target - cum) / c;
      if (pos < 0) pos = 0;
      if (pos > 1) pos = 1;
      return Math.round((lower + (BOUNDS[i] - lower) * pos) * 10) / 10;
    }
    cum += c;
    lower = BOUNDS[i];
  }
  const avg = sumMs / count;
  return Math.round(Math.max(lower, avg) * 10) / 10;
}

async function call(method, path, auth = true) {
  const headers = {};
  if (auth) headers.Cookie = "xingyu_session=" + pat;
  if (method !== "GET") headers["Content-Type"] = "application/json";
  const started = Date.now();
  const res = await fetch(base + path, { method, headers });
  let body = null;
  try { body = await res.json(); } catch {}
  return { status: res.status, ms: Date.now() - started, body };
}

async function snapshot() {
  const r = await call("GET", "/ops/metrics");
  if (r.status !== 200) throw new Error(`GET /ops/metrics -> ${r.status}: ${JSON.stringify(r.body).slice(0, 200)}`);
  return r.body.data;
}

function routeKey(r) { return `${r.method} ${r.route}`; }
function emptyAgg() { return { count: 0, c2xx: 0, c4xx: 0, c5xx: 0, sumMs: 0, le10: 0, le50: 0, le250: 0, le1000: 0, gt1000: 0 }; }
function addDelta(agg, a, b) {
  agg.count += (b.count || 0) - (a.count || 0);
  agg.c2xx += (b.c2xx || 0) - (a.c2xx || 0);
  agg.c4xx += (b.c4xx || 0) - (a.c4xx || 0);
  agg.c5xx += (b.c5xx || 0) - (a.c5xx || 0);
  agg.sumMs += (b.sum_ms || 0) - (a.sum_ms || 0);
  agg.le10 += (b.le_10ms || 0) - (a.le_10ms || 0);
  agg.le50 += (b.le_50ms || 0) - (a.le_50ms || 0);
  agg.le250 += (b.le_250ms || 0) - (a.le_250ms || 0);
  agg.le1000 += (b.le_1000ms || 0) - (a.le_1000ms || 0);
  agg.gt1000 += (b.gt_1000ms || 0) - (a.gt_1000ms || 0);
}

const probePaths = ["/features", "/agents?scope=all", "/conversations?limit=1"];
const t0 = Date.now();
const first = await snapshot();
let last = first;
const probeStats = { attempted: 0, ok: 0, failed: 0 };
for (let i = 1; i < samples; i++) {
  if (probeCount > 0) {
    const per = Math.ceil(probeCount / (samples - 1));
    for (let k = 0; k < per && probeStats.attempted < probeCount; k++) {
      const p = probePaths[probeStats.attempted % probePaths.length];
      const r = await call("GET", p);
      probeStats.attempted++;
      if (r.status >= 200 && r.status < 400) probeStats.ok++; else probeStats.failed++;
    }
  }
  await sleep(intervalMs);
  last = await snapshot();
}
const windowSec = Math.max(0.05, (Date.now() - t0) / 1000);

// Aggregate deltas. The engine snapshot does not expose raw sum_ms for HTTP aggregate, so the
// overall HTTP row is derived from its route rows plus its own count/class deltas.
const beforeRoutes = new Map((first.routes || []).map((r) => [routeKey(r), r]));
const rows = [];
for (const r of last.routes || []) {
  const prev = beforeRoutes.get(routeKey(r)) || { count: 0, c2xx: 0, c4xx: 0, c5xx: 0, sum_ms: 0, le_10ms: 0, le_50ms: 0, le_250ms: 0, le_1000ms: 0, gt_1000ms: 0 };
  const agg = emptyAgg();
  addDelta(agg, prev, r);
  if (!agg.count) continue;
  const b = [agg.le10, agg.le50, agg.le250, agg.le1000, agg.gt1000];
  rows.push({
    method: r.method, route: r.route, count: agg.count, rps: Math.round((agg.count / windowSec) * 100) / 100,
    c2xx: agg.c2xx, c4xx: agg.c4xx, c5xx: agg.c5xx,
    error_rate: Math.round(((agg.c4xx + agg.c5xx) / agg.count) * 10000) / 10000,
    avg_ms: Math.round((agg.sumMs / agg.count) * 10) / 10,
    p50_ms: histQuantile(0.5, agg.count, agg.sumMs, b),
    p95_ms: histQuantile(0.95, agg.count, agg.sumMs, b),
  });
}
rows.sort((a, b) => b.p95_ms - a.p95_ms || b.count - a.count || routeKey(a).localeCompare(routeKey(b)));

const totalDelta = (last.http.total || 0) - (first.http.total || 0);
const httpDelta = {
  count: totalDelta,
  c2xx: (last.http.c2xx || 0) - (first.http.c2xx || 0),
  c4xx: (last.http.c4xx || 0) - (first.http.c4xx || 0),
  c5xx: (last.http.c5xx || 0) - (first.http.c5xx || 0),
  rps: Math.round((totalDelta / windowSec) * 100) / 100,
  error_rate: totalDelta ? Math.round((((last.http.c4xx || 0) - (first.http.c4xx || 0) + (last.http.c5xx || 0) - (first.http.c5xx || 0)) / totalDelta) * 10000) / 10000 : 0,
};

const report = {
  generated_at: new Date().toISOString(),
  base,
  window_seconds: Math.round(windowSec * 100) / 100,
  samples,
  interval_ms: intervalMs,
  probe: { ...probeStats, paths: probePaths },
  process: {
    uptime_seconds: last.uptime_seconds, goroutines: last.goroutines,
    mcp_requests_total: last.mcp_requests_total, rag_searches_total: last.rag_searches_total,
    active_sse_streams: last.active_sse_streams, active_ws_sessions: last.active_ws_sessions,
    panics_recovered: last.panics_recovered, db_pool: last.db_pool || null,
  },
  http_delta: httpDelta,
  routes: rows.slice(0, top),
};

const lines = [];
lines.push("# Runtime latency report");
lines.push("");
lines.push(`Generated: ${report.generated_at}; sampling window: ${report.window_seconds}s (${samples} samples × ${intervalMs}ms).`);
lines.push("");
lines.push(`Probes: ${probeStats.attempted ? `${probeStats.attempted} attempts (passed ${probeStats.ok} / failed ${probeStats.failed}); paths: ${probePaths.join(", ")}` : "None"}.`);
lines.push("");
lines.push("| Metric | Value |");
lines.push("| --- | --- |");
lines.push(`| HTTP requests in window | ${httpDelta.count} (RPS ${httpDelta.rps}) |`);
lines.push(`| 2xx / 4xx / 5xx | ${httpDelta.c2xx} / ${httpDelta.c4xx} / ${httpDelta.c5xx} |`);
lines.push(`| Error rate | ${(httpDelta.error_rate * 100).toFixed(2)}% |`);
lines.push(`| Process uptime | ${report.process.uptime_seconds}s |`);
lines.push(`| Goroutines | ${report.process.goroutines} |`);
lines.push(`| MCP requests (total) | ${report.process.mcp_requests_total} |`);
lines.push(`| RAG searches (total) | ${report.process.rag_searches_total} |`);
lines.push(`| Active SSE / WS | ${report.process.active_sse_streams} / ${report.process.active_ws_sessions} |`);
lines.push(`| DB pool | ${report.process.db_pool ? `acquired ${report.process.db_pool.acquired_conns} · idle ${report.process.db_pool.idle_conns} · total ${report.process.db_pool.total_conns} · max ${report.process.db_pool.max_conns}` : "n/a"} |`);
lines.push("");
lines.push("| Route | Requests | RPS | 2xx | 4xx | 5xx | Error rate | Mean | P50* | P95* |");
lines.push("| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |");
if (!rows.length) {
  lines.push("|  (No requests in this window) | | | | | | | | | |");
} else {
  for (const r of rows.slice(0, top)) {
    lines.push(`| \`${r.method} ${r.route}\` | ${r.count} | ${r.rps} | ${r.c2xx} | ${r.c4xx} | ${r.c5xx} | ${(r.error_rate * 100).toFixed(2)}% | ${r.avg_ms}ms | ${r.p50_ms}ms | ${r.p95_ms}ms |`);
  }
}
lines.push("");
lines.push("\\* P50/P95 are interpolated estimates from 10/50/250/1000 ms buckets. The overflow bucket uses max(1000, mean). Counts are differences between snapshots.");
lines.push("");

const md = lines.join("\n");
if (outPath) fs.writeFileSync(String(outPath), md, "utf8");
if (jsonPath) fs.writeFileSync(String(jsonPath), JSON.stringify(report, null, 1), "utf8");
process.stdout.write(md);
process.exit(0);

