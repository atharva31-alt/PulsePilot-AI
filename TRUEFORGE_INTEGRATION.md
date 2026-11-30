# TrueForge integration

## Phase 1 runtime connection

Run PulsePilot and TrueForge on the same machine. On Windows, use the following in the PulsePilot project directory:

```powershell
$env:TRUEFORGE_ENABLED = "true"
$env:TRUEFORGE_BASE_URL = "http://localhost:8790"
npm.cmd run build
npm.cmd start
```

The same settings can go in the ignored PulsePilot `.env` file. The runtime is disabled by default. `TRUEFORGE_TIMEOUT_MS` defaults to 30,000 and accepts 500–120,000 ms. The identity check waits up to five seconds. The base URL is interpreted by Express on the machine running PulsePilot.

The adapter automatically selects the model when TrueForge lists exactly one. If multiple models are listed, set `TRUEFORGE_MODEL` to the exact fully qualified model name (`provider/model`) from your TrueForge model catalog and restart PulsePilot. Provider credentials stay in TrueForge. Standalone mode uses no PulsePilot runtime credential. For OIDC, set the server-only `TRUEFORGE_TOKEN` to a valid ID token. Hosted authenticated URLs use HTTPS. The token never goes to the PulsePilot browser or to redirected URLs.

Open **Settings → TrueForge integration**, click **Check connection**, then **Run test agent**. **Runtime reachable** means the identity endpoint responded. **Test agent verified** means a real turn completed with the expected response. Use the session ID to find the probe in TrueForge. Every probe creates a new session and sends a fixed prompt to an inline agent with no attached tools or skills. The model invocation is manual and may use your configured provider quota. Timeouts cancel the probe on a best-effort basis. Rate limits suppress immediate repeat calls. Incident workflows remain in **Deterministic simulation (fallback)**. The existing optional Ollama briefing remains independent.

## Verified upstream contract

The official TypeScript SDK is `@truefoundry/trueforge-sdk`. Its documented identity, model, session and turn operations are also available over HTTP. PulsePilot uses the documented HTTP API with these calls:

| Operation | Endpoint |
| --- | --- |
| Authenticate and check reachability | `GET /api/v1/auth/me` |
| Resolve a configured model | `GET /api/v1/models` |
| Create an inline agent session | `POST /api/v1/sessions` |
| Start a background turn | `POST /api/v1/sessions/{session_id}/turns` with `stream: false` |
| Poll the turn | `GET /api/v1/sessions/{session_id}/turns/{turn_id}` |
| Cancel an unfinished probe | `POST /api/v1/sessions/{session_id}/cancel` |

The inline model shape `{ name }` follows the 0.179.6 schema and remains supported as the legacy model definition in the upstream main schema. The pinned 0.179.6 standalone runtime completed a live probe with a local test provider. The separate Gemini-backed instance on the user's machine requires verification there.

Sources: [Quickstart](https://trueforge.dev/quickstart) · [SDK quickstart](https://trueforge.dev/api/quickstart) · [OpenAPI at v0.179.6](https://github.com/truefoundry/trueforge/blob/v0.179.6/docs/openapi.json) · [Upstream source](https://github.com/truefoundry/trueforge).

## Subsequent phases

Native Tool Approval, Sub-Agents, Memory, Context Engineering, MCP Tools and Skills, and Sandboxed Code Execution remain future integration work. PulsePilot still uses its existing local implementations for incident execution and approvals.

## MCP stdio

Start PulsePilot, then configure an MCP client with the absolute paths to Node.js and `server/mcp.js`. For an alternate application port, pass `PORT` as a client environment variable. Use an incident ID from the Incidents screen.

The adapter exposes `get_alert`, `search_logs`, `get_metrics`, `inspect_config`, `read_log_file`, and `verify_recovery`. Tool calls read the local API snapshot and emit execution logs on stderr. Configuration changes and rollback stay behind the simulation's internal approval transition.
