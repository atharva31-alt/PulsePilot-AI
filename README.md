# PulsePilot AI

**Detect. Diagnose. Resolve.**

Team Yumi · Code Relay 5.0, IIT Bhubaneswar · Web2 – Agentic AI & Automation · Incident Response Agent

- Atharva Anand, team leader · Graphic Era Deemed to be University, Dehradun
- Kavya Tiwari, team member · KIET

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
- [Judge demo](DEMO_GUIDE.md)
- [Testing](TESTING.md)
- [TrueForge and MCP](TRUEFORGE_INTEGRATION.md)
