<?php

namespace App\Services;

use App\Http\Controllers\Api\V1\HardwareCompatibilityController;
use App\Http\Controllers\Api\V1\HardwareSearchController;
use App\Http\Controllers\Api\V1\PcBuildAgentController;
use App\Http\Controllers\Api\V1\TechnicalAssistantController;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Validation\Rule;

final class AiToolRegistry
{
    public const NAMES = [
        'search_products', 'get_product_details', 'check_stock', 'get_prices',
        'validate_compatibility', 'generate_pc_build', 'find_alternatives',
        'retrieve_knowledge', 'compare_products', 'prepare_sales_draft',
    ];

    public function __construct(private readonly HardwareSpecifications $specifications, private readonly BuildSaleDraft $drafts) {}

    public function definition(string $name): array
    {
        $products = ['products.view'];
        $compatibility = [...$products, 'sales.create'];
        $build = [...$compatibility, 'inventory.view'];
        $ids = ['product_ids' => 'required|array|list|min:1|max:8', 'product_ids.*' => 'required|integer|min:1|distinct'];
        $selection = ['items' => 'present|array|list|max:24', 'bios_version' => 'nullable|string|max:64', 'scope' => 'sometimes|in:build,relationships'];

        // Delegated controllers also validate their complete nested input contracts.
        [$description, $permissions, $timeout, $effect, $confirmation, $rules, $output, $handler] = match ($name) {
            'search_products' => ['Search hardware and eligible offers', $products, 9, 'read', false,
                ['query' => 'required|string|max:300', 'filters' => 'sometimes|array', 'mode' => 'sometimes|in:keyword,semantic,hybrid', 'limit' => 'sometimes|integer|between:1,20', 'sort' => 'sometimes|in:price_asc,price_desc,name'],
                ['data' => 'present|array|list|max:20', 'data.*.hardware_catalogue_id' => 'required|integer|min:1', 'data.*.name' => 'required|string', 'data.*.specifications' => 'present|array', 'data.*.category' => 'required|string', 'data.*.manufacturer' => 'required|string', 'data.*.selling_price' => 'present|nullable|numeric', 'data.*.in_stock' => 'present|nullable|boolean'], $this->search(...)],
            'retrieve_knowledge' => ['Retrieve cited technical guidance', $products, 132, 'read', false,
                ['question' => 'required|string|max:600', 'context' => 'sometimes|array:type,id', 'hardware_id' => 'sometimes|integer|min:1'],
                ['data.status' => 'required|in:answered,retrieval_only,insufficient_evidence,provider_unavailable', 'data.claims' => 'present|array|list', 'data.claims.*.text' => 'required|string', 'data.claims.*.citation' => 'required|array', 'data.sources' => 'present|array|list', 'data.sources.*.id' => 'required|integer|min:1', 'data.sources.*.title' => 'required|string', 'data.sources.*.url' => 'required|url:https', 'data.claims.*.citation.id' => 'required|integer|min:1', 'data.claims.*.citation.url' => 'required|url:https'], app(TechnicalAssistantController::class)],
            'validate_compatibility' => ['Validate selected components', $compatibility, 6, 'read', false, $selection,
                ['data.status' => 'required|string', 'data.verified' => 'required|boolean', 'data.results' => 'present|array|list', 'data.items' => 'present|array|list', 'data.pricing' => 'present|array'],
                app(HardwareCompatibilityController::class)->validateBuild(...)],
            'find_alternatives' => ['Find compatible replacements', $compatibility, 8, 'read', false,
                [...$selection, 'replace_index' => 'required|integer|between:0,23', 'in_stock' => 'sometimes|boolean', 'max_budget' => 'nullable|numeric|min:0', 'cheaper' => 'sometimes|boolean', 'min_vram_gb' => 'sometimes|integer|between:1,256', 'manufacturers' => 'sometimes|array|list|max:8', 'manufacturers.*' => 'required|string|max:80'],
                ['data' => 'present|array|list', 'data.*.item' => 'required|array', 'data.*.status' => 'required|string', 'data.*.verified' => 'required|boolean'], $this->alternatives(...)],
            'generate_pc_build' => ['Generate a reviewed build preview', $build, 21, 'preview', true,
                ['requirements' => 'required|array', 'confirmed' => ['required', Rule::in([true]), 'boolean']],
                ['data.status' => 'required|string', 'data.message' => 'required|string', 'data.steps' => 'present|array|list'],
                fn (Request $request) => app(PcBuildAgentController::class)->plan($request, app(PcBuildAgent::class), $this->drafts)],
            'prepare_sales_draft' => ['Revalidate a signed sales draft', $build, 8, 'draft', true,
                ['sale_draft' => 'required|string|max:16000', 'confirmed' => ['required', Rule::in([true]), 'boolean']],
                ['data.sale_draft' => 'required|string', 'data.items' => 'required|array|list|min:1|max:24', 'data.items.*.product_id' => 'required|integer|min:1', 'data.items.*.quantity' => 'required|integer|min:1'], $this->prepareDraft(...)],
            'get_product_details' => ['Read selected product details', $products, 3, 'read', false, [...$ids, 'product_ids' => 'required|array|list|size:1'],
                ['data' => 'required|array|list|size:1', 'data.*.name' => 'required|string'], fn (Request $request) => $this->products($request, 'details')],
            'get_prices' => ['Read live selling prices', $products, 3, 'read', false, $ids,
                ['data' => 'required|array|list', 'data.*.selling_price' => 'present|nullable|numeric'], fn (Request $request) => $this->products($request, 'prices')],
            'check_stock' => ['Read inventory availability', [...$products, 'inventory.view'], 3, 'read', false, $ids,
                ['data' => 'required|array|list', 'data.*.available_quantity' => 'present|nullable|numeric'], fn (Request $request) => $this->products($request, 'stock')],
            'compare_products' => ['Compare selected hardware specifications', $products, 3, 'read', false,
                ['parts' => 'required|array|list|size:2', 'parts.*' => 'required|array:catalogue_id,product_id', 'parts.*.catalogue_id' => 'required|integer|min:1', 'parts.*.product_id' => 'sometimes|required|integer|min:1'],
                ['data' => 'required|array|list|size:2', 'data.*.name' => 'required|string', 'data.*.specifications' => 'present|array'], $this->compare(...)],
        };

        return compact('description', 'permissions', 'timeout', 'effect', 'confirmation', 'rules', 'output', 'handler');
    }

