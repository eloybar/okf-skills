---
type: Subsystem
title: Observability Telemetry
description: OpenTelemetry distributed tracing, structured JSON logging, Prometheus metrics, SLO burn alerts, PII redaction rules, sampling policy, and dashboard inventory.
resource: src/telemetry/tracer.js
status: stable
tags: [observability, telemetry, opentelemetry, tracing, logging, metrics, prometheus, slo, pii]
sources:
  - src/telemetry/metrics.js
generated:
  by: eval-fixture
  at: 2026-12-01T00:00:00Z
---

# Overview
Observability Telemetry standardizes distributed tracing, structured logging, and metric instrumentation across all backend services. Tracing initialization lives in `src/telemetry/tracer.js`, while Prometheus counter/histogram registration and cardinality guards live in `src/telemetry/metrics.js`. Every service emits correlated `traceId` and `spanId` attributes to support low-latency root-cause investigation during incidents without flooding storage backends.

# OpenTelemetry Tracing
All incoming HTTP requests, outbound RPC calls, background queue jobs, and SQL database queries are wrapped in OpenTelemetry spans using W3C Trace Context propagation (`traceparent` and `tracestate` headers). Span names must stay low-cardinality by using route templates such as `GET /api/invoices/:id` rather than raw URL paths containing resource identifiers.
- Always propagate context asynchronously across worker queues by storing the serialized `traceparent` header inside message envelope metadata.
- Set `span.recordException(err)` and `SpanStatusCode.ERROR` only for unexpected 5xx failures or unhandled exceptions; expected 4xx validation errors remain `UNSET` with an integer `http.response.status_code` attribute.
- BatchSpanProcessor uses a 2048-span memory queue, a 5-second scheduled export interval, and a 10-second export timeout. When the export queue fills during downstream collector outages, oldest spans are dropped silently and counted via `otel_spans_dropped_total`.
- Never attach full HTTP request bodies, SQL bind parameter arrays, or raw stack-local environment variables to span events. Record structural metadata such as byte length, table name, retry count, and error class instead.
- Internal health-check routes (`/healthz`, `/readyz`, `/metrics`) are excluded from tracing at the HTTP instrumentation filter layer so synthetic probes do not dominate trace ingestion budgets or skew latency percentiles.
- Local development uses the console or local OTLP loopback endpoint (`http://127.0.0.1:4318`) so developer machines never transmit spans to shared staging or production collectors.

# Structured JSON Logging
Services emit newline-delimited UTF-8 JSON objects to `stdout` for container log shipping. Free-form multi-line plain-text logs are disallowed in production because they break structured parsing, correlation joins, and automated alert extractors.
- Required base fields on every log line: `timestamp` (ISO 8601 UTC), `level` (`debug`, `info`, `warn`, `error`, `fatal`), `service`, `env`, `msg`, and optional `traceId`, `spanId`, `requestId`, and `tenantHash`.
- Use `info` for lifecycle milestones (startup, shutdown, migration start/finish, job completion summary), `warn` for recoverable anomalies (retry exhaustion approaching, fallback cache hit, rate-limit trigger), and `error` for unrecoverable failures requiring operator awareness.
- Production services run at `info` level by default. Enabling `debug` logging requires a time-bounded runtime flag override capped at 30 minutes to prevent log-volume spikes and unexpected ingestion billing.
- Log messages must be static template strings with structured fields placed in sibling JSON properties (e.g., `logger.info({ orderId, durationMs }, 'invoice rendered')`) rather than string-interpolated dynamic messages.
- Rate-limit repetitive warning logs emitted from tight retry loops using a per-key token bucket (maximum 10 identical warnings per minute per process) and attach a `suppressedCount` field on the next emitted summary line.
- Ensure graceful shutdown flushes buffered log writers before exiting so fatal crash diagnostics are not truncated by container orchestration termination signals.

