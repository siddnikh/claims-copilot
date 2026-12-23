# Starr Claims Copilot

A claims copilot for Starr Health. It reads claim documents with a vision model, computes the payable amount with deterministic policy rules (each line carries a reason and a clause citation), flags fraud, and hands an officer a decision to verify before it is pushed to the SOAP core system.

- Run `make help` to operate the project (`make setup`, then `make dev`).
- Run `make onprem-up` for the on-prem Docker Compose install (see `docs/onprem.md`).
- Run `make eval-fake` to score the copilot against the gold set (see `evals/README.md`).
- Read `ctx/` for product, design, frontend, backend and stack context, and `docs/brief.md` for the client brief.