    private function search(Request $request): JsonResponse
    {
        $response = app(HardwareSearchController::class)($request);
        $sort = $request->input('sort');
        if (! $sort || $response->getStatusCode() !== 200) {
            return $response;
        }

        $rows = collect($response->getData(true)['data']);
        $priced = $rows->whereNotNull('selling_price');
        $sorted = match ($sort) {
            'price_asc' => $priced->sortBy(fn ($row) => (float) $row['selling_price'])->concat($rows->whereNull('selling_price')),
            'price_desc' => $priced->sortByDesc(fn ($row) => (float) $row['selling_price'])->concat($rows->whereNull('selling_price')),
            'name' => $rows->sortBy('name', SORT_NATURAL | SORT_FLAG_CASE),
        };

        return response()->json(['data' => $sorted->values()->all()]);
    }

    private function products(Request $request, string $view): JsonResponse
    {
        $stock = $view === 'stock';
        $ids = $request->input('product_ids');
        $query = DB::table('products as p')->whereNull('p.deleted_at')->whereIn('p.id', $ids)
            ->select('p.id', 'p.name', 'p.sku', 'p.status', 'p.tracking_type', 'p.selling_price', 'p.description');
        if ($stock) {
            [$quantity, $units] = HardwareConfigurationService::availabilitySubqueries();
            $query->selectSub($quantity, 'available_quantity')->selectSub($units, 'available_units');
        }
        $rows = $query->get()->keyBy('id');

        return response()->json(['data' => array_map(function ($id) use ($rows, $view, $stock) {
            $row = $rows->get($id);
            abort_unless($row, 404);
            $identity = ['product_id' => $row->id, 'name' => $row->name, 'sku' => $row->sku, 'status' => $row->status];

            return [...$identity, ...match ($view) {
                'stock' => ['available_quantity' => HardwareConfigurationService::availability($row, $stock)],
                'prices' => ['selling_price' => $row->status === 'active' ? number_format((float) $row->selling_price, 2, '.', '') : null, 'currency' => 'MYR'],
                'details' => ['description' => $row->description, 'tracking_type' => $row->tracking_type],
            }];
        }, $ids)]);
    }

