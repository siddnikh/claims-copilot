# On-prem install (Docker Compose)

This runs the claims copilot inside Starr's own environment: Postgres, a one-shot migration, and the Next.js app, all on one Docker host. Claim documents, extractions, decisions and the audit log stay on that host. The only traffic that leaves it goes to the model endpoint (`ANTHROPIC_BASE_URL`) and the core SOAP system (`CORE_SOAP_URL`).

## What runs

| Service | Image | Role |
|---|---|---|
| `db` | `postgres:17` | All data, including document bytes, in the named volume `pgdata`. Not published on a host port. |
| `migrate` | `claims-copilot-migrate:<tag>` (Dockerfile target `migrate`) | Runs `prisma migrate deploy` once, then exits. The app starts only after it succeeds. |
| `app` | `claims-copilot:<tag>` (Dockerfile target `runner`) | Next.js standalone server on port 3000, running as the non-root `bun` user. Healthcheck: `GET /api/health` (checks the database). |

Jobs (ingest, page reading, adjudication, core push and reconcile) run inside the `app` process. QStash is not used on-prem: it is a hosted service outside India, and with `QSTASH_TOKEN` empty the app runs each job in-process with its state in the Postgres `Job` table, and `/api/jobs/*` return 404. A job whose in-process timer is lost (for example when the app container restarts mid-job) stays in the `Job` table as queued or running; the app re-dispatches such jobs on its own sweep interval, so no external scheduler is needed.

## Hardware sizing for 40,000 claims a month

The heavy work, reading pages with a vision model, runs on the model endpoint, not on this host. The host does downloads, PDF splitting, image resizing (sharp), the rules engine and Postgres.

Load: 40,000 claims a month is about 1,800 per working day. At 10 to 40 pages a claim (say 20 on average), that is about 36,000 pages a day, or 60 pages a minute over a 10-hour day. With a model latency of 10 to 30 seconds a page, the app holds roughly 10 to 30 model calls open at peak, which one Node process handles easily.

Storage is the number to plan for. Postgres stores each uploaded file and, for multi-page PDFs, each split page, so stored bytes are roughly twice the uploaded size. The synthetic pack averages 0.9 MB of files a claim; real phone photos and scans are larger.

| Uploaded size per claim | Stored per month | Stored per year |
|---|---|---|
| 1 MB | about 80 GB | about 1 TB |
| 5 MB | about 400 GB | about 5 TB |

| Role | Pilot (5 officers, a few hundred claims a month) | Full volume (40,000 claims a month) |
|---|---|---|
| App host | 2 vCPU, 4 GB RAM | 4 vCPU, 8 GB RAM |
| Database | Same host, 100 GB SSD | Separate host or the same host with 8 vCPU, 32 GB RAM; NVMe SSD sized for at least 1 year at the measured claim size, plus room for backups |
| Network | Outbound HTTPS to the model endpoint and core | Same; budget about 2x the uploaded bytes a month to the model endpoint |

Measure the real average claim size in the pilot and redo the storage line before buying disks. Retention periods (set by Starr compliance, see `docs/data-residency.md`) decide whether storage keeps growing or levels off.

## Install

Requirements: Docker Engine 24 or newer with the Compose plugin (v2.20 or newer), and outbound HTTPS to the model endpoint and the core system.

1. Get the code onto the host (git clone, or a release tarball for air-gapped hosts, see below).
2. Create the configuration:
   ```bash
   cp .env.onprem.example .env.onprem
   chmod 600 .env.onprem
   ```
   Fill in at least `POSTGRES_PASSWORD` (use `openssl rand -hex 24`), `ANTHROPIC_API_KEY`, `ANTHROPIC_BASE_URL` for an India-hosted endpoint, and the `CORE_*` values. Every variable is described in `.env.onprem.example`.
3. Build and start:
   ```bash
   make onprem-up
   ```
   This builds both images, starts Postgres, applies migrations and waits until the app's healthcheck passes. The app is then on `http://127.0.0.1:3000` (change with `APP_BIND` and `APP_PORT`).
4. Check it:
   ```bash
   curl -fsS http://127.0.0.1:3000/api/health     # {"ok":true}
   make onprem-logs                               # follow logs; Ctrl-C to stop following
   ```
5. Stop with `make onprem-down`. The database volume is kept. `docker compose -f docker-compose.onprem.yml --env-file .env.onprem down -v` also deletes all data; only run that on purpose.

### Model endpoint and data residency

`ANTHROPIC_BASE_URL` points the Anthropic SDK at any endpoint that speaks the Anthropic Messages API, such as an LLM gateway or proxy hosted in India. Set `EXTRACTION_MODEL` if that endpoint names the model differently. Keep `ALLOW_OFFSHORE_INFERENCE=false` for real claims: with no `ANTHROPIC_BASE_URL`, the app then refuses to send documents to `api.anthropic.com` rather than sending them out of India. At the first model call the app logs `[llm] inference residency: gateway via <host>`, which is the line to check in `make onprem-logs`. Cloud provider deployments that use their own SDKs (for example AWS Bedrock) are not wired in yet and need a code change in `src/lib/llm.ts`.

