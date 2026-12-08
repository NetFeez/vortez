# Vortez Architecture Guide

This document explains how Vortez works internally, how requests are processed end-to-end, and how teams can run it confidently in production.

## Who This Is For

- Engineers evaluating Vortez for backend and real-time workloads.
- Teams onboarding to an existing Vortez codebase.
- Contributors who need to understand extension points and runtime behavior.

## System At A Glance

```mermaid
flowchart TD
    A[Application Code] --> B[Vortez Server]
    B --> C[Config]
    B --> D[Router]
    D --> E[HTTP Rules]
    D --> F[WebSocket Rules]
    E --> G[HttpMiddleware Pipeline]
    F --> H[WsMiddleware Pipeline]
    G --> I[Response Helpers]
    H --> J[WebSocket Client]
    I --> K[Template Engine]
    B --> L[Logger Manager]
    B --> M[Utilities]
    B --> N[Beta Modules: JWT + Mail]
```

## Request Lifecycle (HTTP)

```mermaid
flowchart TD
    A[Incoming HTTP request] --> B[Router.requestManager]
    B --> C[Build Request object]
    C --> D[Build Response object]
    D --> E[Routing Algorithm route]
    E --> F{Rule matched}
    F -->|No| G[Response.sendError 404]
    F -->|Yes| H[HttpRule.exec]
    H --> I[Run HTTP middleware pipeline]
    I --> J{Pipeline status}
    J -->|Success| K[Route action executes]
    J -->|Error| L[Error middleware or default handler]
    K --> M[send/sendJson/sendFile/sendFolder/sendTemplate]
    L --> N[ServerError or 500 response]
    M --> O[Gate finally: request.body.cleanup]
    N --> O
```

### Key behavior

- Route parameters are extracted before action execution.
- Middleware is snapshot-based at rule registration time.
- `request.body` is a `RequestBody` (lazy). It can be configured by middleware/handler before consumption (`max/mime/storage/multipart`) and then consumed via `json/text/form/parse/get/tmp/save/process`.
- Body acquisition supports memory, disk, or auto spill-to-disk; multipart files are streamed to temp files.
- Gate performs `request.body.cleanup()` in a `finally` block, so owned temp files are removed even on errors.
- If no route matches, Vortez returns a 404 error page.
- File and folder responses include path-safety checks for traversal protection.

## Request Lifecycle (WebSocket)

```mermaid
flowchart TD
    A[Upgrade request] --> B[Router.upgradeManager]
    B --> C[Build Request + WebSocket wrapper]
    C --> D[Routing Algorithm route]
    D --> E{Rule matched}
    E -->|No| F[Reject 404]
    E -->|Yes| G[WsRule.exec]
    G --> H[Run WS middleware pipeline]
    H --> I{Connection state}
    I -->|pending and valid| J[Accept handshake]
    I -->|error| K[Reject handshake]
    J --> L[Route action executes]
    L --> M[message/close/finish/error events]
```

### Key behavior

- WS routes also support middleware and error middleware.
- If middleware completes and state is pending, handshake is auto-accepted.
- Errors before accept are converted into explicit handshake rejection.

## Routing Strategies

- FIFO
  - First matching rule wins.
  - Predictable registration-order behavior.
  - Good default for simple APIs and deterministic route priority.
- Tree
  - Segment-based navigation through static, param, and wildcard nodes.
  - Better scalability for large route maps.
  - Falls back to rule test checks in optional-edge cases.

## Configuration Model

Configuration is schema-driven and normalized on startup.

- Host, port, SSL
- Routing algorithm selection
- Templates for folder and error pages
- Logging controls per channel

This gives stable defaults while preserving explicit overrides.

## Static Files And Templates

- `sendFile` supports byte-range requests for media and binary responses.
- `sendFolder` resolves paths inside a secured base directory.
- `sendTemplate` uses Vortez template compilation with variable and block expansion.

## Request Body Subsystem

`RequestBody` is the body-handling core exposed by `Request`:

- **Config (pre-consume):** `max()`, `mime()`, `storage('memory'|'disk'|'auto')`, `multipart({ maxFiles, maxFileSize, maxFieldSize, maxFields })`.
- **Consumption APIs:** `get()/buffer()/bytes()`, `text()`, `json()`, `form()`, `parse()`, `process(handler)` where the handler receives `(stream, context)`.
- **Persistence APIs:** `tmp()` (owned temp file) and `save(path)` (no overwrite by default).
- **State/cleanup:** `state` (`source/storage/consumed/parsed/modified/size`) and `cleanup()`.

Design notes:
- Consumption is one-shot at stream level; results/representations are reused when materialized.
- Application-owned files created by `save()` are never removed by `cleanup()`; `tmp()` after `save()` materializes a separate owned copy and preserves the saved file.
- `cleanup()` stops and awaits in-flight acquisition, parsing and temp materialization before removing owned files, then invalidates cached parse results that pointed at those files.
- Multipart file ownership is centralized in `RequestBody`; the parser removes its own partial files on failure.
- Configuration validation uses `RangeError`/`TypeError`; runtime body failures use `BodyError.*`.
- `multipart/form-data` is parsed in streaming mode: fields are collected in memory, file parts are piped to temp files. Fields and files are grouped by name; repeated entries are preserved as arrays.
- Errors are typed as `BodyError.*` (`TooLarge`, `MimeType`, `Consumed`, `State`, `Parse`, `Multipart`, `Storage`, `Aborted`).
- Legacy compatibility: `await request.body` resolves to `parse()`; `BodyParser` is now an HTTP-agnostic buffer parser (`parseBuffer()`), and multipart bodies are handled by `RequestBody`.

## Build And Test Pipeline

```mermaid
flowchart LR
    A[npm run build] --> B[scripts/build.sh]
    B --> C[tsc -p tsconfig.build.json -> dist/]
    D[npm test] --> E[scripts/test.sh]
    E --> F[scripts/build-test.sh]
    F --> G[tsc build + tsc tests -> dist-test/]
    G --> H[node dist-test/test.js]
```

## Operational Checklist For Production

- Use HTTPS with valid key/certificate and explicit TLS termination strategy.
- Configure reverse proxy headers if deploying behind load balancers.
- Register global middleware before route registration.
- Choose `Tree` algorithm for large route sets.
- Define custom error and folder templates for consistent UX.
- Enable structured log persistence and shipping to your observability stack.
- Add health/readiness endpoints and graceful shutdown handling.
- Run CI for compile + tests on every change.

## Recommended Documentation Map

To match industry-grade developer experience, keep docs split by user intent:

- Getting Started: first server in 5 minutes.
- Core Concepts: routing, middleware, request/response.
- Production Guide: deployment, scaling, reliability.
- Security Guide: SSL, headers, path safety, secrets.
- API Reference: exported classes and methods.
- Examples: REST API, static site, SPA/PWA, WebSocket chat.

This architecture guide is the canonical high-level reference for that set.