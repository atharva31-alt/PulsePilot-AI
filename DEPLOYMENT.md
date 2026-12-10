# Deploy PulsePilot AI on Linux

Use one Linux host with Docker Engine and the Compose v2 plugin. The stack
uses no provider-specific services. The host, DNS and model quota must fit
your own zero-cost allowance. No infrastructure is provisioned by this repo.

## Architecture and sizing

Caddy is the only public entry point on TCP 80 and 443. It terminates TLS,
authenticates the entire demo with one bcrypt-backed HTTP Basic account and
streams SSE immediately. PulsePilot and its native approval listener use
different ports. Caddy forwards only to the application listener. TrueForge
uses its supported distributed deployment with one server, a separate
controller, PostgreSQL 17 and Redis 7. Redis handles live executor peering and
is disposable. PostgreSQL holds TrueForge configuration and history. SQLite
holds PulsePilot simulation and monitoring history in a named volume.

| Use | CPU | RAM | Disk |
| --- | ---: | ---: | ---: |
| Simulation and monitoring only | 1 vCPU | 1 GB | 8 GB |
| Full stack, light demo use | 2 vCPU | 4 GB | 15 GB |
| Full stack, build on the same host | 4 vCPU | 8 GB | 30 GB |

These are planning estimates. A TrueForge source build can need substantially
more memory and storage than the running services. Build on a separate
compatible Linux Docker host and transfer images if the target is constrained.
No local model is bundled. Confirm image and provider support for your CPU
architecture before choosing a host.

The upstream source is pinned to the revision used for TrueForge v0.188.0
compatibility. Its Compose and Helm files define the server, controller and
database topology, controller entry point, health endpoint and outbound policy.

