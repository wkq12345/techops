<?php

namespace Tests\Feature\Operations;

use App\Models\AuditLog;
use App\Models\Brand;
use App\Models\Category;
use App\Models\Customer;
use App\Models\InventoryStock;
use App\Models\Product;
use App\Models\RepairJob;
use App\Models\Role;
use App\Services\InventoryService;
use App\Models\User;
use App\Models\Warehouse;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Gate;
use Illuminate\Support\Facades\Http;
use Tests\TestCase;

final class AiBusinessWorkflowTest extends TestCase
{
    use RefreshDatabase;

    private function authorizeWorkflow(): User
    {
        app()->instance('env', 'local');
        config()->set('hardware-search.url', 'http://hardware-ai:8080');
        config()->set('hardware-search.token', str_repeat('x', 32));
        config()->set('hardware-search.build_agent_enabled', true);
        config()->set('hardware-search.rag_enabled', true);
        foreach (['sales.create', 'products.view', 'products.update', 'inventory.view', 'repairs.view', 'users.manage'] as $permission) {
            Gate::define($permission, fn () => true);
        }
        $user = User::factory()->create();
        $this->actingAs($user);
        Http::preventStrayRequests();

        return $user;
    }

    public function test_mocked_intake_to_alternative_to_explicit_audited_sale(): void
    {
        $user = $this->authorizeWorkflow();
        $warehouse = Warehouse::query()->create(['code' => 'AI-T', 'name' => 'Test warehouse']);
        foreach (['cpu', 'motherboard', 'ram', 'gpu', 'storage', 'psu', 'case', 'gpu'] as $category) {
            [$part, $product] = $this->part($category);
            DB::table('product_hardware_mappings')->insert(['product_id' => $product->id, 'hardware_catalogue_id' => $part, 'mapped_at' => now()]);
            app(InventoryService::class)->adjust($product->id, $warehouse->id, 8, 'Workflow fixture');
        }
        $requirements = ['max_budget' => 2000, 'currency' => 'MYR', 'usage' => 'gaming', 'in_stock' => true];
        Http::fake([
            'hardware-ai:8080/build-agent/intake' => Http::response(['status' => 'review', 'requirements' => $requirements, 'questions' => []]),
            'hardware-ai:8080/search' => Http::response([]),
            'hardware-ai:8080/knowledge/retrieve' => Http::response([]),
        ]);
        $this->postJson('/api/v1/pc-build-agent/intake', ['request' => 'Gaming below RM 2000, in stock only'])
            ->assertOk()->assertJsonPath('data.requirements', $requirements);
        $candidate = $this->postJson('/api/v1/pc-build-agent/plan', ['requirements' => $requirements, 'confirmed' => true])
            ->assertOk()->assertJsonPath('data.status', 'candidate')->assertJsonCount(7, 'data.quotation.items')
            ->json('data.alternatives.0');
        $this->assertIsArray($candidate);
        $this->assertFalse($candidate['verified']);
        $this->assertDatabaseCount('sales_orders', 0);
        $this->assertSame(0.0, (float) InventoryStock::query()->sum('reserved_quantity'));

        $items = array_map(fn ($item) => ['product_id' => $item['product_id'], 'quantity' => 1, 'warehouse_id' => $warehouse->id], $candidate['items']);
        $payload = ['items' => $items, 'ai_build_token' => $candidate['sale_draft']];
        $preview = ['calls' => [['tool' => 'prepare_sales_draft', 'arguments' => [
            'sale_draft' => $candidate['sale_draft'], 'confirmed' => true,
        ]]]];
        $tools = '/api/v1/ai-tools/execute';
        $one = $this->postJson($tools, $preview)->assertOk()->json('data.0.data');
        $this->assertSame($one, $this->postJson($tools, $preview)->assertOk()->json('data.0.data'));
        $this->assertDatabaseCount('sales_orders', 0);
        $this->postJson('/api/v1/sales-orders', $payload)->assertUnprocessable()->assertJsonValidationErrors('ai_build_confirmed');
        $payload['ai_build_confirmed'] = true;
        $this->actingAs(User::factory()->create())->postJson('/api/v1/sales-orders', $payload)->assertUnprocessable()->assertJsonValidationErrors('ai_build');
        $this->postJson($tools, $preview)->assertUnprocessable();
        $this->actingAs($user);
        $changed = $payload;
        $changed['items'][0]['quantity'] = 2;
        $this->postJson('/api/v1/sales-orders', $changed)->assertUnprocessable()->assertJsonValidationErrors('ai_build');
        $changedProduct = Product::query()->findOrFail($items[0]['product_id']);
        $changedProduct->update(['selling_price' => 110]);
        $this->postJson($tools, $preview)->assertUnprocessable();
        $this->postJson('/api/v1/sales-orders', $payload)->assertUnprocessable()->assertJsonValidationErrors('ai_build');
        $changedProduct->update(['selling_price' => 100]);
        app(InventoryService::class)->adjust($changedProduct->id, $warehouse->id, -8, 'Fixture out of stock');
        $this->postJson($tools, $preview)->assertUnprocessable();
        $this->postJson('/api/v1/sales-orders', $payload)->assertUnprocessable()->assertJsonValidationErrors('ai_build');
        app(InventoryService::class)->adjust($changedProduct->id, $warehouse->id, 8, 'Fixture stock restored');
        $this->assertDatabaseCount('sales_orders', 0);
        $this->assertSame(0.0, (float) InventoryStock::query()->sum('reserved_quantity'));
        $this->postJson('/api/v1/sales-orders', $payload)->assertCreated()->assertJsonPath('data.status', 'confirmed');
        $this->assertSame(7.0, (float) InventoryStock::query()->sum('reserved_quantity'));
        $this->assertDatabaseCount('payments', 0);
        $this->assertNotEmpty(AuditLog::query()->where('action', 'sales_order.created')->sole()->new_values['ai_build_draft']);
        $this->postJson('/api/v1/sales-orders', $payload)->assertUnprocessable()->assertJsonValidationErrors('ai_build');
        $this->assertDatabaseCount('sales_orders', 1);
    }

