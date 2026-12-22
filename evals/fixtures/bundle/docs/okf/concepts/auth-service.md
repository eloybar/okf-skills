---
type: Subsystem
title: Auth Service
description: Manages JWT access tokens, refresh rotation, OAuth login callbacks, and HTTP authentication middleware for the webapp.
resource: src/auth/token-service.js
status: stable
tags: [authentication, jwt, oauth, security, middleware]
sources:
  - src/auth/middleware.js
generated:
  by: eval-fixture
  at: 2026-12-01T00:00:00Z
---

# Overview
The Auth Service issues short-lived JWT access tokens signed with rotating keys and validates incoming bearer headers in `src/auth/middleware.js`.

# Invariants
- Never accept unsigned JWT tokens (`alg: none`).
- Rotate refresh tokens on every exchange and revoke the entire token family on replay detection.
