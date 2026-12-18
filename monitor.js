#!/usr/bin/env node
/**
 * platform-heartbeat-monitor — zero-dependency endpoint health monitor.
 *
 * Probes trading-platform endpoints on an interval, measures latency,
 * detects UP/DOWN transitions, appends incidents to incidents.jsonl,
 * and optionally posts alerts to a Slack/Discord-compatible webhook
 * (set ALERT_WEBHOOK_URL).
 *
 * Requires Node 18+ (built-in fetch). Usage:
 *   node monitor.js --config endpoints.example.json          # continuous
 *   node monitor.js --config endpoints.example.json --once   # single sweep
 *
 * Exit codes: 0 = all endpoints UP at exit, 1 = any DOWN.
 */
const fs = require("fs");

const UA = "Mozilla/5.0 (compatible; platform-heartbeat-monitor/1.0)";
const args = process.argv.slice(2);
const once = args.includes("--once");
const ci = args.indexOf("--config");
const cfgPath = ci >= 0 ? args[ci + 1] : "endpoints.example.json";
const cfg = JSON.parse(fs.readFileSync(cfgPath, "utf8"));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// name -> { last, samples[], upCount, transitions }
const state = new Map(cfg.endpoints.map((ep) => [ep.name,
  { last: null, samples: [], upCount: 0, transitions: 0 }]));

async function probe(ep) {
  const t0 = performance.now();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), cfg.timeoutMs ?? 5000);
  try {
    const res = await fetch(ep.url, {
      method: ep.method || "GET",
      signal: ctrl.signal,
      headers: { "User-Agent": UA },
    });
    const ms = Math.round(performance.now() - t0);
    // Any expected HTTP status proves the edge is reachable — a 401/405
    // from an auth-gated API is still "UP" for transport-health purposes.
    const ok = (ep.expectStatus || [200]).includes(res.status);
    return { ok, ms, detail: `HTTP ${res.status}` };
  } catch (err) {
    const ms = Math.round(performance.now() - t0);
    const detail = err.name === "AbortError"
      ? `timeout >${cfg.timeoutMs ?? 5000}ms`
      : (err.cause?.code || err.message);
    return { ok: false, ms, detail };
  } finally {
    clearTimeout(timer);
  }
}

async function alertWebhook(text) {
  const url = process.env.ALERT_WEBHOOK_URL;
  if (!url) return;
  try {
    await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text, content: text }), // Slack + Discord keys
    });
  } catch (e) {
    console.error(`  webhook alert failed: ${e.message}`);
  }
}

async function record(ep, r) {
  const s = state.get(ep.name);
  const status = r.ok ? "UP" : "DOWN";
  if (s.last && s.last !== status) {
    s.transitions++;
    const incident = {
      ts: new Date().toISOString(), endpoint: ep.name,
      from: s.last, to: status, detail: r.detail, latencyMs: r.ms,
    };
    fs.appendFileSync("incidents.jsonl", JSON.stringify(incident) + "\n");
    console.log(`  !! ${ep.name}: ${s.last} -> ${status} (${r.detail})`);
    await alertWebhook(`${ep.name} ${s.last} -> ${status} (${r.detail})`);
  }
  s.last = status;
  s.samples.push(r.ms);
  if (r.ok) s.upCount++;
}

function printRow(ep, r) {
  const status = r.ok ? "UP" : "DOWN";
  const slow = r.ok && r.ms > (cfg.warnLatencyMs ?? 1200) ? "  [SLOW]" : "";
  console.log(`  ${status.padEnd(5)} ${ep.name.padEnd(28)} ` +
    `${String(r.ms).padStart(6)} ms  ${r.detail}${slow}`);
}

function summary() {
  console.log("\n=== Summary ===");
  for (const ep of cfg.endpoints) {
    const s = state.get(ep.name);
    const n = s.samples.length;
    if (!n) continue;
    const sorted = [...s.samples].sort((a, b) => a - b);
    const p95 = sorted[Math.max(0, Math.ceil(n * 0.95) - 1)];
    const avg = Math.round(s.samples.reduce((a, b) => a + b, 0) / n);
    console.log(`${ep.name.padEnd(28)} up ${((s.upCount / n) * 100).toFixed(1)}%` +
      `  avg ${avg} ms  p95 ${p95} ms  transitions ${s.transitions}`);
  }
}

process.on("SIGINT", () => { summary(); process.exit(0); });

(async () => {
  console.log(`platform-heartbeat-monitor — ${cfg.endpoints.length} endpoints, ` +
    `interval ${cfg.intervalSeconds ?? 30}s, timeout ${cfg.timeoutMs ?? 5000}ms`);
  let sweep = 0;
  do {
    sweep++;
    console.log(`\n[${new Date().toISOString()}] sweep #${sweep}`);
    const results = await Promise.all(cfg.endpoints.map(probe));
    for (let i = 0; i < cfg.endpoints.length; i++) {
      await record(cfg.endpoints[i], results[i]);
      printRow(cfg.endpoints[i], results[i]);
    }
    if (once) break;
    await sleep((cfg.intervalSeconds ?? 30) * 1000);
  } while (true);
  summary();
  const anyDown = [...state.values()].some((s) => s.last === "DOWN");
  process.exit(anyDown ? 1 : 0);
})();