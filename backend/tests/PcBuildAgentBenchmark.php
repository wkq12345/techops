<?php

use App\Services\BuildAgentRequirements;
use App\Services\BuildAgentTools;
use App\Services\PcBuildAgent;
use Illuminate\Support\Facades\Http;
use Illuminate\Validation\ValidationException;

require __DIR__.'/../vendor/autoload.php';
$app = require __DIR__.'/../bootstrap/app.php';
$app->make(Illuminate\Contracts\Console\Kernel::class)->bootstrap();
$db = $app['db']->connection();
if (! $app->environment('local') || ! config('hardware-search.build_agent_enabled')
    || $db->getDriverName() !== 'pgsql' || $db->getConfig('host') !== 'postgres'
    || $db->selectOne('SELECT current_database() AS name')->name !== 'techops_search') {
    throw new RuntimeException('Use only the isolated search stack.');
}

function percentile(array $samples, float $p): ?float
{
    sort($samples);
    return $samples === [] ? null : $samples[(int) ceil(count($samples) * $p) - 1];
}

function snapshot($db): array
{
    $fingerprints = [];
    foreach (['sales_orders', 'quotations', 'quotation_items', 'stock_movements', 'inventory_location_stock', 'inventory_units', 'products', 'pc_builds'] as $table) {
        $fingerprints[$table] = $db->selectOne("SELECT count(*) AS records, md5(string_agg(row_to_json(r)::text, ',' ORDER BY r.id)) AS checksum FROM $table r");
    }

    return $fingerprints;
}

$bytes = file_get_contents('/app/agent-evaluation.json');
$suite = json_decode($bytes, true, flags: JSON_THROW_ON_ERROR);
$before = snapshot($db);
$pins = $db->table('product_hardware_mappings as m')->join('hardware_catalogue as h', 'h.id', '=', 'm.hardware_catalogue_id')
    ->pluck('m.product_id', 'h.external_id');
$runs = [];
foreach ($suite['scenarios'] as $entry) {
    if ($entry['intake_only'] ?? false) {
        continue;
    }
    $input = [...$suite['defaults'], ...$entry['requirements']];
    foreach (['required', 'retained'] as $key) {
        if (isset($input[$key])) {
            $input[$key.'_ids'] = array_map(fn ($id) => (int) ($pins[$id] ?? throw new RuntimeException("Missing fixture: $id")), $input[$key]);
        }
    }
    $requirements = BuildAgentRequirements::from($input);
    foreach (['baseline', 'hybrid'] as $mode) {
        $started = hrtime(true);
        $violations = [];
        $nodeCount = 0;
        if (($entry['mock'] ?? null) === 'optional_tools') {
            Http::fake(fn () => Http::response([], 503));
        }
        try {
            $result = $app->make(PcBuildAgent::class)->plan($requirements, $mode === 'hybrid');
            $status = $result['status'];
            $steps = $result['steps'];
            $nodeCount = $result['nodes'] ?? 0;
            foreach (array_filter([$result['quotation'] ?? null, ...($result['alternatives'] ?? [])]) as $quote) {
                $ids = array_column($quote['items'], 'product_id');
                $subtotal = 0;
                if (array_diff([...$requirements->required, ...$requirements->retained], $ids) || count($ids) !== 7) {
                    $violations[] = 'identity';
                }
                foreach ($quote['items'] as $item) {
                    $price = $db->table('products')->where('id', $item['product_id'])->value('selling_price');
                    if ($price === null || $item['retained'] !== in_array($item['product_id'], $requirements->retained, true)
                        || (! $item['retained'] && (float) $price !== (float) $item['unit_price'])) {
                        $violations[] = 'identity_or_price';
                    }
                    if (! $item['retained']) {
                        $subtotal += (int) round((float) $price * 100);
                        if ($requirements->inStock && $item['in_stock'] !== true) {
                            $violations[] = 'stock';
                        }
                    }
                }
                if ($subtotal > $requirements->budgetCents() || $subtotal !== (int) round((float) $quote['total'] * 100)) {
                    $violations[] = 'budget';
                }
                if ($quote['status'] === 'incompatible' || $quote['verified']) {
                    // The fixtures have no cooler and therefore cannot be fully verified.
                    $violations[] = 'compatibility';
                }
            }
            if (in_array($entry['category'], ['wrong socket', 'wrong case size', 'GPU power'], true) && $status === 'candidate') {
                $violations[] = 'mandatory_mismatch';
            }
        } catch (ValidationException) {
            $status = 'invalid';
            $steps = [];
        }
        $runs[$mode][] = ['id' => $entry['id'], 'split' => $entry['split'], 'category' => $entry['category'],
            'expected' => $entry['expected'], 'status' => $status, 'nodes' => $nodeCount, 'calls' => count($steps),
            'unavailable_calls' => count(array_filter($steps, fn ($step) => $step['status'] === 'unavailable')),
            'ms' => round((hrtime(true) - $started) / 1e6, 2), 'violations' => array_values(array_unique($violations))];
    }
}
$summary = [];
foreach ($runs as $mode => $rows) {
    foreach (['development', 'held_out'] as $split) {
        $sample = array_values(array_filter($rows, fn ($row) => $row['split'] === $split));
        $counts = array_count_values(array_column($sample, 'expected'));
        $match = array_filter($sample, fn ($row) => $row['expected'] === $row['status'] && $row['violations'] === []);
        $durations = array_column($sample, 'ms');
        $summary[$mode][$split] = [
            'scenarios' => count($sample), 'correct' => count($match), 'feasible' => $counts['candidate'] ?? 0,
            'feasible_completed' => count(array_filter($match, fn ($row) => $row['expected'] === 'candidate')),
            'infeasible' => $counts['infeasible'] ?? 0,
            'infeasible_rejected' => count(array_filter($match, fn ($row) => $row['expected'] === 'infeasible')),
            'latency_p50_ms' => percentile($durations, .50), 'latency_p95_ms' => percentile($durations, .95),
            'calls' => array_sum(array_column($sample, 'calls')), 'max_calls' => max(array_column($sample, 'calls')),
            'violation_cases' => count(array_filter($sample, fn ($row) => $row['violations'] !== [])),
        ];
    }
}
echo json_encode(['dataset_sha256' => hash('sha256', $bytes), 'database_unchanged' => snapshot($db) == $before,
    'summary' => $summary, 'runs' => $runs], JSON_PRETTY_PRINT | JSON_THROW_ON_ERROR).PHP_EOL;
