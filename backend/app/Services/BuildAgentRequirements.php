<?php

namespace App\Services;

use Illuminate\Validation\Rule;

final readonly class BuildAgentRequirements
{
    public const CATEGORIES = ['cpu', 'motherboard', 'ram', 'gpu', 'psu', 'case', 'storage'];

    public function __construct(
        public float $maxBudget, public string $usage, public bool $inStock,
        public ?int $minRam, public ?int $minStorage, public ?int $minVram,
        public array $manufacturers, public array $retained, public array $required,
        public ?string $preferences,
    ) {}

    public static function rules(): array
    {
        return [
            'requirements' => ['required', 'array:max_budget,currency,usage,in_stock,min_ram_gb,min_storage_gb,min_vram_gb,manufacturers,retained_ids,required_ids,preferences'],
            'requirements.max_budget' => ['required', 'numeric', 'min:0.01', 'max:1000000', 'decimal:0,2'],
            'requirements.currency' => ['required', Rule::in(['MYR'])],
            'requirements.usage' => ['required', 'string', 'max:120'],
            'requirements.in_stock' => ['required', 'boolean'],
            'requirements.min_ram_gb' => ['nullable', 'integer', 'between:1,4096'],
            'requirements.min_storage_gb' => ['nullable', 'integer', 'between:1,100000'],
            'requirements.min_vram_gb' => ['nullable', 'integer', 'between:1,192'],
            'requirements.manufacturers' => ['sometimes', 'array', 'list', 'max:14'],
            'requirements.manufacturers.*' => ['required', 'array:category,name,required'],
            'requirements.manufacturers.*.category' => ['required', Rule::in(self::CATEGORIES)],
            'requirements.manufacturers.*.name' => ['required', 'string', 'max:60'],
            'requirements.manufacturers.*.required' => ['required', 'boolean'],
            'requirements.retained_ids' => ['sometimes', 'array', 'list', 'max:7'],
            'requirements.retained_ids.*' => ['required', 'integer', 'min:1', 'distinct'],
            'requirements.required_ids' => ['sometimes', 'array', 'list', 'max:7'],
            'requirements.required_ids.*' => ['required', 'integer', 'min:1', 'distinct'],
            'requirements.preferences' => ['nullable', 'string', 'max:200'],
        ];
    }

    public static function from(array $data): self
    {
        return new self((float) $data['max_budget'], $data['usage'], (bool) $data['in_stock'],
            isset($data['min_ram_gb']) ? (int) $data['min_ram_gb'] : null,
            isset($data['min_storage_gb']) ? (int) $data['min_storage_gb'] : null,
            isset($data['min_vram_gb']) ? (int) $data['min_vram_gb'] : null,
            $data['manufacturers'] ?? [], array_map('intval', $data['retained_ids'] ?? []),
            array_map('intval', $data['required_ids'] ?? []), $data['preferences'] ?? null);
    }

    public function budgetCents(): int
    {
        return (int) round($this->maxBudget * 100);
    }
}
