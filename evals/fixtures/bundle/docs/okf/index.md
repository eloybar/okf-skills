---
okf_version: 0.2
---

# Acme Webapp Knowledge Bundle

Synthetic OKF v0.2 fixture bundle for deterministic offline retrieval evaluation.

## Concepts
- [Auth Service](/concepts/auth-service.md) — JWT token issuance, OAuth callbacks, and request authentication middleware.
- [Session Store](/concepts/session-store.md) — Redis-backed browser sessions, signed cookies, CSRF rotation, and forced logout revocation.
- [Billing Ledger](/concepts/billing-ledger.md) — Invoice generation, payment ledger reconciliation, and Stripe webhook handlers.
- [Subscription Plans](/concepts/subscription-plans.md) — SaaS plan tiers, seat metering, mid-cycle proration, and trial expiration.
- [API Gateway](/concepts/api-gateway.md) — Edge HTTP router, per-route rate limiting, and upstream proxy policies.
- [Legacy XML Gateway](/concepts/legacy-xml-gateway.md) — Deprecated SOAP/XML reverse proxy gateway (distractor).
- [Notification Dispatcher](/concepts/notification-dispatcher.md) — Async email, SMS, and webhook delivery queues with backoff retries and DLQ.
- [DB Migrations](/concepts/db-migrations.md) — Forward-only SQL schema migrations and migration runner CLI.
- [Deploy Playbook](/concepts/deploy-playbook.md) — Release script, CI pipeline checks, and rollback procedures.
- [Incident Runbook](/concepts/incident-runbook.md) — SEV-1 escalation, kill switches, mitigation checklists, and postmortem procedures.
- [Observability Telemetry](/concepts/observability-telemetry.md) — OpenTelemetry tracing, structured JSON logging, Prometheus metrics, SLO alerts, and PII redaction.
- [Frontend Shell](/concepts/frontend-shell.md) — Client router, application layout shell, and navigation chrome.
