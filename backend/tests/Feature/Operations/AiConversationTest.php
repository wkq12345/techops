<?php

namespace Tests\Feature\Operations;

use App\Models\Permission;
use App\Models\Role;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Str;
use Tests\TestCase;

class AiConversationTest extends TestCase
{
    use RefreshDatabase;

    private const ROOT = '/api/v1/ai-conversations';

    private function staff(array $permissions = ['products.view']): User
    {
        $user = User::factory()->create();
        $role = Role::create(['name' => 'Conversation test', 'slug' => (string) Str::uuid()]);
        $role->permissions()->attach(array_map(fn ($name) => Permission::firstOrCreate(['name' => $name])->id, $permissions));
        $user->roles()->attach($role);

        return $user;
    }

    private function turn(string $task = 'search'): array
    {
        return ['revision' => 0, 'turn_id' => Str::uuid()->toString(), 'payload' => [
            'category' => $task, 'task' => $task, 'text' => 'Find hardware',
            'mode' => 'hybrid', 'state' => 'done',
        ]];
    }

    public function test_owner_can_resume_rename_delete_and_replay_without_duplicate_messages(): void
    {
        $this->getJson(self::ROOT)->assertUnauthorized();
        $this->actingAs($this->staff());
        $id = $this->postJson(self::ROOT, ['title' => 'Parts'])->assertCreated()->json('data.id');
        $url = self::ROOT.'/'.$id;
        $turn = $this->turn();
        $this->postJson($url.'/messages', $turn)->assertOk()->assertJsonPath('revision', 1);
        $this->postJson($url.'/messages', $turn)->assertOk()->assertJsonPath('revision', 1);
        $this->postJson($url.'/messages', $this->turn())->assertConflict();
        $this->getJson($url)->assertOk()->assertJsonCount(1, 'data.messages')->assertJsonPath('data.messages.0.turn_id', $turn['turn_id']);
        $this->patchJson($url, ['title' => 'Power supplies'])->assertOk();
        $this->getJson(self::ROOT)->assertJsonPath('data.0.title', 'Power supplies');
        $this->deleteJson($url)->assertNoContent();
        $this->assertDatabaseCount('ai_messages', 0);
    }

    public function test_other_users_cannot_list_read_rename_delete_or_append_to_another_chat(): void
    {
        $this->actingAs($this->staff());
        $id = $this->postJson(self::ROOT, ['title' => 'Private'])->json('data.id');
        $url = self::ROOT.'/'.$id;
        $this->actingAs($this->staff());
        $this->getJson(self::ROOT)->assertJsonCount(0, 'data');
        $this->getJson($url)->assertNotFound();
        $this->patchJson($url, ['title' => 'Other'])->assertNotFound();
        $this->postJson($url.'/messages', $this->turn())->assertNotFound();
        $this->deleteJson($url)->assertNotFound();
        $this->assertDatabaseCount('ai_conversations', 1);
    }

    public function test_confirmed_requirements_validate_prices_are_not_written_and_restricted_context_is_rejected(): void
    {
        $this->actingAs($this->staff(['products.view', 'sales.create', 'inventory.view']));
        $id = $this->postJson(self::ROOT, ['title' => 'Build'])->json('data.id');
        $url = self::ROOT.'/'.$id;
        $turn = $this->turn('build');
        $turn['working_state'] = ['requirements' => ['usage' => 'gaming', 'max_budget' => 5000, 'currency' => 'MYR', 'in_stock' => true, 'min_ram_gb' => 16]];
        $turn['payload']['result'] = ['type' => 'build', 'sale_draft' => 'must not persist'];
        $bad = $turn;
        $bad['working_state']['requirements']['min_ram_gb'] = 5000;
        $this->postJson($url.'/messages', $bad)->assertUnprocessable();
        $this->postJson($url.'/messages', $turn)->assertOk()->assertJsonPath('revision', 1);
        $this->postJson($url.'/messages', $turn)->assertOk()->assertJsonPath('revision', 1);
        $this->getJson($url)->assertJsonPath('data.working_state.requirements.max_budget', 5000)
            ->assertJsonMissingPath('data.messages.0.payload.result.sale_draft');
        $repair = $this->turn('technical');
        $repair['revision'] = 1;
        $repair['payload']['context'] = ['record' => ['type' => 'repair', 'id' => 1]];
        $this->postJson($url.'/messages', $repair)->assertForbidden();
        $this->assertDatabaseCount('sales_orders', 0);
    }
}
