<?php

namespace Tests\Feature\Operations;

use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Gate;
use Illuminate\Support\Facades\Http;
use Tests\TestCase;

class TechnicalAssistantTest extends TestCase
{
    use RefreshDatabase;

    public function test_assistant_requires_login_and_catalogue_access(): void
    {
        $this->postJson('/api/v1/technical-assistant')->assertUnauthorized();
        Gate::define('products.view', fn () => false);
        $this->actingAs(User::factory()->create())->postJson('/api/v1/technical-assistant')->assertForbidden();
    }

    public function test_assistant_proxies_validated_questions_with_service_credentials(): void
    {
        app()->instance('env', 'local');
        config()->set('hardware-search.rag_enabled', true);
        config()->set('hardware-search.url', 'http://hardware-ai:8080');
        config()->set('hardware-search.token', str_repeat('x', 32));
        Gate::define('products.view', fn () => true);
        Http::fake(['hardware-ai:8080/knowledge/answer' => Http::response([
            'status' => 'insufficient_evidence', 'claims' => [], 'sources' => [],
        ])]);
        $user = User::factory()->create();
        $this->actingAs($user)->postJson('/api/v1/technical-assistant', ['question' => ''])->assertUnprocessable();
        $this->postJson('/api/v1/technical-assistant', ['question' => 'What is AM5?'])
            ->assertOk()->assertJsonPath('data.status', 'insufficient_evidence');
        Http::assertSent(fn ($request) => $request->hasHeader('Authorization', 'Bearer '.str_repeat('x', 32))
            && $request->data() === ['question' => 'What is AM5?']);
    }
}
