# Development and operations

[Documentation index](README.md)

This guide does not assert that any runtime is currently online.

## Local development

Follow the [Windows and Docker development guide](modules/development-environment.md) for startup, ports, Redis and disposable testing. The primary development database is available to Windows tools on loopback. pgAdmin registers connections to PostgreSQL instances.

## Deployment

The [EC2 Compose definition](../compose.ec2.yml) and [Kubernetes guide](../deploy/k8s/README.md) document separate deployment workflows.

## Configuration and security

Match APP_URL, FRONTEND_URL, SANCTUM_STATEFUL_DOMAINS and frontend API base to the browser hostname; avoid mixing localhost with 127.0.0.1. Secure cookies require appropriate HTTPS configuration.

Local sessions and queues use PostgreSQL. Redis serves the local default and operations caches. Never commit .env, Gmail credentials, APP_KEY or deploy/k8s/.local. VITE_* values are public build inputs.

## Safe verification

Use migration status, schedule:list, logs and configuration inspection before mutations. /up proves application health, not every dependency. Redis ping proves connectivity, not invalidation.

[phpunit.xml](../backend/phpunit.xml) configures SQLite :memory:, array cache/session/mail and sync queues. Before database tests, confirm no cached config/external override redirects tests to real data. Refresh-database traits must never target business storage.

Run frontend checks with pnpm test and pnpm build. Use the disposable integration runner for database-backed write tests.

Kubernetes Test-Local.ps1 optionally restarts/redeploys its isolated workload; those flags intentionally change learning-environment state. Consult its guide first.

## Troubleshooting

| Symptom | First check |
| --- | --- |
| Generic login failure | Network response and Laravel log; distinguish 401/419/500/connection failure |
| PostgreSQL timeout | Running server/container, port binding, firewall |
| Password authentication failed | Correct role/password on that actual server |
| CSRF/session failure | Origin, hostname, cookies, stateful domain and API base |
| Stale catalog | TTL, observer/event path and Redis environment; avoid global flush |
| Missing customer name | Backend join/eager-load and response field, not raw-ID fallback |
| Container changes missing | Correct image rebuild/recreation and frontend build-time URL |

Redact customer data and reset tokens from logs. Never truncate/drop/reset databases or delete volumes as a troubleshooting shortcut.

