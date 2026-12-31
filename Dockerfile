FROM node:22-bookworm-slim AS build
WORKDIR /app
RUN npm install -g pnpm@8.15.1
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/server/package.json apps/server/package.json
COPY apps/web/package.json apps/web/package.json
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm build && CI=true pnpm install --prod --frozen-lockfile --offline

FROM node:22-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production APP_MODE=demo EXECUTION_MODE=simulated BIND_HOST=0.0.0.0 PORT=4000
COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/apps/server ./apps/server
COPY --from=build --chown=node:node /app/apps/web/dist ./apps/web/dist
COPY --from=build --chown=node:node /app/scripts/run-hosted-demo.mjs ./scripts/run-hosted-demo.mjs
USER node
EXPOSE 4000
CMD ["node", "--import", "tsx", "apps/server/src/api.ts"]
