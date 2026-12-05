# Architecture

```mermaid
flowchart LR
    UI[React console] -->|Validated requests and operator decisions| API[Express]
    API -->|Snapshots and SSE| UI
    API --> E[Workflow engine]
    E --> DB[(SQLite incident and memory records)]
    E --> A[Specialized agents]
    A --> T[Validated synthetic tool registry]
    T --> S[Isolated synthetic state]
    A -. optional briefing .-> O[Loopback Ollama]
    M[Read-only MCP stdio] -->|Read local snapshots| API
```

## Agents

| Agent | Inputs and responsibility |
| --- | --- |
| Orchestrator | Receives the alert, schedules investigation stages, correlates references, and coordinates reporting |
| Log Detective | Queries service logs, retries with narrower predicates, and reads the fallback buffer when needed |
| Metrics Analyst | Compares baseline and incident metrics |
| Root Cause | Evaluates known scenario signatures using configuration, recurring errors, anomalous metrics and deployment timing. Returns confidence and alternate hypotheses |
| Fix and Test | Builds allowlisted direct, staged or snapshot candidates and tests them against copied synthetic state |
| Recovery and Verification | Applies the approved simulation change, checks latency and errors, restores the pre-action snapshot on failure, and rechecks |

Each stage receives scoped inputs and records its context, result, references, tool calls, status and duration. Log and metric analysis run concurrently. Incident similarity is based on a scenario or service match. The inspector and root cause view expose matched records and their influence.

```mermaid
stateDiagram-v2
    [*] --> investigating
    investigating --> awaiting_approval: sandbox passed
    investigating --> escalated: candidates exhausted
    awaiting_approval --> investigating: modification requested
    awaiting_approval --> rejected: rejection
    awaiting_approval --> timed_out: deadline passed
    awaiting_approval --> remediating: matching approved proposal
    remediating --> resolved: recovery checks pass
    remediating --> escalated: restore snapshot and recheck
```

## Persistence and approvals

The single Express process coordinates transitions. Validation rejects stale proposal IDs, repeated decisions, expired approvals and candidates without passing sandbox tests. Applying a change requires an approved matching proposal and the remediating state. The same authorization covers the documented failure rollback and prevents repeat execution. Stage results and decisions persist with the incident. Finalization commits the report and memory together. Pending approval resumes with the original deadline after a process restart. Interrupted execution escalates, restoring an already-applied synthetic snapshot when necessary.

Charts show deterministic sample history and persisted alert/deployment/recovery timestamps. Current health and KPI summaries derive from the simulation state. Similarity and confidence are structured heuristics for the five supported scenarios.

## Boundaries

Execution uses JavaScript functions with fixed synthetic inputs and controlled fault injection. The sandbox works over copied configuration and metrics in the same process. It requires no shell, container, or real infrastructure credentials. Logs are rendered as text. The optional Ollama briefing receives bounded structured facts and supplies display text without access to tool invocation or approval.

### Phase 6.3 workflow and terminal-state changes

- Graph geometry is tied to the selected incident. Live stage data updates the
  node cards separately. The initial viewport fits the fixed node geometry after the canvas has a
  measurable size and runs once per incident view. The graph controls provide manual fit.
- Terminal snapshots reconcile outcome statuses and include them in JSON and PDF
  reports. Reading historical SQLite records uses the same reconciliation without
  a schema migration. Report and memory status tracks asynchronous work while
  the base report and SQLite record remain available.
- Sandbox failure and failed recovery are recorded as failed outcomes. Rollback
  compares restored synthetic configuration and metrics against the snapshot.
  Verified restoration and verified service recovery remain distinct outcomes.
- The simulation dialog exposes existing failure injection and approval-window
  options. Live Monitoring explains observed uptime and HTTP expectation
  mismatches independently of synthetic workflow status.
