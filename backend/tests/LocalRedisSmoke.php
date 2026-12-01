<?php

use App\Models\Brand;
use App\Services\OperationsCache;
use Illuminate\Contracts\Console\Kernel;
use Illuminate\Contracts\Queue\ShouldQueue;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Queue;
use Illuminate\Support\Facades\RateLimiter;
use Illuminate\Support\Facades\Redis;

require __DIR__.'/../vendor/autoload.php';

class LocalRedisSmokeJob implements ShouldQueue
{
    public function handle(): void
    {
        Cache::put('local-smoke:queue', 'handled', 60);
    }
}

function verifyLocalSmoke(bool $condition, string $message): void
{
    if (! $condition) {
        throw new RuntimeException($message);
    }
}

$app = require __DIR__.'/../bootstrap/app.php';
$kernel = $app->make(Kernel::class);
$kernel->bootstrap();

verifyLocalSmoke(
    $app->environment('local') && config('database.connections.pgsql.host') === 'postgres'
        && DB::connection()->getDriverName() === 'pgsql'
        && DB::selectOne('SELECT current_database() AS name, current_user AS owner')->name === 'techops_search'
        && config('database.redis.default.host') === 'redis',
    'Run only inside the disposable test network.'
);
verifyLocalSmoke(Redis::connection('cache')->ping() !== false, 'Redis ping failed.');

$cache = $app->make(OperationsCache::class);
foreach (['dashboard', 'categories', 'brands'] as $group) {
    verifyLocalSmoke($cache->remember($group, ['page' => 1], 30, fn () => 'first') === 'first', "$group cold read failed.");
    verifyLocalSmoke($cache->remember($group, ['page' => 1], 30, fn () => 'second') === 'first', "$group cache hit failed.");
    $cache->invalidate($group);
    verifyLocalSmoke($cache->remember($group, ['page' => 1], 30, fn () => 'second') === 'second', "$group invalidation failed.");
}

$context = ['check' => 'observer'];
$cache->remember('brands', $context, 30, fn () => 'before commit');
DB::transaction(fn () => Brand::query()->create([
    'name' => 'Disposable Redis test',
    'slug' => 'disposable-redis-test-'.bin2hex(random_bytes(8)),
]));
verifyLocalSmoke(
    $cache->remember('brands', $context, 30, fn () => 'after commit') === 'after commit',
    'A committed brand change did not rotate its Redis cache generation.'
);

$throttleKey = 'local-smoke:throttle';
RateLimiter::hit($throttleKey, 30);
verifyLocalSmoke(RateLimiter::tooManyAttempts($throttleKey, 1), 'Redis-backed throttling did not record the hit.');
RateLimiter::clear($throttleKey);

$lock = Cache::lock('local-smoke:scheduler-lock', 30);
verifyLocalSmoke($lock->get(), 'Could not acquire the Redis lock.');
try {
    verifyLocalSmoke(! Cache::lock('local-smoke:scheduler-lock', 30)->get(), 'Overlapping lock was allowed.');
} finally {
    $lock->release();
}
verifyLocalSmoke(
    $kernel->call('schedule:list') === 0 && str_contains($kernel->output(), 'ops:send-reminders'),
    'The operations reminder schedule is missing.'
);

$queue = 'local-smoke';
Queue::connection('database')->push(new LocalRedisSmokeJob, '', $queue);
verifyLocalSmoke($kernel->call('queue:work', ['connection' => 'database', '--queue' => $queue, '--once' => true]) === 0, 'Queue worker failed.');
verifyLocalSmoke(Cache::get('local-smoke:queue') === 'handled', 'Queued job did not execute.');
echo "Redis ping, cache hits, post-commit invalidation, throttling, lock exclusion, scheduler registration and database queue passed.\n";
