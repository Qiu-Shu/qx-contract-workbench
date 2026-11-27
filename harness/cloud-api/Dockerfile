FROM node:24.22.1-bookworm-slim AS build
WORKDIR /srv/tingxu
COPY package.json package-lock.json tsconfig.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY src ./src
COPY web ./web
RUN npm run build && npm prune --omit=dev --ignore-scripts --no-audit --no-fund

FROM node:24.22.1-bookworm-slim
WORKDIR /srv/tingxu
ENV NODE_ENV=production BIND_HOST=0.0.0.0 PORT=4100
COPY --from=build /srv/tingxu/node_modules ./node_modules
COPY --from=build /srv/tingxu/dist ./dist
COPY package.json ./
COPY migrations ./migrations
COPY web/index.html web/account.css ./web/
USER node
EXPOSE 4100
CMD ["node", "dist/server.js"]
