---
type: Subsystem
title: Legacy XML Gateway
description: Deprecated SOAP and XML reverse proxy gateway maintained strictly for archival reference.
resource: src/gateway/legacy-xml.js
status: deprecated
tags: [gateway, router, proxy, xml, soap, legacy, deprecated]
generated:
  by: eval-fixture
  at: 2026-12-01T00:00:00Z
---

# Overview
The Legacy XML Gateway previously terminated SOAP/XML traffic and routed requests to internal proxy backends. It has been superseded by the modern HTTP [API Gateway](/concepts/api-gateway.md) and no longer receives new features or rate-limit updates.

# Migration Note
All active HTTP router and proxy configuration changes belong in `src/gateway/router.js` and `src/gateway/rate-limit.js`.
