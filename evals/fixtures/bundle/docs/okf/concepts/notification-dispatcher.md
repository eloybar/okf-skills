---
type: Subsystem
title: Notification Dispatcher
description: Asynchronous email, SMS, and outbound webhook delivery queues with exponential backoff retries and dead-letter queue handling.
resource: src/notify/dispatcher.js
status: stable
tags: [notifications, email, sms, webhook, retries, dead-letter, queue]
sources:
  - src/notify/retry-worker.js
generated:
  by: eval-fixture
  at: 2026-12-01T00:00:00Z
---

# Overview
Notification Dispatcher fans out transactional email, SMS, and customer webhook messages through durable work queues. Failed deliveries are processed by `src/notify/retry-worker.js` using capped exponential backoff with jitter.

# Reliability Contracts
- Outbound webhook retries stop after 8 attempts and route payloads to the dead-letter queue (DLQ) for inspection.
- Every notification payload carries an idempotency key so duplicate worker executions do not double-send messages.
- Unsubscribe preferences are checked immediately before dispatch for non-security templates.
