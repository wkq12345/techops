<?php

namespace App\Http\Controllers\Api\V1;

use App\Models\AiConversation;
use App\Models\AiMessage;
use App\Services\BuildAgentRequirements;
use Illuminate\Database\Eloquent\Builder;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Str;
use Illuminate\Validation\Rule;

final class AiConversationController
{
    public function index(Request $request): JsonResponse
    {
        return response()->json($this->owned($request)->latest('updated_at')->orderByDesc('id')
            ->paginate(20, ['id', 'title', 'revision', 'created_at', 'updated_at']));
    }

    public function store(Request $request): JsonResponse
    {
        $data = $request->validate(['title' => ['required', 'string', 'max:100']]);

        $chat = AiConversation::create([
            'user_id' => $request->user()->getKey(), 'title' => $data['title'],
        ])->refresh();

        return response()->json(['data' => $chat->only(['id', 'title', 'revision', 'created_at', 'updated_at'])], 201);
    }

    public function show(Request $request, int $conversation): JsonResponse
    {
        return DB::transaction(function () use ($request, $conversation) {
            $chat = $this->owned($request)->lockForUpdate()->findOrFail($conversation);
            $data = $chat->only(['id', 'title', 'revision', 'working_state', 'created_at', 'updated_at']);
            if (!$request->user()->can('sales.create') || !$request->user()->can('inventory.view')) {
                unset($data['working_state']);
            }
            $data['messages'] = $chat->messages()->latest('id')->limit(50)->get()
                ->filter(fn (AiMessage $message) => $this->mayReadTurn($request, $message->payload))
                ->reverse()->values()
                ->map(function (AiMessage $message) use ($request) {
                    $entry = $message->only(['turn_id', 'payload', 'created_at']);
                    if (! $request->user()->can('inventory.view')) {
                        $entry['payload'] = $this->withoutStock($entry['payload']);
                    }

                    return $entry;
                });

            return response()->json(['data' => $data]);
        });
    }

    public function update(Request $request, int $conversation): JsonResponse
    {
        $chat = $this->owned($request)->findOrFail($conversation);
        $data = $request->validate(['title' => ['required', 'string', 'max:100']]);
        $chat->update($data);

        return response()->json(['data' => $chat->only(['id', 'title', 'revision', 'created_at', 'updated_at'])]);
    }

    public function destroy(Request $request, int $conversation): JsonResponse
    {
        $this->owned($request)->findOrFail($conversation)->delete();

        return response()->json(null, 204);
    }

    public function append(Request $request, int $conversation): JsonResponse
    {
        $this->owned($request)->findOrFail($conversation);
        $data = $request->validate([
            'revision' => ['required', 'integer', 'min:0'],
            'turn_id' => ['required', 'uuid'],
            'payload' => ['required', 'array:category,task,text,context,mode,searchOverrides,result,state,events'],
            'payload.category' => ['required', Rule::in(['build', 'search', 'compatibility', 'technical', 'sales', 'repair'])],
            'payload.task' => ['required', Rule::in(['build', 'search', 'compatibility', 'technical'])],
            'payload.text' => ['required', 'string', 'max:1200'],
            'payload.state' => ['required', Rule::in(['done', 'error', 'cancelled'])],
            'payload.context' => ['sometimes', 'array:label,record,components,filters'],
            'payload.context.label' => ['sometimes', 'string', 'max:200'],
            'payload.context.components' => ['sometimes', 'array', 'list', 'max:24'],
            'payload.context.components.*' => ['array:product_id,category,quantity'],
            'payload.context.components.*.product_id' => ['required', 'integer', 'min:1'],
            'payload.context.components.*.category' => ['required', Rule::in([...BuildAgentRequirements::CATEGORIES, 'ssd', 'cooler'])],
            'payload.context.components.*.quantity' => ['required', 'numeric', 'gt:0', 'max:1000000'],
            'payload.context.filters' => ['sometimes', 'array:category,business_category_id,status,product_type'],
            'payload.context.record' => ['sometimes', 'nullable', 'array:type,id'],
            'payload.context.record.type' => ['required_with:payload.context.record', Rule::in(['product', 'repair'])],
            'payload.context.record.id' => ['required_with:payload.context.record', 'integer', 'min:1'],
            'payload.mode' => ['required', Rule::in(['keyword', 'hybrid', 'semantic', 'compare'])],
            'payload.searchOverrides' => ['sometimes', 'array'],
            'payload.events' => ['sometimes', 'array', 'list', 'max:3'],
            'payload.events.*' => ['array:tool,status,duration_ms,executed'],
            'payload.events.*.tool' => ['required', Rule::in(\App\Services\AiToolRegistry::NAMES)],
            'payload.events.*.status' => ['required', 'integer', 'between:200,599'],
            'payload.events.*.duration_ms' => ['required', 'integer', 'between:0,140000'],
            'payload.events.*.executed' => ['required', 'boolean'],
            'payload.result' => ['sometimes', 'array'],
            'working_state' => ['sometimes', 'array:requirements,configuration'],
            ...$this->workingStateRules(),
        ]);
        $payload = $data['payload'];
        abort_unless($this->mayReadTurn($request, $payload), 403);
        $state = $data['working_state'] ?? [];
        if ($state) {
            abort_unless($payload['task'] === 'build', 422);
            abort_unless($request->user()->can('sales.create') && $request->user()->can('inventory.view'), 403);
        }
        abort_if(strlen(json_encode([$payload, $state], JSON_THROW_ON_ERROR)) > 96_000, 422);
        // Preview signatures are short-lived and belong only in the active browser workflow.
        $payload = $this->withoutDraftTokens($payload);

        return DB::transaction(function () use ($request, $conversation, $data, $payload, $state) {
            $chat = $this->owned($request)->lockForUpdate()->findOrFail($conversation);
            $existing = $chat->messages()->where('turn_id', $data['turn_id'])->first();
            if ($existing && $existing->payload == $payload && array_replace($chat->working_state ?? [], $state) == ($chat->working_state ?? [])) {
                return response()->json(['revision' => $chat->revision]);
            }
            abort_unless($chat->revision === (int) $data['revision'], 409, 'This conversation changed. Reload it to continue.');
            abort_if($existing && $existing->payload['state'] === 'done' && !$state && $payload['task'] !== 'compatibility', 409, 'This turn already finished.');
            // A duplicate write with a revision conflict never replaces the latest confirmed state.
            $chat->messages()->updateOrCreate(['turn_id' => $data['turn_id']], ['payload' => $payload]);
            $chat->update(['revision' => $chat->revision + 1, 'working_state' => array_replace($chat->working_state ?? [], $state)]);

            return response()->json(['revision' => $chat->revision]);
        });
    }

