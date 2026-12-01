#!/usr/bin/env bash
set -euo pipefail

PROJECT_DIR="/home/ssm-user/techops"
AWS_REGION="ap-southeast-1"
ECR_REGISTRY="797601398239.dkr.ecr.ap-southeast-1.amazonaws.com"

RELEASE_SHA="${1:-}"

cd "$PROJECT_DIR"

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

# 4. Authenticate with ECR
echo "Authenticating with ECR..."

aws ecr get-login-password --region "$AWS_REGION" |
    docker login --username AWS --password-stdin "$ECR_REGISTRY"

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

# 9. Check database migrations
echo "Checking database migrations..."

MIGRATION_STATUS=$("${COMPOSE[@]}" run --rm --no-deps \
    backend php artisan migrate:status --no-ansi)

echo "$MIGRATION_STATUS"

if grep -qi "Pending" <<< "$MIGRATION_STATUS"; then
    echo "ERROR: Pending migrations require manual review."
    exit 1
fi

# 10. Deploy application
echo "Recreating application containers..."

"${COMPOSE[@]}" up -d --no-deps --no-build \
    --force-recreate backend frontend scheduler

# 11. Verify application health
echo "Checking application health..."

curl --fail --silent --show-error \
    --retry 5 --retry-delay 3 --retry-all-errors \
    --max-time 10 \
    https://techops-demo.duckdns.org/api/health/live

echo

curl --fail --silent --show-error \
    --retry 5 --retry-delay 3 --retry-all-errors \
    --max-time 10 \
    https://techops-demo.duckdns.org/api/health/ready

echo

# 12. Save deployed version
sudo -u ssm-user sed -i \
    "s/^IMAGE_TAG=.*/IMAGE_TAG=$RELEASE_SHA/" .env.ec2

echo "Deployment completed: $RELEASE_SHA"
