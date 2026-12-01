<?php

namespace Tests\Feature\Operations;

use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Gate;
use Illuminate\Support\Facades\Http;
use Tests\TestCase;

class PcBuildAgentTest extends TestCase
{
    use RefreshDatabase;

    public function test_permissions_review_and_exclusive_execution(): void
    {
        $path = '/api/v1/pc-build-agent/plan';
        $this->postJson($path)->assertUnauthorized();
        $this->actingAs(User::factory()->create());
        Gate::define('sales.create', fn () => true);
        Gate::define('products.view', fn () => true);
        Gate::define('inventory.view', fn () => false);
        $this->postJson($path)->assertForbidden();

        Gate::define('inventory.view', fn () => true);
        $this->postJson($path)->assertNotFound();
        app()->instance('env', 'local');
        config()->set('hardware-search.build_agent_enabled', true);
        $payload = ['requirements' => ['max_budget' => 1000, 'currency' => 'MYR', 'usage' => 'gaming', 'in_stock' => true]];
        $this->postJson($path, $payload)->assertUnprocessable()->assertJsonValidationErrors('confirmed');
        $lock = fopen(storage_path('framework/pc-build-agent.lock'), 'c');
        try {
            $this->assertTrue(flock($lock, LOCK_EX | LOCK_NB));
            $this->postJson($path, [...$payload, 'confirmed' => true])->assertTooManyRequests();
        } finally {
            fclose($lock);
        }
        $this->postJson($path, [...$payload, 'confirmed' => true])->assertOk()->assertJsonPath('data.status', 'infeasible');
        $this->assertDatabaseCount('quotations', 0);
        $this->assertDatabaseCount('sales_orders', 0);
    }

    public function test_provider_failure_returns_manual_review(): void
    {
        $this->actingAs(User::factory()->create());
        app()->instance('env', 'local');
        config()->set('hardware-search.build_agent_enabled', true);
        config()->set('hardware-search.url', 'http://hardware-ai:8080');
        config()->set('hardware-search.token', str_repeat('a', 32));
        foreach (['sales.create', 'products.view', 'inventory.view'] as $ability) {
            Gate::define($ability, fn () => true);
        }
        Http::fake(['hardware-ai:8080/build-agent/intake' => Http::response(['message' => 'offline'], 503)]);
        $this->postJson('/api/v1/pc-build-agent/intake', ['request' => 'A gaming PC for RM 5000'])
            ->assertOk()->assertJsonPath('data.status', 'manual_review');
        Http::assertSentCount(1);
    }
}
