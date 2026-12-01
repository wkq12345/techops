<?php

namespace App\Services;

use Illuminate\Database\Query\Builder;
use Illuminate\Support\Collection;
use Illuminate\Support\Facades\DB;
use Illuminate\Validation\ValidationException;

final class HardwareConfigurationService
{
    public const CATEGORIES = ['cpu', 'motherboard', 'ram', 'gpu', 'storage', 'psu', 'case', 'cooler', 'other'];

    public function __construct(private readonly CompatibilityService $compatibility, private readonly HardwareSpecifications $specifications) {}

    public function parts(bool $stockAllowed, array $manualIds = []): array
    {
        $catalogue = DB::table('hardware_catalogue as h')->join('hardware_data_sources as s', 's.id', '=', 'h.hardware_data_source_id')
            ->select('h.*', 's.source_key', 's.version', 's.source_url')->orderBy('h.id')->get()
            ->mapWithKeys(fn ($row) => [$row->id => $this->specifications->catalogue($row)])->all();

        $query = DB::table('products as p')->leftJoin('product_hardware_mappings as m', 'p.id', '=', 'm.product_id')
            ->select('p.id', 'p.name', 'p.sku', 'p.status', 'p.tracking_type', 'p.selling_price', 'm.hardware_catalogue_id')
            ->whereNull('p.deleted_at')->where(fn ($query) => $query->whereNotNull('m.hardware_catalogue_id')->orWhereIn('p.id', $manualIds))
            ->orderBy('p.id');
        if ($stockAllowed) {
            [$stock, $units] = self::availabilitySubqueries();
            $query->selectSub($stock, 'available_quantity')->selectSub($units, 'available_units');
        }
        $products = $query->get()->keyBy('id')->all();

        return [$catalogue, $products];
    }

    /** Shared availability definition used by hardware search and compatibility. */
    public static function availabilitySubqueries(): array
    {
        $base = fn (string $table): Builder => DB::table("$table as stock")
            ->join('warehouse_bins as bin', 'bin.id', '=', 'stock.bin_id')
            ->join('warehouses as w', 'w.id', '=', 'stock.warehouse_id')
            ->where('bin.status', 'active')->where('w.status', 'active')->whereColumn('stock.product_id', 'p.id');

        return [
            $base('inventory_location_stock')->selectRaw('coalesce(sum(stock.quantity - stock.reserved_quantity), 0)'),
            $base('inventory_units')->where('stock.status', 'available')->selectRaw('count(*)'),
        ];
    }

    public static function availability(object $product, bool $stockAllowed): ?float
    {
        if (! $stockAllowed || $product->tracking_type === 'none') {
            return null;
        }

        return $product->status !== 'active' ? 0 : (float) ($product->tracking_type === 'quantity' ? $product->available_quantity : $product->available_units);
    }

    public function validate(array $lines, ?string $bios, bool $stockAllowed, bool $complete = true, bool $saved = false): array
    {
        $manualIds = array_values(array_filter(array_column($lines, 'product_id')));
        [$catalogue, $products] = $this->parts($stockAllowed, $manualIds);

        return $this->validateParts($lines, $bios, $stockAllowed, $complete, $catalogue, $products, $saved);
    }

