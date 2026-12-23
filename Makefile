# Starr Claims Copilot: the single entry point. Run `make help`.
.DEFAULT_GOAL := help
.PHONY: help setup dev db db-reset studio admin seed-workbench data test eval eval-fake lint check build deploy clean onprem-up onprem-down onprem-logs

help: ## Show this help
	@echo "Usage: make <target>"
	@echo ""
	@grep -hE '^[a-zA-Z_-]+:.*?## .*$$' $(MAKEFILE_LIST) | sort | \
		awk 'BEGIN {FS = ":.*?## "}; {printf "  \033[36m%-13s\033[0m %s\n", $$1, $$2}'

setup: ## Run once after clone: install deps, create .env from .env.example, start Postgres, migrate (then set SESSION_SECRET in .env)
	bun install
	cp -n .env.example .env || true
	$(MAKE) db

dev: ## Start Postgres and the Next.js dev server (jobs run in-process locally)
	docker compose up -d --wait db
	bun run dev

db: ## Start local Postgres and apply migrations
	docker compose up -d --wait db
	bunx prisma migrate dev
	bunx prisma generate
	bunx next typegen

db-reset: ## Drop and recreate the LOCAL database (asks for confirmation)
	bunx prisma migrate reset

studio: ## Browse the local database in Prisma Studio
	bunx prisma studio

admin: ## Create an admin and print an invite link (asks which database first): make admin EMAIL=you@x NAME="Full Name"
	bun scripts/create-admin.ts --email "$(EMAIL)" --name "$(NAME)"

seed-workbench: ## Fill a LOCAL database with synthetic decisions for metrics, audit and chat: make seed-workbench PASSWORD="<12+ chars>"
	bun scripts/seed-workbench.ts --password "$(PASSWORD)"

data: ## Download the claims pack (60 claims) into data/pack (gitignored)
	mkdir -p data/pack
	curl -sSL -o data/pack/pack.zip "https://d2ufls9ug2ki79.cloudfront.net/uploaded/1797832538736-starr_claims_v1.zip"
	cd data/pack && unzip -q -o pack.zip

test: ## Run unit and integration tests (needs Postgres from make db)
	bun test src

eval-fake: ## Offline eval of the gold set + evals/cases (free, no API key); writes evals/results, fails on any decision/payable/flag miss
	bun scripts/eval.ts --fake --gate

eval: ## Live eval with Claude extraction (needs make data, ANTHROPIC_API_KEY); prints the estimate, spends only with ARGS=--yes
	bun scripts/eval.ts --live $(ARGS)

lint: ## Lint and typecheck
	bun run lint
	bunx next typegen
	bunx tsc --noEmit

check: lint test ## Lint, typecheck and tests: the pre-PR gate

build: ## Production build
	bun run build

deploy: ## Deploy to Vercel (Mumbai, bom1) as production
	bunx vercel --prod

clean: ## Remove build output and dependencies
	rm -rf .next node_modules

ONPREM := docker compose -f docker-compose.onprem.yml --env-file .env.onprem

onprem-up: ## On-prem: build images, migrate, start Postgres + app (needs .env.onprem)
	@test -f .env.onprem || { echo "Missing .env.onprem: cp .env.onprem.example .env.onprem and fill it in"; exit 1; }
	$(ONPREM) up -d --build --wait db app

onprem-down: ## On-prem: stop the stack (data volume is kept)
	$(ONPREM) down

onprem-logs: ## On-prem: follow app, migration and database logs
	$(ONPREM) logs -f --tail=200
