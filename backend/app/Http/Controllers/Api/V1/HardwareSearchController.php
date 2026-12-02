<?php

namespace App\Http\Controllers\Api\V1;

use App\Models\Category;
use App\Services\HardwareConfigurationService;
use Illuminate\Http\Client\ConnectionException;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Http;
use Illuminate\Validation\Rule;
use Illuminate\Validation\ValidationException;

class HardwareSearchController
{
    private const CATEGORIES = ['cpu', 'gpu', 'motherboard', 'ram', 'storage', 'psu', 'case'];

    private const NUMERIC_FIELDS = [
        'cores', 'threads', 'boost_ghz', 'tdp_w', 'vram_gb', 'tgp_w', 'length_mm', 'ram_slots',
        'ram_max_gb', 'm2_slots', 'capacity_gb', 'speed_mtps', 'cas_latency', 'read_mb_per_second',
        'write_mb_per_second', 'rated_endurance_tbw', 'wattage_w', 'pcie_5_connectors',
        'max_gpu_length_mm', 'max_cpu_cooler_mm',
    ];

    public function __invoke(Request $request): JsonResponse
    {
        $input = $request->validate([
            'query' => ['required', 'string', 'max:300'],
            'mode' => ['sometimes', Rule::in(['keyword', 'semantic', 'hybrid'])],
            'limit' => ['sometimes', 'integer', 'between:1,50'],
            'filters' => ['sometimes', 'array:category,manufacturer,socket,memory_type,source_key,source_version,specs,min_price,max_price,in_stock,status,product_type,brand_id,business_category_id'],
            'filters.category' => ['sometimes', Rule::in(self::CATEGORIES)],
            'filters.brand_id' => ['sometimes', 'integer', 'exists:brands,id'],
            'filters.business_category_id' => ['sometimes', 'integer', 'exists:categories,id'],
            'filters.manufacturer' => ['sometimes', 'required', 'string', 'max:80'],
            'filters.socket' => ['sometimes', 'required', 'string', 'max:32'],
            'filters.source_key' => ['sometimes', 'required', 'string', 'max:80'],
            'filters.source_version' => ['sometimes', 'required', 'string', 'max:40'],
            'filters.memory_type' => ['sometimes', 'required', 'string', 'max:32'],
            'filters.specs' => ['sometimes', 'array', 'list', 'max:8'],
            'filters.specs.*' => ['required', 'array:field,minimum,maximum'],
            'filters.specs.*.field' => ['required', Rule::in(self::NUMERIC_FIELDS)],
            'filters.specs.*.minimum' => ['sometimes', 'numeric', 'min:0', 'max:1000000000'],
            'filters.specs.*.maximum' => ['sometimes', 'numeric', 'min:0', 'max:1000000000'],
            'filters.min_price' => ['sometimes', 'numeric', 'min:0', 'max:1000000000'],
            'filters.max_price' => ['sometimes', 'numeric', 'min:0', 'max:1000000000'],
            'filters.in_stock' => ['sometimes', 'boolean'],
            'filters.status' => ['sometimes', Rule::in(['active', 'inactive'])],
            'filters.product_type' => ['sometimes', Rule::in(['physical', 'serialized', 'service'])],
        ]);
        $filters = $input['filters'] ?? [];
        $this->validateRanges($filters);
        $stockAllowed = $request->user()->can('inventory.view');
        abort_if(array_key_exists('in_stock', $filters) && ! $stockAllowed, 403);

        $url = config('hardware-search.url');
        $token = config('hardware-search.token');
        if (! $url || ! $token) {
            return $this->unavailable();
        }

        $business = array_intersect_key($filters, array_flip(['min_price', 'max_price', 'in_stock', 'status', 'product_type', 'brand_id', 'business_category_id']));
        $offers = $this->offers($business, $stockAllowed, $input['query']);
        $payload = [
            'query' => $input['query'],
            'mode' => $input['mode'] ?? 'hybrid',
            'limit' => (int) ($input['limit'] ?? 20),
            'filters' => (object) array_diff_key($filters, $business),
            'eligible_ids' => $business ? $offers->keys()->values()->all() : null,
            'exact_ids' => $offers->filter(fn ($rows) => $rows->contains('exact', true))->keys()->values()->all(),
        ];

        try {
            $response = Http::acceptJson()->asJson()->withToken($token)
                ->connectTimeout(1)->timeout(8)->withoutRedirecting()->post(rtrim($url, '/').'/search', $payload);
        } catch (ConnectionException) {
            return $this->unavailable();
        }

        $results = $response->json();
        if (! $response->successful() || ! is_array($results) || ! array_is_list($results)) {
            return $this->unavailable();
        }

        $safe = [];
        $seen = [];
        foreach (array_slice($results, 0, $payload['limit']) as $result) {
            if (! is_array($result)) {
                return $this->unavailable();
            }
            $id = filter_var($result['hardware_catalogue_id'] ?? null, FILTER_VALIDATE_INT, ['options' => ['min_range' => 1]]);
            if (! $id || ! is_string($result['name'] ?? null) || ! is_numeric($result['score'] ?? null)
                || ! in_array($result['category'] ?? null, self::CATEGORIES, true)) {
                return $this->unavailable();
            }
            if (isset($seen[$id])) {
                continue;
            }
            $seen[$id] = true;
            $offer = $offers->get($id)?->first();
            if ($business && ! $offer) {
                continue;
            }
            $safe[] = [
                ...array_intersect_key($result, array_flip([
                    'hardware_catalogue_id', 'external_id', 'name', 'manufacturer', 'category',
                    'score', 'mode', 'specifications', 'generic_gpu_family', 'source',
                ])),
                'linked_product_id' => $offer['id'] ?? null,
                'sku' => $offer['sku'] ?? null,
                'selling_price' => $offer['selling_price'] ?? null,
                'in_stock' => $offer['in_stock'] ?? null,
                'is_active_offer' => $offer['active'] ?? null,
            ];
        }

        return response()->json(['data' => $safe]);
    }

