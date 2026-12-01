<?php

namespace Tests\Feature\Operations;

use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Gate;
use Tests\TestCase;

class HardwareCompatibilityApiTest extends TestCase
{
    use RefreshDatabase;

    public function test_authentication_permission_and_local_gate(): void
    {
        $endpoint = '/api/v1/hardware-compatibility/coverage';
        $this->getJson($endpoint)->assertUnauthorized();
        $this->actingAs(User::factory()->create());
        Gate::define('sales.create', fn () => true);
        Gate::define('products.view', fn () => false);
        $this->getJson($endpoint)->assertForbidden();
        Gate::define('products.view', fn () => true);
        $this->getJson($endpoint)->assertNotFound();
    }

    public function test_invalid_input_and_stock_permission(): void
    {
        $this->actingAs(User::factory()->create());
        app()->instance('env', 'local');
        config()->set('hardware-compatibility.enabled', true);
        Gate::define('sales.create', fn () => true);
        Gate::define('products.view', fn () => true);
        Gate::define('inventory.view', fn () => false);
        $this->postJson('/api/v1/hardware-compatibility/validate', [
            'items' => [['catalogue_id' => 1, 'product_id' => 1, 'quantity' => 1]],
        ])->assertUnprocessable()->assertJsonValidationErrors('items.0');
        $this->postJson('/api/v1/hardware-compatibility/alternatives', [
            'items' => [['catalogue_id' => 1, 'quantity' => 1]], 'replace_index' => 0, 'in_stock' => true,
        ])->assertForbidden();
        $this->postJson('/api/v1/hardware-compatibility/validate', ['items' => []])
            ->assertOk()->assertJsonPath('data.status', 'unknown')->assertJsonPath('data.verified', false)
            ->assertJsonPath('data.results.0.rule', 'required_components');
    }
}