    public function test_catalogue_mapping_filters_and_provenance_do_not_change_product_data(): void
    {
        $this->authorizeWorkflow();
        [$hardware, $product] = $this->part('cpu');
        $this->getJson('/api/v1/hardware-catalogue?mapping=unmapped')->assertOk()->assertJsonPath('total', 1)->assertJsonPath('per_page', 25);
        $this->getJson('/api/v1/hardware-catalogue?per_page=100')->assertOk()->assertJsonPath('per_page', 100);
        $this->getJson('/api/v1/hardware-catalogue?per_page=101')->assertUnprocessable();
        $this->getJson("/api/v1/hardware-catalogue/$hardware")->assertOk()->assertJsonPath('data.source.license', 'CC BY 4.0');
        $path = "/api/v1/products/$product->id/hardware-mapping";
        Gate::define('products.update', fn () => false);
        $this->putJson($path, ['hardware_catalogue_id' => $hardware, 'previous_hardware_catalogue_id' => null])->assertForbidden();
        Gate::define('products.update', fn () => true);
        $before = $product->fresh()->toArray();
        $this->putJson($path, ['hardware_catalogue_id' => $hardware, 'previous_hardware_catalogue_id' => null])->assertOk();
        $this->getJson($path)->assertOk()->assertJsonPath('data.id', $hardware);
        $this->getJson('/api/v1/hardware-catalogue?mapping=mapped')->assertOk()->assertJsonPath('data.0.mapped_count', 1);
        $this->putJson($path, ['hardware_catalogue_id' => null, 'previous_hardware_catalogue_id' => null])->assertConflict();
        $this->putJson($path, ['hardware_catalogue_id' => null, 'previous_hardware_catalogue_id' => $hardware])->assertOk();
        $this->assertSame($before, $product->fresh()->toArray());
        $this->assertDatabaseCount('product_hardware_mappings', 0);
        $this->assertSame(2, AuditLog::query()->where('action', 'product.hardware_mapping_updated')->count());
    }

    public function test_product_and_repair_context_are_resolved_on_server_and_status_is_admin_only(): void
    {
        $this->getJson('/api/v1/ai-status')->assertUnauthorized();
        $user = $this->authorizeWorkflow();
        [$hardware, $product] = $this->part('cpu');
        DB::table('product_hardware_mappings')->insert(['product_id' => $product->id, 'hardware_catalogue_id' => $hardware, 'mapped_at' => now()]);
        $customer = Customer::query()->create(['customer_code' => 'FIX', 'name' => 'Customer private name']);
        $repair = RepairJob::query()->create(['number' => 'REP-FIX', 'customer_id' => $customer->id]);
        $repair->device()->create(['brand' => 'Example', 'model' => 'Portable 1', 'device_type' => 'Laptop',
            'serial_number' => 'private serial', 'reported_problem' => 'private notes']);
        Http::fake([
            'hardware-ai:8080/knowledge/answer' => Http::response(['status' => 'retrieval_only', 'claims' => [], 'sources' => []]),
            'hardware-ai:8080/inference/status' => Http::response([
                'status' => 'cooldown', 'gpu_layers' => 0, 'model' => 'qwen3:1.7b', 'token' => 'private',
            ]),
        ]);
        $this->getJson('/api/v1/ai-status')->assertForbidden();
        $admin = User::factory()->create();
        $admin->roles()->attach(Role::query()->where('slug', 'admin')->firstOrFail());
        $this->actingAs($admin)->getJson('/api/v1/ai-status')->assertOk()->assertJsonPath('data.status', 'cooldown')->assertJsonMissingPath('data.token');
        $this->actingAs($user);
        $path = '/api/v1/technical-assistant';
        $this->postJson($path, ['question' => 'Which socket?', 'context' => ['type' => 'product', 'id' => $product->id]])
            ->assertOk()->assertJsonPath('data.status', 'retrieval_only');
        Http::assertSent(fn ($request) => ($request->data()['hardware_id'] ?? null) === $hardware);
        $payload = ['question' => 'Which charging connector?', 'context' => ['type' => 'repair', 'id' => $repair->id]];
        Gate::define('repairs.view', fn () => false);
        $this->postJson($path, $payload)->assertForbidden();
        Gate::define('repairs.view', fn () => true);
        $this->postJson($path, $payload)->assertOk()->assertJsonPath('data.status', 'retrieval_only');
        Http::assertSent(fn ($request) => str_contains($request->data()['question'] ?? '', 'Example Portable 1 Laptop')
            && ! str_contains(json_encode($request->data()), 'private'));
        $this->assertDatabaseCount('repair_diagnoses', 0);
    }

