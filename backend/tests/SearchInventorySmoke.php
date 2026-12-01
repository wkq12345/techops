<?php

// Run only inside the isolated Compose backend after seeding SearchInventorySeeder.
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

if (! $app->environment('local') || $db->getDriverName() !== 'pgsql'
    || $db->getConfig('host') !== 'postgres' || $db->getDatabaseName() !== 'techops_search'
    || $db->selectOne('SELECT current_user AS name')->name !== 'techops_search') {
    throw new RuntimeException('Run the smoke test only in the isolated search backend.');
}

function requireCondition(bool $condition, string $message): void
{
    if (! $condition) {
        throw new RuntimeException($message);
    }
}

$checks = [
    'AMD CPU budget' => ['Ryzen 5 9600X', [
        'category' => 'cpu', 'manufacturer' => 'AMD', 'min_price' => 400, 'max_price' => 500,
    ], 'cpu-r5-9600x'],
    'In-stock DDR5' => ['Trident Z5 Neo 32GB (2x16GB) DDR5-6000 CL30', [
        'category' => 'ram', 'memory_type' => 'DDR5', 'in_stock' => true,
    ], 'ram-ddr5-32gb-6000'],
    'Minimum GPU VRAM' => ['ROG Astral GeForce RTX 5090 32GB GDDR7 OC Edition', [
        'category' => 'gpu', 'specs' => [['field' => 'vram_gb', 'minimum' => 24]],
    ], 'gpu-nvidia-asus-rog-astral-rtx5090-o32g'],
    'AM5 motherboard budget' => ['B650 Tomahawk WiFi', [
        'category' => 'motherboard', 'socket' => 'AM5', 'max_price' => 600,
    ], 'mb-b650-tomahawk'],
    'Catalogue-only GPU' => ['gpu-rtx-5070', ['category' => 'gpu'], 'gpu-rtx-5070', 'catalogue'],
    'Linked out-of-stock GPU' => ['RTX 5080 Founders Edition', [
        'category' => 'gpu', 'in_stock' => false,
    ], 'gpu-rtx-5080-fe', 'out'],
    'Combined GPU filters' => ['ROG Astral GeForce RTX 5090 32GB GDDR7 OC Edition', [
        'category' => 'gpu', 'max_price' => 5500, 'in_stock' => true,
        'specs' => [['field' => 'vram_gb', 'minimum' => 32, 'maximum' => 32]],
    ], 'gpu-nvidia-asus-rog-astral-rtx5090-o32g'],
    'No matching stock under RM50' => ['RTX 5080 Founders Edition', [
        'category' => 'gpu', 'max_price' => 50, 'in_stock' => true,
    ], null],
];

