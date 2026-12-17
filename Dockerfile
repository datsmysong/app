# syntax=docker/dockerfile:1

# Base images are pinned by digest; Dependabot moves the digests.
# Node 26.15.1 fixes CVE-2026-143945 in JSON.parse. Docker Hub publishes `node:26.15.1` only once every
# architecture is built, so until then the images come from arm64v8/node, the same official build for the
# server's platform. Move back to node:26 and node:26-slim once Dependabot can.

# Build the backend with dev dependencies and the shared types from commons/.
FROM arm64v8/node:26.15.1@sha256:d0a5a8e2c7e2e94fe1fea26bf949fa98e8826d6963e1eee95713efc80c902587 AS build
WORKDIR /app
COPY commons/ commons/
WORKDIR /app/backend
COPY backend/package.json backend/package-lock.json ./
RUN npm ci
COPY backend/ ./
RUN npm run build

# Production dependencies only, without install scripts. commons/ is a dev dependency: the server
# only uses its types, which the build erases.
FROM arm64v8/node:26.15.1-slim@sha256:cf4a483feed3c75821f695aacae06a21fdc1fa4cddfc1371a6265b483557be2e AS deps
WORKDIR /app/backend
COPY backend/package.json backend/package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts

FROM arm64v8/node:26.15.1-slim@sha256:cf4a483feed3c75821f695aacae06a21fdc1fa4cddfc1371a6265b483557be2e
ENV NODE_ENV=production
WORKDIR /app/backend
COPY --from=deps /app/backend/package.json ./
COPY --from=deps /app/backend/node_modules node_modules/
COPY --from=build /app/backend/build build/
USER node
EXPOSE 3000
# The slim image has no curl, so Node itself asks the server for /health.
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD ["node", "-e", "fetch(`http://127.0.0.1:${process.env.PORT || 3000}/health`).then((response) => process.exit(response.ok ? 0 : 1), () => process.exit(1))"]
CMD ["node", "build/server.js"]