### Eval hook

`EVAL_HOOK_ENABLED=true` turns on `POST /api/eval/claims` for an automated eval run. Keep it `false` in production. The optional `EVAL_HOOK_*` and `EVAL_ALLOWED_FILE_HOSTS` settings limit who can use it and for how long.

## TLS with a reverse proxy

The app speaks plain HTTP and is published on `127.0.0.1` only. Put a reverse proxy in front for TLS, using Starr's internal certificate authority or a public certificate. A minimal nginx server block:

```nginx
server {
    listen 443 ssl;
    server_name claims.starr.internal;

    ssl_certificate     /etc/nginx/tls/claims.crt;
    ssl_certificate_key /etc/nginx/tls/claims.key;
    ssl_protocols       TLSv1.2 TLSv1.3;

    client_max_body_size 100m;   # multi-file claim uploads

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host              $host;
        proxy_set_header X-Forwarded-For   $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto https;
        proxy_buffering off;       # Next.js streams pages
        proxy_read_timeout 300s;
    }
}

server {
    listen 80;
    server_name claims.starr.internal;
    return 301 https://$host$request_uri;
}
```

If the proxy runs on another machine, set `APP_BIND=0.0.0.0` and firewall port 3000 so only the proxy can reach it. Set `EVAL_PUBLIC_BASE_URL=https://claims.starr.internal` if the eval hook is used behind the proxy. The app cannot see its public address from inside the container, so without it `status_url` points at `http://localhost:<APP_PORT>`.

## Backups

Postgres holds everything, including document bytes, so one `pg_dump` is a complete backup. A nightly cron entry on the Docker host (`crontab -e` as a user in the `docker` group), keeping 14 days:

```cron
# 01:30 every night: compressed custom-format dump, then delete dumps older than 14 days
30 1 * * * cd /opt/claims-copilot && docker compose -f docker-compose.onprem.yml --env-file .env.onprem exec -T db sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc' > /backups/claims-$(date +\%F).dump && find /backups -name 'claims-*.dump' -mtime +14 -delete
```

1. `/backups` should be a separate disk or a mounted backup target inside India, encrypted at rest. The dumps contain PHI.
2. Test a restore every month on a scratch host. Restore into an empty database:
   ```bash
   docker compose -f docker-compose.onprem.yml --env-file .env.onprem up -d --wait db
   docker compose -f docker-compose.onprem.yml --env-file .env.onprem exec -T db \
     sh -c 'pg_restore -U "$POSTGRES_USER" -d "$POSTGRES_DB" --clean --if-exists' < /backups/claims-2026-12-23.dump
   make onprem-up
   ```
3. At full volume the dump grows by the storage figures above. When nightly dumps get too slow, move to continuous archiving (WAL archiving with a tool such as pgBackRest), which also gives point-in-time recovery.

## Upgrades

1. Take a backup (the cron command above, run by hand).
2. Get the new code (`git pull`, or unpack the new release).
3. Set `IMAGE_TAG` in `.env.onprem` to the new version, so the previous images stay available for rollback.
4. Run `make onprem-up`. Compose rebuilds the images, runs `prisma migrate deploy` with the new migrations, and replaces the app container. Jobs that were in flight are picked up again by the app's sweep after it restarts.
5. Rollback: set `IMAGE_TAG` back and run `make onprem-up`. If the new release ran a migration that the old code cannot work with, restore the backup from step 1 first. Migrations are forward-only.

## Air-gapped hosts

The images need the internet only while they are built. To install on a host without internet access:

1. On a connected build machine with the same CPU architecture as the target (x64 or arm64, because sharp's native binary is chosen at build time):
   ```bash
   docker compose -f docker-compose.onprem.yml --env-file .env.onprem build
   docker pull postgres:17
   docker save claims-copilot:<tag> claims-copilot-migrate:<tag> postgres:17 | gzip > claims-copilot-<tag>.tar.gz
   ```
2. Copy the tarball, `docker-compose.onprem.yml`, `.env.onprem.example`, `Makefile` and this guide to the target host.
3. On the target: `docker load < claims-copilot-<tag>.tar.gz`, create `.env.onprem` with the same `IMAGE_TAG`, then start without building:
   ```bash
   docker compose -f docker-compose.onprem.yml --env-file .env.onprem up -d --no-build --wait db app
   ```
4. The running app still needs network routes to the model endpoint and the core system. On a fully isolated network both must be inside it: an India or on-site model gateway behind `ANTHROPIC_BASE_URL`, and the core reachable at `CORE_SOAP_URL`.
5. The eval hook downloads claim files from the URLs it is given, so it only works for hosts reachable from the app.
