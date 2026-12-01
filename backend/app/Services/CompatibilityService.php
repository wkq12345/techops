<?php

namespace App\Services;

use App\Models\PcBuild;
use App\Models\ProductAttributeValue;

class CompatibilityService
{
    public const REQUIRED = ['cpu', 'motherboard', 'ram', 'storage', 'psu', 'case', 'cooler'];

    public function __construct(private readonly HardwareSpecifications $specifications) {}

    public function validate(PcBuild $build): array
    {
        $items = $build->items()->get();
        if (app()->environment('local') && config('hardware-compatibility.enabled')) {
            return app(HardwareConfigurationService::class)->validate($items->map(fn ($item) => [
                'product_id' => $item->product_id, 'category' => $item->component_type, 'quantity' => (float) $item->quantity,
            ])->all(), null, false, saved: true);
        }

        $attrs = ProductAttributeValue::query()->join('attributes', 'attributes.id', '=', 'product_attribute_values.attribute_id')
            ->whereIn('product_id', $items->pluck('product_id'))
            ->get(['product_id', 'attributes.slug', 'product_attribute_values.value'])
            ->groupBy('product_id')->map(fn ($rows) => $rows->pluck('value', 'slug')->all());

        return $this->evaluate($items->map(fn ($item) => [
            'product_id' => $item->product_id, 'category' => self::category($item->component_type),
            'quantity' => (float) $item->quantity,
            'specs' => $this->specifications->manual($attrs[$item->product_id] ?? [], self::category($item->component_type)),
        ])->all(), complete: false, legacy: true);
    }

    public static function category(string $category): string
    {
        return $category === 'ssd' ? 'storage' : $category;
    }

