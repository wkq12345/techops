
#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DEPLOY_SCRIPT="$SCRIPT_DIR/../deploy-ec2.sh"

# Extract the actual rollback function without
# executing the production deployment script.
ROLLBACK_FUNCTION=$(sed -n '/^rollback() {$/,/^}$/p' "$DEPLOY_SCRIPT")

if [[ -z "$ROLLBACK_FUNCTION" ]]; then
    echo "ERROR: Rollback function not found."
    exit 1
fi

eval "$ROLLBACK_FUNCTION"

PREVIOUS_SHA="version-a"
RELEASE_SHA="version-b"

COMPOSE=(mock_compose)

mock_compose() {
    echo "Restoring application: $IMAGE_TAG"

    if [[ "$IMAGE_TAG" != "$PREVIOUS_SHA" ]]; then
        return 1
    fi

    return "$MOCK_COMPOSE_STATUS"
}

check_health() {
    echo "Checking restored application health..."
    return "$MOCK_HEALTH_STATUS"
}

run_test() {
    local NAME="$1"
    local EXPECTED_MESSAGE="$2"
    local OUTPUT STATUS

    if OUTPUT=$(rollback 2>&1); then
        STATUS=0
    else
        STATUS=$?
    fi

    echo "$OUTPUT"

    if [[ "$STATUS" -eq 1 ]] &&
       grep -Fq "$EXPECTED_MESSAGE" <<< "$OUTPUT" &&
       grep -Fq "Restoring application: version-a" <<< "$OUTPUT"; then
        echo "PASS: $NAME"
    else
        echo "FAIL: $NAME"
        exit 1
    fi

    echo "------------------------------"
}

# Test 1: Successful rollback
MOCK_COMPOSE_STATUS=0
MOCK_HEALTH_STATUS=0

run_test \
    "Successful rollback" \
    "Rollback successful: version-a"

# Test 2: Container restoration fails
MOCK_COMPOSE_STATUS=1
MOCK_HEALTH_STATUS=0

run_test \
    "Rollback container failure" \
    "CRITICAL: Rollback failed."

# Test 3: Restored application is unhealthy
MOCK_COMPOSE_STATUS=0
MOCK_HEALTH_STATUS=1

run_test \
    "Rollback health check failure" \
    "CRITICAL: Rollback failed."

echo "All rollback unit tests passed."
