FROM node:22-alpine AS builder
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/server/package.json apps/server/package.json
COPY apps/web/package.json apps/web/package.json
RUN npm ci --workspace=apps/server
COPY apps/server apps/server
RUN npm --workspace=apps/server run build

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
COPY apps/server/package.json apps/server/package.json
COPY apps/web/package.json apps/web/package.json
RUN npm ci --omit=dev --workspace=apps/server
COPY --from=builder /app/apps/server/dist apps/server/dist
COPY --from=builder /app/apps/server/src/db/migrations apps/server/dist/db/migrations
CMD ["node", "apps/server/dist/server.js"]
