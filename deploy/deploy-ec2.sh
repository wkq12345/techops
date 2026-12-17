#!/usr/bin/env bash
set -euo pipefail

PROJECT_DIR="/home/ssm-user/techops"
AWS_REGION="ap-southeast-1"
ECR_REGISTRY="797601398239.dkr.ecr.ap-southeast-1.amazonaws.com"

RELEASE_SHA="${1:-}"

check_health() {
    local BASE_URL="https://techops-demo.duckdns.org"
    local RESPONSE ENDPOINT

    RESPONSE=$(curl -fsS --max-time 10 \
    --retry 5 --retry-delay 3 \
    --retry-all-errors \
    "$BASE_URL/") || return 1

    if ! grep -Fq 'id="root"' <<< "$RESPONSE"; then
        echo "ERROR: Unexpected frontend response."
        return 1
    fi

    for ENDPOINT in live ready; do
        RESPONSE=$(curl -fsS --max-time 10 \
            --retry 5 --retry-delay 3 \
            --retry-all-errors \
            "$BASE_URL/api/health/$ENDPOINT") || return 1

        echo "$RESPONSE" | jq -e \
            '.status == "ok"' > /dev/null || return 1
    done

    echo "All HTTP health checks passed."
}

rollback() {
    echo "Deployment failed. Attempting rollback..."

    export IMAGE_TAG="$PREVIOUS_SHA"

    if "${COMPOSE[@]}" up -d --no-deps --no-build \
        --pull never --force-recreate backend frontend scheduler \
        && check_health; then

        echo "Rollback successful: $PREVIOUS_SHA"
    else
        echo "CRITICAL: Rollback failed."
        echo "Manual recovery is required."
    fi

    exit 1
}

cd "$PROJECT_DIR"

# Verify required commands
for COMMAND in git docker aws curl jq flock systemctl; do
    if ! command -v "$COMMAND" > /dev/null 2>&1; then
        echo "ERROR: Required command missing: $COMMAND"
        exit 1
    fi
done

# Prevent an inherited image tag from overriding .env.ec2
unset IMAGE_TAG

# 1. Validate release SHA
if [[ ! "$RELEASE_SHA" =~ ^[0-9a-f]{40}$ ]]; then
    echo "ERROR: A valid Git commit SHA is required."
    exit 1
fi

# 2. Prevent concurrent deployments
exec 9>/run/lock/techops-deploy.lock
flock -n 9 || {
    echo "ERROR: Another deployment is running."
    exit 1
}

# 3. Verify release
sudo -u ssm-user git fetch origin main

if [[ "$RELEASE_SHA" != "$(sudo -u ssm-user git rev-parse origin/main)" ]]; then
    echo "ERROR: Release does not match origin/main."
    exit 1
fi

if [[ -n "$(sudo -u ssm-user git status --porcelain --untracked-files=no)" ]]; then
    echo "ERROR: Repository contains uncommitted changes."
    exit 1
fi

# Check available disk space
MIN_FREE_MB=2048

AVAILABLE_MB=$(df -Pm / | awk 'NR==2 {print $4}')

echo "Available disk space: ${AVAILABLE_MB} MB"

if (( AVAILABLE_MB < MIN_FREE_MB )); then
    echo "ERROR: Insufficient disk space for deployment."
    exit 1
fi

# Record previous deployment state
PREVIOUS_SHA=$(grep '^IMAGE_TAG=' .env.ec2 | cut -d= -f2)

if [[ ! "$PREVIOUS_SHA" =~ ^[0-9a-f]{40}$ ]]; then
    echo "ERROR: Invalid previous image tag."
    exit 1
fi

echo "Current version: $PREVIOUS_SHA"
echo "Target version: $RELEASE_SHA"

# Verify production branch
if [[ "$(sudo -u ssm-user git branch --show-current)" != "main" ]]; then
    echo "ERROR: Production repository must be on main."
    exit 1
fi

# Verify current deployment consistency
for SERVICE in backend frontend scheduler; do
    CONTAINER_ID=$(docker compose \
        --env-file .env.ec2 \
        -f compose.ec2.yml \
        ps -q "$SERVICE")

    if [[ -z "$CONTAINER_ID" ]]; then
        echo "ERROR: $SERVICE container is missing."
        exit 1
    fi

    RUNNING_IMAGE=$(docker inspect \
        --format '{{.Config.Image}}' "$CONTAINER_ID")

    if [[ "$RUNNING_IMAGE" != *":$PREVIOUS_SHA" ]]; then
        echo "ERROR: Image version mismatch for $SERVICE."
        exit 1
    fi
done

echo "Current deployment versions verified."

# Verify previous images are available for rollback
for COMPONENT in backend frontend; do
    if ! docker image inspect \
        "$ECR_REGISTRY/techops-$COMPONENT:$PREVIOUS_SHA" \
        > /dev/null 2>&1; then

        echo "ERROR: Previous $COMPONENT image is missing."
        exit 1
    fi
done

echo "Rollback images verified."

# Verify current production health before deployment
if ! check_health; then
    echo "ERROR: Current production is unhealthy."
    echo "Resolve existing issues before deploying."
    exit 1
