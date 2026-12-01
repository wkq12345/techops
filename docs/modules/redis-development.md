# Redis in local development

TechOps connects to Redis through native PhpRedis on Windows. The local service listens on loopback and has a 128 MiB ceiling. Persistence is disabled. The `noeviction` policy keeps Redis from evicting active coordination keys under memory pressure. Writes can fail at the cap, so use the commands below to inspect memory and errors.

| Area | Current behavior |
| --- | --- |
| Dashboard | `OperationsCache` caches calculated summaries for 30 seconds. |
| Category and brand lists | Cached for five minutes. Pagination, filters and sort each have independent entries. Product changes also invalidate lists that contain product counts. |
| Products and hardware | Product rows, catalogue details and mappings are queried from PostgreSQL. Hardware retrieval uses PostgreSQL and pgvector. Prices, offer eligibility, stock, reservations and transaction checks use live business data. |
| Invalidation | Post-commit mutation paths rotate group generations. A reader already in flight can write only under the old generation. TTL bounds how long obsolete entries remain. The operations cache falls back to PostgreSQL on Redis failure. |
| Queues | Laravel?s Redis driver is available. Local jobs continue through the database queue so jobs survive Redis restarts. Run `php artisan queue:work database` on demand. |
| Locks | Local default cache and its lock store use Redis. The reminder scheduler uses `withoutOverlapping()`. Inventory transaction locks remain in PostgreSQL. Ollama serialization and the AI breaker retain their existing process-level implementations. |
| Sessions | PostgreSQL stores Sanctum sessions. A Redis restart does not clear database sessions. |
| Rate limiting | Laravel?s existing throttle middleware uses the default cache locally, so its counters live in Redis. A Redis outage can affect throttled routes even when the operations cache falls back. Redis restart resets the counters. |

Inspect the development service from the repository root:

```powershell
$dev = @('--context','desktop-linux','compose','--env-file','.env.dev','-f','compose.dev.yml')
docker @dev exec redis redis-cli ping
docker @dev exec redis redis-cli INFO memory
docker @dev exec redis redis-cli INFO stats
docker @dev exec redis redis-cli -n 1 --scan --pattern '*operations:v1:*'
```

## Learning and implementation roadmap

1. **Measure actual use.** Repeat dashboard and category requests, compare PostgreSQL queries and Redis hit rates, then edit a category or brand to observe generation rotation. Measure latency before considering additional caches.
2. **Exercise expiry and lock behavior.** Use the disposable integration runner to check cache hits, invalidation and exclusive locks. Observe how a stopped Redis service affects operations endpoints and rate-limited requests. Keep lock lifetimes bounded.
3. **Try Redis queues on an isolated test workload.** Use a synthetic job to observe retry intervals, failed jobs and worker restarts. Compare durability with the database queue. Promote only after identifying a real background workload that benefits from Redis.
4. **Consider extra caching after profiling.** Versioned hardware reference metadata could be a candidate if catalogue queries become expensive. Keep mutable offer, stock and transaction decisions in PostgreSQL. Retain database sessions unless there is a measured need to move them.

[Development setup and disposable verification](development-environment.md)