    private function workingStateRules(): array
    {
        $rules = ['working_state.configuration' => ['sometimes', 'nullable', 'array:items,findings'],
            'working_state.configuration.items' => ['required_with:working_state.configuration', 'array', 'list', 'max:24'],
            'working_state.configuration.items.*' => ['array:product_id,category,quantity'],
            'working_state.configuration.items.*.product_id' => ['required', 'integer', 'min:1'],
            'working_state.configuration.items.*.category' => ['required', Rule::in([...BuildAgentRequirements::CATEGORIES, 'cooler'])],
            'working_state.configuration.items.*.quantity' => ['required', 'integer', 'between:1,24'],
            'working_state.configuration.findings' => ['sometimes', 'array', 'list', 'max:100'],
            'working_state.configuration.findings.*' => ['array:rule,status'],
            'working_state.configuration.findings.*.rule' => ['nullable', 'string', 'max:120'],
            'working_state.configuration.findings.*.status' => ['required', Rule::in(['compatible', 'incompatible', 'warning', 'unknown'])],
        ];
        foreach (BuildAgentRequirements::rules() as $key => $constraints) {
            $field = Str::after($key, 'requirements.');
            if (in_array($field, ['max_budget', 'currency', 'usage', 'in_stock'], true)) {
                $constraints[0] = 'required_with:working_state.requirements';
            }
            if ($key === 'requirements') {
                $constraints[0] = 'sometimes';
            }
            $rules['working_state.'.$key] = $constraints;
        }

        return $rules;
    }

    private function mayReadTurn(Request $request, array $payload): bool
    {
        $user = $request->user();
        $tasks = ['sales' => ['search', 'build'], 'repair' => ['technical', 'search', 'compatibility']];
        return in_array($payload['task'], $tasks[$payload['category']] ?? [$payload['category']], true)
            && (($payload['category'] !== 'repair' && data_get($payload, 'context.record.type') !== 'repair') || $user->can('repairs.view'))
            && ((!in_array($payload['task'], ['build', 'compatibility'], true) && $payload['category'] !== 'sales') || $user->can('sales.create'))
            && ($payload['task'] !== 'build' || $user->can('inventory.view'))
            && ((data_get($payload, 'result.filters.in_stock') === null && data_get($payload, 'searchOverrides.in_stock') === null) || $user->can('inventory.view'));
    }

    private function withoutStock(array $values): array
    {
        unset($values['available_quantity'], $values['in_stock']);
        foreach ($values as &$value) {
            if (is_array($value)) {
                $value = $this->withoutStock($value);
            }
        }

        return $values;
    }

    private function withoutDraftTokens(array $values): array
    {
        unset($values['sale_draft'], $values['ai_build_token']);
        foreach ($values as &$value) {
            if (is_array($value)) {
                $value = $this->withoutDraftTokens($value);
            }
        }

        return $values;
    }

    private function owned(Request $request): Builder
    {
        return AiConversation::query()->where('user_id', $request->user()->getKey());
    }
}
