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

A normal run starts with local reads of logs, metrics, and deployment metadata. The model assesses the collected evidence in one turn and can request one follow-up if evidence is missing or contradictory. A follow-up that adds evidence can use one compact conclusion turn. Report generation is separate. Set `TRUEFORGE_MODEL_PLANNING=true` to have the model choose the initial reads explicitly. This adds one model turn.

The earlier 22.5-second planning cap was the 30,000 ms base multiplied by 0.75. The INC-B294E8 report shows that client deadline, but does not establish where the time was spent inside TrueForge or Gemini. Optional AI planning now gets the full configured planning ceiling, subject to preserving time for assessment, local checks, and reporting. Set `TRUEFORGE_REASONING_TIMEOUT_MS` for the base or override individual stages with `TRUEFORGE_PLAN_TIMEOUT_MS`, `TRUEFORGE_ASSESS_TIMEOUT_MS`, `TRUEFORGE_CONCLUDE_TIMEOUT_MS`, and `TRUEFORGE_REPORT_TIMEOUT_MS` (500–60,000 ms). The two-minute active budget still applies. Human approval waits are measured separately.

### Benchmark your configured provider

With TrueForge running, run these commands from the PulsePilot checkout. The application can remain stopped.

```powershell
$env:TRUEFORGE_ENABLED = "true"
$env:TRUEFORGE_BASE_URL = "http://localhost:8790"
$env:TRUEFORGE_MODEL = "google-gemini/gemini-3-6-flash"
$env:TRUEFORGE_REASONING_FORMAT = "json_object"
npm.cmd run benchmark:trueforge -- --scenario checkout --profile standard --runs 3 --timeout-ms 60000
npm.cmd run benchmark:trueforge -- --scenario checkout --profile adaptive --runs 3 --timeout-ms 60000
```

Each run makes three model calls on your configured provider. The benchmark uses the production prompts and validators, real synthetic reads, and isolated fixtures so one slow stage does not prevent measuring the next stage. The standard profile measures a final assessment with healthy reads. The adaptive profile measures assessment with a failed log index. Both measure conclusion independently using the added fallback log evidence. The benchmark's per-call window is separate from the production deadline. It does not request approval or execute remediation.

Compare total elapsed time with model discovery, session creation, turn creation, and TrueForge's server-side turn duration. Token counts appear only when the runtime supplies them. Prompt size is measured in bytes and excludes the optional schema envelope. If turn duration dominates setup, compare `TRUEFORGE_GEMINI_THINKING_LEVEL=low` with the provider default while keeping the response format fixed. Then compare `TRUEFORGE_REASONING_FORMAT=json_schema` against `json_object` with thinking settings held constant. Native Gemini 3 thinking levels are preferred where the model supports them. Numeric token budgets are model-dependent. Use only one thinking control, and use a fresh PowerShell session or clear both settings for the provider-default baseline. The benchmark reports validation failures and timeouts alongside successful samples.

### Diagnosing a slow run

Open **Live Agent Workflow → TrueForge timing and cancellation**. Each call shows its stage, observed wall time, turn time as seen by PulsePilot, TrueForge’s own turn duration when timestamps are available, timeout, remaining active budget, and available session and turn IDs. A cancel request marked **accepted** records TrueForge's HTTP response. TrueForge's cancellation reason is shown separately when the runtime reports one. A client deadline can cause the remote session to show `client-cancelled`.

TrueForge 0.179.6 forwards native Gemini `model.params.thinking_config` to its Google provider. To try a lower thinking level with a compatible Gemini model, set `$env:TRUEFORGE_GEMINI_THINKING_LEVEL = "low"` and restart PulsePilot. This setting only applies to Phase 2 reasoning on native `google-gemini/` models. It is opt-in so the provider default remains available. Models that accept a numeric token budget can use `TRUEFORGE_GEMINI_THINKING_BUDGET` instead. Set one setting only. For Gemini 3, start by testing the thinking level. Supported token budgets vary by model. The Settings connectivity probe uses its existing model configuration. Compare the workflow timings with the variable unset and set. Model-specific acceptance and speed need live Windows verification. [TrueForge 0.179.6 Gemini adapter](https://github.com/truefoundry/trueforge/blob/v0.179.6/packages/trueforge-core/src/core/llm/VercelAILLM.ts#L418)

## Subsequent phases

Native Tool Approval, Sub-Agents, Memory, Context Engineering, MCP Tools and Skills, and Sandboxed Code Execution remain future integration work. PulsePilot still uses its existing local implementations for incident execution and approvals.

## MCP stdio

Start PulsePilot, then configure an MCP client with the absolute paths to Node.js and `server/mcp.js`. For an alternate application port, pass `PORT` as a client environment variable. Use an incident ID from the Incidents screen.

The adapter exposes `get_alert`, `search_logs`, `get_metrics`, `inspect_config`, `read_log_file`, and `verify_recovery`. Tool calls read the local API snapshot and emit execution logs on stderr. Configuration changes and rollback stay behind the simulation's internal approval transition.

[Gemini thinking](https://ai.google.dev/gemini-api/docs/thinking) · [Gemini structured output](https://ai.google.dev/gemini-api/docs/structured-output)
