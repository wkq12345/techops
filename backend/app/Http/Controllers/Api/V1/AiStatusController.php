<?php

namespace App\Http\Controllers\Api\V1;

use Illuminate\Http\Client\ConnectionException;
use Illuminate\Http\JsonResponse;
use Illuminate\Support\Facades\Http;

final class AiStatusController
{
    public function __invoke(): JsonResponse
    {
        abort_unless(app()->environment('local') && config('hardware-search.rag_enabled'), 404);

        $url = config('hardware-search.url');
        $token = config('hardware-search.token');
        if (! $url || ! $token) {
            return $this->unavailable();
        }
        try {
            $response = Http::acceptJson()->withToken($token)
                ->connectTimeout(1)->timeout(3)->withoutRedirecting()
                ->get(rtrim($url, '/').'/inference/status');
        } catch (ConnectionException) {
            return $this->unavailable();
        }
        $data = $response->json();
        if (! $response->successful() || ! is_array($data) || ! in_array($data['status'] ?? '', ['available', 'busy', 'cooldown', 'unavailable', 'disabled'], true)) {
            return $this->unavailable();
        }

        return response()->json(['data' => array_intersect_key($data, array_flip(['status', 'provider', 'model', 'gpu_layers', 'concurrency']))]);
    }

    private function unavailable(): JsonResponse
    {
        return response()->json(['data' => ['status' => 'unavailable']]);
    }
}
