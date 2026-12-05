# Testing

```sh
npm ci
npm run build
npm test
npx playwright install chromium
npm run e2e
```

The browser suite starts a separate Express process with an in-memory database. It runs the flagship approval-to-report flow, verifies rejection, and checks navigation, theme persistence and the command palette on desktop and mobile. It validates that the PDF file has a PDF header and that the JSON report contains successful recovery. It captures overview, workflow and approval screenshots under `test-results/`.

If Chromium is already installed, use its path:

```sh
PLAYWRIGHT_CHROMIUM_EXECUTABLE=/usr/bin/chromium npm run e2e
```

The Node suite covers creation, the agent sequence and evidence, approval guards and expiry, modification, retries and fallback, multiple candidate failures, rollback, persistence, reporting, the Ollama fallback, and an MCP stdio round trip. The optional Ollama adapter is tested with injected responses. A live model is unnecessary for the default demo.

### Phase 6.1 interaction checks

The browser suite clicks the Operations console selector, checks both mode transitions, and opens the Connected Services onboarding form. The mobile project uses touch emulation for the mode and onboarding path. Keyboard checks cover Enter, Tab, Escape, dialog focus and the command palette. Bounding-box assertions cover the workspace disclosure, onboarding layout and heading actions. The viewport sweep covers all simulation and monitoring screens in both themes, and saves review screenshots at 1440, 768 and 390 pixels. Use the Playwright run artifacts for visual review. Screenshot comparisons are reviewed manually across browser and operating-system configurations.

## Phase 6.3 workflow checks

The workflow browser suite exercises the real local SSE stream. It measures node
bounds intersecting both the canvas and the browser viewport, preserves a
user-selected pan and zoom after events and a resize, and checks that selecting
a different incident fits its graph. Mobile uses the stage list. The simulator
dialog coverage exercises keyboard access, the log-index failure and a one-second
approval deadline. Backend tests cover native approval denial and expiration
with a native adapter fixture, plus sandbox failure, rollback and report/memory
stage synchronization.

On Windows, stop PulsePilot, then run these commands from its project directory.
Keep the current environment file and database. Run the browser suite with its
default isolated, in-memory server.

```powershell
git switch main
git pull --ff-only origin main
npm.cmd ci
npm.cmd test
npx.cmd playwright install chromium
npm.cmd run e2e
npx.cmd tsc --noEmit
npm.cmd run build
npm.cmd run dev
```

With TrueForge running separately, open `http://localhost:5173`. Start a checkout
simulation and pan and zoom while the stages update. Wait for native approval,
then reject it. Confirm that the graph stays in place, remediation is blocked,
and the terminal report is available. In a separate run, select **Sandbox
validation failure** and check the three failed candidates. Select **Recovery
verification failure** in a third run, approve the tested change, and verify that
restored snapshot and failed service verification are shown distinctly. Try
switching incidents and using the graph fit control. For Live Monitoring, check
the recorded-check uptime explanation and the latest DNS/HTTP results.
