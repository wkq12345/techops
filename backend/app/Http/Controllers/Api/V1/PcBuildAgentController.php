<?php

namespace App\Http\Controllers\Api\V1;

use App\Services\BuildAgentRequirements;
use App\Services\BuildSaleDraft;
use App\Services\BuildAgentTools;
use App\Services\PcBuildAgent;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;

final class PcBuildAgentController
{
    public function intake(Request $request, BuildAgentTools $tools): JsonResponse
    {
        $this->enabled();
        $data = $request->validate(['request' => ['required', 'string', 'between:3,1200']]);

        return $this->exclusive(function () use ($tools, $data) {
            $result = $tools->intake($data['request']);

            return [...$result, 'steps' => $tools->trace()];
        });
    }

    public function plan(Request $request, PcBuildAgent $agent, BuildSaleDraft $sales): JsonResponse
    {
        $this->enabled();
        $data = $request->validate([...BuildAgentRequirements::rules(), 'confirmed' => ['required', 'accepted']]);

        return $this->exclusive(function () use ($agent, $sales, $data, $request) {
            $result = $agent->plan(BuildAgentRequirements::from($data['requirements']));
            if ($result['status'] === 'candidate') {
                $user = (int) $request->user()->getKey();
                $result['quotation'] = $sales->issue($result['quotation'], $user);
                $result['alternatives'] = array_map(fn ($candidate) => $sales->issue($candidate, $user), $result['alternatives']);
            }

            return $result;
        });
    }

    private function enabled(): void
    {
        abort_unless(app()->environment('local') && config('hardware-search.build_agent_enabled'), 404);
    }

    private function exclusive(callable $task): JsonResponse
    {
        $lock = @fopen(storage_path('framework/pc-build-agent.lock'), 'c');
        abort_if($lock === false, 503);
        try {
            if (! flock($lock, LOCK_EX | LOCK_NB)) {
                return response()->json(['message' => 'Another build request is running. Try again shortly.'], 429);
            }

            return response()->json(['data' => $task()]);
        } finally {
            fclose($lock);
        }
    }
}
