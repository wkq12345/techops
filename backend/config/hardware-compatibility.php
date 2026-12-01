<?php

return [
    'enabled' => env('HARDWARE_COMPATIBILITY_ENABLED', false),
    'evidence' => [
        'mb-asus-rog-strix-b650-a-gaming-wifi' => [
            'url' => 'https://rog.asus.com/motherboards/rog-strix/rog-strix-b650-a-gaming-wifi-model/helpdesk_cpu/',
            'values' => ['bios_support' => ['cpu-r5-9600x' => 2613, 'cpu-r7-9700x' => 2613]],
        ],
        'mb-b650-tomahawk' => [
            'url' => 'https://www.msi.com/Motherboard/MAG-B650-TOMAHAWK-WIFI/Specification',
            'values' => [
                'gpu_slot_gen' => 4, 'gpu_slot_width' => 16,
                'gpu_slot_cpu_exceptions' => ['8500' => 4, '8300' => 4, '8700' => 8, '8600' => 8, '8400' => 8],
                'nvme_sizes' => [[22110, 2280], [2280, 2260], [2280, 2260]],
                'nvme_cpu_exceptions' => ['8500' => 1, '8300' => 1],
                'sata_ports' => 6,
            ],
        ],
        'case-meshify-2' => [
            'url' => 'https://www.fractal-design.com/app/uploads/2021/02/Meshify-2-Compact_Product-Sheet_EN.pdf',
            'values' => ['psu_form_factors' => ['ATX']],
        ],
        'psu-850w-gold' => [
            'url' => 'https://www.corsair.com/us/en/p/psu/cp-9020270-na/rmx-series-rm850x-fully-modular-power-supply-cp-9020270-na',
            'values' => ['connectors' => ['pcie_8_pin_dedicated_with_approved_adapter' => 3]],
        ],
        'gpu-rtx-5080-fe' => [
            'url' => 'https://www.nvidia.com/content/geforce-gtx/geforce-rtx-5080-user-guide-r2.pdf',
            'values' => [
                'psu_min_w' => 850, 'length_mm' => 304, 'height_mm' => 137, 'thickness_slots' => 3,
                'cable_clearance_mm' => 36,
                'connector_options' => [['pcie_16_pin_450w' => 1], ['pcie_8_pin_dedicated_with_approved_adapter' => 3]],
            ],
        ],
    ],
];

