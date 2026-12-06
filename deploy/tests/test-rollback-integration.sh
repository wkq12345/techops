
#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")"

PREVIOUS_VERSION="version-a"
TARGET_VERSION="version-b"

COMPOSE=(
    docker compose
    -p techops-rollback-test
    -f compose.rollback-test.yml
)

cleanup() {
    export TEST_VERSION="$PREVIOUS_VERSION"
    "${COMPOSE[@]}" down
}

trap cleanup EXIT

check_health() {
    local RESPONSE

    RESPONSE=$(curl -fsS \
        --max-time 5 \
        --retry 5 \
        --retry-delay 1 \
        --retry-all-errors \
        http://127.0.0.1:18090/) || return 1

    grep -Fq "Version A - Healthy" <<< "$RESPONSE"
}

# 1. Start previous working version
echo "Starting Version A..."

export TEST_VERSION="$PREVIOUS_VERSION"

"${COMPOSE[@]}" up -d --force-recreate

if ! check_health; then
    echo "FAIL: Initial application is unhealthy."
    exit 1
fi

echo "PASS: Version A is healthy."

# 2. Deploy unhealthy version
echo "Deploying Version B..."

export TEST_VERSION="$TARGET_VERSION"

"${COMPOSE[@]}" up -d --force-recreate

if check_health; then
    echo "FAIL: Unhealthy version was accepted."
    exit 1
fi

echo "PASS: Version B health failure detected."

# 3. Restore previous version
echo "Performing rollback..."

export TEST_VERSION="$PREVIOUS_VERSION"

"${COMPOSE[@]}" up -d --force-recreate

if ! check_health; then
    echo "FAIL: Rollback unsuccessful."
    exit 1
fi

echo "PASS: Version A restored successfully."

echo "All rollback integration tests passed."
