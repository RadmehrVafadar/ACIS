#!/bin/bash
set -Eeuo pipefail
export PATH=/usr/local/bin:/usr/bin:/bin

commit=${1:-}
if [[ $# != 1 || ! $commit =~ ^[0-9a-f]{40}$ ]]; then
    echo 'Expected one full Git commit SHA.' >&2
    exit 2
fi

exec 9>/run/lock/acis-deploy.lock
flock -n 9
cd /opt/acis
if [[ $(git branch --show-current) != prod || -n $(git status --porcelain --untracked-files=no) ]]; then
    echo 'Expected a clean prod checkout at /opt/acis.' >&2
    exit 1
fi
command -v node npm curl >/dev/null
previous=$(git rev-parse HEAD)
git fetch origin refs/heads/prod:refs/remotes/origin/prod
if [[ $(git rev-parse origin/prod) != "$commit" ]]; then
    echo 'prod has advanced. Run the workflow again for its current head.' >&2
    exit 1
fi
git merge-base --is-ancestor "$previous" "$commit"

build() {
    npm ci --no-audit --no-fund && npm run build
}

healthy() {
    curl -fsS --retry 8 --retry-delay 2 --retry-connrefused --max-time 5 \
        --resolve studio.radmehr.ca:443:127.0.0.1 \
        https://studio.radmehr.ca/api/health >/dev/null
}

git merge --ff-only "$commit"
if build && systemctl restart acis && healthy; then
    printf 'Deployed %s\n' "$commit"
    exit 0
fi

echo 'Deploy failed, restoring the previous commit.' >&2
git reset --keep "$previous"
build
systemctl restart acis
healthy
exit 1
