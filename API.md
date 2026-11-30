# API

Base URL is `http://localhost:5173`. JSON mutations require `Content-Type: application/json` and the same-origin session token returned by `GET /api/state`, in the `X-Pulse-Token` header. This token is a local demo request guard. It does not identify individual operators.

| Method and path | Result |
| --- | --- |
| GET `/api/state` | Incident, service, memory, baseline and scenario snapshots plus session token |
| GET `/api/trueforge/status` | Checks runtime identity and returns a sanitized connection status |
| POST `/api/trueforge/test` | Runs a fixed probe with an empty JSON body. Requires the PulsePilot mutation token and returns a sanitized outcome |
| GET `/api/events` | SSE snapshots on workflow changes, with heartbeat comments |
| POST `/api/incidents` | Creates an incident and starts investigation, returning its ID |
| POST `/api/incidents/:id/approval` | Records `approve`, `reject`, or `modify` for a specific proposal |
| POST `/api/reset` | Clears generated local demo runs, decisions and memory, preserving seeded history |
| GET `/api/incidents/:id/report/json` | Structured final report attachment |
| GET `/api/incidents/:id/report/pdf` | Rendered final report attachment |

Incident creation requires a `scenario` from `checkout`, `database`, `memory`, `cache`, `payment`; a numeric speed multiplier between 0.05 and 30; an integer timeout between 1 and 3,600 seconds; and a `failure` from `none`, `tool`, `candidate`, `sandbox`, `remediation`. Approval requires an action, a `proposalId` UUID, and an optional `note` of up to 500 characters. Reset takes an empty JSON object.

The API returns 400 for invalid input, 403 for missing or invalid mutation guards, 404 for missing report resources, and 409 for conflicting workflow state. Tool calls are internal to the workflow except for the read-only MCP surface.

## Registry

| Tool | Input | Output |
| --- | --- | --- |
| `get_alert` | Empty object | Service and severity |
| `search_logs` | Text query, optional errors-only flag and ISO timestamp | Structured log array |
| `get_metrics` | Empty object | Referenced incident and baseline snapshots |
| `inspect_config` | Empty object | Referenced deployment and configuration record |
| `read_log_file` | Empty object | Synthetic fallback log subset |
| `apply_remediation` | Proposal ID | New synthetic metrics and configuration |
| `verify_recovery` | Empty object | Verification result and measured metrics |
| `rollback_remediation` | Proposal ID | Restored synthetic metrics, configuration and snapshot integrity |

The registry validates input and output shapes with Zod. Calls record their status, timestamp, duration, and result or error in the owning stage.
