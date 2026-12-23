# syntax=docker/dockerfile:1
# On-prem image for the claims copilot. Targets:
#   runner  (default) the Next.js server
#   migrate           one-shot `prisma migrate deploy`
ARG BUN_VERSION=1.3.14

FROM oven/bun:${BUN_VERSION}-slim AS base
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1

# Installing inside the Linux image pulls sharp's native binary for this platform (x64 or arm64).
FROM base AS deps
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile

FROM deps AS builder
COPY . .
# Prisma 7 writes the client to src/generated/prisma (gitignored), so it is generated here.
# The build never connects to the database; the URL only satisfies prisma.config.ts.
RUN DATABASE_URL="postgresql://build:build@localhost:5432/build" bunx prisma generate \
  && bun run build

FROM deps AS migrate
COPY prisma ./prisma
COPY prisma.config.ts ./
# The CLI downloads its schema engine on first use; do it now, as root, so the image works offline and read-only.
RUN DATABASE_URL="postgresql://build:build@localhost:5432/build" bunx prisma version
USER bun
CMD ["bunx", "prisma", "migrate", "deploy"]

FROM base AS runner
ENV NODE_ENV=production \
    PORT=3000 \
    HOSTNAME=0.0.0.0
COPY --from=builder /app/.next/standalone ./
COPY --from=builder /app/.next/static ./.next/static
# Application files stay root-owned and read-only; only the Next cache is writable.
RUN mkdir -p .next/cache && chown -R bun:bun .next/cache
USER bun
EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=5s --start-period=20s --retries=3 \
  CMD ["bun", "-e", "fetch('http://127.0.0.1:3000/api/health').then(r => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["bun", "server.js"]
