<?php

namespace Database\Seeders;

use App\Models\Brand;
use App\Models\Category;
use App\Models\Product;
use App\Models\Supplier;
use App\Models\Warehouse;
use App\Services\InventoryLocationService;
use App\Services\InventoryService;
use Illuminate\Database\Seeder;
use Illuminate\Support\Facades\DB;
use RuntimeException;

class SearchInventorySeeder extends Seeder
{
    public const SKU_PREFIX = 'SYN25-';

    private const SOURCE_HASH = '4498895c4dd9e16360ece791f327dfd146eb41c9fa04f66eaeada490a6f45f5d';

    private const CATEGORIES = [
        'cpu' => ['CPU', 400, 170],
        'gpu' => ['GPU', 900, 490],
        'motherboard' => ['Motherboard', 420, 110],
        'ram' => ['RAM', 160, 65],
        'storage' => ['Storage', 190, 85],
        'psu' => ['PSU', 250, 95],
        'case' => ['Case', 160, 75],
    ];

    // Stable anchors for the business integration suite: [MYR, on-hand].
    private const ANCHORS = [
        'cpu-r5-9600x' => [450, 6],
        'cpu-r7-9700x' => [950, 0],
        'gpu-nvidia-asus-rog-astral-rtx5090-o32g' => [5200, 2],
        'gpu-rtx-5080-fe' => [3100, 0],
        'mb-b650-tomahawk' => [550, 4],
        'ram-ddr5-32gb-6000' => [330, 8],
        'ssd-t705-2tb' => [480, 6],
        'psu-750w-gold' => [610, 3],
        'case-h7-flow' => [375, 0],
    ];

    public function run(InventoryService $inventory, InventoryLocationService $locations): void
    {
        $connection = DB::connection();
        if (! app()->environment('local') || (string) env('TECHOPS_SEARCH_FIXTURES', '') !== '1'
            || $connection->getDriverName() !== 'pgsql'
            || $connection->getConfig('host') !== 'postgres'
            || $connection->getDatabaseName() !== 'techops_search') {
            throw new RuntimeException('Search inventory fixtures require explicit opt-in on the isolated Docker database.');
        }
        $identity = $connection->selectOne('SELECT current_database() AS name, current_user AS owner');
        if ($identity->name !== 'techops_search' || $identity->owner !== 'techops_search') {
            throw new RuntimeException('PostgreSQL session does not match the isolated search database.');
        }

        $created = DB::transaction(function () use ($inventory, $locations): int {
            DB::select('SELECT pg_advisory_xact_lock(70470250)');
            $source = DB::table('hardware_data_sources')->where('source_key', 'techfuelhq-pc-builder-parts')
                ->where('version', '2.3.0')->where('sha256', self::SOURCE_HASH)->value('id');
            if (! $source || DB::table('hardware_catalogue')->where('hardware_data_source_id', $source)->count() !== 126) {
                throw new RuntimeException('Import the approved 126-record catalogue before seeding fixtures.');
            }

            $warehouse = Warehouse::firstOrCreate(['code' => 'SYN25-WH'], [
                'name' => '[Synthetic 2.5] Evaluation warehouse', 'status' => 'active',
            ]);
            if ($warehouse->name !== '[Synthetic 2.5] Evaluation warehouse') {
                throw new RuntimeException('The evaluation warehouse code is already in use.');
            }
            $bin = $locations->unassigned($warehouse->id);
            foreach (['Components', 'Peripherals'] as $index => $label) {
                Supplier::firstOrCreate(['supplier_code' => 'SYN25-SUP-'.($index + 1)], [
                    'company_name' => "[Synthetic 2.5] {$label} supplier",
                    'email' => "fixture-{$index}@example.test", 'status' => 'active',
                ]);
            }

            $root = Category::firstOrCreate(['slug' => 'synthetic-25-hardware'], [
                'name' => '[Synthetic 2.5] Hardware', 'status' => 'active',
            ]);
            $created = 0;
            foreach (self::CATEGORIES as $kind => [$label, $base, $step]) {
                $category = Category::firstOrCreate(['slug' => 'synthetic-25-'.$kind], [
                    'name' => '[Synthetic 2.5] '.$label, 'parent_id' => $root->id, 'status' => 'active',
                ]);
                $parts = DB::table('hardware_catalogue')->where('hardware_data_source_id', $source)
                    ->where('category', $kind)->where('generic_gpu_family', false)
                    ->whereRaw("nullif(original_record->>'source', '') IS NOT NULL")
                    ->orderBy('external_id')->get();
                $anchors = $parts->filter(fn ($part) => isset(self::ANCHORS[$part->external_id]));
                $parts = $anchors->concat($parts)->unique('external_id')->take(10)->values();
                if ($parts->count() !== 10) {
                    throw new RuntimeException("Category {$kind} has fewer than ten suitable catalogue records.");
                }

                foreach ($parts as $index => $part) {
                    [$price, $quantity] = self::ANCHORS[$part->external_id]
                        ?? [$base + $step * $index, $index % 3 === 1 ? 0 : 2 + $index];
                    $brand = Brand::firstOrCreate(['name' => $part->vendor], [
                        'slug' => 'synthetic-25-'.substr(hash('sha256', $part->vendor), 0, 16), 'status' => 'active',
                    ]);
                    $description = "Synthetic evaluation inventory (Milestone 2.5). Source part {$part->external_id}.";
                    $product = Product::firstOrCreate(['sku' => self::SKU_PREFIX.$part->external_id], [
                        'name' => $part->model, 'category_id' => $category->id, 'brand_id' => $brand->id,
                        'product_type' => 'physical', 'tracking_type' => 'quantity', 'status' => 'active',
                        'description' => $description, 'selling_price' => $price,
                        'cost_price' => intdiv($price * 7, 10),
                    ]);
                    if ($product->description !== $description) {
                        throw new RuntimeException('Synthetic product SKU collision: '.$product->sku);
                    }
                    $mapping = DB::table('product_hardware_mappings');
                    $mappedId = (clone $mapping)->where('product_id', $product->id)->value('hardware_catalogue_id');
                    $alreadyMappedElsewhere = (clone $mapping)->where('hardware_catalogue_id', $part->id)
                        ->where('product_id', '!=', $product->id)->exists();
                    if (($mappedId !== null && (int) $mappedId !== (int) $part->id) || $alreadyMappedElsewhere) {
                        throw new RuntimeException('Conflicting product mapping: '.$part->external_id);
                    }
                    if ($mappedId === null) {
                        $mapping->insert([
                            'product_id' => $product->id, 'hardware_catalogue_id' => $part->id, 'mapped_at' => now(),
                        ]);
                    }
                    if ($product->wasRecentlyCreated) {
                        ++$created;
                        if ($quantity > 0) {
                            $inventory->adjust($product->id, $warehouse->id, $quantity, 'Milestone 2.5 synthetic stock', $bin->id);
                        }
                    }
                }
            }

            return $created;
        });

        $this->command?->info("Synthetic inventory: {$created} products created; 70 fixture mappings verified.");
    }
}

