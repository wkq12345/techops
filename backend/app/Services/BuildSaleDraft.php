<?php

namespace App\Services;

use App\Models\AuditLog;
use Illuminate\Contracts\Encryption\DecryptException;
use Illuminate\Support\Facades\Crypt;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Str;
use Illuminate\Validation\ValidationException;

final class BuildSaleDraft
{
    public function __construct(private readonly HardwareConfigurationService $hardware) {}

    public function issue(array $candidate, int $user): array
    {
        $parts = array_map(fn (array $part) => array_intersect_key($part, array_flip([
            'product_id', 'catalogue_id', 'quantity', 'retained', 'unit_price',
        ])), $candidate['items']);
        if (collect($parts)->every('retained')) {
            return $candidate;
        }

        return [...$candidate, 'sale_draft' => Crypt::encryptString(json_encode([
            'nonce' => (string) Str::uuid(), 'user' => $user, 'expires' => now()->addMinutes(30)->timestamp,
            'parts' => $parts, 'verified' => $candidate['verified'],
        ], JSON_THROW_ON_ERROR))];
    }

    public function read(string $token): array
    {
        try {
            $draft = json_decode(Crypt::decryptString($token), true, flags: JSON_THROW_ON_ERROR);
        } catch (DecryptException|\JsonException) {
            $this->reject('This AI draft is invalid. Generate a new build preview.');
        }
        if (! is_array($draft) || ! isset($draft['nonce'], $draft['parts'], $draft['expires'])
            || ($draft['user'] ?? null) !== (int) auth()->id() || $draft['expires'] <= now()->timestamp) {
            $this->reject('This AI draft expired or belongs to another user. Generate a new build preview.');
        }

        return $draft;
    }

    /** Called after every referenced product row has been locked by the sales transaction. */
    public function validate(array $draft, array $items): void
    {
        $purchased = array_values(array_filter($draft['parts'], fn ($part) => ! $part['retained']));
        $actual = collect($items)->map(fn ($item) => [(int) $item['product_id'], (float) $item['quantity']])->sort()->values()->all();
        $expected = collect($purchased)->map(fn ($part) => [$part['product_id'], (float) $part['quantity']])->sort()->values()->all();
        if ($actual !== $expected) {
            $this->reject('The components or quantities changed. Review a new AI build or start a manual order.');
        }
        if (AuditLog::query()->where('action', 'sales_order.created')->where('new_values->ai_build_draft', $draft['nonce'])->exists()) {
            $this->reject('An order was already submitted from this draft.');
        }

        $mappings = DB::table('product_hardware_mappings')->whereIn('product_id', array_column($draft['parts'], 'product_id'))
            ->pluck('hardware_catalogue_id', 'product_id');
        foreach ($draft['parts'] as $part) {
            if ((int) $mappings->get($part['product_id']) !== $part['catalogue_id']) {
                $this->reject('A hardware mapping changed. Generate a new build preview.');
            }
        }
        $checked = $this->hardware->validate($draft['parts'], null, true);
        if ($checked['status'] === 'incompatible' || ($draft['verified'] && ! $checked['verified'])) {
            $this->reject('The selected build is now incompatible. Generate a new build preview.');
        }
        foreach ($checked['items'] as $index => $part) {
            $quoted = $draft['parts'][$index];
            if ($quoted['retained']) {
                continue;
            }
            $offer = $part['offer'];
            if (! $offer || ! $offer['active'] || $offer['in_stock'] !== true) {
                $this->reject('A selected product is no longer available. Generate a new build preview.');
            }
            if ((float) $offer['unit_price'] !== (float) $quoted['unit_price']) {
                $this->reject('A selling price changed. Review a new build preview before submitting.');
            }
        }
    }

    private function reject(string $message): never
    {
        throw ValidationException::withMessages(['ai_build' => $message]);
    }
}
