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

Open **Settings → TrueForge integration**, click **Check connection**, then **Run test agent**. **Runtime reachable** means the identity endpoint responded. **Test agent verified** means a real turn completed with the expected response. Use the session ID to find the probe in TrueForge. Every probe creates a new session and sends a fixed prompt to an inline agent with no attached tools or skills. The model invocation is manual and may use your configured provider quota. Timeouts cancel the probe on a best-effort basis. Rate limits suppress immediate repeat calls. Incident reasoning uses the Phase 2 setting below. The existing optional Ollama briefing remains independent.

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

## Phase 2 model-driven investigations

Pull the updated `main` branch and stop the previous PulsePilot server before starting it again. Keep TrueForge running on the same Windows machine with Gemini configured.

```powershell
git pull --ff-only origin main
npm.cmd ci
$env:TRUEFORGE_ENABLED = "true"
$env:TRUEFORGE_BASE_URL = "http://localhost:8790"
$env:TRUEFORGE_MODEL = "google-gemini/gemini-3-6-flash"
$env:TRUEFORGE_INVESTIGATION = "true"
$env:TRUEFORGE_REASONING_TIMEOUT_MS = "30000"
npm.cmd run build
npm.cmd start
```

In PulsePilot at `http://localhost:5173`, check the runtime and run the Settings test agent. Start **Checkout API failure**, then inspect **Live Agent Workflow → TrueForge decisions** for the plan and assessment made by Gemini. Select the relevant workflow stages to view actual read inputs and results. To verify adaptation, set the log tool failure in Settings and run a new incident. When the model selects the fallback log read, the workflow records the failed call, revised plan and successful fallback read. Review the sandbox before approval. After approval, verify the workflow outcome and wait for the **TrueForge summary** before exporting PDF or JSON. Repeat with the other scenarios.

The model receives the alert, selected read results, bounded failure records and the supported remediation strategies. The prerecorded scenario diagnosis, historical default fix and approval notes are excluded from model input. Approvals, selected configuration values, risk controls, verification metrics and recovery outcomes remain owned by PulsePilot. A model must cite actual gathered evidence IDs. It can request one extra round of reads. Insufficient or contradictory findings stop for manual review. Failed or invalid model output triggers deterministic continuation from validated reads, or deterministic fallback if no AI decision was accepted. A follow-up that returns only duplicate or empty evidence skips the extra conclusion call. The model describes findings qualitatively without reporting numeric confidence.

A normal investigation uses three model turns, including the report. One adaptive follow-up permits a fourth turn. The default stage limits are 22.5 seconds for planning, 30 for assessment, up to 45 for a conclusion, and up to 30 for the report. These scale from `TRUEFORGE_REASONING_TIMEOUT_MS` (500–60,000 ms) and are limited by available active time. This is separate from `TRUEFORGE_TIMEOUT_MS`, which controls the Settings test agent. Call time shrinks as the two-minute active workflow deadline approaches. Investigation calls reserve 14 seconds for local work, 24 seconds for reporting, and one second for cancellation. When little investigation time remains, the model is asked for a final assessment instead of an extra round of reads. Active time excludes human approval waits. The structured report is available when the workflow ends. The model summary is added asynchronously and marked as fallback if it fails. Workflow and PDF exports label the execution as AI-driven, hybrid, or deterministic. The JSON export records the same classification in `executionMode`. Model turns use tool-free inline sessions and TrueForge's documented JSON-object response format. Live verification used the released TrueForge runtime with a scripted local provider. Gemini reasoning must be verified on the Windows runtime.

### Diagnosing a slow run

Open **Live Agent Workflow → TrueForge timing and cancellation**. Each call shows its stage, observed wall time, turn time as seen by PulsePilot, TrueForge’s own turn duration when timestamps are available, timeout, remaining active budget, and available session and turn IDs. A cancel request marked **accepted** records TrueForge's HTTP response. TrueForge's cancellation reason is shown separately when the runtime reports one. A client deadline can cause the remote session to show `client-cancelled`.

TrueForge 0.179.6 forwards native Gemini `model.params.thinking_config` to its Google provider. To try a lower thinking level with a compatible Gemini model, set `$env:TRUEFORGE_GEMINI_THINKING_LEVEL = "low"` and restart PulsePilot. This setting only applies to Phase 2 reasoning on native `google-gemini/` models. It is opt-in so the provider default remains available. Models that accept a numeric token budget can use `TRUEFORGE_GEMINI_THINKING_BUDGET` instead. Set one setting only. For Gemini 3, start by testing the thinking level. Supported token budgets vary by model. The Settings connectivity probe uses its existing model configuration. Compare the workflow timings with the variable unset and set. Model-specific acceptance and speed need live Windows verification. [TrueForge 0.179.6 Gemini adapter](https://github.com/truefoundry/trueforge/blob/v0.179.6/packages/trueforge-core/src/core/llm/VercelAILLM.ts#L418)

## Subsequent phases

Native Tool Approval, Sub-Agents, Memory, Context Engineering, MCP Tools and Skills, and Sandboxed Code Execution remain future integration work. PulsePilot still uses its existing local implementations for incident execution and approvals.

## MCP stdio

Start PulsePilot, then configure an MCP client with the absolute paths to Node.js and `server/mcp.js`. For an alternate application port, pass `PORT` as a client environment variable. Use an incident ID from the Incidents screen.

The adapter exposes `get_alert`, `search_logs`, `get_metrics`, `inspect_config`, `read_log_file`, and `verify_recovery`. Tool calls read the local API snapshot and emit execution logs on stderr. Configuration changes and rollback stay behind the simulation's internal approval transition.
