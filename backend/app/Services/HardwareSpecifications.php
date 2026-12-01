<?php

namespace App\Services;

final class HardwareSpecifications
{
    public const REVISION = 'techfuelhq-pc-builder-parts:2.3.0';

    private const ATTRIBUTES = [
        'socket' => 'socket', 'ram-type' => 'ram_type', 'form-factor' => 'form_factor',
        'supported-form-factors' => 'supports_form_factors', 'length-mm' => 'length_mm',
        'max-gpu-length-mm' => 'max_gpu_length_mm', 'max-cooler-height-mm' => 'max_cpu_cooler_mm',
        'height-mm' => 'height_mm', 'wattage' => 'wattage_w', 'tdp-watts' => 'power_w',
        'supported-sockets' => 'supported_sockets', 'cooling-capacity-w' => 'cooling_w',
        'psu-form-factors' => 'psu_form_factors',
    ];

    public const FIELDS = [
        'cpu' => ['socket', 'supported_chipsets', 'ram_type', 'power_w'],
        'motherboard' => ['socket', 'chipset', 'ram_type', 'ram_slots', 'ram_max_gb', 'form_factor', 'gpu_slot_gen', 'gpu_slot_width', 'm2_slots', 'nvme_sizes', 'sata_ports', 'bios_support'],
        'ram' => ['ram_type', 'capacity_gb', 'modules'],
        'gpu' => ['pcie_gen', 'pcie_width', 'length_mm', 'power_w', 'psu_min_w', 'connector_options', 'height_mm', 'thickness_slots', 'cable_clearance_mm'],
        'storage' => ['interface', 'storage_size'],
        'psu' => ['wattage_w', 'form_factor', 'connectors'],
        'case' => ['supports_form_factors', 'max_gpu_length_mm', 'gpu_clearance', 'psu_form_factors', 'max_cpu_cooler_mm', 'gpu_height_limit_mm', 'gpu_slots_limit', 'gpu_cable_space_mm'],
    ];

    public function catalogue(object $row): array
    {
        $values = json_decode($row->specifications, true, flags: JSON_THROW_ON_ERROR);
        $original = json_decode($row->original_record, true, flags: JSON_THROW_ON_ERROR);
        $reviewed = ($row->source_key.':'.$row->version === self::REVISION)
            ? config('hardware-compatibility.evidence.'.$row->external_id, []) : [];
        $specs = $this->normalize([...$values, ...($reviewed['values'] ?? [])], $row->category);
        $evidence = [
            'dataset' => $row->source_key, 'version' => $row->version, 'external_id' => $row->external_id,
            'url' => $original['source'] ?? $row->source_url, 'verified_at' => $original['last_verified'] ?? null,
            'source_check' => $original['source_check'] ?? null,
            'reviewed' => $reviewed ? ['url' => $reviewed['url'], 'fields' => array_keys($reviewed['values']), 'reviewed_at' => '2026-11-27'] : null,
        ];
        if ($row->generic_gpu_family) {
            foreach (['length_mm', 'height_mm', 'thickness_slots', 'cable_clearance_mm', 'power_w', 'psu_min_w', 'connector_options'] as $field) {
                unset($specs[$field]);
            }
        }

        return [
            'catalogue_id' => (int) $row->id, 'product_id' => null, 'name' => $row->vendor.' '.$row->model, 'manufacturer' => $row->vendor,
            'category' => $row->category, 'generic' => (bool) $row->generic_gpu_family,
            'specs' => $specs, 'original' => $original, 'evidence' => $evidence,
        ];
    }

    public function manual(array $attributes, string $category): array
    {
        $values = [];
        foreach (self::ATTRIBUTES as $slug => $field) {
            if (array_key_exists($slug, $attributes)) {
                $values[$field] = trim((string) $attributes[$slug]);
            }
        }

        if ($category === 'psu' && isset($attributes['verified-gpu-connectors'])) {
            $connectors = json_decode($attributes['verified-gpu-connectors'], true);
            $supported = ['pcie_16_pin_450w', 'pcie_8_pin_dedicated_with_approved_adapter'];
            if (is_array($connectors) && count($connectors) === count($supported)
                && collect($supported)->every(fn ($key) => is_int($connectors[$key] ?? null) && $connectors[$key] >= 0)) {
                $values['connectors'] = $connectors;
            }
        }

        return $this->normalize($values, $category);
    }

