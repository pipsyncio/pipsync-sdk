# Changelog

All notable changes to this project will be documented here. The format is based
on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project
follows [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- Added a scoped hosted-API next step after local SDK evaluation.

## [0.1.0] - 2026-08-25

### Added

- Typed Node.js/TypeScript and Python clients for the documented PipSync v1 read API.
- Explicit report schedule creation without automatic POST retries.
- Bounded retry/backoff and rate-limit metadata for safe reads.
- Typed API, transport, configuration, and response errors.
- Generic bounded pagination helpers for caller-owned continuation state.
- HMAC-SHA256 webhook verification with timestamp tolerance, constant-time
  comparison, secret-rotation support, and durable replay-claim hooks.
- Synthetic unit tests and multi-version CI for both packages.

### Fixed

- Validate all documented successful JSON response fields at runtime in both
  SDKs, while keeping non-required OpenAPI fields optional and never inventing
  domain defaults for omitted values.
- Honor valid `Retry-After` durations exactly. Values beyond the configurable
  five-minute safety ceiling, as well as malformed values, fail without a
  premature retry.
- Reject non-finite, cyclic, prototype-polluting, unsafe-integer, and invalid
  RFC 3339 request or response values before they cross an SDK boundary.
- Match the published UUID and offset-normalized leap-second format semantics.
- Mark registry installation commands as post-publication instructions and
  document source-based installation until registry packages exist.

[Unreleased]: https://github.com/pipsyncio/pipsync-sdk/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/pipsyncio/pipsync-sdk/releases/tag/v0.1.0