- [Official TrueForge repository](https://github.com/truefoundry/trueforge)
- [Pinned upstream Compose and Dockerfile](https://github.com/truefoundry/trueforge/tree/1b384c36dc1d7b412d03abcbb5b0fc69ea2ed7f9)
- [Pinned Helm network policy and deployment settings](https://github.com/truefoundry/trueforge/blob/1b384c36dc1d7b412d03abcbb5b0fc69ea2ed7f9/charts/trueforge/values.yaml)

## Connect from Windows and prepare the Linux host

Open PowerShell and substitute your Linux SSH user and host. Install Docker
Engine and Compose v2 from your distribution or Docker’s official repository
on the Linux host. Use a current Docker Engine release. Allow SSH plus TCP
80 and 443 in the host and provider firewalls. Point your public DNS hostname
to the server. Remove any stale AAAA record if IPv6 is unavailable.

```powershell
ssh operator@YOUR_LINUX_HOST
```

Run the following in that Linux SSH session. If the repository requires
authentication, use your normal GitHub SSH access and substitute its SSH clone
URL. For an existing clone, use `git switch main` and
`git pull --ff-only origin main`.

```sh
git clone https://github.com/atharva31-alt/PulsePilot-AI.git
cd PulsePilot-AI
git clone https://github.com/truefoundry/trueforge.git .trueforge-src
git -C .trueforge-src checkout --detach 1b384c36dc1d7b412d03abcbb5b0fc69ea2ed7f9
umask 077
cp -n deploy/env.example .env.deploy
chmod 600 .env.deploy
docker run --rm -it caddy:2.10-alpine caddy hash-password
openssl rand -hex 32
openssl rand -hex 32
openssl rand -hex 32
nano .env.deploy
```

Set `DEMO_DOMAIN` to the real DNS hostname without a scheme. Set
`DEMO_USER` and place the bcrypt result in single quotes as the
`DEMO_PASSWORD_HASH` value. Use a high-entropy demo password. Use the
three separate random values for `TRUEFORGE_POSTGRES_PASSWORD`,
`TRUEFORGE_APPROVAL_MCP_TOKEN`, and `TRUEFORGE_API_KEY`. The last value
authenticates the controller to the TrueForge server. Keep this file private. Configure provider
credentials in TrueForge over the SSH tunnel below. Optional model limits and
timeouts use the same variable names as `.env.example`. The Compose file passes
only the listed variables into each service. Keep command output from
`docker compose config` private and use `config -q` for validation.

```sh
docker compose --env-file .env.deploy config -q
docker compose --env-file .env.deploy build pulsepilot trueforge
docker compose --env-file .env.deploy up -d --wait
docker compose --env-file .env.deploy ps
```

## Configure TrueForge through SSH

In a second Windows PowerShell window, open a local-only SSH forward. If a local
TrueForge already occupies port 8790, stop it for this step so the configured
origin matches. Leave this tunnel running while configuring the runtime.

```powershell
ssh -N -L 127.0.0.1:8790:127.0.0.1:8790 operator@YOUR_LINUX_HOST
```

Open `http://localhost:8790`, configure a model provider that fits your quota
and test a model response. TrueForge uses its local administrator identity
on this isolated single-operator network. Access to the SSH tunnel amounts to
TrueForge administrator access. Keep TCP 8790 off the public firewall and do
not attach untrusted workloads to the private Compose networks.

Set `TRUEFORGE_MODEL` to the exact catalog name if more than one model is
available. For native memory, configure your existing supported memory
provider, enable tenant memory, create the dedicated memory-only agent using the
Phase 5 instructions, and set `TRUEFORGE_MEMORY_AGENT_ID`. SQLite memory
continues to work without optional provider credentials. No new memory service
is required to start the demo. Context engineering and native sub-agent settings
are retained. [TrueForge integration guide](TRUEFORGE_INTEGRATION.md)

Back in the Linux SSH session, apply the environment settings and register the
native approval bridge. Register once per PostgreSQL database. For a token
rotation, update the environment, recreate PulsePilot and append `--rotate`
to the command. Keep the approval connector hostname and port constant.

```sh
docker compose --env-file .env.deploy up -d --wait pulsepilot
docker compose --env-file .env.deploy exec \
  -e TRUEFORGE_APPROVAL_MCP_ORIGIN=http://pulsepilot:5174 \
  pulsepilot node scripts/register-native-approval.js
```

Open the HTTPS demo and authenticate as the operator. In Settings, check
TrueForge and its approval connector, then run a model test. Run a synthetic
incident and verify that the live workflow updates without refreshing.
Approve one sandbox-passing proposal and reject another. Verify the report and
restart PulsePilot to confirm that the incident still appears. In Live
Monitoring, register an authorized public HTTPS endpoint, check its result,
and confirm that loopback and metadata addresses are rejected.

## Run without a model or stop the stack

For a smaller demo, set all four TrueForge enablement flags in `.env.deploy`
to `false`, then run `docker compose --env-file .env.deploy up -d --build
--wait pulsepilot proxy`. Simulation, SQLite incident memory, exports, SSE and
Live Monitoring work in this mode.

Use `docker compose --env-file .env.deploy down` to stop the full stack while
keeping named volumes. For backups, stop PulsePilot before copying its SQLite
volume and use `pg_dump` for PostgreSQL. Protect backups as secrets because
the TrueForge database may contain provider and connector credentials. Check
available disk space and logs before the demo. Never remove volumes when
upgrading. Run the existing `npm.cmd ci` and `npm.cmd run dev` Windows workflow
for local development.

## Public-demo boundaries

The demo is a single shared workspace for trusted invitees. Users with the
demo credential can mutate shared state and reset simulation history. Share the
credential privately and rotate it after judging. The public app limits model
status and mutation requests to 30 per minute across the workspace and limits
SSE fan-out to 16 streams. Monitoring enforces public DNS/IP validation,
address pinning on each redirect, supported ports, TLS verification, bounded
requests and cooldowns. The application rejects private and special-use
networks and known metadata IPs. Keep platform metadata protections enabled at
the host level, especially on providers with public-addressed internal services.

TrueForge’s outbound allowlist admits the private PulsePilot connector.
PostgreSQL, Redis, the approval listener and TrueForge have no public route.
Full verification with real Gemini and Zep credentials and public certificate
issuance requires your deployment. Provider quotas and a DNS hostname remain
external prerequisites for the full HTTPS AI demo.


## Railway persistent volume

Attach a writable volume at `/app/data`, leave `PULSE_DB` at
`/app/data/pulsepilot.sqlite`, and use the image entrypoint and default start
command. The mounted directory replaces the image's data directory. On startup
the entrypoint repairs ownership and restricts access to the mount, the configured
SQLite file and its existing sidecars. It then drops root and all capabilities
before starting Node. Use one PulsePilot instance per SQLite volume. Preserve
your existing volume on redeploy. If the platform forces a non-root startup or
does not allow ownership changes, provision the volume and SQLite files for
UID/GID 1000 before startup.

Compose continues to start directly as the `node` user with all capabilities
dropped. Its named volume is initialized from the image's owned data directory.
If you substitute an existing bind mount, provision its ownership for UID/GID
1000 on the host first.

For the five-service Railway deployment, use the [Railway guide](RAILWAY.md).
