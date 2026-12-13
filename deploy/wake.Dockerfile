FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY tsconfig.json vite.config.ts ./
COPY deploy/publish-studio.ts deploy/
COPY web/ web/
RUN npm run build && npm prune --omit=dev --no-audit --no-fund

# Validate the packs in the build stage. Only the library fields reach the gateway image.
COPY server/packs.mjs server/files.mjs ./server/
COPY problems/ problems/
COPY shared/blog/ shared/blog/
RUN node --input-type=module -e "import { catalog } from './server/packs.mjs'; const packs = catalog(); if (!packs.length) throw Error('Empty catalog'); process.stdout.write(JSON.stringify(packs))" > catalog.json

FROM node:24-bookworm-slim
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --from=build /app/catalog.json ./catalog.json
COPY server/files.mjs server/google-cloud.mjs server/hosted.mjs server/studio-machine.mjs server/wake.mjs ./server/
COPY bin/studio-wake.mjs ./bin/
USER node
EXPOSE 8080
CMD ["node", "bin/studio-wake.mjs"]
