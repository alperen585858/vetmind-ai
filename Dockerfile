# VetMind web UI: Vite build served by nginx, which also proxies /api to the backend.
# Built by docker-compose.yml (issue #29).
FROM node:22-alpine AS build
WORKDIR /src
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY index.html tsconfig.json vite.config.ts tailwind.config.js postcss.config.js ./
COPY public ./public
COPY src ./src
RUN npm run build

FROM nginx:1.31-alpine
COPY docker/nginx.conf /etc/nginx/conf.d/default.conf
COPY docker/security-headers.conf /etc/nginx/snippets/security-headers.conf
COPY docker/api-proxy.conf /etc/nginx/snippets/api-proxy.conf
COPY --chmod=755 docker/trusted-proxy.sh /docker-entrypoint.d/15-trusted-proxy.sh
COPY --from=build /src/dist /usr/share/nginx/html
EXPOSE 80
