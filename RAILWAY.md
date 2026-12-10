# PulsePilot and TrueForge on Railway

Use five services in one Railway project and environment. Keep one replica of
each service. Keep the existing PulsePilot and database volumes attached.

| Service name used below | Network access | Persistent storage |
| --- | --- | --- |
| `pulsepilot-ai` | Dashboard HTTPS on port 8080 after authentication is verified. Private MCP on 5174. | Existing volume at `/app/data` |
| `Postgres` | Private PostgreSQL template, port 5432 | Existing template volume |
| `Redis` | Private password-protected Redis template, port 6379 | Existing template volume |
| `trueforge-server` | Private HTTP, port 8790 | PostgreSQL |
| `trueforge-controller` | Private outbound connections | PostgreSQL |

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
over private HTTP. It needs no Redis URL. [Upstream v0.188.0 Compose](https://github.com/truefoundry/trueforge/blob/v0.188.0/docker-compose.yml) · [Runtime configuration](https://github.com/truefoundry/trueforge/blob/v0.188.0/packages/trueforge/src/config.ts) · [Controller entry point](https://github.com/truefoundry/trueforge/blob/v0.188.0/packages/trueforge/src/controller-main.ts) · [Railway private networking](https://docs.railway.com/guides/private-networking)

## 2. Create the two TrueForge services

In Railway, create two GitHub services from `atharva31-alt/PulsePilot-AI` on
`main`. Use the repository root as the build context. Set
`RAILWAY_DOCKERFILE_PATH=deploy/railway/trueforge.Dockerfile` on both services.
The official registry returned no manifest for the pinned release tags
after anonymous registry authentication. The Dockerfile therefore builds the published
`@truefoundry/trueforge@0.188.0` npm release using its committed lockfile.
It compiles the native dependency in the build stage and runs the release as
the non-root `node` user. The existing Compose build is independent of this
Dockerfile. [Official npm release](https://www.npmjs.com/package/@truefoundry/trueforge/v/0.188.0) · [Upstream npm Dockerfile](https://github.com/truefoundry/trueforge/blob/v0.188.0/Dockerfile.npm)

In **trueforge-server → Variables**, create `TRUEFORGE_API_KEY` as a
cryptographically random service secret. It is required in distributed mode
and authenticates controller calls. Keep it separate from Gemini, Zep and the
PulsePilot approval token. Then set:

```dotenv
RAILWAY_DOCKERFILE_PATH=deploy/railway/trueforge.Dockerfile
STANDALONE=false
HOST=::
PORT=8790
DATABASE_URL=${{Postgres.DATABASE_URL}}
REDIS_URL=${{Redis.REDIS_URL}}
DATABASE_POOL_MAX=5
NETWORK_POLICY_ENABLED=true
OUTBOUND_URL_ALLOWED_HOSTS=["${{pulsepilot-ai.RAILWAY_PRIVATE_DOMAIN}}"]
```

Use the image's default start command,
`node node_modules/@truefoundry/trueforge/dist/main.js`, and set the
health-check path to `/healthz`. Give the first startup time to apply migrations.
Confirm the resolved outbound allowlist is a JSON array containing exactly the
private PulsePilot hostname. Keep the runtime private. Leave `PUBLIC_BASE_URL`
unset for the SSH-only setup. This guide uses API-key providers and does not
set up browser-based OAuth callbacks.

In **trueforge-controller → Variables**, set:

```dotenv
RAILWAY_DOCKERFILE_PATH=deploy/railway/trueforge.Dockerfile
STANDALONE=false
DATABASE_URL=${{Postgres.DATABASE_URL}}
DATABASE_POOL_MAX=2
TRUEFORGE_API_KEY=${{trueforge-server.TRUEFORGE_API_KEY}}
SERVER_URL=http://${{trueforge-server.RAILWAY_PRIVATE_DOMAIN}}:8790
```

Set the controller's custom start command to
`node node_modules/@truefoundry/trueforge/dist/controller-main.js`. Leave its
HTTP health check and public networking unset. The controller is a background
worker with no HTTP listener. Start it after the server reports healthy and
check its logs for the running controller loops. Run exactly one controller per
database.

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
`X-Forwarded-Proto`. This uses PulsePilot itself within the five service limit.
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
   is an actual trial blocker. Keep the two TrueForge processes on one replica
   each, use small contexts and avoid concurrent provider runs during judging.

These are estimates for a lightly used demo. Measure your own deployment.

| Service | Typical RAM | Average vCPU | Initial storage budget |
| --- | ---: | ---: | ---: |
| PulsePilot | 120–300 MB | 0.01–0.08 | 1 GB |
| TrueForge server | 300–850 MB | 0.03–0.20 | Image plus PostgreSQL |
| TrueForge controller | 100–240 MB | 0.01–0.06 | Image only |
| PostgreSQL | 80–400 MB | 0.01–0.10 | 1 GB |
| Redis | 25–150 MB | 0.005–0.03 | 0.5 GB |

For example, 0.85 GB aggregate RAM, 0.10 vCPU and 2.5 GB of volume usage are
about **$10.88 per 30 days**, or **$0.36 per day**, at $10/GB-month RAM,
$20/vCPU-month and $0.15/GB-month volume rates. This excludes egress and
provider charges. Railway applies outbound network restrictions to Limited
Trials. If your trial cannot reach Gemini or Zep, those features require
an account with the necessary outbound access. At that rate, $5 covers about **14 days** of runtime, subject
to the trial's expiration date and actual usage. Five services consume all
reported project slots, and a public proxy service or dedicated Zep deployment
would exceed that allowance. The 1 GB per-service ceiling can be exceeded by
TrueForge bursts. Sustained hosting for a full month, higher concurrency and
guaranteed availability cannot be assumed on $5. Gemini and Zep access and
charges depend on those providers, independently of Railway credits.
[Railway pricing](https://docs.railway.com/reference/pricing) · [Railway trial limits](https://docs.railway.com/pricing/free-trial)

## Verification boundary

The locked npm release started locally in distributed mode with PostgreSQL 18.7
and Redis 7.0.15. PostgreSQL migrations ran, the controller started its loops, and
the server answered on IPv4 and IPv6. Two scripted model incidents completed
native approval and delegation. The bootstrap accepted fixture Gemini and Zep
settings and reused the existing registered agent. This exercised the provider
configuration APIs with fixture keys. Actual Gemini responses, Zep Cloud
retrieval, Railway routing and the trial resource ceiling require the acceptance
checks above.
