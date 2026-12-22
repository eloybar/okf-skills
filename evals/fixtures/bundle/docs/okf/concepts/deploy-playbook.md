---
type: Playbook
title: Deploy Playbook
description: Production release automation, CI verification workflows, blue-green rollout steps, and emergency rollback procedures.
resource: deploy/release.sh
status: stable
tags: [deployment, ci, release, rollback, operations]
sources:
  - .github/workflows/ci.yml
generated:
  by: eval-fixture
  at: 2026-12-01T00:00:00Z
---

# Overview
Releases execute through `deploy/release.sh` after `.github/workflows/ci.yml` passes all automated checks.

# Rollback
To roll back a failed release, re-run `deploy/release.sh --rollback <previous-tag>` and verify health endpoints return HTTP 200.
