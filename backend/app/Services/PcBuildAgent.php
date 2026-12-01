<?php

namespace App\Services;

use Illuminate\Validation\ValidationException;

final class PcBuildAgent
{
    private const NODE_LIMIT = 12000;

    public function __construct(
        private readonly BuildAgentTools $tools,
        private readonly CompatibilityService $compatibility,
    ) {}

    public function plan(BuildAgentRequirements $requirements, bool $hybrid = true): array
    {
        [$catalogue, $products] = $this->tools->inventory();
        $groups = $this->tools->run('product_details',
            fn () => $this->eligible($requirements, $catalogue, $products), 'Resolve product identifiers and enforce required specifications');
        $empty = array_keys(array_filter($groups, fn ($items) => $items === []));
        if ($empty) {
            return $this->finish('infeasible', ['message' => 'No eligible product for: '.implode(', ', $empty).'.']);
        }

        $ids = array_values(array_unique(array_merge(...array_map(fn ($items) => array_column($items, 'catalogue_id'), array_values($groups)))));
        $ranks = $hybrid ? array_flip($this->tools->search($requirements->usage, $ids)) : [];
        $candidates = $this->tools->run('candidate_generation', fn () => $this->solve($groups, $requirements, $ranks),
            'Search a bounded set of combinations and prune known incompatibilities');

        if ($candidates['builds'] === []) {
            return $this->finish($candidates['limited'] ? 'search_limit' : 'infeasible', [
                'message' => $candidates['limited'] ? 'The search limit was reached before finding a candidate.'
                    : 'No combination satisfies the confirmed constraints.',
                'nodes' => $candidates['nodes'],
            ]);
        }

        $quoted = [];
        foreach ($candidates['builds'] as $candidate) {
            $selected = collect($candidate)->keyBy('product_id');
            $checked = $this->tools->validate(array_map(fn ($part) => [
                'product_id' => $part['product_id'], 'quantity' => 1,
            ], $candidate));
            $prices = $this->tools->run('price_calculation', function () use ($checked, $selected, $requirements) {
                $total = 0;
                $lines = [];
                foreach ($checked['items'] as $part) {
                    $retained = $selected[$part['product_id']]['retained'];
                    $offer = $part['offer'];
                    if ($offer === null || (! $retained && ! $offer['active'])
                        || (! $retained && $requirements->inStock && $offer['in_stock'] !== true)) {
                        return null;
                    }
                    $cents = $retained ? 0 : (int) round((float) $offer['unit_price'] * 100);
                    $total += $cents;
                    $lines[] = [
                        'product_id' => $part['product_id'], 'catalogue_id' => $part['catalogue_id'], 'name' => $part['name'], 'category' => $part['category'],
                        'quantity' => 1, 'retained' => $retained, 'sku' => $offer['sku'], 'tracking_type' => $offer['tracking_type'],
                        'specifications' => $selected[$part['product_id']]['specs'],
                        'unit_price' => $retained ? null : number_format($cents / 100, 2, '.', ''),
                        'in_stock' => $retained ? null : $offer['in_stock'],
                    ];
                }

                return $total <= $requirements->budgetCents() ? [
                    'items' => $lines, 'total' => number_format($total / 100, 2, '.', ''), 'currency' => 'MYR',
                ] : null;
            }, 'Recheck current unit prices and hard stock and budget constraints');

            if ($checked['status'] !== 'incompatible' && $prices !== null) {
                $quoted[] = [...$prices, 'status' => $checked['status'], 'verified' => $checked['verified'],
                    'findings' => $checked['results'], 'issues' => $checked['issues']];
            }
        }
        if ($quoted === []) {
            return $this->finish('recheck_failed', ['message' => 'No candidate passed the final price, availability and compatibility checks.']);
        }

        $best = array_shift($quoted);
        $citations = $hybrid ? $this->tools->evidence($best['items']) : [];
        $draft = $this->tools->run('quotation_preview', fn () => [
            'type' => 'preview', ...$best, 'technical_evidence' => $citations,
        ], 'Assemble a read-only quotation preview');

        return $this->finish('candidate', [
            'message' => $best['verified'] ? 'The selected checks passed.'
                : 'This candidate has unresolved compatibility checks. Confirm the listed requirements before purchase.',
            'quotation' => $draft, 'alternatives' => $this->tools->replacements($quoted), 'nodes' => $candidates['nodes'],
            'search_limited' => $candidates['limited'],
            'preference_note' => $requirements->preferences
                ? 'Free-text preferences are shown for review. Use manufacturer preferences to influence deterministic ranking.' : null,
        ]);
    }

    private function finish(string $status, array $data): array
    {
        return ['status' => $status, ...$data, 'steps' => $this->tools->trace()];
    }