    private function compare(Request $request): JsonResponse
    {
        $parts = $request->input('parts');
        abort_if((int) $parts[0]['catalogue_id'] === (int) $parts[1]['catalogue_id'], 422);

        return response()->json(['data' => array_map(function ($part) {
            $row = DB::table('hardware_catalogue as h')->join('hardware_data_sources as s', 's.id', '=', 'h.hardware_data_source_id')
                ->where('h.id', $part['catalogue_id'])->first(['h.*', 's.source_key', 's.version', 's.source_url']);
            abort_unless($row, 404);
            if (isset($part['product_id'])) {
                abort_unless(DB::table('product_hardware_mappings as m')->join('products as p', 'p.id', '=', 'm.product_id')
                    ->whereNull('p.deleted_at')->where('m.product_id', $part['product_id'])->where('m.hardware_catalogue_id', $row->id)->exists(), 404);
            }
            $data = $this->specifications->catalogue($row);

            return [
                'hardware_catalogue_id' => $row->id, 'name' => $data['name'], 'manufacturer' => $data['manufacturer'],
                'category' => $data['category'], 'specifications' => $data['specs'], 'generic_gpu_family' => $data['generic'],
                'linked_product_id' => null, 'sku' => null, 'in_stock' => null, 'selling_price' => null, 'is_active_offer' => null,
            ];
        }, $parts)]);
    }

    private function alternatives(Request $request): JsonResponse
    {
        $controller = app(HardwareCompatibilityController::class);
        $response = $controller->alternatives($request);
        if (! $request->boolean('cheaper')) {
            return $response;
        }
        $selection = $controller->validateBuild($request)->getData(true)['data'];
        $index = $request->integer('replace_index');
        $baseline = $selection['items'][$index]['offer']['unit_price'] ?? null;
        abort_if($baseline === null || $selection['items'][$index]['category'] !== 'gpu', 422);
        $otherItems = collect($selection['items'])->except([$index]);
        if ($request->boolean('in_stock') && $otherItems->contains(fn ($item) => ($item['offer']['in_stock'] ?? null) !== true)) {
            return response()->json(['data' => []]);
        }
        $rows = collect($response->getData(true)['data']);
        $specs = DB::table('hardware_catalogue')->whereIn('id', $rows->pluck('item.catalogue_id'))
            ->get(['id', 'vendor', 'specifications'])->keyBy('id');
        $vendors = array_map('strtolower', $request->input('manufacturers', []));
        $minimum = $request->input('min_vram_gb');

        return response()->json(['data' => $rows->filter(function ($row) use ($baseline, $specs, $vendors, $minimum) {
            $part = $specs->get($row['item']['catalogue_id']);
            $values = $part ? json_decode($part->specifications, true, flags: JSON_THROW_ON_ERROR) : [];

            return $row['verified'] && isset($row['item']['offer']['unit_price'])
                && (float) $row['item']['offer']['unit_price'] < (float) $baseline
                && ($vendors === [] || ($part && in_array(strtolower($part->vendor), $vendors, true)))
                && ($minimum === null || (isset($values['vram_gb']) && $values['vram_gb'] >= $minimum));
        })->values()->all()]);
    }

    private function prepareDraft(Request $request): JsonResponse
    {
        $token = $request->input('sale_draft');
        $signed = $this->drafts->read($token);
        $items = collect($signed['parts'])->reject('retained')->map(fn ($part) => [
            'product_id' => $part['product_id'], 'quantity' => $part['quantity'],
        ])->values()->all();
        $this->drafts->validate($signed, $items);

        return response()->json(['data' => ['sale_draft' => $token, 'items' => $items]]);
    }
}
