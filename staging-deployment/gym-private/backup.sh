#!/usr/bin/env bash
set +x
set -euo pipefail
umask 077

private_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
environment="${GYM_BACKUP_ENV:-$private_dir/backup.env}"
if [[ ! -f "$environment" || ! -r "$environment" ]]; then
    printf 'Configure the private backup environment before running this command.\n' >&2
    exit 2
fi

# This file is maintained by the account owner. Keep its mode at 0600.
set -a
source "$environment"
set +a
: "${GYM_PHP_CLI:?Set the PHP CLI path in the private backup environment}"
if [[ "${1:-}" == create ]] && command -v flock > /dev/null; then
    exec flock -n "$private_dir/backup.lock" "$GYM_PHP_CLI" "$private_dir/backend/bin/backup.php" "$@"
fi
exec "$GYM_PHP_CLI" "$private_dir/backend/bin/backup.php" "$@"
