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