fi

# 4. Authenticate with ECR
echo "Authenticating with ECR..."

aws ecr get-login-password --region "$AWS_REGION" |
    docker login --username AWS --password-stdin "$ECR_REGISTRY"

# # Check infrastructure configuration compatibility
# for BASE_SHA in "$PREVIOUS_SHA" HEAD; do
#     if ! sudo -u ssm-user git diff --quiet --ignore-blank-lines \
#         "$BASE_SHA" "$RELEASE_SHA" -- \
#         compose.ec2.yml deploy/Caddyfile; then

#         echo "ERROR: Infrastructure configuration has changed."

#         sudo -u ssm-user git diff --ignore-blank-lines \
#             "$BASE_SHA" "$RELEASE_SHA" -- \
#             compose.ec2.yml deploy/Caddyfile

#         echo "Manual review is required."
#         exit 1
#     fi
# done

# 5. Download new images
echo "Pulling release images..."

docker pull "$ECR_REGISTRY/techops-backend:$RELEASE_SHA"
docker pull "$ECR_REGISTRY/techops-frontend:$RELEASE_SHA"

# 6. Back up database
echo "Creating database backup..."

systemctl start techops-backup.service

# 7. Update repository
sudo -u ssm-user git merge --ff-only "$RELEASE_SHA"

# 8. Validate candidate configuration
export IMAGE_TAG="$RELEASE_SHA"

COMPOSE=(docker compose --env-file .env.ec2 -f compose.ec2.yml)

"${COMPOSE[@]}" config --quiet


# 9. Check and apply database migrations
echo "Checking database migrations..."

if ! MIGRATION_STATUS=$("${COMPOSE[@]}" run --rm --no-deps \
    --pull never backend php artisan migrate:status --no-ansi 2>&1); then

    echo "$MIGRATION_STATUS"
    echo "ERROR: Unable to verify database migration status."
    exit 1
fi

echo "$MIGRATION_STATUS"

if grep -qi "Pending" <<< "$MIGRATION_STATUS"; then
    echo "Pending migrations detected."
    echo "Applying database migrations..."

    if ! "${COMPOSE[@]}" run --rm --no-deps \
        --pull never backend php artisan migrate --force --no-ansi; then

        echo "ERROR: Database migration failed."
        echo "Deployment aborted. Manual database review required."
        exit 1
    fi

    echo "Database migrations completed successfully."
else
    echo "No pending database migrations."
fi

# Verify migration status after execution
if ! MIGRATION_STATUS=$("${COMPOSE[@]}" run --rm --no-deps \
    --pull never backend php artisan migrate:status --no-ansi 2>&1); then

    echo "$MIGRATION_STATUS"
    echo "ERROR: Post-migration verification failed."
    exit 1
fi

echo "$MIGRATION_STATUS"

if grep -qi "Pending" <<< "$MIGRATION_STATUS"; then
    echo "ERROR: Pending migrations still exist."
    exit 1
fi


# 10. Deploy application
echo "Recreating application containers..."

if ! "${COMPOSE[@]}" up -d --no-deps --no-build \
    --pull never --force-recreate backend frontend scheduler; then
    rollback
fi

# 11. Verify application health
echo "Checking application health..."

if ! check_health; then
    rollback
fi

# Verify deployed container versions
for SERVICE in backend frontend scheduler; do
    CONTAINER_ID=$("${COMPOSE[@]}" ps -q "$SERVICE") || rollback

    if [[ -z "$CONTAINER_ID" ]]; then
        rollback
    fi

    RUNNING_IMAGE=$(docker inspect \
        --format '{{.Config.Image}}' "$CONTAINER_ID") || rollback

    if [[ "$RUNNING_IMAGE" != *":$RELEASE_SHA" ]]; then
        echo "ERROR: Incorrect image version for $SERVICE."
        rollback
    fi
done

# 12. Save deployed version
if ! sudo -u ssm-user sed -i \
    "s/^IMAGE_TAG=.*/IMAGE_TAG=$RELEASE_SHA/" .env.ec2; then

    echo "ERROR: Failed to save deployment version."
    rollback
fi

echo "Deployment completed: $RELEASE_SHA"

# 13. Remove obsolete application images
echo "Cleaning up obsolete Docker images..."

if [[ "$RELEASE_SHA" != "$PREVIOUS_SHA" ]]; then
    for COMPONENT in backend frontend; do
        REPOSITORY="$ECR_REGISTRY/techops-$COMPONENT"

        while IFS= read -r TAG; do
            if [[ "$TAG" =~ ^[0-9a-f]{40}$ ]] &&
               [[ "$TAG" != "$RELEASE_SHA" ]] &&
               [[ "$TAG" != "$PREVIOUS_SHA" ]]; then

                echo "Removing obsolete image: $COMPONENT:$TAG"

                docker image rm "$REPOSITORY:$TAG" ||
                    echo "WARNING: Unable to remove $COMPONENT:$TAG"
            fi
        done < <(docker image ls "$REPOSITORY" --format '{{.Tag}}')
    done
fi

echo "Deployment and image cleanup completed."