# Production gateway: builds the website and serves it from nginx, which also proxies /auth/ and /api/.
# Built from the repository root (docker-compose.prod.yml), so it can read frontend/ and gateway/.

# ---- build: the website's production files (frontend/dist) ----
FROM node:22-alpine AS build
WORKDIR /app
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci
COPY frontend/ ./
RUN npm run build

# ---- gateway: nginx with the built files ----
FROM nginx:1.27-alpine
COPY gateway/security-headers.conf /etc/nginx/security-headers.conf
COPY gateway/csp-policy.conf /etc/nginx/csp-policy.conf
COPY gateway/nginx.prod.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/dist /usr/share/nginx/html