    /** Evaluate trusted normalized rows. All quantities refer to sellable units or kits. */
    public function evaluate(array $parts, bool $complete = true, ?string $bios = null, bool $legacy = false): array
    {
        $groups = collect($parts)->groupBy('category');
        $results = [];
        $record = function (string $id, array $types, string $status, string $message, mixed $actual = null,
            mixed $expected = null, bool $mandatory = true) use (&$results, $groups): void {
            $affected = $groups->only($types)->flatten(1);
            $results[] = [
                'rule' => $id, 'status' => $status, 'mandatory' => $mandatory, 'message' => $message,
                'categories' => $types, 'components' => $affected->map(fn ($part) => [
                    'catalogue_id' => $part['catalogue_id'] ?? null, 'product_id' => $part['product_id'] ?? null,
                    'category' => $part['category'],
                ])->values()->all(),
                'actual' => $actual, 'expected' => $expected,
                'evidence' => $affected->pluck('evidence')->filter()->unique()->values()->all(),
            ];
        };
        $compare = static function (string $id, array $types, string $label, mixed $actual, mixed $expected,
            callable $matches) use ($record, $groups): void {
            if ($groups->only($types)->count() !== count($types)) {
                return;
            }
            if ($actual === null || $expected === null) {
                $record($id, $types, 'unknown', "$label could not be verified from the available specifications.", $actual, $expected);
            } else {
                $ok = $matches($actual, $expected);
                $record($id, $types, $ok ? 'compatible' : 'incompatible',
                    $ok ? "$label meets the stated specification." : "$label does not meet the stated specification.", $actual, $expected);
            }
        };
        $specs = fn (string $type) => $groups->get($type)?->first()['specs'] ?? [];
        $cpu = $specs('cpu');
        $board = $specs('motherboard');
        $gpu = $specs('gpu');
        $case = $specs('case');
        $psu = $specs('psu');
        $cooler = $specs('cooler');
        $eq = fn ($a, $b) => $a === $b;
        $max = fn ($a, $b) => $a <= $b;
        $contains = fn ($a, $b) => in_array($a, $b, true);
        $quantities = $groups->map(fn ($rows) => $rows->sum('quantity'))->all();

        $compare('cpu_socket', ['cpu', 'motherboard'], 'CPU socket', $cpu['socket'] ?? null, $board['socket'] ?? null, $eq);
        $memory = $groups->get('ram', collect());
        $generations = $memory->map(fn ($part) => $part['specs']['ram_type'] ?? null)->unique()->values();
        $boardMemory = $board['ram_type'] ?? null;
        $cpuMemory = $cpu['ram_type'] ?? null;

        $compare('ram_type', ['ram', 'motherboard'], 'Motherboard memory generation',
            $generations->containsStrict(null) && ! $generations->contains(fn ($item) => $item !== null && $item !== $boardMemory) ? null : $generations->all(),
            $boardMemory, fn ($types, $type) => $types === [$type]);
        $compare('motherboard_case', ['motherboard', 'case'], 'Motherboard form factor',
            $board['form_factor'] ?? null, $case['supports_form_factors'] ?? null, $contains);

        $length = $gpu['length_mm'] ?? null;
        $clearance = $case['max_gpu_length_mm'] ?? null;
        $restricted = $case['gpu_clearance']['restricted_mm'] ?? null;
        if ($length !== null && $clearance !== null && $length <= $clearance && $restricted !== null && $length > $restricted) {
            $record('gpu_clearance', ['gpu', 'case'], 'unknown', 'GPU length fits only in some documented layouts. Verify the installed layout.', $length, ['maximum_mm' => $clearance, 'restricted_mm' => $restricted]);
        } else {
            $compare('gpu_clearance', ['gpu', 'case'], 'GPU length in mm', $length, $clearance, $max);
        }
        $compare('cooler_clearance', ['cooler', 'case'], 'CPU cooler height in mm', $cooler['height_mm'] ?? null, $case['max_cpu_cooler_mm'] ?? null, $max);

        if (! $legacy) {
            if ($complete) {
                $missing = array_values(array_diff(self::REQUIRED, array_keys($quantities)));
                $record('required_components', self::REQUIRED, $missing ? 'unknown' : 'compatible',
                    $missing ? 'Required components are missing: '.implode(', ', $missing).'.' : 'All required categories are present.', $missing, self::REQUIRED);
            }
            foreach ($groups as $type => $rows) {
                $total = $quantities[$type];
                $limit = match ($type) { 'ram' => 8, 'storage' => 12, 'other' => 24, default => 1 };
                $valid = $total <= $limit && $rows->every(fn ($part) => $part['quantity'] > 0 && floor($part['quantity']) == $part['quantity']);
                $record('quantity_'.$type, [$type], $valid ? 'compatible' : 'incompatible',
                    $valid ? 'Component quantity is within the supported range.' : 'Use whole quantities within the supported category limit.', $total, $limit);
                if ($rows->contains(fn ($part) => $part['generic'] ?? false)) {
                    $record('exact_identity_'.$type, [$type], 'unknown', 'Select an exact retail board to verify physical and power requirements.');
                }
                if ($rows->contains(fn ($part) => $part['category_mismatch'] ?? false)) {
                    $record('category_'.$type, [$type], 'incompatible', 'A mapped product belongs to a different catalogue category.');
                }
            }
            if ($complete && $groups->has('other')) {
                $record('unsupported_components', ['other'], 'unknown', 'One or more components need a supported category or manual verification.');
            }
            $chipset = $board['chipset'] ?? null;
            $chipsets = $cpu['supported_chipsets'] ?? null;
            if ($groups->has('cpu') && $groups->has('motherboard')) {
                // The imported CPU chipset lists are indicative and may omit viable chipsets.
                $listed = $chipset !== null && $chipsets !== null && in_array($chipset, $chipsets, true);
                $record('cpu_chipset', ['cpu', 'motherboard'], $listed ? 'compatible' : 'unknown',
                    $listed ? 'CPU catalogue lists this chipset.' : 'CPU chipset support is unverified for this pairing.', $chipset, $chipsets, false);
                $cpuId = $groups->get('cpu')->first()['evidence']['external_id'] ?? null;
                $supported = $cpuId !== null ? ($board['bios_support'][$cpuId] ?? null) : null;
                $numeric = is_int($supported) && $bios !== null && preg_match('/^\d{4}$/D', trim($bios));
                $status = $numeric ? ((int) $bios >= $supported ? 'compatible' : 'incompatible') : 'unknown';
                $record('cpu_bios', ['cpu', 'motherboard'], $status,
                    'Check the installed BIOS against the published minimum for this exact board and CPU.', $bios, $supported);
            }
            $compare('cpu_ram_type', ['cpu', 'ram'], 'CPU memory generation',
                $generations->containsStrict(null) && ! $generations->contains(fn ($item) => $item !== null && $item !== $cpuMemory) ? null : $generations->all(),
                $cpuMemory, fn ($types, $type) => $types === [$type]);
            foreach (['modules' => ['ram_slots', 'RAM slots'], 'capacity_gb' => ['ram_max_gb', 'RAM capacity in GB']] as $field => [$limit, $label]) {
                $available = $board[$limit] ?? null;
                $known = $memory->sum(fn ($part) => ($part['specs'][$field] ?? 0) * $part['quantity']);
                $missing = $memory->contains(fn ($part) => ! isset($part['specs'][$field]));
                $compare('ram_'.$limit, ['ram', 'motherboard'], $label, $missing && ($available === null || $known <= $available) ? null : $known, $available, $max);
            }
            $compare('psu_form_factor', ['psu', 'case'], 'PSU form factor', $psu['form_factor'] ?? null, $case['psu_form_factors'] ?? null, $contains);
            $compare('cooler_socket', ['cooler', 'cpu'], 'Cooler socket support', $cpu['socket'] ?? null, $cooler['supported_sockets'] ?? null, $contains);
            if ($groups->has('cpu') && $groups->has('cooler')) {
                $rating = $cooler['cooling_w'] ?? null;
                $cpuPower = $cpu['power_w'] ?? null;
                $record('cooler_capacity', ['cpu', 'cooler'], $rating === null || $cpuPower === null ? 'unknown' : ($rating < $cpuPower ? 'warning' : 'compatible'),
                    'Compare the stated thermal ratings and confirm the cooler for the intended CPU power limits.', $rating, $cpuPower);
            }
            $this->gpuRules($groups, $board, $gpu, $psu, $case, $record, $compare);
            $this->storageRules($groups, $board, $record);
        }
        if ($groups->has('psu')) {
            $this->powerRule($groups, $psu, $record, $legacy);
        }
        if ($results === []) {
            $record('insufficient_data', [], 'unknown', 'Add component specifications to run compatibility checks.');
        }

        $statuses = array_column($results, 'status');
        $status = match (true) {
            in_array('incompatible', $statuses, true) => 'incompatible',
            in_array('unknown', $statuses, true) => $legacy ? 'warning' : 'unknown',
            in_array('warning', $statuses, true) => 'warning',
            default => 'compatible',
        };

        return ['status' => $status, 'verified' => $complete && $status === 'compatible', 'results' => $results];
    }

