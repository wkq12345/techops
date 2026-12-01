<?php

namespace Tests\Feature\Operations;

use App\Models\Permission;
use App\Models\Product;
use App\Models\Role;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Http\Client\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Http;
use Tests\TestCase;

class HardwareSearchTest extends TestCase
{
    use RefreshDatabase;

    private function staff(array $permissions): User
    {
        $role = Role::query()->create(['name' => 'Search tester', 'slug' => 'search-tester']);
        foreach ($permissions as $permission) {
            $role->permissions()->attach(Permission::query()->firstOrCreate(['name' => $permission]));
        }

        $user = User::factory()->create();
        $user->roles()->attach($role);

        return $user;
    }

    private function useSearchService(): void
    {
        config([
            'hardware-search.url' => 'http://hardware-ai:8080',
            'hardware-search.token' => 'test-service-token',
        ]);
        Http::preventStrayRequests();
    }

    public function test_access_and_validation_are_applied_before_forwarding(): void
    {
        Http::fake();
        $this->postJson('/api/v1/hardware-search', ['query' => 'AMD'])->assertUnauthorized();
        $this->actingAs($this->staff(['products.view']));
        $this->postJson('/api/v1/hardware-search', ['query' => ' '])->assertUnprocessable();
        $this->postJson('/api/v1/hardware-search', ['query' => 'AMD', 'mode' => 'unknown'])->assertUnprocessable();
        $this->postJson('/api/v1/hardware-search', [
            'query' => 'AMD', 'filters' => ['min_price' => 300, 'max_price' => 200],
        ])->assertUnprocessable();
        $this->postJson('/api/v1/hardware-search', [
            'query' => 'AMD', 'filters' => ['in_stock' => true],
        ])->assertForbidden();
        $this->actingAs(User::factory()->create());
        $this->postJson('/api/v1/hardware-search', ['query' => 'AMD'])->assertForbidden();
        Http::assertNothingSent();
    }

    public function test_service_timeout_bad_response_and_disabled_service_are_graceful(): void
    {
        config(['hardware-search.url' => null, 'hardware-search.token' => null]);
        $this->actingAs($this->staff(['products.view']));
        $this->postJson('/api/v1/hardware-search', ['query' => 'AMD'])->assertStatus(503);

        $this->useSearchService();
        Http::fake(['*/search' => Http::failedConnection()]);
        $this->postJson('/api/v1/hardware-search', ['query' => 'AMD'])->assertStatus(503);

        Http::fake(['*/search' => Http::response(['unexpected' => 'object'])]);
        $this->postJson('/api/v1/hardware-search', ['query' => 'AMD'])->assertStatus(503);
    }

    public function test_business_filters_are_resolved_before_ranking_and_prices_are_owned_by_laravel(): void
    {
        $this->useSearchService();
        $this->actingAs($this->staff(['products.view', 'inventory.view']));
        $source = DB::table('hardware_data_sources')->insertGetId([
            'source_key' => 'fixture', 'version' => 'test', 'sha256' => str_repeat('0', 64),
            'source_url' => 'https://example.test', 'license' => 'fixture', 'acquired_on' => '2026-11-26',
            'source_metadata' => '{}', 'quality_report' => '{}', 'imported_at' => now(),
        ]);
        $warehouse = DB::table('warehouses')->insertGetId(['code' => 'S-WH', 'name' => 'Search fixture']);
        $bin = DB::table('warehouse_bins')->insertGetId(['warehouse_id' => $warehouse, 'code' => 'S-BIN']);
        foreach ([['SKU-AVAILABLE', 450, 1], ['SKU-RESERVED', 200, 2], ['SKU-OVER', 900, 1]] as [$sku, $price, $reserved]) {
            $product = Product::create(['sku' => $sku, 'name' => $sku, 'selling_price' => $price]);
            $part = DB::table('hardware_catalogue')->insertGetId([
                'hardware_data_source_id' => $source, 'external_id' => $sku, 'category' => 'cpu',
                'vendor' => 'Fixture vendor', 'model' => $sku, 'specifications' => '{}',
                'original_record' => '{}', 'generic_gpu_family' => false,
            ]);
            DB::table('product_hardware_mappings')->insert([
                'product_id' => $product->id, 'hardware_catalogue_id' => $part, 'mapped_at' => now(),
            ]);
            DB::table('inventory_location_stock')->insert([
                'product_id' => $product->id, 'warehouse_id' => $warehouse,
                'bin_id' => $bin, 'quantity' => 2, 'reserved_quantity' => $reserved,
            ]);
        }
        $eligible = (int) DB::table('hardware_catalogue')->where('external_id', 'SKU-AVAILABLE')->value('id');
        Http::fake(['*/search' => Http::response([
            ['hardware_catalogue_id' => $eligible, 'name' => 'Fixture', 'category' => 'cpu', 'score' => 1, 'selling_price' => 1],
            ['hardware_catalogue_id' => $eligible + 1, 'name' => 'Reserved', 'category' => 'cpu', 'score' => .9],
        ])]);

        $this->postJson('/api/v1/hardware-search', [
            'query' => 'sku-available', 'filters' => ['category' => 'cpu', 'max_price' => 500, 'in_stock' => true],
        ])->assertOk()->assertJsonCount(1, 'data')
            ->assertJsonPath('data.0.sku', 'SKU-AVAILABLE')
            ->assertJsonPath('data.0.in_stock', true)
            ->assertJsonPath('data.0.selling_price', '450');

        Http::assertSent(fn (Request $request) => $request->hasHeader('Authorization', 'Bearer test-service-token')
            && $request['eligible_ids'] === [$eligible] && $request['exact_ids'] === [$eligible]
            && (array) $request['filters'] === ['category' => 'cpu']);
    }
}

