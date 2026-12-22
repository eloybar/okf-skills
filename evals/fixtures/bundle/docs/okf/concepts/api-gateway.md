---
type: Subsystem
title: API Gateway
description: Edge HTTP routing, per-route rate limiting, request throttling, and upstream service proxying via GatewayService.
resource: src/gateway/router.js
status: stable
tags: [gateway, routing, rate-limit, throttling, http, proxy]
sources:
  - src/gateway/rate-limit.js
generated:
  by: eval-fixture
  at: 2026-12-01T00:00:00Z
---

# Overview
`GatewayService` terminates external HTTP traffic in `src/gateway/router.js` and enforces token-bucket rate limits via `src/gateway/rate-limit.js`.

# Guardrails
- Route-level rate limits override global defaults and return HTTP 429 with `Retry-After`.
- Always strip untrusted forwarded IP headers at the edge.