    private function validateParts(array $lines, ?string $bios, bool $stockAllowed, bool $complete,
        array $catalogue, array $products, bool $saved = false, array $manual = []): array
    {
        if ($saved || $manual === []) {
            $manualIds = array_values(array_filter(array_column($lines, 'product_id'),
                fn ($id) => ($products[$id]->hardware_catalogue_id ?? null) === null));
            $manual = $this->attributes($manualIds);
        }
        $quantities = collect($lines)->filter(fn ($line) => isset($line['product_id']))->groupBy('product_id')
            ->map(fn ($rows) => $rows->sum('quantity'));
        $parts = [];
        foreach ($lines as $index => $line) {
            $product = $products[$line['product_id'] ?? 0] ?? null;
            if (! empty($line['product_id']) && $product === null && ! $saved) {
                throw ValidationException::withMessages(["items.$index.product_id" => 'Choose an existing non-deleted business product.']);
            }
            $catalogueId = $line['catalogue_id'] ?? $product?->hardware_catalogue_id;
            $part = $catalogue[$catalogueId] ?? null;
            if (! empty($line['catalogue_id']) && $part === null) {
                throw ValidationException::withMessages(["items.$index.catalogue_id" => 'Choose a valid hardware catalogue record.']);
            }
            if ($part === null && $product !== null && ! isset($line['category']) && ! $saved) {
                throw ValidationException::withMessages(["items.$index.category" => 'Specify a category for an unmapped product.']);
            }
            $category = self::categoryFor($line, $part);
            $attributes = $manual[$product?->id] ?? [];
            $part ??= [
                'catalogue_id' => null, 'name' => $product?->name ?? 'Unavailable product',
                'generic' => false, 'specs' => $this->specifications->manual($attributes, $category),
                'original' => $attributes, 'evidence' => $attributes ? ['source' => 'product_attributes', 'product_id' => $product?->id] : null,
            ];
            $quantity = (float) $line['quantity'];
            $available = $product ? self::availability($product, $stockAllowed) : null;
            $totalQuantity = $quantities->get($product?->id, $quantity);
            $parts[] = [...$part, 'category' => $category, 'category_mismatch' => isset($part['category']) && $part['category'] !== $category,
                'product_id' => $product?->id ?? $line['product_id'] ?? null, 'quantity' => $quantity,
                'offer' => $product?->hardware_catalogue_id !== null ? ['sku' => $product->sku, 'unit_price' => $product->selling_price, 'tracking_type' => $product->tracking_type, 'active' => $product->status === 'active',
                    'available_quantity' => $available, 'in_stock' => $available === null ? null : $available >= $totalQuantity] : null,
            ];
        }
        $result = $this->compatibility->evaluate($parts, $complete, $bios);
        $priced = collect($parts)->whereNotNull('offer');
        $total = $priced->sum(fn ($part) => (int) round((float) $part['offer']['unit_price'] * 100) * $part['quantity']);

        return [
            ...$result,
            'issues' => array_values(array_filter($result['results'], fn ($rule) => $rule['status'] !== 'compatible')),
            'items' => array_map(fn ($part) => \Illuminate\Support\Arr::except($part, ['specs', 'original']), $parts),
            'pricing' => ['currency' => 'MYR', 'mapped_subtotal' => number_format($total / 100, 2, '.', ''),
                'complete' => $parts !== [] && $priced->count() === count($parts), 'unpriced_lines' => count($parts) - $priced->count()],
        ];
    }

    private static function categoryFor(array $line, ?array $part): string
    {
        $category = CompatibilityService::category($line['category'] ?? $part['category'] ?? 'other');

        return in_array($category, self::CATEGORIES, true) ? $category : 'other';
    }

    private function attributes(array $ids): array
    {
        if ($ids === []) {
            return [];
        }

        return DB::table('product_attribute_values as v')->join('attributes as a', 'a.id', '=', 'v.attribute_id')
            ->whereIn('v.product_id', $ids)->get(['v.product_id', 'a.slug', 'v.value'])
            ->groupBy('product_id')->map(fn ($rows) => $rows->pluck('value', 'slug')->all())->all();
    }

    public function options(bool $stockAllowed): array
    {
        [$catalogue, $products] = $this->parts($stockAllowed);
        $mapped = collect($products)->where('status', 'active')->groupBy('hardware_catalogue_id');
        $options = [];
        foreach ($catalogue as $id => $part) {
            $options[] = ['catalogue_id' => $id, 'product_id' => null, 'name' => $part['name'],
                'category' => $part['category'], 'catalogue_only' => true, 'generic' => $part['generic']];
            foreach ($mapped->get($id, []) as $product) {
                $options[] = ['catalogue_id' => null, 'product_id' => $product->id, 'name' => $product->name,
                    'category' => $part['category'], 'sku' => $product->sku, 'price' => $product->selling_price,
                    'available_quantity' => self::availability($product, $stockAllowed), 'catalogue_only' => false, 'generic' => $part['generic']];
            }
        }

        return $options;
    }

