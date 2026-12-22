---
type: Subsystem
title: Billing Ledger
description: Handles invoice generation, double-entry ledger reconciliation, subscription payments, and Stripe webhook processing.
resource: src/billing/invoice-engine.js
status: stable
tags: [billing, invoices, payments, stripe, webhook, ledger]
sources:
  - src/billing/webhook.js
generated:
  by: eval-fixture
  at: 2026-12-01T00:00:00Z
---

# Overview
The Billing Ledger calculates prorated invoices in `src/billing/invoice-engine.js` and processes idempotent payment webhooks in `src/billing/webhook.js`.

# Invariants
- Verify webhook HMAC signatures before mutating invoice state.
- All ledger amounts are stored as integer minor units (cents).
