FROM docker.io/oven/bun:1
WORKDIR /app

COPY package.json bun.lock tsconfig.base.json ./
COPY packages/core/package.json packages/core/
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
RUN bun install --frozen-lockfile

COPY packages packages
COPY apps apps
RUN bun run build:web

ENV NODE_ENV=production \
    PORT=3000 \
    WEB_DIST=/app/apps/web/build
EXPOSE 3000
CMD ["bun", "apps/api/src/main.ts"]
