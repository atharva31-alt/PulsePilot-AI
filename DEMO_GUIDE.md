# Guided demo

1. Open **Overview**. Point out synthetic monitoring, the six services, and the approval queue. Select **Simulate Incident → Checkout API failure**. Choose **Presentation** for roughly three minutes of agent execution, excluding the approval wait, or **Quick** for rehearsal.
2. Open **Observability** during investigation. The checkout API shows P95 latency increasing from 180 ms to 2,400 ms and errors from 0.3% to 28%. Inspect the recurring connection errors and recent deployment.
3. On **Live Agent Workflow**, inspect Log Analysis and Metrics Analysis. Show the stage inputs, actual tool calls and evidence references. Open **Incident details → Root Cause** to see the ranked assessment and synthetic memory match.
4. Open **Sandbox**. Review the candidate's recovery thresholds and verified snapshot. Select **Approval Center**, review the action and its rollback policy, then **Approve remediation**.
5. Wait for **View report**. Confirm P95 is back to 180 ms and errors are back to 0.3%. Download the PDF or JSON and open **Incident Memory** to see the new record.

## Failure demonstrations

Set **Quick** or **Accelerated** speed in Settings. Choose a failure injection before starting a new incident.

| Test | Expected outcome |
| --- | --- |
| Log tool unavailable | Two narrower retries, fallback buffer used, lower confidence |
| First sandbox candidate fails | A separate staged candidate may proceed after it passes |
| All sandbox candidates fail | Three failed candidates and escalation without a pending decision |
| Post-remediation verification fails | Operator approval first, then failed recovery, snapshot restoration and escalation |
| Reject | Rejection appears in the audit trail and disruption remains |
| Request Modification | The next available candidate is proposed and tested again |
| Approval timeout | Set the timeout to 3 seconds and allow it to expire. No change executes |

Replay a completed scenario using the launch dialog. **Settings → Reset demo** clears generated run data after confirmation.
