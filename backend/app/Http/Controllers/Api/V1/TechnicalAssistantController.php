<?php

namespace App\Http\Controllers\Api\V1;

use App\Models\Product;
use App\Models\RepairJob;
use Illuminate\Http\Client\ConnectionException;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Str;

class TechnicalAssistantController
{
    public function __invoke(Request $request): JsonResponse
    {
        abort_unless(app()->environment('local') && config('hardware-search.rag_enabled'), 404);

        $input = $request->validate([
            'hardware_id' => ['sometimes', 'integer', 'min:1'],
            'question' => ['required', 'string', 'min:3', 'max:600'],
            'context' => ['sometimes', 'required', 'array:type,id'],
            'context.type' => ['required_with:context', 'in:product,repair'],
            'context.id' => ['required_with:context', 'integer', 'min:1'],
        ]);

        $payload = ['question' => $input['question']];
        if (!isset($input['context']) && isset($input['hardware_id'])) {
            $hardware = DB::table('hardware_catalogue')->select('id', 'model', 'vendor')->find($input['hardware_id']);
            abort_if($hardware === null, 404);
            $payload['hardware_id'] = (int) $hardware->id;
            $payload['question'] = Str::limit($hardware->vendor.' '.$hardware->model, 96, '').': '.Str::limit($input['question'], 500, '');
        }
        if (isset($input['context'])) {
            $context = $input['context'];
            if ($context['type'] === 'product') {
                $product = Product::query()->findOrFail($context['id']);
                $hardware = DB::table('product_hardware_mappings as m')->join('hardware_catalogue as h', 'h.id', '=', 'm.hardware_catalogue_id')
                    ->where('m.product_id', $product->id)->first(['h.id', 'h.vendor', 'h.model']);
                if ($hardware) {
                    $payload['hardware_id'] = (int) $hardware->id;
                }
                $description = $hardware ? "$hardware->vendor $hardware->model" : $product->name;
            } else {
                abort_unless($request->user()->can('repairs.view'), 403);
                $repair = RepairJob::query()->findOrFail($context['id']);
                $device = $repair->device()->first(['device_type', 'brand', 'model']);
                $description = $device ? trim("$device->brand $device->model $device->device_type") : '';
            }
            if ($description !== '') {
                $payload['question'] = Str::limit($description, 100, '').' — '.Str::limit($input['question'], 495, '');
            }
        }

        $url = config('hardware-search.url');
        $token = config('hardware-search.token');
        if (! $url || ! $token) {
            return $this->unavailable();
        }

        try {
            $response = Http::acceptJson()->asJson()->withToken($token)->connectTimeout(2)
                ->timeout(min(config('hardware-search.rag_proxy_timeout', 22), $request->attributes->getInt('ai_tool_timeout', PHP_INT_MAX) - 2))->withoutRedirecting()->post(rtrim($url, '/').'/knowledge/answer', $payload);
        } catch (ConnectionException) {
            return $this->unavailable();
        }

        if (! $response->successful()) {
            return $this->unavailable();
        }

        $data = $response->json();
        if (! is_array($data) || ! in_array($data['status'] ?? null, [
            'answered', 'insufficient_evidence', 'retrieval_only', 'provider_unavailable',
        ], true) || ! is_array($data['claims'] ?? null) || ! is_array($data['sources'] ?? null)) {
            return $this->unavailable();
        }

        return response()->json(['data' => $data]);
    }

    private function unavailable(): JsonResponse
    {
        return response()->json(['message' => 'The Technical Assistant is temporarily unavailable.'], 503);
    }
}
