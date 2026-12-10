FROM node:24-bookworm-slim AS dependencies
WORKDIR /app
RUN apt-get update \
    && apt-get install -y --no-install-recommends g++ make python3 \
    && rm -rf /var/lib/apt/lists/*
COPY deploy/railway/package.json deploy/railway/package-lock.json ./
RUN npm_config_build_from_source=true npm_config_nodedir=/usr/local npm_config_jobs=1 \
    npm ci --omit=dev --no-audit --no-fund && npm cache clean --force

FROM node:24-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production STANDALONE=false HOST=:: PORT=8790
COPY --from=dependencies /app/node_modules ./node_modules
COPY scripts/railway-trueforge-bootstrap.mjs scripts/railway-trueforge-supervisor.mjs ./
RUN chmod 0644 railway-trueforge-bootstrap.mjs railway-trueforge-supervisor.mjs
USER node
EXPOSE 8790
CMD ["node", "railway-trueforge-supervisor.mjs"]
