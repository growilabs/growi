# GROWI devcontainer

## Logging in over SSH

Use this to work in the devcontainer without VS Code, for example from [Orca](https://github.com/stablyai/orca).
The container opens no port: your SSH client starts an SSH server inside the container through `docker exec` for each connection.

Tested with Docker on a remote Linux host. Docker on macOS and Windows + WSL2 has not been tested yet.

"Docker host" is the machine that runs Docker. "Client" is the machine you connect from. They can be the same machine.

### 1. Start the devcontainer (docker host)

Clone [growi-docker-compose](https://github.com/growilabs/growi-docker-compose) next to your growi clone, then run:

```bash
npm install -g @devcontainers/cli
devcontainer up --workspace-folder <path to growi> --config <path to growi>/.devcontainer/app/devcontainer.json
docker ps --filter name=devcontainer-app-1
```

The container name comes from the clone directory name (`growi_devcontainer-app-1` for `growi`).
If you already have a container, add `--remove-existing-container`. Files that exist only inside the container are lost.

### 2. Register your public key (docker host)

Append your public key to `~/.growi-devcontainer/ssh/authorized_keys`. It takes effect immediately and survives rebuilds.

```bash
cat <your public key>.pub >> ~/.growi-devcontainer/ssh/authorized_keys
```

### 3. Configure SSH (client)

Add this to `~/.ssh/config`, keeping only the `ProxyCommand` line for your setup:

```sshconfig
Host growi-dev
  HostName growi-dev
  User vscode
  # Docker on a remote Linux host
  ProxyCommand ssh <docker host> docker exec -i -u root growi_devcontainer-app-1 /usr/sbin/sshd -i
  # Docker on this machine (macOS / Linux)
  ProxyCommand docker exec -i -u root growi_devcontainer-app-1 /usr/sbin/sshd -i
  # Windows + WSL2
  ProxyCommand wsl.exe -e docker exec -i -u root growi_devcontainer-app-1 /usr/sbin/sshd -i
```

Check it with `ssh growi-dev`. Do not set `RemoteCommand`; it breaks Orca and `sftp`.

### 4. Register in Orca (client)

1. In **Settings → SSH**, choose **Add Target**, pick `growi-dev` from your OpenSSH config, then **Test** and **Save**.
2. Add `/workspace/growi` as a project.

Worktrees in Orca's default location (`/home/vscode/orca/workspaces`) are stored in a volume and survive rebuilds.
