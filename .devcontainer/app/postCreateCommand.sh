#!/bin/bash
set -euo pipefail

# run_step keeps the console to one line per step but still aborts, with the step's
# output, when a step fails.
source "$(dirname "$0")/../scripts/run-step.sh"

# Ownership errors on bind mounts must not stop the setup, hence `|| true`.
run_step "Fixing workspace ownership" sudo chown -R vscode:vscode /workspace || true
# Docker creates the parent of the Orca worktree volume as root
sudo chown vscode:vscode /home/vscode/orca /home/vscode/orca/workspaces

# Instal additional packages
run_step "Updating package index"      sudo apt-get update -q
run_step "Installing additional packages" sudo apt-get install -y --no-install-recommends \
  iputils-ping net-tools dnsutils openssh-server
sudo apt-get clean -y

# Set permissions for shared directory for bulk export
mkdir -p /tmp/page-bulk-export
sudo chown -R vscode:vscode /tmp/page-bulk-export
sudo chmod 700 /tmp/page-bulk-export

run_step "Installing uv"          bash -c 'set -o pipefail; curl -LsSf https://astral.sh/uv/install.sh | sh'
run_step "Installing Claude Code" bash -c 'set -o pipefail; curl -fsSL https://claude.ai/install.sh | bash'

# Setup pnpm. The exports must stay outside run_step: inside it they would not
# reach the rest of this script.
export PNPM_HOME="${PNPM_HOME:-$HOME/.local/share/pnpm}"
export PATH="$PNPM_HOME/bin:$HOME/.local/bin:$PATH"
mkdir -p "$PNPM_HOME"
# Use the Docker volume mounted at /workspace/.pnpm-store (see .devcontainer/compose.yml).
# Without this, pnpm auto-falls-back to <workspace>/.pnpm-store because $HOME
# (overlay FS) and the workspace (bind mount) are on different filesystems.
pnpm config set store-dir /workspace/.pnpm-store

run_step "Installing turbo" pnpm install --global turbo

# Configure SSH login. Runs after the PATH setup so that SSH sessions inherit it.
run_step "Configuring SSH login" bash "$(dirname "$0")/../scripts/setup-sshd.sh"

run_step "Installing dependencies" turbo run bootstrap
run_step "Installing Lefthook"     pnpm lefthook install

cat <<'DONE'

============================================================
  Setup complete. devcontainer is ready to use.
============================================================
DONE
