---
type: Subsystem
title: Subscription Plans
description: Defines SaaS plan tiers, seat metering counters, mid-cycle proration rules, and trial expiration workflows.
resource: src/billing/plans.js
status: stable
tags: [billing, subscriptions, tiers, metering, proration, saas]
sources:
  - src/billing/metering.js
generated:
  by: eval-fixture
  at: 2026-12-01T00:00:00Z
---

# Overview
Subscription Plans manages catalog entitlements across Free, Team, and Enterprise tiers. Seat usage events are aggregated in `src/billing/metering.js` and rolled into the next invoice period without mutating historical ledger lines.

# Rules
- Upgrades take effect immediately with daily mid-cycle proration credit.
- Downgrades apply at the end of the current billing period to avoid surprise access loss.
- Expired trials transition to read-only mode after a 7-day grace window.
