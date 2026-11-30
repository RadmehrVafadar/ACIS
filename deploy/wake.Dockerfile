FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY tsconfig.json vite.config.ts ./
COPY deploy/publish-studio.ts deploy/
COPY web/ web/
RUN npm run build && npm prune --omit=dev --no-audit --no-fund

FROM node:24-bookworm-slim
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY server/files.mjs server/google-cloud.mjs server/hosted.mjs server/studio-machine.mjs server/wake.mjs ./server/
COPY bin/studio-wake.mjs ./bin/
USER node
EXPOSE 8080
CMD ["node", "bin/studio-wake.mjs"]