    private function gpuRules($groups, array $board, array $gpu, array $psu, array $case, callable $record, callable $compare): void
    {
        if (! $groups->has('gpu')) {
            return;
        }
        $cpuName = $groups->get('cpu')?->first()['name'] ?? '';
        $width = $board['gpu_slot_width'] ?? null;
        if (preg_match('/\b(8500|8300|8700|8600|8400)[A-Z]*\b/i', $cpuName, $model)) {
            $width = $board['gpu_slot_cpu_exceptions'][$model[1]] ?? $width;
        }
        if ($groups->has('motherboard')) {
            if (isset($board['gpu_slot_cpu_exceptions']) && $cpuName === '') {
                $width = null;
            }
            $actual = [$board['gpu_slot_gen'] ?? null, $width];
            $expected = [$gpu['pcie_gen'] ?? null, $gpu['pcie_width'] ?? null];
            $status = match (true) {
                $width === 0 => 'incompatible',
                in_array(null, [...$actual, ...$expected], true) => 'unknown',
                $actual[0] < $expected[0] || $width < $expected[1] => 'warning',
                default => 'compatible',
            };
            $record('gpu_pcie', ['gpu', 'motherboard', 'cpu'], $status,
                'Check the primary PCIe slot. A lower generation or lane count can limit bandwidth and needs configuration review.', $actual, $expected);
        }

        foreach (['height_mm' => ['gpu_height_limit_mm', 'GPU height in mm'], 'thickness_slots' => ['gpu_slots_limit', 'GPU occupied slots'],
            'cable_clearance_mm' => ['gpu_cable_space_mm', 'GPU cable bend clearance in mm']] as $field => [$limit, $label]) {
            $compare('gpu_'.$field, ['gpu', 'case'], $label, $gpu[$field] ?? null, $case[$limit] ?? null, fn ($a, $b) => $a <= $b);
        }
        if ($groups->has('psu')) {
            $required = $gpu['connector_options'] ?? null;
            $supplied = $psu['connectors'] ?? null;
            $options = collect($required);
            $matches = $options->contains(fn ($option) => collect($option)
                ->every(fn ($count, $name) => isset($supplied[$name]) && $supplied[$name] >= $count));
            $allFail = $options->isNotEmpty() && $options->every(fn ($option) => collect($option)
                ->contains(fn ($count, $name) => isset($supplied[$name]) && $supplied[$name] < $count));
            $status = $matches ? 'compatible' : ($allFail ? 'incompatible' : 'unknown');
            $record('gpu_connectors', ['gpu', 'psu'], $status, 'Verify dedicated cable counts, ratings and any manufacturer-approved adapter.', $supplied, $required);
        }
    }

