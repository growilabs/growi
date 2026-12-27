#!/usr/bin/env bash
#
# Prints why MongoDB may have failed, for a CI job that has just failed.
# Reads the container started by start-mongodb-replica-set.sh.
#
# Every command may fail (the server can be gone), so there is no `set -e`.
set -uo pipefail

CONTAINER_NAME=mongodb

section() {
  echo
  echo "=== $1 ==="
}

# mongod is PID 1, and only its own user may list its file descriptors. mongosh
# needs a HOME of its own: the start script's runs as root already own /tmp/.mongodb.
in_container() {
  timeout 30 docker exec --user mongodb --env HOME=/tmp/diagnostics "$CONTAINER_NAME" sh -c "$1"
}

if ! docker inspect "$CONTAINER_NAME" >/dev/null 2>&1; then
  echo "No ${CONTAINER_NAME} container: the job failed before MongoDB was started."
  exit 0
fi

section 'container state'
docker inspect --format 'status={{.State.Status}} exitCode={{.State.ExitCode}} oomKilled={{.State.OOMKilled}} error={{.State.Error}} finishedAt={{.State.FinishedAt}}' "$CONTAINER_NAME"

# The container has no memory limit, so a host-wide OOM kill shows up only here.
section 'kernel OOM messages'
sudo dmesg | grep -i -E 'out of memory|oom-kill|killed process' | tail -n 20

section 'host memory (MiB)'
free -m

section 'open files of mongod (limit, then current count)'
in_container 'grep "Max open files" /proc/1/limits; ls /proc/1/fd | wc -l'

section 'data directory (size, then inodes)'
in_container 'df -h /data/db; df -i /data/db'

section 'number of databases'
in_container 'mongosh --quiet --eval "db.adminCommand({ listDatabases: 1, nameOnly: true }).databases.length"'

# The first errors name the cause; the log tail below shows the end.
section 'mongod errors (first ones)'
docker logs "$CONTAINER_NAME" 2>&1 |
  grep -E '"s":"(E|F)"|Too many open files|No space left|WT_PANIC' |
  head -n 40 | cut -c 1-1000

section 'mongod log tail'
docker logs --tail 50 "$CONTAINER_NAME" 2>&1 | cut -c 1-1000

exit 0
