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

if (! $app->environment('local') || ! config('hardware-compatibility.enabled')
    || $db->getDriverName() !== 'pgsql' || $db->getConfig('host') !== 'postgres'
    || $db->selectOne('SELECT current_database() AS name')->name !== 'techops_search') {
    throw new RuntimeException('Run only against the isolated search stack.');
}

function verify(bool $condition, string $description): void
{
    if (! $condition) {
        throw new RuntimeException($description);
    }
}

function percentiles(array $milliseconds): array
{
    sort($milliseconds);
    return ['p50_ms' => round($milliseconds[(int) ceil(count($milliseconds) * .50) - 1], 3),
        'p95_ms' => round($milliseconds[(int) ceil(count($milliseconds) * .95) - 1], 3)];
}

$db->beginTransaction();
try {
    $suffix = bin2hex(random_bytes(5));
    $role = Role::create(['name' => 'Compatibility smoke fixture', 'slug' => 'compatibility-smoke-'.$suffix]);
    foreach (['sales.create', 'products.view', 'inventory.view'] as $ability) {
        $role->permissions()->attach(Permission::firstOrCreate(['name' => $ability]));
    }
    $user = User::create(['name' => 'Compatibility smoke fixture',
        'email' => "compatibility-smoke-{$suffix}@example.test", 'password' => bin2hex(random_bytes(32))]);
    $user->roles()->attach($role);
    $token = $user->createToken('local-compatibility-smoke')->plainTextToken;
    $request = function (string $method, string $endpoint, ?array $payload = null) use ($kernel, $token): array {
        $request = Request::create('/api/v1/hardware-compatibility/'.$endpoint, $method, [], [], [], [
            'CONTENT_TYPE' => 'application/json', 'HTTP_ACCEPT' => 'application/json', 'HTTP_AUTHORIZATION' => 'Bearer '.$token,
        ], $payload === null ? '' : json_encode($payload, JSON_THROW_ON_ERROR));
        $response = $kernel->handle($request);
        verify($response->getStatusCode() === 200, "$endpoint HTTP ".$response->getStatusCode());
        return json_decode($response->getContent(), true, flags: JSON_THROW_ON_ERROR)['data'];
    };
    $catalogue = $db->table('hardware_catalogue')->pluck('id', 'external_id');
    $product = $db->table('product_hardware_mappings')->pluck('product_id', 'hardware_catalogue_id');
    $ref = fn ($id) => ['catalogue_id' => (int) $catalogue[$id], 'quantity' => 1];
    $offer = fn ($id) => ['product_id' => (int) $product[$catalogue[$id]], 'quantity' => 1];
    $validate = fn ($items, $bios = null) => $request('POST', 'validate', ['items' => $items, 'bios_version' => $bios]);
    $options = $request('GET', 'options');
    $coverage = $request('GET', 'coverage');
    verify(count($options) === 196, 'Expected 126 references and 70 active mapped offers.');
    verify(array_sum(array_column($coverage, 'records')) === 126 && array_sum(array_column($coverage, 'mapped_products')) === 70, 'Coverage counts differ.');

    $cpuBoard = [$ref('cpu-r5-9600x'), $ref('mb-asus-rog-strix-b650-a-gaming-wifi')];
    foreach (['2613' => 'compatible', '2000' => 'incompatible', '' => 'unknown'] as $bios => $expected) {
        $checked = $validate($cpuBoard, (string) $bios);
        $rules = array_column($checked['results'], 'status', 'rule');
        verify($rules['cpu_bios'] === $expected && ! $checked['verified'], 'BIOS verification failed.');
    }

    $nvme = $validate([$ref('cpu-r5-9600x'), $ref('mb-b650-tomahawk'), $ref('ssd-sn850x-2tb')]);
    verify(array_column($nvme['results'], 'status', 'rule')['storage_slots'] === 'compatible', 'Verified M.2 2280 slot did not match.');
    $gpu = $offer('gpu-rtx-5080-fe');
    $badSupply = $offer('psu-750w-gold');
    $gpuPsu = [$gpu, $badSupply];
    $checked = $validate($gpuPsu);
    verify($checked['status'] === 'incompatible' && $checked['items'][0]['offer']['in_stock'] === false
        && $checked['pricing']['complete'], 'Expected underpowered PSU with separate out-of-stock mapped GPU.');
    $reference = $validate([$ref('gpu-rtx-5070'), $badSupply]);
    $rules = array_column($reference['results'], 'status', 'rule');
    verify($reference['items'][0]['offer'] === null && $rules['exact_identity_gpu'] === 'unknown' && ! $reference['verified'], 'Family reference was oververified.');

    $payload = ['items' => $gpuPsu, 'replace_index' => 1];
    $candidate = $product[$catalogue['psu-850w-gold']];
    $unfiltered = $request('POST', 'alternatives', $payload);
    verify(in_array((int) $candidate, array_column(array_column($unfiltered, 'item'), 'product_id'), true), 'Expected the verified connector and wattage alternative.');
    $noBudget = $request('POST', 'alternatives', [...$payload, 'max_budget' => 1]);
    verify($noBudget === [], 'Budget filter returned an unaffordable replacement.');
    $filtered = $request('POST', 'alternatives', [...$payload, 'max_budget' => 10000, 'in_stock' => true]);
    verify($filtered !== [], 'Expected at least one in-stock replacement within budget.');
    $revalidated = 0;
    foreach ($unfiltered as $replacement) {
        $item = $replacement['item'];
        $identity = $item['product_id'] ? ['product_id' => $item['product_id']] : ['catalogue_id' => $item['catalogue_id']];
        $validation = $validate([$gpu, [...$identity, 'quantity' => 1]]);
        verify($validation['status'] !== 'incompatible' && $validation['status'] === $replacement['status'], 'Replacement did not revalidate.');
        $revalidated++;
    }
    foreach ($filtered as $replacement) {
        verify($replacement['item']['offer']['in_stock'] === true && $replacement['pricing']['complete']
            && (float) $replacement['pricing']['mapped_subtotal'] <= 10000, 'Replacement violated a mandatory business filter.');
    }

    $times = [];
    for ($i = 0; $i < 10; $i++) {
        $started = hrtime(true);
        $validate([...$cpuBoard, ...$gpuPsu], '2613');
        $times[] = (hrtime(true) - $started) / 1e6;
    }
    $started = hrtime(true);
    $request('POST', 'alternatives', $payload);
    $alternativeMs = (hrtime(true) - $started) / 1e6;

    echo json_encode([
        'coverage' => $coverage, 'latency' => [...percentiles($times), 'validation_samples' => count($times),
            'alternatives_ms_single_sample' => round($alternativeMs, 3)],
        'alternatives' => ['revalidated' => $revalidated, 'stock_and_budget_filtered' => count($filtered)],
        'verified_scenarios' => ['verified BIOS minimum and missing BIOS', 'mapped out-of-stock GPU and low PSU',
            'unmapped family GPU', 'under-budget and stock-filtered alternatives'],
    ], JSON_PRETTY_PRINT | JSON_THROW_ON_ERROR).PHP_EOL;
} catch (Throwable $error) {
    fwrite(STDERR, $error->getMessage().PHP_EOL);
    $failed = true;
} finally {
    $db->rollBack();
}
exit(empty($failed) ? 0 : 1);

