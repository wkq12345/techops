<?php

use App\Models\Permission;
use App\Models\Role;
use App\Models\User;
use Illuminate\Contracts\Http\Kernel;
use Illuminate\Http\Request;

require __DIR__.'/../vendor/autoload.php';
$app = require __DIR__.'/../bootstrap/app.php';
$kernel = $app->make(Kernel::class);
$kernel->bootstrap();
$db = $app['db']->connection();
if (! $app->environment('local') || $db->getDriverName() !== 'pgsql' || $db->getConfig('host') !== 'postgres'
    || $db->selectOne('SELECT current_database() AS name')->name !== 'techops_search') {
    throw new RuntimeException('Run only against isolated PostgreSQL.');
}
$db->beginTransaction();
$status = 1;
try {
    $suffix = bin2hex(random_bytes(5));
    $role = Role::create(['name' => 'Agent smoke fixture', 'slug' => 'agent-smoke-'.$suffix]);
    foreach (['sales.create', 'products.view', 'inventory.view'] as $ability) {
        $role->permissions()->attach(Permission::firstOrCreate(['name' => $ability]));
    }
    $user = User::create(['name' => 'Agent smoke', 'email' => "$suffix@example.test", 'password' => bin2hex(random_bytes(32))]);
    $user->roles()->attach($role);
    $token = $user->createToken('agent-smoke')->plainTextToken;
    $request = function ($route, $data) use ($kernel, $token) {
        $response = $kernel->handle(Request::create(str_starts_with($route, '/') ? $route : '/api/v1/pc-build-agent/'.$route, 'POST', [], [], [], [
            'CONTENT_TYPE' => 'application/json', 'HTTP_ACCEPT' => 'application/json', 'HTTP_AUTHORIZATION' => 'Bearer '.$token,
        ], json_encode($data, JSON_THROW_ON_ERROR)));
        if ($response->getStatusCode() !== 200) {
            throw new RuntimeException("$route returned ".$response->getStatusCode().': '.$response->getContent());
        }

        return json_decode($response->getContent(), true, flags: JSON_THROW_ON_ERROR)['data'];
    };
    $intake = $request('intake', ['request' => 'Gaming PC under RM 6500. Purchased components must be in stock. At least 32 GB RAM.']);
    $started = hrtime(true);
    $confirmed = ['max_budget' => 6500, 'currency' => 'MYR', 'usage' => 'gaming', 'in_stock' => true, 'min_ram_gb' => 32];
    $toolRoute = '/api/v1/ai-tools/execute';
    $call = fn ($tool, $arguments) => ['tool' => $tool, 'arguments' => $arguments];
    $planned = $request($toolRoute, ['calls' => [$call('generate_pc_build', ['confirmed' => true, 'requirements' => $confirmed])]])[0]['data'];
    if ($planned['status'] !== 'candidate' || $planned['quotation']['verified']
        || $planned['quotation']['total'] > 6500 || count($planned['quotation']['items']) !== 7
        || in_array(false, array_column($planned['quotation']['items'], 'in_stock'), true)) {
        throw new RuntimeException('Expected a seven-category, in-stock quotation with unresolved checks.');
    }
    $gpu = (int) $db->table('product_hardware_mappings as m')->join('hardware_catalogue as h', 'h.id', '=', 'm.hardware_catalogue_id')
        ->where('h.external_id', 'gpu-rtx-5080-fe')->value('m.product_id');
    $withEvidence = $request('plan', ['confirmed' => true, 'requirements' => [
        ...$confirmed, 'max_budget' => 15000, 'in_stock' => false, 'required_ids' => [$gpu],
    ]]);
    if ($withEvidence['status'] !== 'candidate' || $withEvidence['quotation']['technical_evidence'] === []) {
        throw new RuntimeException('Expected technical references for the exact mapped GPU.');
    }
    $draftToken = $planned['quotation']['sale_draft'];
    $preview = ['calls' => [$call('prepare_sales_draft', ['sale_draft' => $draftToken, 'confirmed' => true])]];
    $before = $db->table('sales_orders')->count();
    $first = $request($toolRoute, $preview)[0]['data'];
    $second = $request($toolRoute, $preview)[0]['data'];
    if ($first !== $second || $db->table('sales_orders')->count() !== $before) {
        throw new RuntimeException('Repeated draft preparation changed results or created a sales order.');
    }

    $samples = [];
    $ids = array_column($planned['quotation']['items'], 'product_id');
    $peakBefore = memory_get_peak_usage(true);
    for ($i = 0; $i < 10; $i++) {
        $batchStarted = hrtime(true);
        $batch = $request($toolRoute, ['calls' => [$call('get_prices', ['product_ids' => $ids]), $call('check_stock', ['product_ids' => $ids])]]);
        if (array_column($batch, 'status') !== [200, 200] || count($batch[0]['data']) !== 7 || count($batch[1]['data']) !== 7) {
            throw new RuntimeException('The price and stock batch did not return current facts for each part.');
        }
        $samples[] = (hrtime(true) - $batchStarted) / 1e6;
    }
    sort($samples);
    echo json_encode(['orchestration_samples' => count($samples), 'calls_per_batch' => 2, 'failed_calls' => 0,
        'p50_ms' => ($samples[4] + $samples[5]) / 2, 'p95_ms' => $samples[9],
        'php_peak_bytes' => memory_get_peak_usage(true), 'php_peak_growth_bytes' => memory_get_peak_usage(true) - $peakBefore]).PHP_EOL;
    echo json_encode(['intake_status' => $intake['status'], 'intake_attempts' => $intake['attempts'],
        'plan_status' => $planned['status'], 'subtotal' => $planned['quotation']['total'],
        'pinned_gpu_sources' => count($withEvidence['quotation']['technical_evidence']), 'ms' => (hrtime(true) - $started) / 1e6]).PHP_EOL;
    $status = 0;
} catch (Throwable $error) {
    fwrite(STDERR, $error->getMessage().PHP_EOL);
} finally {
    $db->rollBack();
}
exit($status);
