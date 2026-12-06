<?php

namespace Tests\Feature\Operations;

use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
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
        $this->postJson('/api/v1/technical-assistant', ['question' => 'What is its socket?', 'hardware_id' => 999])->assertNotFound();
        $source = DB::table('hardware_data_sources')->insertGetId([
            'source_key' => 'fixture-assistant', 'version' => 'test', 'sha256' => str_repeat('0', 64),
            'source_url' => 'https://example.test', 'license' => 'fixture', 'acquired_on' => '2026-11-26',
            'source_metadata' => '{}', 'quality_report' => '{}', 'imported_at' => now(),
        ]);
        $part = DB::table('hardware_catalogue')->insertGetId([
            'hardware_data_source_id' => $source, 'external_id' => 'cpu-fixture', 'category' => 'cpu',
            'vendor' => 'AMD', 'model' => 'Ryzen 5 9600X', 'specifications' => '{}', 'original_record' => '{}', 'generic_gpu_family' => false,
        ]);
        $this->postJson('/api/v1/technical-assistant', ['question' => 'What is its socket?', 'hardware_id' => $part])->assertOk();
        Http::assertSent(fn ($request) => $request->data() === [
            'question' => 'AMD Ryzen 5 9600X: What is its socket?', 'hardware_id' => $part,
        ]);
        Http::assertSent(fn ($request) => $request->hasHeader('Authorization', 'Bearer '.str_repeat('x', 32))
            && $request->data() === ['question' => 'What is AM5?']);
    }
}
