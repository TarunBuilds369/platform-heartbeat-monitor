# platform-heartbeat-monitor

Zero-dependency Node.js monitor for trading-platform endpoint health: latency
probing, UP/DOWN transition detection, a JSONL incident log, and optional
Slack/Discord webhook alerts. Built to support APAC-shift platform
troubleshooting — the incident log is the artifact you paste into an escalation.

Node 18+ (built-in fetch). No npm install needed.

## Quickstart

```bash
node monitor.js --config endpoints.example.json --once   # single sweep + summary
node monitor.js --config endpoints.example.json          # continuous, Ctrl+C for summary
```

## Sample output

![sample output](docs/sample-output.png)

## How "UP" is defined

Per-endpoint `expectStatus` list. Any HTTP response in the list proves the
edge is reachable — an auth-gated API returning 401/405 is still UP for
transport health. DNS failures, connection refused, and timeouts are DOWN.
Tune the list per target (a WAF 403 still proves the site is up).

The example config includes a deliberately dead local endpoint
(`127.0.0.1:9`) to demonstrate DOWN detection offline.

## Incidents & alerts

State transitions append one JSON object per line to `incidents.jsonl`:

```json
{"ts":"2026-12-17T12:31:04.812Z","endpoint":"Tradovate API (auth-gated)","from":"UP","to":"DOWN","detail":"timeout >5000ms","latencyMs":5004}
```

Set `ALERT_WEBHOOK_URL` to a Slack/Discord webhook to get transition alerts.
Latency above `warnLatencyMs` is flagged `[SLOW]` (not a state change).

Exit codes: `0` all UP at exit, `1` any DOWN — usable from cron/CI.

## Limitations (deliberate)

- HTTP reachability ≠ market-data feed health (no WebSocket session probing).
- Single vantage point; no multi-region comparison.
- In-memory stats; incidents persist, latency history does not.