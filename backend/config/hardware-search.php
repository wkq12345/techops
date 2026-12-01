<?php

return [
    'build_agent_enabled' => env('HARDWARE_BUILD_AGENT_ENABLED', false),
    'url' => env('HARDWARE_API_URL'),
    'rag_proxy_timeout' => (int) env('HARDWARE_RAG_PROXY_TIMEOUT', 22),
    'rag_enabled' => env('HARDWARE_RAG_ENABLED', false),
    'token' => env('HARDWARE_API_TOKEN'),
];

