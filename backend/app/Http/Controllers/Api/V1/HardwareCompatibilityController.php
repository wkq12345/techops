<?php

namespace App\Http\Controllers\Api\V1;

use App\Services\HardwareConfigurationService;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Validation\Rule;
use Illuminate\Validation\ValidationException;

final class HardwareCompatibilityController
{
    public function __construct(private readonly HardwareConfigurationService $configurations) {}

    public function options(Request $request): JsonResponse
    {
        $this->checkEnabled();

        return response()->json(['data' => $this->configurations->options($request->user()->can('inventory.view'))]);
    }

    public function validateBuild(Request $request): JsonResponse
    {
        $this->checkEnabled();
        $data = $this->selection($request);

        return response()->json(['data' => $this->configurations->validate(
            $data['items'], $data['bios_version'] ?? null, $request->user()->can('inventory.view'),
            ($data['scope'] ?? 'build') === 'build'
        )]);
    }

    public function alternatives(Request $request): JsonResponse
    {
        $this->checkEnabled();
        $data = $this->selection($request);
        $filters = $request->validate([
            'replace_index' => ['required', 'integer', 'min:0', 'max:23'],
            'in_stock' => ['sometimes', 'boolean'],
            'max_budget' => ['nullable', 'numeric', 'min:0', 'max:1000000000'],
        ]);
        $index = $filters['replace_index'];
        if (! isset($data['items'][$index])) {
            throw ValidationException::withMessages(['replace_index' => 'Choose a line in the current configuration.']);
        }
        $stockAllowed = $request->user()->can('inventory.view');
        $inStock = $request->boolean('in_stock');
        abort_if($inStock && ! $stockAllowed, 403);

        return response()->json(['data' => $this->configurations->alternatives(
            $data['items'], $index, $data['bios_version'] ?? null, $inStock,
            isset($filters['max_budget']) ? (float) $filters['max_budget'] : null, $stockAllowed
        )]);
    }

    public function coverage(): JsonResponse
    {
        $this->checkEnabled();

        return response()->json(['data' => $this->configurations->coverage()]);
    }

    private function checkEnabled(): void
    {
        abort_unless(app()->environment('local') && config('hardware-compatibility.enabled'), 404);
    }

    private function selection(Request $request): array
    {
        $data = $request->validate([
            'items' => ['present', 'array', 'list', 'max:24'],
            'items.*' => ['required', 'array:product_id,catalogue_id,quantity,category'],
            'items.*.product_id' => ['sometimes', 'required', 'integer', 'min:1'],
            'items.*.catalogue_id' => ['sometimes', 'required', 'integer', 'min:1'],
            'items.*.category' => ['sometimes', Rule::in(HardwareConfigurationService::CATEGORIES)],
            'items.*.quantity' => ['required', 'integer', 'between:1,24'],
            'bios_version' => ['nullable', 'string', 'max:64'],
            'scope' => ['sometimes', Rule::in(['build', 'relationships'])],
        ]);
        foreach ($data['items'] as $index => $item) {
            if (isset($item['product_id']) === isset($item['catalogue_id'])) {
                throw ValidationException::withMessages(["items.$index" => 'Choose one catalogue or business product ID.']);
            }
        }

        return $data;
    }
}