    public function test_hybrid_search_applies_business_filters_before_returning_selectable_offers(): void
    {
        $this->authorizeWorkflow();
        [$hardware, $product] = $this->part('cpu');
        [$otherHardware, $otherProduct] = $this->part('cpu');
        DB::table('hardware_catalogue')->where('id', $hardware)->update(['specifications' => '{"socket":"AM5"}']);
        $comparison = ['calls' => [['tool' => 'compare_products', 'arguments' => [
            'parts' => [['catalogue_id' => $hardware], ['catalogue_id' => $otherHardware]],
        ]]]];
        $this->postJson('/api/v1/ai-tools/execute', $comparison)->assertOk()
            ->assertJsonPath('data.0.data.0.hardware_catalogue_id', $hardware)
            ->assertJsonPath('data.0.data.1.hardware_catalogue_id', $otherHardware)
            ->assertJsonPath('data.0.data.0.specifications.socket', 'AM5');
        $brand = Brand::query()->create(['name' => 'Example', 'slug' => 'example']);
        $root = Category::query()->create(['name' => 'Components', 'slug' => 'components']);
        $category = Category::query()->create(['name' => 'Processors', 'slug' => 'processors', 'parent_id' => $root->id]);
        $product->update(['brand_id' => $brand->id, 'category_id' => $category->id]);
        $otherProduct->update(['category_id' => $category->id]);
        $warehouse = Warehouse::query()->create(['code' => 'AI-S', 'name' => 'Search warehouse']);
        $matches = [];
        foreach ([[$hardware, $product], [$otherHardware, $otherProduct]] as [$id, $offer]) {
            DB::table('product_hardware_mappings')->insert(['hardware_catalogue_id' => $id, 'product_id' => $offer->id, 'mapped_at' => now()]);
            app(InventoryService::class)->adjust($offer->id, $warehouse->id, 5, 'Search fixture');
            $matches[] = ['hardware_catalogue_id' => $id, 'name' => $offer->name, 'category' => 'cpu', 'score' => 1];
        }
        Http::fake(['hardware-ai:8080/search' => Http::response($matches)]);
        $filters = ['brand_id' => $brand->id, 'business_category_id' => $root->id, 'max_price' => 150,
            'in_stock' => true, 'specs' => [['field' => 'cores', 'minimum' => 6]]];
        $this->postJson('/api/v1/hardware-search', ['query' => 'gaming processor', 'filters' => $filters])
            ->assertOk()->assertJsonCount(1, 'data')->assertJsonPath('data.0.linked_product_id', $product->id);
        Http::assertSent(fn ($request) => $request->data()['eligible_ids'] === [$hardware]
            && ((array) $request->data()['filters'])['specs'] === $filters['specs']);
    }

    private function part(string $category): array
    {
        $source = DB::table('hardware_data_sources')->value('id') ?? DB::table('hardware_data_sources')->insertGetId([
            'source_key' => 'fixture', 'version' => '1', 'sha256' => str_repeat('a', 64), 'source_url' => 'https://example.test',
            'license' => 'CC BY 4.0', 'acquired_on' => today(), 'source_metadata' => '{}', 'quality_report' => '{}', 'imported_at' => now(),
        ]);
        $id = DB::table('hardware_catalogue')->insertGetId([
            'hardware_data_source_id' => $source, 'external_id' => $category.'-'.str()->random(6), 'category' => $category,
            'vendor' => 'Example', 'model' => "$category fixture", 'specifications' => '{}',
            'original_record' => '{}', 'generic_gpu_family' => false,
        ]);
        $product = Product::query()->create([
            'sku' => "FIX-$id", 'name' => "$category fixture $id", 'product_type' => 'physical',
            'tracking_type' => 'quantity', 'cost_price' => 50, 'selling_price' => 100, 'status' => 'active',
        ]);

        return [$id, $product];
    }
}
