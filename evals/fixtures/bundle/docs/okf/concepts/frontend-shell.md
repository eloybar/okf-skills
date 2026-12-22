---
type: Subsystem
title: Frontend Shell
description: Client-side React router, navigation chrome, layout wrapper, and global error boundary for the webapp UI.
resource: web/app/router.tsx
status: stable
tags: [frontend, react, ui, layout, navigation]
sources:
  - web/components/layout.tsx
generated:
  by: eval-fixture
  at: 2026-12-01T00:00:00Z
---

# Overview
The Frontend Shell mounts top-level routes in `web/app/router.tsx` inside the shared chrome defined in `web/components/layout.tsx`.

# Invariants
- Keep route loaders free of direct secret tokens; fetch session state via HttpOnly cookies.
