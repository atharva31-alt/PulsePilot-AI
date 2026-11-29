# TrueForge integration

| Capability | Current implementation | TrueForge status |
| --- | --- | --- |
| Tool Approval | Validated backend transition, proposal binding, deadline and audit | Pending external integration |
| Sub-Agents | Six separate JavaScript agent modules with structured results | Pending external integration |
| Memory | SQLite outcomes and structured signature matching | Pending external integration |
| Context Engineering | Scoped stage inputs and inspectable output provenance | Pending external integration |
| MCP Tools and Skills | Zod registry, reusable agents and read-only MCP stdio adapter | Pending external integration |
| Sandboxed Code Execution | Allowlisted deterministic tests over isolated synthetic snapshots | Pending external integration |

No TrueForge credentials are required for the demo. Its API and execution capabilities remain unverified. The local registry and approval transition are integration points once a documented runtime contract is available.

## MCP stdio

Start PulsePilot, then configure an MCP client with the absolute paths to Node.js and `server/mcp.js`. For an alternate application port, pass `PORT` as a client environment variable. Use an incident ID from the Incidents screen.

The adapter exposes `get_alert`, `search_logs`, `get_metrics`, `inspect_config`, `read_log_file`, and `verify_recovery`. Tool calls read the local API snapshot and emit execution logs on stderr. Configuration changes and rollback stay behind the simulation's internal approval transition.
