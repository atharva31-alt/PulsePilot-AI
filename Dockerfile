# syntax=docker/dockerfile:1
FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY . .
RUN --mount=type=cache,id=pulsepilot-npm,target=/root/.npm \
    npm ci && npm run build && npm prune --omit=dev \
    && install -d -o node -g node /release/data \
    && mv node_modules dist package.json server shared scripts /release/

FROM node:24-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production HOST=0.0.0.0 PORT=5173 PULSE_DB=/app/data/pulsepilot.sqlite
COPY --link --from=build /release/ ./
USER node
EXPOSE 5173
CMD ["node", "server/index.js"]
