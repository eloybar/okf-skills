---
type: Playbook
title: Incident Runbook
description: Production SEV-1 escalation policy, circuit-breaker kill switches, mitigation checklists, and blameless postmortem workflow.
resource: docs/runbooks/incident.md
status: stable
tags: [incident, sev1, escalation, kill-switch, operations, oncall]
sources:
  - scripts/kill-switch.js
generated:
  by: eval-fixture
  at: 2026-12-01T00:00:00Z
---

# Overview
The Incident Runbook governs response to production availability degradation, security incidents, and cascading dependency failures. On-call engineers can disable degraded subsystems immediately with `scripts/kill-switch.js`.

# SEV-1 Escalation & Mitigation
- Page the incident commander within 5 minutes of confirmed SLO burn or customer-facing outage.
- Prefer toggling a circuit-breaker kill switch over rushing an untested hotfix during active impact.
- Capture a timeline, root cause, and preventative actions in a blameless postmortem within 48 hours of resolution.