# Prometheus Metrics
Custom application metrics are exposed in OpenMetrics / Prometheus text format on `/metrics` via `src/telemetry/metrics.js`. Scraping runs every 15 seconds on an internal non-routed port so external clients cannot enumerate internal operational counters or traffic volume.
- Counter names follow `<subsystem>_<entity>_<unit>_total` (for example, `http_requests_total`, `billing_invoices_issued_total`, `notify_dlq_messages_total`).
- Histogram bucket boundaries are tuned to SLO thresholds: HTTP request latency uses `[0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10]` seconds; background queue processing duration uses `[0.05, 0.2, 0.5, 1, 5, 15, 60, 300]` seconds.
- Cardinality Guard: NEVER place unbounded values (`userId`, `email`, `requestId`, `invoiceId`, raw IP addresses, or raw exception strings) in Prometheus label values. Only bounded enumerations (`method`, `routeTemplate`, `statusClass`, `queueName`, `region`, `planTier`) are permitted.
- Every new metric registered in `src/telemetry/metrics.js` must specify an explicit `help` description, `labelNames` allowlist, and unit suffix (`_seconds`, `_bytes`, `_total`).
- Track collector and exporter health with `telemetry_export_errors_total` and `telemetry_buffer_occupancy_ratio` so silent telemetry blind spots trigger pager alerts independently of application traffic alerts.

# SLO Burn Alerts
Service-Level Objectives (SLOs) define reliability budgets across availability and latency indicators. Alerting rules use multi-window multi-burn-rate thresholds rather than single-spike checks to reduce false-positive paging while detecting sustained outages quickly.
- **Availability SLO**: 99.95% of non-bot HTTP requests return status `< 500` measured over a rolling 30-day window.
- **Latency SLO**: 99.0% of authenticated API gateway requests complete within 300 ms p99 measured over a rolling 30-day window.
- **Fast Burn (Page)**: Alert severity `SEV-1` when the 5-minute AND 1-hour error burn rates both exceed `14.4x` (consuming 2% of the 30-day budget in 1 hour). Pages the on-call engineer immediately and references the Incident Runbook.
- **Slow Burn (Page / Ticket)**: Alert severity `SEV-2` when the 30-minute AND 6-hour error burn rates both exceed `6x` (consuming 5% of the budget in 6 hours). Opens an incident ticket during business hours or pages if sustained past 2 hours.
- **Drift Burn (Ticket)**: Alert severity `info` when the 24-hour AND 3-day burn rates exceed `1x` so teams prioritize reliability fixes in the next sprint before exhausting monthly error budgets.
- Every alert rule definition must carry `runbook_url`, `dashboard_uid`, `owner_team`, and `summary` annotations; CI rejects alert rules missing any required annotation.

# PII Redaction Rules
All telemetry exporters pass records through deterministic scrubbing middleware before leaving the application process. Privacy compliance prohibits transmitting raw credentials, payment details, or personally identifiable information (PII) into observability storage.
- **Denied Header Keys**: `authorization`, `cookie`, `set-cookie`, `x-api-key`, `x-auth-token`, `proxy-authorization` are unconditionally replaced with `"[REDACTED]"`.
- **Denied JSON Field Names**: `password`, `passwd`, `secret`, `token`, `accessToken`, `refreshToken`, `ssn`, `taxId`, `cardNumber`, `cvv`, `bankAccount`, `routingNumber`, `privateKey`, and `webhookSecret` are scrubbed recursively up to object depth 8.
- **Email & Phone Masking**: Email addresses in free-form error strings are masked to `u***@domain` and E.164 phone numbers retain only the final 4 digits before serialization.
- **Tenant Correlation**: Use a keyed HMAC-SHA256 truncated hash (`tenantHash`, 12 hex characters) rather than raw tenant billing names or customer emails so engineers can correlate tenant-specific spikes without exposing identities.
- **IP Address Handling**: Truncate IPv4 client addresses to `/24` and IPv6 addresses to `/48` inside access logs; full client IPs remain solely in ephemeral edge security memory during active rate-limit enforcement.
- Redaction regressions are tested with synthetic canary strings (RFC 2606 example domains and RFC 5737 test IP `192.0.2.10`) in unit tests on every pull request.

