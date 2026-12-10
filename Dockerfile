FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY . .
RUN npm ci && npm run build && npm prune --omit=dev \
    && install -d -m 0700 -o node -g node /release/data \
    && mv node_modules dist package.json server scripts /release/

FROM node:24-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production HOST=0.0.0.0 PORT=5173 PULSE_DB=/app/data/pulsepilot.sqlite
COPY --from=build /release/ ./
EXPOSE 5173
ENTRYPOINT ["/bin/sh", "/app/scripts/docker-entrypoint.sh"]
CMD ["node", "server/index.js"]