    private function normalize(array $values, string $category): array
    {
        foreach (['socket', 'chipset', 'ram_type'] as $field) {
            if (isset($values[$field])) {
                $value = $this->identity($values[$field]);
                $values[$field] = match ($field) {
                    'socket' => $value === null ? null : preg_replace('/^(?:AMD(?=AM|TR|SP)|INTEL(?=LGA))/', '', $value),
                    'ram_type' => preg_match('/^(DDR[2-6])(?:\d+)?$/D', $value ?? '', $generation) ? $generation[1] : $value,
                    default => $value,
                };
            }
        }
        $sourceForm = $values['form_factor'] ?? '';
        if (isset($values['form_factor'])) {
            $values['form_factor'] = $this->form($values['form_factor']);
        }
        foreach (['supports_form_factors', 'psu_form_factors', 'supported_chipsets', 'supported_sockets'] as $field) {
            if (isset($values[$field])) {
                $parts = is_array($values[$field]) ? $values[$field] : preg_split('/[,;|]/', $values[$field]);
                $values[$field] = array_values(array_filter(array_map(
                    fn ($value) => str_contains($field, 'form') ? $this->form($value) : $this->identity($value),
                    $parts
                )));
            }
        }
        foreach (['length_mm', 'height_mm', 'max_gpu_length_mm', 'max_cpu_cooler_mm', 'wattage_w', 'power_w', 'cooling_w'] as $field) {
            if (isset($values[$field])) {
                $raw = preg_replace('/\s*(mm|w)$/i', '', (string) $values[$field]);
                $values[$field] = is_numeric($raw) && is_finite((float) $raw) && (float) $raw > 0 ? (float) $raw : null;
            }
        }
        if ($category === 'cpu' || $category === 'gpu') {
            $values['power_w'] ??= $values[$category === 'cpu' ? 'tdp_w' : 'tgp_w'] ?? null;
        }
        if (isset($values['kit']) && preg_match('/^(\d+)\s*[x×]/iu', $values['kit'], $kit)) {
            $values['modules'] = (int) $kit[1];
        }
        if (isset($values['pcie']) && preg_match('/gen\s*(\d+)\s*x(\d+)/i', $values['pcie'], $pcie)) {
            $values['pcie_gen'] = (int) $pcie[1];
            $values['pcie_width'] = (int) $pcie[2];
        }
        if ($category === 'storage') {
            $interface = strtoupper($values['interface'] ?? '');
            $values['interface'] = match (true) {
                str_contains($interface, 'NVME') => 'nvme',
                str_contains($interface, 'SATA') && str_contains($this->identity($sourceForm) ?? '', 'M2') => 'm2_sata',
                str_contains($interface, 'SATA') => 'sata',
                default => null,
            };
            if (preg_match('/\b(22\d{2,3})\b/', $sourceForm, $size)) {
                $values['storage_size'] = (int) $size[1];
            }
        }

        return $values;
    }

    private function identity(string $value): ?string
    {
        $value = preg_replace('/[^A-Z0-9]/', '', strtoupper($value));

        return in_array($value, ['', 'UNKNOWN', 'NA', 'NONE'], true) ? null : $value;
    }

    private function form(string $value): ?string
    {
        $value = $this->identity($value);

        return match ($value) {
            'MATX', 'MICROATX', 'UATX' => 'MATX',
            'ITX', 'MINIITX' => 'MINI-ITX',
            'EATX', 'EXTENDEDATX' => 'E-ATX',
            'ATX', 'ATX30', 'ATX31', 'ATX32' => 'ATX',
            'SFXL' => 'SFX-L',
            default => $value,
        };
    }
}

