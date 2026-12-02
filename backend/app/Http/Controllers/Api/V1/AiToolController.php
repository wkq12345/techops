<?php

namespace App\Http\Controllers\Api\V1;

use App\Services\AiToolRegistry;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\RateLimiter;
use Illuminate\Support\Facades\Validator;
use Illuminate\Validation\Rule;
use Illuminate\Validation\ValidationException;
use Symfony\Component\HttpKernel\Exception\HttpExceptionInterface;

final class AiToolController
{
    public function __invoke(Request $request, AiToolRegistry $registry): JsonResponse
    {
        abort_if(strlen($request->getContent()) > 65536, 413);
        $input = Validator::make(['request' => $request->all()], [
            'request' => ['required', 'array:calls'],
            'request.calls' => ['required', 'array', 'list', 'between:1,3'],
            'request.calls.*' => ['required', 'array:tool,arguments'],
            'request.calls.*.tool' => ['required', Rule::in(AiToolRegistry::NAMES)],
            'request.calls.*.arguments' => ['present', 'array'],
        ])->validate()['request'];

        $calls = [];
        $budget = 0;
        foreach ($input['calls'] as $call) {
            $definition = $registry->definition($call['tool']);
            abort_unless($request->user()->can($definition['permissions']), 403);
            $arguments = Validator::make(['arguments' => $call['arguments']], [
                'arguments' => ['present', 'array:'.implode(',', array_filter(array_keys($definition['rules']), fn ($key) => ! str_contains($key, '.')))],
                ...collect($definition['rules'])->mapWithKeys(fn ($rules, $key) => ["arguments.$key" => $rules])->all(),
            ])->validate()['arguments'];
            if ($call['tool'] === 'retrieve_knowledge' && ($arguments['context']['type'] ?? null) === 'repair') {
                abort_unless($request->user()->can('repairs.view'), 403);
            }
            if (($call['tool'] === 'search_products' && array_key_exists('in_stock', $arguments['filters'] ?? []))
                || ($call['tool'] === 'find_alternatives' && filter_var($arguments['in_stock'] ?? false, FILTER_VALIDATE_BOOLEAN))) {
                abort_unless($request->user()->can('inventory.view'), 403);
            }
            if ($definition['confirmation'] && ($arguments['confirmed'] ?? false) !== true) {
                throw ValidationException::withMessages(['calls' => 'Explicit confirmation is required.']);
            }
            abort_if(count($input['calls']) > 1 && $definition['effect'] !== 'read', 422);
            $budget += $definition['timeout'];
            $calls[] = [$call['tool'], $definition, $arguments];
        }
        abort_if(count($calls) > 1 && $budget > 27, 422);

        $started = hrtime(true);
        $results = [];
        foreach ($calls as [$name, $definition, $arguments]) {
            $step = hrtime(true);
            $status = 504;
            $data = null;
            $executed = ($step - $started) / 1e9 + $definition['timeout'] <= $budget + 1;
            if ($executed) {
                [$status, $data] = $this->execute($name, $definition, $arguments, $request);
                if ((hrtime(true) - $step) / 1e9 > $definition['timeout']) {
                    [$status, $data] = [504, null];
                }
            }
            $results[] = ['tool' => $name, 'status' => $status, 'data' => $data,
                'executed' => $executed && $status !== 429, 'duration_ms' => (int) round((hrtime(true) - $step) / 1e6)];
        }

        return response()->json(['data' => $results], count($results) === 1 ? $results[0]['status'] : 200)
            ->header('Cache-Control', 'no-store');
    }

    private function invoke(array $definition, Request $request): JsonResponse
    {
        $database = DB::connection();
        if ($database->getDriverName() !== 'pgsql') {
            return ($definition['handler'])($request);
        }

        // Bound individual PostgreSQL queries and lock waits during a tool call.
        return $database->transaction(function () use ($database, $definition, $request) {
            $current = $database->scalar("select current_setting('statement_timeout')");
            $database->selectOne("select set_config('statement_timeout', ?, true)", [min(2500, $definition['timeout'] * 1000).'ms']);
            $response = ($definition['handler'])($request);
            $database->selectOne("select set_config('statement_timeout', ?, true)", [$current]);

            return $response;
        });
    }

    private function execute(string $name, array $definition, array $arguments, Request $request): array
    {
        [$scope, $limit] = match ($name) {
            'retrieve_knowledge' => ['knowledge', 8],
            'generate_pc_build', 'prepare_sales_draft' => ['build', 12],
            'validate_compatibility', 'find_alternatives' => ['compatibility', 30],
            default => ['products', 60],
        };
        $key = 'ai-tools:'.$scope.':'.$request->user()->getKey();
        if (RateLimiter::tooManyAttempts($key, $limit)) {
            return [429, null];
        }

        RateLimiter::hit($key);
        $nested = Request::create('/', 'POST', $arguments, server: ['HTTP_ACCEPT' => 'application/json']);
        $nested->setUserResolver($request->getUserResolver());
        $nested->attributes->set('ai_tool_timeout', $definition['timeout']);

        try {
            $response = $this->invoke($definition, $nested);
            $status = $response->getStatusCode();
            if ($status !== 200) {
                return [in_array($status, [403, 404, 422, 429, 503], true) ? $status : 503, null];
            }
            $body = $response->getData(true);
            if (Validator::make($body, $definition['output'])->fails()) {
                return [502, null];
            }

            return [200, $body['data']];
        } catch (ValidationException) {
            return [422, null];
        } catch (HttpExceptionInterface $error) {
            return [in_array($error->getStatusCode(), [403, 404, 422, 429, 503], true) ? $error->getStatusCode() : 503, null];
        } catch (\Exception) {
            return [503, null];
        }
    }
}
