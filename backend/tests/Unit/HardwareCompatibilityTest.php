<?php

namespace Tests\Unit;

use App\Services\CompatibilityService;
use App\Services\HardwareSpecifications;
use PHPUnit\Framework\Attributes\DataProvider;
use PHPUnit\Framework\TestCase;

class HardwareCompatibilityTest extends TestCase
{
    public static function scenarios(): iterable
    {
        $fixture = json_decode(file_get_contents(__DIR__.'/../Fixtures/hardware-compatibility.json'), true, flags: JSON_THROW_ON_ERROR);
        foreach ($fixture['scenarios'] as $scenario) {
            $parts = [];
            foreach (array_diff_key($fixture['base'], array_flip($scenario['omit'] ?? [])) as $category => $specs) {
                $parts[] = [
                    'category' => $category, 'quantity' => $scenario['quantity'][$category] ?? 1,
                    'specs' => array_replace($specs, $scenario['changes'][$category] ?? []),
                    'evidence' => ['external_id' => 'synthetic-'.$category],
                    ...($scenario['flags'][$category] ?? []),
                ];
            }
            yield $scenario['name'] => [$parts, array_key_exists('bios', $scenario) ? $scenario['bios'] : '2000', $scenario];
        }
    }

    #[DataProvider('scenarios')]
    public function test_configuration(array $parts, ?string $bios, array $scenario): void
    {
        $result = (new CompatibilityService(new HardwareSpecifications))->evaluate($parts, bios: $bios);
        $this->assertSame($scenario['status'], $result['status']);
        $this->assertSame($scenario['status'] === 'compatible', $result['verified']);
        $rules = array_column($result['results'], 'status', 'rule');
        foreach ($scenario['rules'] as $id => $status) {
            $this->assertSame($status, $rules[$id] ?? null, $id);
        }
    }

    public function test_legacy_normalization_and_unknown_measurements(): void
    {
        $specs = (new HardwareSpecifications)->manual([
            'socket' => ' AMD-AM5 ', 'ram-type' => 'DDR-5', 'form-factor' => 'Micro ATX',
            'supported-form-factors' => 'ATX, Mini ITX', 'length-mm' => '0 mm', 'wattage' => '650 W',
        ], 'case');
        $this->assertSame('AM5', $specs['socket']);
        $this->assertSame('DDR5', $specs['ram_type']);
        $this->assertSame('MATX', $specs['form_factor']);
        $this->assertSame(['ATX', 'MINI-ITX'], $specs['supports_form_factors']);
        $this->assertNull($specs['length_mm']);
        $this->assertSame(650.0, $specs['wattage_w']);
    }
}

