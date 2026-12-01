<?php

namespace App\Http\Controllers\Api\V1;

use App\Models\Product;
use App\Services\AuditService;
use App\Services\HardwareSpecifications;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;

final class HardwareCatalogueController
{
    public function index(Request $request): JsonResponse
    {
        $this->enabled();
        $input = $request->validate([
            'search' => ['nullable', 'string', 'max:120'],
            'category' => ['nullable', 'in:cpu,gpu,motherboard,ram,storage,psu,case'],
            'mapping' => ['nullable', 'in:mapped,unmapped'],
            'per_page' => ['sometimes', 'integer', 'min:1', 'max:100'],
        ]);
        $mapping = DB::table('product_hardware_mappings as m')->join('products as p', 'p.id', '=', 'm.product_id')
            ->whereNull('p.deleted_at')->whereColumn('m.hardware_catalogue_id', 'h.id');
        $query = DB::table('hardware_catalogue as h')->join('hardware_data_sources as s', 's.id', '=', 'h.hardware_data_source_id')
            ->select('h.id', 'h.category', 'h.vendor', 'h.model', 'h.generic_gpu_family', 's.version', 's.source_key')
            ->selectSub((clone $mapping)->selectRaw('COUNT(*)'), 'mapped_count');
        if (! empty($input['search'])) {
            $term = '%'.mb_strtolower($input['search']).'%';
            $query->where(fn ($rows) => $rows->whereRaw('LOWER(h.model) LIKE ?', [$term])->orWhereRaw('LOWER(h.vendor) LIKE ?', [$term]));
        }
        if (! empty($input['category'])) {
            $query->where('h.category', $input['category']);
        }
        if (! empty($input['mapping'])) {
            $query->whereExists((clone $mapping)->selectRaw('1'), 'and', $input['mapping'] === 'unmapped');
        }

        return response()->json($query->orderBy('h.model')->orderBy('h.id')->paginate((int) ($input['per_page'] ?? 25))->withQueryString());
    }

    public function show(int $hardware, HardwareSpecifications $specifications): JsonResponse
    {
        $this->enabled();
        $row = DB::table('hardware_catalogue as h')->join('hardware_data_sources as s', 's.id', '=', 'h.hardware_data_source_id')
            ->where('h.id', $hardware)->first(['h.*', 's.source_key', 's.version', 's.source_url', 's.license', 's.acquired_on', 's.sha256']);
        abort_unless($row, 404);
        $products = DB::table('product_hardware_mappings as m')->join('products as p', 'p.id', '=', 'm.product_id')
            ->where('m.hardware_catalogue_id', $hardware)->whereNull('p.deleted_at')->orderBy('p.name')
            ->get(['p.id', 'p.name', 'p.sku', 'p.status', 'm.mapped_at']);

        return response()->json(['data' => [
            'part' => $specifications->catalogue($row),
            'source' => ['name' => $row->source_key, 'version' => $row->version, 'url' => $row->source_url,
                'license' => $row->license, 'acquired_on' => $row->acquired_on, 'sha256' => $row->sha256],
            'products' => $products,
        ]]);
    }

    public function mapping(Product $product): JsonResponse
    {
        $this->enabled();
        $row = DB::table('product_hardware_mappings as m')->join('hardware_catalogue as h', 'h.id', '=', 'm.hardware_catalogue_id')
            ->where('m.product_id', $product->id)->first(['h.id', 'h.vendor', 'h.model']);

        return response()->json(['data' => $row]);
    }

    public function map(Request $request, Product $product, AuditService $audit): JsonResponse
    {
        $this->enabled();
        $input = $request->validate([
            'hardware_catalogue_id' => ['present', 'nullable', 'integer', 'exists:hardware_catalogue,id'],
            'previous_hardware_catalogue_id' => ['present', 'nullable', 'integer', 'min:1'],
        ]);
        DB::transaction(function () use ($input, $product, $audit): void {
            $product = Product::query()->lockForUpdate()->findOrFail($product->id);
            $mapping = DB::table('product_hardware_mappings')->where('product_id', $product->id);
            $old = $mapping->value('hardware_catalogue_id');
            $old = $old === null ? null : (int) $old;
            abort_if($old !== ($input['previous_hardware_catalogue_id'] === null ? null : (int) $input['previous_hardware_catalogue_id']),
                409, 'The product mapping changed. Refresh and review it before retrying.');
            $new = $input['hardware_catalogue_id'] === null ? null : (int) $input['hardware_catalogue_id'];
            if ($old === $new) {
                return;
            }
            if ($new === null) {
                $mapping->delete();
            } else {
                abort_if(DB::table('hardware_catalogue')->where('id', $new)->where('generic_gpu_family', true)->exists(),
                    422, 'Select an exact hardware record to map a business product.');
                abort_if($product->tracking_type === 'none', 422, 'Select a stocked business product.');
                DB::table('product_hardware_mappings')->updateOrInsert(['product_id' => $product->id], [
                    'hardware_catalogue_id' => $new, 'mapped_at' => now(),
                ]);
            }
            $audit->record('product.hardware_mapping_updated', $product,
                ['hardware_catalogue_id' => $old], ['hardware_catalogue_id' => $new]);
        });

        return response()->json(['data' => ['hardware_catalogue_id' => $input['hardware_catalogue_id']]]);
    }

    private function enabled(): void
    {
        abort_unless(app()->environment('local') && config('hardware-search.url'), 404);
    }
}
