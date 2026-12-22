---
type: Subsystem
title: DB Migrations
description: Forward-only SQL schema migrations, transactional lock management, and the migration runner CLI.
resource: db/migrations/
status: stable
tags: [database, migrations, schema, sql, postgres]
sources:
  - scripts/migrate.js
generated:
  by: eval-fixture
  at: 2026-12-01T00:00:00Z
---

# Overview
Schema changes are authored as numbered SQL scripts under `db/migrations/` and executed transactionally by `scripts/migrate.js`.

# Invariants
- Never modify an already-applied migration file; add a new forward migration instead.
- Acquire an advisory lock before applying pending schema changes.
