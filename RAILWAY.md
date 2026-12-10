# PulsePilot and TrueForge on Railway

Use the four existing services in one Railway project and environment. Keep one
replica of each service and leave the existing database volumes attached.

| Service name used below | Network access | Persistent storage |
| --- | --- | --- |
| `pulsepilot-ai` | Dashboard HTTPS on port 8080 after authentication is verified. Private MCP on 5174. | Existing volume at `/app/data` |
| `Postgres` | Private PostgreSQL template, port 5432 | Existing template volume |
| `Redis` | Private password-protected Redis template, port 6379 | Existing template volume |
| `trueforge-server` | Private HTTP, port 8790. Server and controller in one container. | PostgreSQL |

Adjust the service names in Railway references if your existing services use
different names. Never enable a public domain or TCP proxy for TrueForge,
PostgreSQL, Redis or port 5174. The stock private TrueForge API uses the default
administrator identity in this configuration. Keep unrelated workloads out of
this Railway environment and limit project and SSH access to operators.

## 1. Check the existing services

Keep the PulsePilot volume at `/app/data` and
`PULSE_DB=/app/data/pulsepilot.sqlite`. Back up the SQLite volume and PostgreSQL
before updating. Verify PostgreSQL's `DATABASE_URL` and Redis's `REDIS_URL`
use their private hostnames. Use the template's private URL, including its
credentials, and leave public URL variables unused. Railway private networking
requires both server listeners to be reachable over IPv6. Use `HOST=::` for
dual-stack binding and remain on one Railway environment.

TrueForge v0.188.0 uses `DATABASE_URL` for PostgreSQL migrations, sessions and
configuration. The upstream Compose baseline uses PostgreSQL 17. PostgreSQL 18
uses the same client interface and the migration source has no 17-only version
gate. Use the existing PostgreSQL 18 service and verify startup migrations before
using production data. Keep `POSTGRES_SSL_MODE` at its upstream default for the
private template URL unless your database requires TLS. Configure verified TLS
if the database service specifies it.