# Sampling Policy
Distributed trace sampling balances diagnostic fidelity against storage cost using head-based parent sampling combined with tail-based collector retention rules.
- **Default Head Sampling**: Production services sample 5% of healthy baseline HTTP traces using deterministic trace-ID ratio sampling so every downstream span in a sampled trace is kept intact.
- **Always-Sample Rules**: Any trace containing an HTTP 5xx error, an unhandled exception, a latency exceeding 1500 ms, or a synthetic canary header (`x-canary-probe: 1`) is retained at 100% by the tail-sampling collector pipeline.
- **High-Volume Read Endpoints**: Static asset fetches, CORS preflight `OPTIONS` requests, and background heartbeat polls are downsampled to 0.5% to preserve collector capacity for mutating business workflows.
- **Debug Burst Override**: During active SEV-1 incident mitigation, the incident commander may raise head sampling to 50% for a single affected service for up to 2 hours via config flag.
- **Collector Backpressure**: If collector memory exceeds 80% of its soft limit, tail-sampling automatically halves baseline healthy trace retention while preserving error and high-latency trace retention untouched.
- Review quarterly sampling volume reports against trace-to-incident usefulness metrics before increasing default sampling percentages.

# Dashboard Inventory
Core operational dashboards are provisioned declaratively as versioned JSON definitions so manual UI drift cannot hide critical regressions.
- **Platform Golden Signals** (`uid: golden-signals`): Request throughput, error rate percentage, p50/p95/p99 latency histograms, saturation CPU/memory gauges, and active SLO burn-rate panels across all services.
- **Edge Gateway & Rate Limiting** (`uid: edge-gateway`): Per-route 429 throttle counts, upstream timeout breakdown, TLS handshake latency, and top offending `/24` client prefixes.
- **Billing & Webhook Health** (`uid: billing-health`): Invoice issuance rate, payment ledger reconciliation lag, Stripe webhook verification failures, and duplicate-idempotency suppression counts.
- **Notification Queue & DLQ** (`uid: notify-queues`): Email/SMS/webhook enqueue vs. delivery rates, exponential backoff retry depth, dead-letter queue growth, and provider latency percentiles.
- **Auth & Session Security** (`uid: auth-security`): Token refresh rates, replay-detection revocations, CSRF rejection counters, Redis session store latency, and cookie signature verification failures.
- **Database & Migrations** (`uid: db-migrations`): Connection pool utilization, lock wait durations, slow query histograms, replication lag, and schema migration execution receipts.
- **Telemetry Pipeline Self-Health** (`uid: otel-self`): Span export errors, dropped span counts, log ingestion bytes per service, Prometheus scrape latency, and active metric series cardinality per team.

# Operational Verification Checklist
When adding a new endpoint, worker queue, or external integration, verify each observability requirement before shipping to production:
1. Trace spans use low-cardinality route or job template names and propagate `traceparent` across async boundaries.
2. Structured logs include `service`, `env`, `msg`, and trace correlation identifiers without string interpolation of PII.
3. Metrics avoid unbounded labels and expose proper Prometheus unit suffixes (`_total`, `_seconds`, `_bytes`).
4. At least one SLO or anomaly alert rule links directly to an active runbook and operational dashboard.
5. PII redaction tests confirm credentials, cookies, tokens, and synthetic payment numbers never appear in captured exporter buffers.
6. Local and CI tests run with loopback or mock exporters so test suites remain deterministic and offline-safe.
7. Confirm dashboard JSON changes validate cleanly in CI and keep query windows bounded to prevent heavy ad-hoc scans against long-term metric retention tiers.
8. Document any new sampling exceptions or temporary debug-log overrides with an expiration date and owning team identifier.