    private function eligible(BuildAgentRequirements $request, array $catalogue, array $products): array
    {
        $groups = array_fill_keys(BuildAgentRequirements::CATEGORIES, []);
        $pins = [];
        if (array_intersect($request->retained, $request->required)) {
            throw ValidationException::withMessages(['requirements.retained_ids' => 'A product cannot be both retained and purchased.']);
        }
        foreach ([...$request->retained, ...$request->required] as $id) {
            $category = $catalogue[$products[$id]->hardware_catalogue_id ?? 0]['category'] ?? null;
            if ($category === null || ! array_key_exists($category, $groups) || isset($pins[$category])) {
                throw ValidationException::withMessages(['requirements.required_ids' => 'Choose valid mapped products, at most one required or retained product per category.']);
            }
            $pins[$category] = $id;
        }
        foreach ($products as $id => $product) {
            $part = $catalogue[$product->hardware_catalogue_id] ?? null;
            if ($part === null || ! array_key_exists($part['category'], $groups) || $part['generic']) {
                continue;
            }
            $category = $part['category'];
            $retained = in_array($id, $request->retained, true);
            if (($pins[$category] ?? $id) !== $id
                || (! $retained && ($product->status !== 'active'
                    || ($request->inStock && HardwareConfigurationService::availability($product, true) < 1)))) {
                continue;
            }
            $minimum = match ($category) {
                'ram' => $request->minRam, 'storage' => $request->minStorage, 'gpu' => $request->minVram, default => null,
            };
            $spec = $part['specs'][$category === 'gpu' ? 'vram_gb' : 'capacity_gb'] ?? null;
            if ($minimum !== null && ($spec === null || $spec < $minimum)) {
                continue;
            }
            $matches = collect($request->manufacturers)->where('category', $category);
            $manufacturer = fn ($rule) => strcasecmp($rule['name'], $part['manufacturer']) === 0;
            if ($matches->where('required', true)->contains(fn ($rule) => ! $manufacturer($rule))) {
                continue;
            }
            $groups[$category][] = [
                ...$part, 'product_id' => $id, 'quantity' => 1, 'retained' => $retained,
                'cents' => $retained ? 0 : (int) round((float) $product->selling_price * 100),
                'preference' => (int) $matches->where('required', false)->contains($manufacturer),
            ];
        }

        return $groups;
    }

    private function solve(array $groups, BuildAgentRequirements $request, array $ranks): array
    {
        $categories = array_keys($groups);
        $floor = [count($groups) => 0];
        foreach (array_reverse($categories, true) as $i => $category) {
            usort($groups[$category], fn ($a, $b) => [-$a['preference'], $a['cents'], $ranks[$a['catalogue_id']] ?? 999, $a['product_id']]
                <=> [-$b['preference'], $b['cents'], $ranks[$b['catalogue_id']] ?? 999, $b['product_id']]);
            $floor[$i] = $floor[$i + 1] + min(array_column($groups[$category], 'cents'));
        }
        $nodes = 0;
        $limited = false;
        $best = [];
        $deadline = hrtime(true) + 1_500_000_000;
        $budget = $request->budgetCents();
        $walk = function (int $depth, array $selected, int $cents) use (&$walk, &$nodes, &$best, &$limited,
            $deadline, $categories, $groups, $floor, $budget, $ranks) {
            if (++$nodes > self::NODE_LIMIT || hrtime(true) > $deadline) {
                $limited = true;
                return;
            }
            if ($cents + $floor[$depth] > $budget) {
                return;
            }
            $checked = $this->compatibility->evaluate($selected, complete: $depth === count($categories));
            if ($checked['status'] === 'incompatible') {
                return;
            }
            if ($depth === count($categories)) {
                $issues = count(array_filter($checked['results'], fn ($rule) => $rule['mandatory'] && $rule['status'] !== 'compatible'));
                $rank = array_sum(array_map(fn ($part) => $ranks[$part['catalogue_id']] ?? 999, $selected));
                $best[] = ['score' => [$issues, -array_sum(array_column($selected, 'preference')), $cents, $rank,
                    array_column($selected, 'product_id')], 'build' => $selected];
                usort($best, fn ($a, $b) => $a['score'] <=> $b['score']);
                $best = array_slice($best, 0, 3);
                return;
            }
            foreach ($groups[$categories[$depth]] as $part) {
                $walk($depth + 1, [...$selected, $part], $cents + $part['cents']);
                if ($limited) {
                    break;
                }
            }
        };
        $walk(0, [], 0);

        return ['builds' => array_column($best, 'build'), 'limited' => $limited, 'nodes' => $nodes];
    }
}
