<?php

namespace App\Services;

use Illuminate\Http\Client\ConnectionException;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Log;

final class BuildAgentTools
{
    private array $trace = [];

    public function __construct(private readonly HardwareConfigurationService $configurations) {}

    public function intake(string $request): array
    {
        return $this->run('extract_requirements', fn () => $this->internal('/build-agent/intake', ['request' => $request], 16)
            ?? ['status' => 'manual_review', 'questions' => ['Enter and confirm the requirements manually.'], 'attempts' => 0], 'Local requirement extraction');
    }

    public function inventory(): array
    {
        return $this->run('inventory_lookup', fn () => $this->configurations->parts(true), 'Read mapped offers and available inventory');
    }

    public function search(string $usage, array $identifiers): array
    {
        $rows = $this->run('product_search', fn () => $this->internal('/search', [
            'query' => $usage, 'mode' => 'hybrid', 'limit' => 50, 'eligible_ids' => $identifiers,
        ], 2), 'Rank eligible catalogue records');
        $allowed = array_fill_keys($identifiers, true);
        return array_values(array_unique(array_filter(array_column(array_filter($rows ?? [], 'is_array'), 'hardware_catalogue_id'),
            fn ($id) => is_int($id) && isset($allowed[$id]))));
    }

    public function evidence(array $items): array
    {
        $name = collect($items)->firstWhere('category', 'gpu')['name'] ?? null;
        $id = collect($items)->firstWhere('category', 'gpu')['catalogue_id'] ?? null;
        if ($id === null) {
            return [];
        }
        $rows = $this->run('technical_evidence', fn () => $this->internal('/knowledge/retrieve', [
            'question' => $name.' power supply and memory specifications', 'hardware_id' => $id, 'limit' => 2,
        ], 2), 'Retrieve documentation linked to the selected GPU');

        $citations = [];
        foreach ($rows ?? [] as $row) {
            if (is_array($row) && isset($row['title'], $row['url'], $row['id'])
                && is_string($row['url']) && str_starts_with($row['url'], 'https://')) {
                $citations[] = array_intersect_key($row, array_flip(['id', 'title', 'url', 'heading', 'page']));
            }
        }

        return $citations;
    }

    public function validate(array $lines): array
    {
        return $this->run('configuration_validation', fn () => $this->configurations->validate($lines, null, true),
            'Recheck compatibility and mapped offers');
    }

    public function replacements(array $candidates): array
    {
        return $this->run('replacement_suggestions', fn () => array_slice($candidates, 0, 2),
            'Select already revalidated alternative configurations');
    }

    public function run(string $name, callable $task, string $description): mixed
    {
        $start = hrtime(true);
        $status = 'failed';
        try {
            $result = $task();
            $status = $result === null ? 'unavailable' : 'completed';

            return $result;
        } finally {
            $step = ['tool' => $name, 'summary' => $description, 'status' => $status,
                'duration_ms' => round((hrtime(true) - $start) / 1e6, 2)];
            $this->trace[] = $step;
            Log::info('PC build assistant tool', $step);
        }
    }

    public function trace(): array
    {
        return $this->trace;
    }

    private function internal(string $path, array $payload, int $timeout): ?array
    {
        $url = config('hardware-search.url');
        $token = config('hardware-search.token');
        if (! $url || ! $token) {
            return null;
        }
        try {
            $response = Http::acceptJson()->asJson()->withToken($token)->connectTimeout(1)
                ->timeout($timeout)->withoutRedirecting()->post(rtrim($url, '/').$path, $payload);
        } catch (ConnectionException) {
            return null;
        }

        $body = $response->json();
        return $response->successful() && is_array($body) ? $body : null;
    }
}