$db->beginTransaction();
try {
    $skuPrefix = 'SYN25-%';
    $inventory = $db->table('hardware_catalogue as h')
        ->leftJoin('product_hardware_mappings as m', 'm.hardware_catalogue_id', '=', 'h.id')
        ->leftJoin('products as p', 'p.id', '=', 'm.product_id')
        ->select('h.external_id', 'p.id as product_id', 'p.sku', 'p.selling_price')
        ->selectSub(
            $db->table('inventory_location_stock as stock')->whereColumn('stock.product_id', 'p.id')
                ->selectRaw('coalesce(sum(quantity - reserved_quantity), 0)'),
            'available'
        )->get()->keyBy('external_id');
    requireCondition($inventory->count() === 126, 'Expected all 126 approved catalogue parts.');
    $linked = $inventory->filter(fn ($part) => $part->product_id !== null);
    requireCondition($linked->count() === 70 && $linked->pluck('product_id')->unique()->count() === 70,
        'Expected 70 unique product mappings.');
    requireCondition($db->table('products')->where('sku', 'like', $skuPrefix)->count() === 70,
        'Expected 70 business fixture products.');
    requireCondition($db->table('suppliers')->where('supplier_code', 'like', $skuPrefix)->count() === 2,
        'Expected two synthetic suppliers.');
    requireCondition($linked->contains(fn ($part) => (float) $part->available === 0.0)
        && $linked->contains(fn ($part) => $part->available > 0), 'Expected stocked and unstocked products.');

    $suffix = bin2hex(random_bytes(5));
    $role = Role::create(['name' => 'Synthetic search smoke test', 'slug' => 'search-smoke-'.$suffix]);
    foreach (['products.view', 'inventory.view'] as $ability) {
        $role->permissions()->attach(Permission::firstOrCreate(['name' => $ability]));
    }
    $user = User::create([
        'name' => 'Synthetic search smoke test', 'email' => "search-smoke-{$suffix}@example.test",
        'password' => bin2hex(random_bytes(32)),
    ]);
    $user->roles()->attach($role);
    $token = $user->createToken('local-search-smoke')->plainTextToken;

    foreach (['keyword', 'semantic', 'hybrid'] as $mode) {
        foreach ($checks as $name => $scenario) {
            [$query, $filters, $expected] = $scenario;
            $request = Request::create('/api/v1/hardware-search', 'POST', server: [
                'CONTENT_TYPE' => 'application/json', 'HTTP_ACCEPT' => 'application/json',
                'HTTP_AUTHORIZATION' => 'Bearer '.$token,
            ], content: json_encode(['query' => $query, 'mode' => $mode, 'filters' => $filters], JSON_THROW_ON_ERROR));
            $response = $kernel->handle($request);
            requireCondition($response->getStatusCode() === 200, "$mode / $name returned HTTP ".$response->getStatusCode());
            $rows = json_decode($response->getContent(), true, flags: JSON_THROW_ON_ERROR)['data'];
            requireCondition(
                $expected === null ? $rows === [] : ($rows[0]['external_id'] ?? null) === $expected,
                "$mode / $name unexpected top result."
            );
            if (($scenario[3] ?? null) === 'catalogue') {
                requireCondition($rows[0]['linked_product_id'] === null && $rows[0]['selling_price'] === null
                    && $rows[0]['in_stock'] === null, "$mode / $name must preserve unknown offer fields.");
            }
            if (($scenario[3] ?? null) === 'out') {
                requireCondition($rows[0]['linked_product_id'] !== null
                    && $rows[0]['in_stock'] === false, "$mode / $name must identify out-of-stock offer.");
            }

            foreach ($rows as $row) {
                $part = $inventory->get($row['external_id']);
                requireCondition($row['category'] === $filters['category'], "$mode / $name category mismatch.");
                foreach (['manufacturer' => 'manufacturer', 'socket' => 'socket', 'memory_type' => 'ram_type'] as $filter => $key) {
                    if (isset($filters[$filter])) {
                        $value = $key === 'manufacturer' ? $row['manufacturer'] : ($row['specifications'][$key] ?? null);
                        requireCondition($value === $filters[$filter], "$mode / $name failed $filter.");
                    }
                }
                foreach (['min_price' => true, 'max_price' => false] as $filter => $minimum) {
                    if (isset($filters[$filter])) {
                        requireCondition($part->selling_price !== null && $row['selling_price'] !== null
                            && (float) $row['selling_price'] === (float) $part->selling_price
                            && ($minimum ? $part->selling_price >= $filters[$filter] : $part->selling_price <= $filters[$filter]),
                            "$mode / $name failed $filter.");
                    }
                }
                if (isset($filters['in_stock'])) {
                    requireCondition($part->product_id !== null && $row['linked_product_id'] === (int) $part->product_id
                        && ($part->available > 0) === $filters['in_stock'] && $row['in_stock'] === $filters['in_stock'],
                        "$mode / $name failed stock filter.");
                }
                foreach ($filters['specs'] ?? [] as $range) {
                    $value = $row['specifications'][$range['field']] ?? null;
                    requireCondition(is_numeric($value)
                        && $value >= ($range['minimum'] ?? -INF) && $value <= ($range['maximum'] ?? INF),
                        "$mode / $name failed specification range.");
                }
            }
            echo "$mode | $name | ".count($rows)." results | passed\n";
        }
    }
} finally {
    $db->rollBack();
}

