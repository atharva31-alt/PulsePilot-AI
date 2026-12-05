# PulsePilot AI

**Detect. Diagnose. Resolve.**

AI-powered incident detection, investigation and response.

PulsePilot AI runs a local incident response exercise. Six specialized backend agents use synthetic telemetry to investigate a scenario, test a candidate, await a human decision, and verify simulated recovery. Incident state, decisions, reports and learned outcomes persist in SQLite.

## Run locally

Use Node.js 24 or newer and npm. From the project directory:

```sh
npm ci
npm run build
npm start
```

Open [http://localhost:5173](http://localhost:5173). `npm run dev` also starts Express and uses Vite middleware when a build is absent. Set `PULSE_VITE=1` to force Vite middleware for frontend editing.

The default database is `data/pulsepilot.sqlite`. Copy `.env.example` to `.env` to customize the loopback host, port, database path, or optional Ollama model. The server creates `data/`. For another database path, create its parent directory first.

### Optional Ollama briefing

Start Ollama locally and install a model. Set `OLLAMA_MODEL` to its exact name and restart PulsePilot. The banner indicates when optional Ollama briefing is configured. In **Incidents → Root Cause**, the briefing appears as a separate, labeled note, with an explicit deterministic fallback if the model is unavailable. Workflow decisions, tool permissions, and actions stay deterministic.

### Local demo deployment

For a presentation machine, run the production build and Express process as above. Back up the SQLite database while the server is stopped. The demo uses a shared session on a trusted machine. An internet-facing, multi-user deployment would require identity, per-operator authorization, TLS, independent audit retention, and a persistence design for multiple server processes.

## Project layout

```text
src/                 React UI, screens, chart components and workflow canvas
server/
  agents/            Six specialized agents and reusable analysis functions
  engine.js          Workflow orchestration, persistence and approval lifecycle
  index.js           Express API, SSE, PDF export and frontend serving
  scenarios.js       Five scenarios and synthetic telemetry fixtures
  tools.js           Zod-validated tool registry and execution trace
  reporting.js       Structured report generation
  local-model.js     Optional Ollama briefing
  mcp.js             Read-only MCP stdio server
tests/               Node tests and Playwright desktop/mobile journeys
```

- [Architecture](ARCHITECTURE.md)
- [API](API.md)
- [Guided demo](DEMO_GUIDE.md)
- [Testing](TESTING.md)
- [TrueForge and MCP](TRUEFORGE_INTEGRATION.md)

## Live Monitoring

Choose **Live Monitoring** in the workspace selector, then open **Connected Services**. Register a public HTTP or HTTPS health URL. The default checks every 60 seconds, times out after 5 seconds, treats HTTP 200–399 as healthy, and opens an incident after three consecutive failures. The optional latency limit counts slow successful HTTP responses as failures. Availability is the percentage of successful checks among observed checks. It does not estimate unobserved time. Response times measure time to HTTP headers, including DNS and redirects.

Connected Services supports settings edits, pause/resume, a manual check with a 10-second cooldown, details, and confirmed removal. Register a different service to change the monitored URL so observations remain attributable to the original endpoint. The app retains up to 100 recent checks per service, plus aggregate counts and incident evidence. A successful check closes an open monitoring incident. With TrueForge investigations enabled, the incident can have an AI assessment based on external observations only. Monitoring and simulation store separate data, and monitoring reports export separately as JSON. The infrastructure integration cards are planned.

Use this prototype on a trusted local machine. Only public HTTP(S) destinations on standard ports are allowed. The monitor validates DNS answers and redirects, pins each connection to a validated address, rejects HTTPS downgrades, discards response bodies, and limits request time and concurrency. Network routing and firewall policy remain important defense in depth. Monitor only sites you are authorized to check. A read-only health endpoint is preferred.

The monitor uses the operating system’s resolver first, so it can use the same DNS path as normal desktop applications. A transient system resolver error allows one brief fallback using the machine’s configured DNS servers. Every returned address is checked before a connection is pinned. Health history exposes the resolver path, sanitized error codes, and separate DNS and HTTP timings. A DNS failure describes the monitor’s network view. It cannot establish a global outage.

## Portable cloud deployment

See [DEPLOYMENT.md](DEPLOYMENT.md) for the Docker Compose stack, HTTPS demo access,
private TrueForge and MCP configuration, and Windows-to-Linux deployment steps.
