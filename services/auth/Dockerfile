# syntax=docker/dockerfile:1

# ---- base: runtime OS packages shared by every stage ----
FROM node:22-alpine AS base
# Prisma's query engine needs OpenSSL on Alpine.
RUN apk add --no-cache openssl
WORKDIR /app

# ---- deps: full dependency tree from the lockfile ----
FROM base AS deps
COPY package.json package-lock.json ./
RUN npm ci

# ---- dev: used by docker-compose (source is bind-mounted, tsx watches it) ----
FROM deps AS dev
COPY . .
RUN npx prisma generate
EXPOSE 4000
CMD ["sh", "-c", "npx prisma migrate deploy && npx prisma generate && npm run dev"]

# ---- build: compile TypeScript to dist/ ----
FROM deps AS build
COPY . .
RUN npx prisma generate && npm run build

# ---- production: compiled JS, production dependencies only, non-root ----
FROM base AS production
ENV NODE_ENV=production
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY prisma ./prisma
RUN npx prisma generate
COPY --from=build /app/dist ./dist
USER node
EXPOSE 4000
# Healthy only while the service answers and reaches its database (/auth/health is 503 otherwise). The start period
# covers `prisma migrate deploy`. busybox wget ships with Alpine (no curl); it exits non-zero on any non-2xx reply.
HEALTHCHECK --interval=10s --timeout=5s --start-period=30s --retries=3 \
  CMD wget -q -O /dev/null "http://127.0.0.1:${AUTH_PORT:-4000}/auth/health" || exit 1
CMD ["sh", "-c", "npx prisma migrate deploy && exec node dist/server.js"]
