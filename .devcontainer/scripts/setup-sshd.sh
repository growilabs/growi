#!/bin/bash
# Configure sshd so that clients can enter the devcontainer over `docker exec ... sshd -i`.
# Run by app/postCreateCommand.sh inside the container; no daemon is started and no port is opened.
set -euo pipefail

SSH_DIR="${GROWI_SSH_DIR:-/home/vscode/.growi-devcontainer/ssh}"
CONFIG="${GROWI_SSHD_CONFIG:-/etc/ssh/sshd_config.d/00-growi.conf}"
HOST_KEY="${SSH_DIR}/ssh_host_ed25519_key"

if [ ! -d "$SSH_DIR" ]; then
  echo "setup-sshd.sh: ${SSH_DIR} is not mounted. Recreate the devcontainer." >&2
  exit 1
fi

# The key lives on the docker host so the fingerprint survives a container rebuild.
if [ ! -f "$HOST_KEY" ]; then
  ssh-keygen -q -t ed25519 -N '' -C growi-devcontainer -f "$HOST_KEY"
fi
chmod 600 "$HOST_KEY"

# sshd does not pass the container environment to sessions. Forward what the dev tools need.
# Only the first SetEnv directive takes effect, so all variables go on one line.
set_env=""
for name in PATH PNPM_HOME SERVICE_TYPE OPENTELEMETRY_ENABLED; do
  if [ -n "${!name:-}" ]; then
    set_env+=" ${name}=\"${!name}\""
  fi
done

sudo tee "$CONFIG" >/dev/null <<EOF
HostKey ${HOST_KEY}
AuthorizedKeysFile ${SSH_DIR}/authorized_keys
AllowUsers $(id -un)
PermitRootLogin no
PasswordAuthentication no
KbdInteractiveAuthentication no
${set_env:+SetEnv${set_env}}
EOF

# sshd refuses to start without its privilege separation directory.
sudo mkdir -p /run/sshd
sudo /usr/sbin/sshd -t