    public function alternatives(array $lines, int $index, ?string $bios, bool $inStock, ?float $budget, bool $stockAllowed): array
    {
        [$catalogue, $products] = $this->parts($stockAllowed, array_column($lines, 'product_id'));
        $manual = $this->attributes(array_column($lines, 'product_id'));
        $base = $this->validateParts($lines, $bios, $stockAllowed, true, $catalogue, $products, manual: $manual);
        $replaced = $base['items'][$index];
        $issues = collect($base['issues'])->keyBy('rule');
        $mapped = collect($products)->where('status', 'active')->groupBy('hardware_catalogue_id');
        $options = [];
        foreach ($catalogue as $id => $part) {
            if ($part['category'] !== $replaced['category'] || $part['generic'] || $id === $replaced['catalogue_id']) {
                continue;
            }
            $candidates = $mapped->get($id, collect())->map(fn ($row) => ['product_id' => $row->id])->values()->all();
            if (! $inStock && $budget === null) {
                $candidates[] = ['catalogue_id' => $id];
            }
            foreach ($candidates as $candidate) {
                $changed = $lines;
                $changed[$index] = [...$candidate, 'quantity' => $replaced['quantity']];
                $candidateBios = $replaced['category'] === 'motherboard' ? null : $bios;
                $evaluation = $this->validateParts($changed, $candidateBios, $stockAllowed, true, $catalogue, $products, manual: $manual);
                $new = $evaluation['items'][$index];
                if (($inStock && ($new['offer']['in_stock'] ?? null) !== true)
                    || ($budget !== null && (! $evaluation['pricing']['complete'] || (float) $evaluation['pricing']['mapped_subtotal'] > $budget))) {
                    continue;
                }
                if (! $this->improves($issues, $evaluation, $replaced['category'])) {
                    continue;
                }
                $options[] = ['item' => $new, 'status' => $evaluation['status'], 'verified' => $evaluation['verified'],
                    'pricing' => $evaluation['pricing'], 'issues' => $evaluation['issues']];
            }
        }
        usort($options, fn ($a, $b) => [! $a['verified'], count($a['issues']), $a['item']['offer'] === null, (float) ($a['item']['offer']['unit_price'] ?? 0), $a['item']['name'], $a['item']['product_id'], $a['item']['catalogue_id']]
            <=> [! $b['verified'], count($b['issues']), $b['item']['offer'] === null, (float) ($b['item']['offer']['unit_price'] ?? 0), $b['item']['name'], $b['item']['product_id'], $b['item']['catalogue_id']]);

        return array_slice($options, 0, 8);
    }

    private function improves(Collection $issues, array $evaluation, string $category): bool
    {
        $severity = ['unknown' => 2, 'warning' => 1, 'incompatible' => 3];
        foreach ($evaluation['issues'] as $rule) {
            $old = $issues->get($rule['rule']);
            if ($rule['status'] === 'incompatible' || ($rule['mandatory'] && ($old === null || $severity[$rule['status']] > $severity[$old['status']]))) {
                return false;
            }
        }
        if ($evaluation['verified']) {
            return true;
        }
        $remaining = collect($evaluation['issues'])->keyBy('rule');

        return ! $remaining->contains(fn ($rule) => $rule['mandatory'] && in_array($category, $rule['categories'], true))
            || $issues->contains(fn ($rule) => in_array($category, $rule['categories'], true) && $rule['mandatory']
                && (! $remaining->has($rule['rule']) || $severity[$remaining->get($rule['rule'])['status']] < $severity[$rule['status']]));
    }

    public function coverage(): array
    {
        [$catalogue, $products] = $this->parts(false);
        $result = [];
        foreach (HardwareSpecifications::FIELDS as $category => $fields) {
            $parts = collect($catalogue)->where('category', $category);
            $mapped = collect($products)->whereIn('hardware_catalogue_id', $parts->keys())->count();
            $result[$category] = ['records' => $parts->count(), 'mapped_products' => $mapped,
                'fields' => collect($fields)->mapWithKeys(function ($field) use ($parts) {
                    $known = $parts->filter(fn ($part) => isset($part['specs'][$field]) && $part['specs'][$field] !== [])->count();

                    return [$field => ['known' => $known, 'unknown' => $parts->count() - $known]];
                })->all()];
        }

        return $result;
    }
}

