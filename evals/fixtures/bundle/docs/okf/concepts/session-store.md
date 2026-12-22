---
type: Subsystem
title: Session Store
description: Manages Redis-backed user sessions, signed HTTP-only cookies, CSRF token rotation, and forced logout revocation lists.
resource: src/auth/session-store.js
status: stable
tags: [session, redis, cookies, csrf, authentication, security]
sources:
  - src/auth/cookie-parser.js
generated:
  by: eval-fixture
  at: 2026-12-01T00:00:00Z
---

# Overview
The Session Store persists opaque server-side session records in Redis and validates signed cookies parsed by `src/auth/cookie-parser.js`. Unlike stateless JWT bearer tokens handled by Auth Service, browser flows rely on session IDs and per-form CSRF tokens.

# Invariants
- Always regenerate the session identifier after privilege elevation or login.
- Maintain a Redis revocation set for immediate invalidation of active browser sessions.
- Rotate CSRF tokens on state-changing requests and enforce `SameSite=Lax` and `HttpOnly` cookie flags.