The TrueForge server uses Redis for distributed executor peering, including turn
cancellation. Use Redis 7 or a compatible newer Redis release and the template's
authenticated private URL. The controller uses PostgreSQL and calls the server
over container loopback. TrueForge standalone mode uses SQLite and omits Redis,
so this deployment keeps `STANDALONE=false` and runs the two upstream distributed
entry points under one supervisor. [Upstream v0.188.0 Compose](https://github.com/truefoundry/trueforge/blob/v0.188.0/docker-compose.yml) · [Runtime configuration](https://github.com/truefoundry/trueforge/blob/v0.188.0/packages/trueforge/src/config.ts) · [Controller entry point](https://github.com/truefoundry/trueforge/blob/v0.188.0/packages/trueforge/src/controller-main.ts) · [Railway private networking](https://docs.railway.com/guides/private-networking)

## 2. Update the existing TrueForge service

In `trueforge-server`, keep the GitHub source on `main`, with the repository
root as the build context and one replica. Keep
`RAILWAY_DOCKERFILE_PATH=deploy/railway/trueforge.Dockerfile`. Before switching,
stop any separately deployed controller for this PostgreSQL database. Avoid
overlapping combined deployments of this service. For future upgrades, stop
the old TrueForge deployment before redeploying, without deleting the service
or any database volume. Expect brief TrueForge downtime during the switch.

Set or confirm these variables on **trueforge-server**. Keep the existing
`TRUEFORGE_API_KEY`, which the controller inherits to authenticate its
loopback calls. Keep the existing provider credentials in PostgreSQL.

```dotenv
RAILWAY_DOCKERFILE_PATH=deploy/railway/trueforge.Dockerfile
STANDALONE=false
HOST=::
PORT=8790
DATABASE_URL=${{Postgres.DATABASE_URL}}
REDIS_URL=${{Redis.REDIS_URL}}
DATABASE_POOL_MAX=3
NETWORK_POLICY_ENABLED=true
OUTBOUND_URL_ALLOWED_HOSTS=["${{pulsepilot-ai.RAILWAY_PRIVATE_DOMAIN}}"]
TF_INTERNAL_PORT=18790
TF_SERVER_HEAP_MB=448
TF_CONTROLLER_HEAP_MB=128
GRACEFUL_TIMEOUT_SECONDS=30
RAILWAY_DEPLOYMENT_DRAINING_SECONDS=35
RAILWAY_DEPLOYMENT_OVERLAP_SECONDS=0
```

Clear the existing custom start command to use the image default, or set it
to `node railway-trueforge-supervisor.mjs`. A custom command that invokes
`dist/main.js` directly starts only the API. Set Railway's health-check path
to `/healthz`, allow at least 120 seconds for startup, and use the **On Failure**
restart policy. Keep the service private. Leave `PUBLIC_BASE_URL` unset for the
SSH-only setup.

The supervisor launches the API on container loopback at 18790 and waits for
its health endpoint. It then launches exactly one controller, sets its
`SERVER_URL` to that loopback API, and waits for the pinned runtime's structured
`Controller started` message. Its TCP listener then opens 8790 and forwards the
upstream API and SSE unchanged. If either process exits, or the API fails three
consecutive health probes, the supervisor closes the listener, terminates the
remaining process, and exits with a failure status. A deployment stop signals
both processes and bounds the graceful shutdown. The upstream controller has
no health endpoint. Its startup message and exit status are monitored, but
health does not prove that individual background jobs or external providers
are succeeding.

Confirm the service log says `TrueForge server and controller ready` and the
deployment passes `/healthz`. Confirm there is no public domain or TCP proxy
for the TrueForge service. PulsePilot should continue to use the same private
hostname and port 8790. Gemini, Zep, and approval setup below is only needed
if it has not already been completed.
[Upstream npm release](https://www.npmjs.com/package/@truefoundry/trueforge/v/0.188.0) · [Railway deployment draining](https://docs.railway.com/reference/deployments)

## 3. Configure Gemini and Zep privately

On the **trueforge-server** only, add the following variables in Railway. Use the
exact Gemini model ID from your Google catalog and your own quota. For a model
ID containing dots, the bootstrap script converts dots to hyphens in the
TrueForge catalog name unless you provide an explicit `TF_BOOTSTRAP_MODEL_NAME`.

| Variable | Value |
| --- | --- |
| `TF_BOOTSTRAP_MODEL_ID` | Exact Gemini API model ID |
| `TF_BOOTSTRAP_GEMINI_KEY` | Gemini API key, stored as a private service variable |
| `TF_BOOTSTRAP_ZEP_KEY` | Zep API key, stored as a private service variable |

Deploy the variables and open a Railway SSH shell. With the Railway CLI logged in
and linked to the correct project and environment:

```sh
railway ssh --service trueforge-server
```

Run inside the shell:

```sh
node /app/railway-trueforge-bootstrap.mjs gemini
node /app/railway-trueforge-bootstrap.mjs memory
exit
```

The script prints the catalog model name and memory agent ID, which are the values
to copy into PulsePilot. It reuses existing configuration and the named memory
agent when compatible. Remove the temporary key variables after setup and
redeploy TrueForge. The configured keys are persisted by TrueForge in PostgreSQL.
Restrict access to the database and backups. Keep the same memory agent ID when
redeploying so it retains its native scope. [Existing memory verification procedure](TRUEFORGE_INTEGRATION.md#configure-the-dedicated-agent)

### Switch Gemini models on an existing deployment

Redeploy `trueforge-server` with the updated image. Keep the existing private
runtime and wait for its health check. From your linked Railway CLI session:

```sh
railway ssh --service trueforge-server
```

In the remote shell:

```sh
TF_BOOTSTRAP_MODEL_ID=gemini-3.5-flash-lite node /app/railway-trueforge-bootstrap.mjs gemini
exit
```

For a new catalog entry, the script prints
`TRUEFORGE_MODEL=google-gemini/gemini-3-5-flash-lite`. If the same model ID is
already registered under another alias, it prints that alias instead. Copy
the exact value into **pulsepilot-ai → Variables → TRUEFORGE_MODEL** and
redeploy PulsePilot. Replace any stale model entries in
`TRUEFORGE_FALLBACK_MODELS` or `TRUEFORGE_MODEL_RPM_LIMITS` as appropriate for
your provider quota. Run the model test in PulsePilot Settings.

The update appends a model through TrueForge's provider API and carries forward
the existing model list and provider URL. The redaction marker tells TrueForge
to retain the stored key. You can rerun the command without adding duplicates
or supplying the key. Run one catalog edit at a time because the upstream PUT
replaces the provider manifest. This operation leaves the memory agent and its model binding untouched.
If it still uses the former model, migrate it separately using its existing ID.
[TrueForge v0.188.0 model provider API](https://github.com/truefoundry/trueforge/blob/v0.188.0/packages/trueforge/src/routes/modelProviderRoutes.ts#L82)

### Migrate the existing native memory agent

Deploy the updated `trueforge-server` and PulsePilot images from main. In
PulsePilot, copy the current `TRUEFORGE_MEMORY_AGENT_ID` and confirm
`TRUEFORGE_MODEL` is the exact registered target model. SSH into the private
server and run the following, substituting the existing agent ID. If you use a
custom model alias, also set `TF_BOOTSTRAP_MODEL_NAME` to the part after
`google-gemini/` in the PulsePilot setting.

```sh
railway ssh --service trueforge-server
```

Inside the remote shell:

```sh
TF_BOOTSTRAP_MODEL_ID=gemini-3.5-flash-lite \
TF_BOOTSTRAP_MEMORY_AGENT_ID='PASTE_EXISTING_TRUEFORGE_MEMORY_AGENT_ID' \
node /app/railway-trueforge-bootstrap.mjs migrate-memory-model
exit
```

Confirm the script prints the same agent ID and
`Memory agent model=google-gemini/gemini-3-5-flash-lite` for the default alias.
Run one administrative edit at a time. The TrueForge PUT replaces the full
manifest on the same immutable ID, so the command reads the existing manifest
and changes only the model name. It does not read or rotate the Zep key,
recreate the agent, or change the PulsePilot memory ID. The command can be
rerun without writing if the model already matches.
[TrueForge v0.188.0 agent update API](https://github.com/truefoundry/trueforge/blob/v0.188.0/packages/trueforge/src/routes/agentRoutes.ts#L200)

In PulsePilot, run the Settings model test and a fresh synthetic Checkout API
incident. Check Log Detective for a completed child with valid log references.
A terminal child syntax or schema error can prompt one new native attempt
within the remaining time budget and immediately available model quota.
Unknown references and unverified provenance remain rejected. This does not
bypass sandbox validation or human approval. After approving the synthetic
change, look for the native memory write receipt. Allow Zep time to index,
then run another matching incident and check its retrieval. Keep the existing
`TRUEFORGE_MODEL_RPM_LIMITS` accurate for the new catalog model. If quota is
unavailable, PulsePilot keeps its existing safe fallback path.

## 4. Connect PulsePilot and register native approval

In **pulsepilot-ai → Variables**, keep the current port and volume settings and
set:

```dotenv
PORT=8080
HOST=::
PULSE_DB=/app/data/pulsepilot.sqlite
PULSE_CLOUD=true
TRUEFORGE_ENABLED=true
TRUEFORGE_BASE_URL=http://${{trueforge-server.RAILWAY_PRIVATE_DOMAIN}}:8790
TRUEFORGE_INVESTIGATION=true
TRUEFORGE_NATIVE_APPROVAL=true
TRUEFORGE_NATIVE_SUBAGENTS=true
TRUEFORGE_APPROVAL_MCP_ORIGIN=http://${{pulsepilot-ai.RAILWAY_PRIVATE_DOMAIN}}:5174
```

Set `TRUEFORGE_MODEL` and `TRUEFORGE_MEMORY_AGENT_ID` from step 3. Set
`TRUEFORGE_APPROVAL_MCP_TOKEN` to a separate, cryptographically random secret
of at least 32 characters. Leave `TRUEFORGE_TOKEN` unset for this private
default-identity deployment. Add `TRUEFORGE_MODEL_RPM_LIMITS` as a JSON object
using the exact configured model name and your actual provider quota. Leave
the existing context and reasoning budgets in effect.

Deploy PulsePilot and keep `/healthz` as the health check. Then open an SSH
shell on PulsePilot and register the connector:

```sh
railway ssh --service pulsepilot-ai
node /app/scripts/register-native-approval.js
exit
```

For a same-URL token rotation, redeploy the new PulsePilot token, then run the
registration command with `--rotate`. A connector created at a different
origin needs an explicit administrative migration. The public dashboard uses
8080. Only the internal connector uses 5174 and it requires the separate
approval bearer token. Native approval still fails closed on verification
failure.

## 5. Publish the authenticated dashboard

Keep the service private while setting these two PulsePilot variables:

- `PULSE_DASHBOARD_USER` is a short operator username such as `operator`.
- `PULSE_DASHBOARD_PASSWORD_SHA256` is the lowercase hex SHA-256 digest of a
  freshly generated, high-entropy password. The server uses a constant-time
  comparison and requires an HTTPS indication from Railway's edge. Use a random
  password, since a digest alone offers little protection for a guessable one.

Generate a 32-byte random password and its digest locally with Node. Save the
password in your password manager and only set the digest on Railway.

```powershell
node -e "const c=require('node:crypto');const p=c.randomBytes(32).toString('hex');console.log('Password',p);console.log('SHA-256',c.createHash('sha256').update(p).digest('hex'))"
```

Deploy the variables. Open an SSH shell in PulsePilot and run the following. It should print 401.

```sh
node -e 'fetch("http://127.0.0.1:8080/api/state",{headers:{"X-Forwarded-Proto":"https"}}).then(r=>console.log(r.status))'
```

Then generate the Railway HTTPS domain for **target port 8080
only**. Verify a signed-out browser gets a password challenge and
`/api/events` rejects unauthenticated access. Sign in and confirm the workflow
updates without refreshing. Only the health endpoint is available without
authentication. Railway terminates TLS and its trusted edge provides
`X-Forwarded-Proto`. This uses PulsePilot itself within the four existing services.
The existing mutation token, SSRF protections and workload limits remain
in effect. The dashboard credential grants operator access to the shared demo.

## 6. Acceptance and trial budget

1. In PulsePilot Settings, check TrueForge and the approval connector, then run
   the Gemini agent test.
2. Start a synthetic incident. Verify delegated findings, context and evidence,
   sandbox checks and the native approval receipt. Reject a second proposal.
3. Verify the same-session browser SSE updates. Check PDF/JSON exports and
   restart PulsePilot to verify SQLite persistence.
4. Run two matching incidents and wait for the first native memory write to
   index. Check that the second uses the same agent ID and shows verified
   retrieval. Check controller logs if ingestion fails.
5. Review Railway's live memory and credit meters. A service killed for memory
   is an actual trial blocker. Keep the combined TrueForge service at one replica, use small contexts and
   avoid concurrent provider runs during judging.

These are estimates for a lightly used demo. Measure your own deployment.

| Service | Typical RAM | Average vCPU | Initial storage budget |
| --- | ---: | ---: | ---: |
| PulsePilot | 120–300 MB | 0.01–0.08 | 1 GB |
| Combined TrueForge | See measured RSS below | 0.04–0.26 | Image plus PostgreSQL |
| PostgreSQL | 80–400 MB | 0.01–0.10 | 1 GB |
| Redis | 25–150 MB | 0.005–0.03 | 0.5 GB |

For example, 0.85 GB aggregate RAM, 0.10 vCPU and 2.5 GB of volume usage are
about **$10.88 per 30 days**, or **$0.36 per day**, at $10/GB-month RAM,
$20/vCPU-month and $0.15/GB-month volume rates. This excludes egress and
provider charges. Railway applies outbound network restrictions to Limited
Trials. If your trial cannot reach Gemini or Zep, those features require
an account with the necessary outbound access. At that rate, $5 covers about **14 days** of runtime, subject
to the trial's expiration date and actual usage. This deployment needs only the four services already running. The reported
fifth-service creation failure rules out a separate controller. The 1 GB per-service ceiling can be exceeded by
TrueForge bursts. Sustained hosting for a full month, higher concurrency and
guaranteed availability cannot be assumed on $5. Gemini and Zep access and
charges depend on those providers, independently of Railway credits.
[Railway pricing](https://docs.railway.com/reference/pricing) · [Railway trial limits](https://docs.railway.com/pricing/free-trial)

## Verification boundary

A local scripted run measured **535.5 MiB combined idle RSS** and **590.4 MiB
combined peak RSS** across the supervisor, server and controller. The sampled
run covered two synthetic incidents with native delegation and approval.
PostgreSQL, Redis, PulsePilot and the scripted provider are outside those
figures. RSS can count shared pages more than once and excludes container
page-cache accounting. The heap settings cap V8 old space only. Keep
concurrency low and use Railway's memory meter to check the 1 GB limit with
your provider and workload.

The locked npm release started locally under the combined supervisor with
PostgreSQL 18.7 and Redis 7.0.15. PostgreSQL migrations ran, the controller started its loops, and
the server answered on IPv4 and IPv6. Two scripted model incidents completed
native approval and delegation. The bootstrap accepted fixture Gemini and Zep
settings and reused the existing registered agent. This exercised the provider
configuration APIs with fixture keys. Actual Gemini responses, Zep Cloud
retrieval, Railway routing and the trial resource ceiling require the acceptance
checks above. The full Railway image and deployment were not exercised in this
local run.

## Anonymous public demo

The demo is opt-in and uses the existing four Railway services. On the
**PulsePilot-AI** service, keep `PORT=8080`, `PULSE_CLOUD=true`, the existing
`PULSE_DB` and volume, all TrueForge settings, and the existing dashboard
credentials. Set these variables and redeploy PulsePilot:

| Variable | Value |
| --- | --- |
| `PULSE_PUBLIC_DEMO` | `true` |
| `PULSE_PUBLIC_ORIGIN` | The exact public HTTPS origin, such as `https://your-demo.up.railway.app`, without a trailing slash |
| `PULSE_PUBLIC_MODEL_RPM` | Optional, defaults to `12`; accepts `1`–`12`. Lower existing per-model and wildcard limits still apply. A ceiling below the delegation reservation can trigger deterministic fallback. |
| `PULSE_PUBLIC_MONITOR_URLS` | Optional comma-separated list of up to eight exact HTTPS URLs without query strings. Leave empty to disable adding public monitoring targets. |

The public domain must target port 8080. Do not add a public domain or TCP
proxy for TrueForge, PostgreSQL, Redis or the MCP listener on port 5174.
Keep the existing private MCP hostname, bearer token and connector. Do not
proxy TCP port 5174 through the public dashboard.

Open the public HTTPS URL in two independent browser profiles. Both should
enter without a Basic Auth prompt and show the Public demo indicator. Start
an incident in one profile. Confirm that its workflow, approval and exports
appear only there. Verify that the resolved incident appears in that
profile's memory and that the other profile cannot open its JSON or PDF
report even using the exact URL. With TrueForge available and sufficient
quota, verify the native child finding and gated approval receipt in the
first profile. With an approved public URL configured, add it in one profile
and confirm that the other sees no monitoring service; an arbitrary URL
should be refused. All remediation remains synthetic.

Public workspaces use in-memory SQLite with 10-minute idle and 30-minute
absolute expiry. Redeploys and restarts discard those workspaces. Use one
PulsePilot replica: cookies, concurrency limits and workspaces are
process-local. Admission and usage are bounded by 24 workspaces, 20 new
workspaces/minute, 60 API requests/minute per workspace and 300 globally,
15 mutations/minute per workspace and 90 globally, 30 PDF exports/minute,
one active incident and five total per workspace, four active incidents
and 12 launches per ten minutes globally, and two SSE streams per
workspace and 16 globally. Traffic can exhaust the shared limits and
temporarily prevent new visitors from starting. These are application
limits; they do not replace network-layer traffic protection. Public
monitoring allows two services per workspace, intervals of at least five
minutes, one manual check per service per minute, and two simultaneous
checks and 20 checks per minute globally. Every redirect must match the
same operator allowlist and pass the existing DNS and address checks.
Monitoring checks are HTTP-only in public mode, with no model diagnosis.

The registered Zep memory agent uses a shared scope. Anonymous requests
use workspace-only SQLite memory and never read or write that shared
scope. Native reasoning, delegation and approval keep their existing
private TrueForge connection; the provider still processes synthetic
incident context and TrueForge retains its own runtime records under the
existing deployment policies. Keep provider rate limits at or below your
account allowance. Workspaces can fall back under quota or runtime
failures, and native approvals fail closed. The public service has no
operator endpoints or access to the administrator SQLite file.

To roll back, set `PULSE_PUBLIC_DEMO=false` (or remove it) and redeploy
PulsePilot. The same origin prompts for Basic Auth again and the
existing persistent operator database and native Zep configuration return
to use. The other three Railway services require no changes.