    private function storageRules($groups, array $board, callable $record): void
    {
        if (! $groups->has('storage') || ! $groups->has('motherboard')) {
            return;
        }
        $drives = $groups->get('storage');
        $interfaces = ['nvme' => [], 'm2_sata' => [], 'sata' => []];
        $unknown = false;
        foreach ($drives as $drive) {
            $interface = $drive['specs']['interface'] ?? null;
            if (! isset($interfaces[$interface])) {
                $unknown = true;
                continue;
            }
            array_push($interfaces[$interface], ...array_fill(0, min(13, max(0, (int) $drive['quantity'])), $drive['specs']['storage_size'] ?? null));
        }
        $sata = count($interfaces['sata']);
        $m2 = count($interfaces['nvme']) + count($interfaces['m2_sata']);
        $available = $board['nvme_sizes'] ?? null;
        $cpuName = $groups->get('cpu')?->first()['name'] ?? '';
        if ($available !== null && preg_match('/\b(8500|8300)[A-Z]*\b/i', $cpuName, $model)
            && isset($board['nvme_cpu_exceptions'][$model[1]])) {
            unset($available[$board['nvme_cpu_exceptions'][$model[1]]]);
        }
        $sataPorts = $board['sata_ports'] ?? null;
        $m2Limit = $available !== null ? count($available) : ($board['m2_slots'] ?? null);
        $m2Sata = count($interfaces['m2_sata']);
        $tooMany = ($sataPorts !== null && $sata > $sataPorts) || ($m2Limit !== null && $m2 > $m2Limit);
        $sizesKnown = ! in_array(null, $interfaces['nvme'], true);
        $fits = $available !== null && $sizesKnown && $this->fitStorage($interfaces['nvme'], $available);
        $failed = $tooMany || ($available !== null && $sizesKnown && ! $fits);
        $resolved = ! $unknown && $m2Sata === 0 && ($sata === 0 || $sataPorts !== null)
            && ($m2 === 0 || ($fits && (! isset($board['nvme_cpu_exceptions']) || $cpuName !== '')));
        $status = $failed ? 'incompatible' : ($resolved ? 'compatible' : 'unknown');
        $record('storage_slots', ['storage', 'motherboard', 'cpu'], $status,
            'Check storage interfaces, M.2 lengths, slot allocation and CPU-dependent restrictions.',
            ['nvme_sizes' => $interfaces['nvme'], 'm2_sata' => $m2Sata, 'sata' => $sata],
            ['m2_slots' => $m2Limit, 'nvme_sizes' => $available === null ? null : array_values($available), 'sata_ports' => $sataPorts]);
    }

    private function fitStorage(array $drives, array $slots): bool
    {
        if ($drives === []) {
            return true;
        }
        $size = array_shift($drives);
        foreach ($slots as $index => $sizes) {
            if (in_array($size, $sizes, true) && $this->fitStorage($drives, array_diff_key($slots, [$index => true]))) {
                return true;
            }
        }

        return false;
    }

    private function powerRule($groups, array $psu, callable $record, bool $legacy): void
    {
        $devices = $groups->only(['cpu', 'gpu'])->flatten(1);
        $known = $devices->sum(fn ($part) => ($part['specs']['power_w'] ?? 0) * $part['quantity']);
        $minimum = $groups->get('gpu', collect())->max(fn ($part) => $part['specs']['psu_min_w'] ?? null);
        $estimate = (int) ceil(($known + ($legacy ? 0 : 50)) * 1.2);
        $supply = $psu['wattage_w'] ?? null;
        $missing = ! $groups->has('cpu') || $devices->contains(fn ($part) => ! isset($part['specs']['power_w']))
            || (! $legacy && $groups->get('gpu', collect())->contains(fn ($part) => ! isset($part['specs']['psu_min_w'])));
        $status = match (true) {
            $supply === null => 'unknown',
            $supply < $known || ($minimum !== null && $supply < $minimum) => 'incompatible',
            $missing => 'unknown',
            $supply < $estimate => $legacy ? 'incompatible' : 'warning',
            default => 'compatible',
        };
        $record('psu_wattage', ['psu', 'cpu', 'gpu'], $status,
            'Check PSU capacity against known component draw, published system minimums and estimated headroom.',
            $supply, ['known_device_w' => $known, 'manufacturer_min_w' => $minimum, 'estimated_w' => $estimate, 'estimate_incomplete' => $missing]);
    }
}
