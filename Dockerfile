# syntax=docker/dockerfile:1

# Base images are pinned by digest; Dependabot moves the digests.

# Build the backend with dev dependencies and the shared types from commons/.
FROM node:26@sha256:92161bd46fb90ae229ff170d73c37f231bb152f52d2264b72b8ac5d00c760f21 AS build
WORKDIR /app
COPY commons/ commons/
WORKDIR /app/backend
COPY backend/package.json backend/package-lock.json ./
RUN npm ci
COPY backend/ ./
RUN npm run build

# Production dependencies only, without install scripts. commons/ is a dev dependency: the server
# only uses its types, which the build erases.
FROM node:26-slim@sha256:a74d637856659a6f5bb7e8e815a0c9c0be1901711ae0d0279c1e8a53e8d0c27e AS deps
WORKDIR /app/backend
COPY backend/package.json backend/package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts

FROM node:26-slim@sha256:a74d637856659a6f5bb7e8e815a0c9c0be1901711ae0d0279c1e8a53e8d0c27e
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
