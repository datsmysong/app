# syntax=docker/dockerfile:1

# Base images are pinned by digest; Dependabot moves the digests.

# Build the backend with dev dependencies and the shared types from commons/.
FROM node:26@sha256:70abf790b2a5d932cc4533b4cfedf86934c15d174271d089eb6aadfda9abaa92 AS build
WORKDIR /app
COPY commons/ commons/
WORKDIR /app/backend
COPY backend/package.json backend/package-lock.json ./
RUN npm ci
COPY backend/ ./
RUN npm run build

# Production dependencies only, without install scripts. commons/ is a dev dependency: the server
# only uses its types, which the build erases.
FROM node:26-slim@sha256:a4efc90226635fd02bc899aef20884ba9ecf4c7cd4934c4f574b354bb23cd2cd AS deps
WORKDIR /app/backend
COPY backend/package.json backend/package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts

FROM node:26-slim@sha256:a4efc90226635fd02bc899aef20884ba9ecf4c7cd4934c4f574b354bb23cd2cd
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