    private function validateRanges(array $filters): void
    {
        if (isset($filters['min_price'], $filters['max_price']) && $filters['min_price'] > $filters['max_price']) {
            throw ValidationException::withMessages(['filters.max_price' => 'Maximum price must not be below minimum price.']);
        }

        foreach ($filters['specs'] ?? [] as $index => $spec) {
            if (! isset($spec['minimum']) && ! isset($spec['maximum'])) {
                throw ValidationException::withMessages(["filters.specs.$index" => 'Enter at least one specification bound.']);
            }
            if (isset($spec['minimum'], $spec['maximum']) && $spec['minimum'] > $spec['maximum']) {
                throw ValidationException::withMessages(["filters.specs.$index.maximum" => 'Maximum must not be below minimum.']);
            }
        }
    }

    private function offers(array $filters, bool $stockAllowed, string $term): \Illuminate\Support\Collection
    {
        $products = DB::table('product_hardware_mappings as m')
            ->join('products as p', 'p.id', '=', 'm.product_id')
            ->select('m.hardware_catalogue_id', 'p.id', 'p.sku', 'p.name', 'p.selling_price', 'p.status', 'p.tracking_type')
            ->whereNull('p.deleted_at')
            ->where('p.status', $filters['status'] ?? 'active');

        foreach (['min_price' => '>=', 'max_price' => '<='] as $field => $operator) {
            if (isset($filters[$field])) {
                $products->where('p.selling_price', $operator, $filters[$field]);
            }
        }
        if (isset($filters['brand_id'])) {
            $products->where('p.brand_id', $filters['brand_id']);
        }
        if (isset($filters['business_category_id'])) {
            $products->whereIn('p.category_id', Category::subtreeIds((int) $filters['business_category_id']));
        }
        if (isset($filters['product_type'])) {
            $products->where('p.product_type', $filters['product_type']);
        }

        if ($stockAllowed) {
            [$quantities, $units] = HardwareConfigurationService::availabilitySubqueries();
            $products->selectSub($quantities, 'available_quantity')->selectSub($units, 'available_units');
        }

        $term = $this->identity($term);

        return $products->get()->map(function ($row) use ($term, $stockAllowed): array {
            $amount = HardwareConfigurationService::availability($row, $stockAllowed);
            $stock = $amount === null ? null : $amount > 0;

            return [
                'catalogue_id' => (int) $row->hardware_catalogue_id,
                'id' => (int) $row->id,
                'sku' => $row->sku,
                'selling_price' => (string) $row->selling_price,
                'active' => $row->status === 'active',
                'in_stock' => $stock,
                'exact' => $term !== '' && in_array($term, [$this->identity($row->sku), $this->identity($row->name)], true),
            ];
        })->filter(fn ($offer) => ! array_key_exists('in_stock', $filters)
            || $offer['in_stock'] === (bool) $filters['in_stock'])
            ->sortBy([['exact', 'desc'], ['in_stock', 'desc'], ['id', 'asc']])
            ->groupBy('catalogue_id');
    }

    private function identity(string $value): string
    {
        return preg_replace('/[^a-z0-9]/', '', strtolower($value));
    }

    private function unavailable(): JsonResponse
    {
        return response()->json(['message' => 'Hardware search is temporarily unavailable. Product search is still available.'], 503);
    }
}

