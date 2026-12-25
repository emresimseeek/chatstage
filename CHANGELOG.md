# Changelog

All notable changes are listed here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and versions follow
[Semantic Versioning](https://semver.org/).

## [1.0.0] - Unreleased

### Added

- Local Graph API engine backed by SQLite and compiled v27.0 Graph / v23.0 WhatsApp OpenAPI specifications (`spec/`).
- WhatsApp Cloud API (messages, media, resumable uploads, templates, flows, analytics, health states, and limits).
- WhatsApp Business Calling WebRTC signalling, permissions, and settings.
- Messenger Platform, Pages API, and Instagram messaging, publishing, comments, insights, and hashtags.
- OAuth login dialog, Embedded Signup v4, Business Manager portfolios, app subscriptions, and access controls.
- Marketing API (campaigns, ad sets, ads, creatives, deterministic insights), audiences, Conversions API, lead forms, and catalogs.
- Built-in browser screen (phone view across all three channels, WhatsApp templates, business settings, ads manager, webhook log, and faults/limits panel).
- Server mode (`CHATSTAGE_MODE=server`) with session login, bearer control key, outbound guards, retention pruning, backups, Dockerfile, Docker Compose, and Helm chart (`deploy/chart`).
- Dependency-free conformance suite (`npm run conformance`) and WebRTC peer example (`examples/call-peer`).

[1.0.0]: https://github.com/emresimseeek/chatstage/releases/tag/v1.0.0
