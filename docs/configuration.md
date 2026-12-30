# Usage

> Operator docs. Start with the [README](../README.md) for the product overview.

```bash
collabmd [directory] [options]
```

### Arguments

| Argument | Description |
|----------|-------------|
| `directory` | Path to the vault directory (default: current directory) |

### Options

| Option | Description | Default |
|--------|-------------|---------|
| `-p, --port` | Port to listen on | `PORT`, otherwise `1234` |
| `--host` | Host to bind to | `127.0.0.1` |
| `--auth` | Auth strategy: `none`, `password`, `oidc` | `none` |
| `--auth-password` | Password for `--auth password` | generated per run |
| `--local-plantuml` | Start the bundled local docker-compose PlantUML service | off |
| `--local-structurizr` | Start the bundled local Structurizr renderer | off |
| `--no-tunnel` | Don't start Cloudflare Tunnel | tunnel on |
| `-v, --version` | Show version | |
| `-h, --help` | Show help | |

### Examples

```bash
# Serve the current directory locally
collabmd --no-tunnel

# Serve a specific vault locally
collabmd ~/my-vault --no-tunnel

# Use a custom port, no tunnel
collabmd --port 3000 --no-tunnel

# Share with collaborators using a generated password
collabmd --auth password

# Require an explicit password
collabmd --auth password --auth-password "shared-secret"

# Use Google OIDC on a stable public domain
PUBLIC_BASE_URL=https://notes.example.com \
AUTH_OIDC_CLIENT_ID=your-google-client-id \
AUTH_OIDC_CLIENT_SECRET=your-google-client-secret \
collabmd --auth oidc --no-tunnel

# Use the local docker-compose PlantUML service
collabmd --local-plantuml

# Use the local Structurizr renderer for .dsl workspaces
collabmd --local-structurizr

# Serve an Obsidian vault
collabmd ~/Documents/Obsidian/MyVault
```


## Environment variables

Nothing is unconditionally required: with no env vars set, CollabMD boots with defaults. Requirements below are conditional on the feature that needs them.

Copy the example file:

```bash
cp .env.example .env
```


### Common setups

Multi-vault with one git-backed vault (full walkthrough: [Deployment](deployment.md)):

```bash
COLLABMD_VAULTS="docs=/data/docs, notes=/data/notes"
COLLABMD_GIT_REPO_URL_DOCS=git@github.com:your-org/docs.git
COLLABMD_GIT_SSH_PRIVATE_KEY_FILE=/run/secrets/collabmd_git_key
```

Google OIDC (all three, or startup refuses; full walkthrough: [Auth and access](auth-and-access.md)):

```bash
AUTH_STRATEGY=oidc
PUBLIC_BASE_URL=https://notes.example.com
AUTH_OIDC_CLIENT_ID=your-google-client-id
AUTH_OIDC_CLIENT_SECRET=your-google-client-secret
```

Single private repo bootstrap in Docker:

```bash
COLLABMD_GIT_REPO_URL=git@github.com:your-org/your-private-vault.git
COLLABMD_GIT_SSH_PRIVATE_KEY_B64="$(base64 < ~/.ssh/id_ed25519 | tr -d '\n')"
```

### Security notes

- No auth is the default, and no-auth means anonymous write access to the vault. Treat the URL as write access unless `AUTH_STRATEGY` is `password` or `oidc`, and never expose an unauthenticated instance beyond localhost.
- Keep secrets out of shell history, images, and chat logs: prefer the `_FILE` variants (`COLLABMD_GIT_SSH_PRIVATE_KEY_FILE`, `COLLABMD_GITHUB_APP_PRIVATE_KEY_FILE`) mounted from a secret store over inline values.
- `AUTH_PASSWORD` and `AUTH_SESSION_SECRET` are generated per run when unset, so restarts rotate them. Set both explicitly for stable multi-restart deployments.
- Without `COLLABMD_GIT_SSH_KNOWN_HOSTS_FILE`, SSH falls back to `StrictHostKeyChecking=accept-new`. Set it for untrusted networks.
- Diagram sources are sent to the configured renderers. The defaults for PlantUML (`plantuml.com`) and draw.io (`embed.diagrams.net`) are public services; self-host both for sensitive content.
- Keep `COLLABMD_STRUCTURIZR_TRUSTED_EXECUTABLE_DSL` at `false` for untrusted vaults; `!script` and `!plugin` directives execute code.
- `AUTH_SESSION_MAX_AGE_MS` lengthens the window a stolen session cookie stays valid; leave it unset unless persistence across restarts is needed.
### Server

| Variable | Description | Default | Required |
|----------|-------------|---------|----------|
| `HOST` | Bind host | `127.0.0.1` (dev), `0.0.0.0` (prod) | No |
| `PORT` | HTTP + WebSocket port | `1234` | No |
| `BASE_PATH` | URL path prefix for subpath deployments | | No |

### Vaults

See [Multi-vault](#multi-vault) below for the `COLLABMD_VAULTS` format and per-vault git remotes.

| Variable | Description | Default | Required |
|----------|-------------|---------|----------|
| `COLLABMD_VAULT_DIR` | Vault directory path | CLI: current directory, server entrypoint: `data/vault`, Docker: `/data` | No |
| `COLLABMD_VAULTS` | Multi-vault list (`id=path`, comma-separated; bare paths use the folder name). An explicit CLI directory wins. | | No |
| `COLLABMD_VAULT_NAME_<VAULT_ID>` | Display name; uppercase the ID and replace punctuation with `_`, as for per-vault git remotes | Vault ID | No |
| `COLLABMD_VAULT_DISCOVERY` | Discover immediate subfolders: `all` or `marked` (requires `.collabmd`). Explicit list or CLI directory wins. | Disabled | No |
| `COLLABMD_VAULT_DASHBOARD` | Show the vault chooser at the root URL when multiple vaults are configured (self-hosted only) | `false` | No |
| `COLLABMD_FILE_WATCHER_ENABLED` | Watch the vault directory for external filesystem changes; set to `false` to disable | `true` | No |
| `COLLABMD_GIT_ENABLED` | Enable or disable git integration in the UI and API | `true` | No |
| `COLLABMD_GIT_REPO_URL` | Remote git repository used to bootstrap the vault checkout | | Only to bootstrap from a remote |
| `COLLABMD_GIT_REPO_URL_<VAULT_ID>` | Per-vault remote; id uppercased with non-alphanumerics as `_`. Wins over the shared URL for that vault; the shared URL stays the primary vault's fallback. | | Only to bootstrap that vault from a remote |
| `COLLABMD_GIT_SSH_PRIVATE_KEY_FILE` | SSH private key file path for remote git auth; preferred over base64 input | | Yes, when any vault bootstraps from a remote (unless key is inline) |
| `COLLABMD_GIT_SSH_PRIVATE_KEY_B64` | Base64-encoded SSH private key used when no key file path is provided | | Yes, when any vault bootstraps from a remote (unless key file is set) |
| `COLLABMD_GIT_SSH_KNOWN_HOSTS_FILE` | Optional `known_hosts` file path for strict SSH host verification | accept-new | No |
| `COLLABMD_GIT_USER_NAME` | Fallback git author/committer name for in-app commits when OIDC is not active | | No |
| `COLLABMD_GIT_USER_EMAIL` | Fallback git author/committer email for in-app commits when OIDC is not active | | No |
| `COLLABMD_GIT_AUTHOR_NAME_FROM_USER` | `true` uses each user's typed display name as the git author/committer name for in-app commits when OIDC is not active; autogenerated guest names (e.g. `Leo`) are ignored and the fallback identity is kept. The commit email is unchanged. | `false` | No |

### Auth

| Variable | Description | Default | Required |
|----------|-------------|---------|----------|
| `AUTH_STRATEGY` | Auth strategy: `none`, `password`, `oidc` | `none` | No |
| `AUTH_PASSWORD` | Shared password for `AUTH_STRATEGY=password` | generated per run | No |
| `AUTH_SESSION_COOKIE_NAME` | Session cookie name | `collabmd_auth` | No |
| `AUTH_SESSION_SECRET` | Cookie signing secret | generated per run | No |
| `AUTH_SESSION_MAX_AGE_MS` | Optional auth session lifetime in milliseconds; when set, cookies persist until that expiry | | No |
| `PUBLIC_BASE_URL` | Stable public app origin required for `AUTH_STRATEGY=oidc` | | Yes, with `oidc` |
| `AUTH_OIDC_CLIENT_ID` | Google OAuth client ID used for `AUTH_STRATEGY=oidc` | | Yes, with `oidc` |
| `AUTH_OIDC_CLIENT_SECRET` | Google OAuth client secret used for `AUTH_STRATEGY=oidc` | | Yes, with `oidc` |
| `AUTH_OIDC_ALLOWED_EMAILS` | Comma-separated exact email allowlist for `AUTH_STRATEGY=oidc` | | No |
| `AUTH_OIDC_ALLOWED_DOMAINS` | Comma-separated email domain allowlist for `AUTH_STRATEGY=oidc` | | No |
| `AUTH_OIDC_ISSUER_URL` | OIDC issuer URL override | `https://accounts.google.com` | No |
| `AUTH_OIDC_FLOW_COOKIE_NAME` | Signed cookie name for the OIDC login state flow | `collabmd_auth_flow` | No |

### Hosted workspace

| Variable | Description | Default | Required |
|----------|-------------|---------|----------|
| `COLLABMD_HOSTED_ENABLED` | Enable single-tenant hosted workspace mode; requires `AUTH_STRATEGY=oidc` | `false` | No |
| `COLLABMD_HOSTED_METADATA_DB_PATH` | SQLite database path for hosted workspace metadata | `<vault>/.collabmd/hosted.sqlite` | No |
| `COLLABMD_HOSTED_CLAIM_EMAIL` | Verified Google email allowed to claim the first Team Admin role | | Yes, to claim the workspace |
| `COLLABMD_HOSTED_CLAIM_TOKEN` | One-time token required for the first workspace claim | | Yes, to claim the workspace |
| `COLLABMD_GITHUB_APP_ID` | GitHub App ID used for hosted vault-source setup | | Yes, for GitHub vault-source setup |
| `COLLABMD_GITHUB_APP_SLUG` | GitHub App slug used to build the installation setup URL | | Yes, for GitHub vault-source setup |
| `COLLABMD_GITHUB_APP_PRIVATE_KEY` | GitHub App private key; `\n` escapes are converted to newlines | | Yes, for GitHub setup (unless key file is set) |
| `COLLABMD_GITHUB_APP_PRIVATE_KEY_FILE` | File path for the GitHub App private key; used when direct key input is not set | | Yes, for GitHub setup (unless inline key is set) |
| `COLLABMD_GITHUB_API_BASE_URL` | GitHub API base URL for hosted vault-source setup | `https://api.github.com` | No |
| `COLLABMD_GITHUB_HTML_BASE_URL` | GitHub web base URL for installation setup | `https://github.com` | No |
| `COLLABMD_GITHUB_SETUP_FLOW_COOKIE_NAME` | Signed cookie name for the GitHub App setup callback flow | `collabmd_github_setup_flow` | No |

### Agent access

| Variable | Description | Default | Required |
|----------|-------------|---------|----------|
| `COLLABMD_AGENT_ACCESS_ENABLED` | Enable scoped MCP Agent Access | `false` | No |
| `COLLABMD_AGENT_ALLOWED_HOSTS` | Extra comma-separated MCP hostnames accepted for password/OIDC and browser-origin requests | | No |
| `COLLABMD_AGENT_REQUESTS_PER_MINUTE` | Maximum MCP tool calls per managed connection or anonymous client address each minute | `120` | No |
| `COLLABMD_AGENT_CONNECTION_TTL_MS` | Managed Agent Connection lifetime in milliseconds | `2592000000` | No |
| `COLLABMD_AGENT_METADATA_DB_PATH` | SQLite path for managed Agent Connections | `<vault>/.collabmd/agent-access.sqlite` | No |

### Diagrams

| Variable | Description | Default | Required |
|----------|-------------|---------|----------|
| `PLANTUML_SERVER_URL` | Upstream PlantUML server base URL used for server-side SVG rendering | `https://www.plantuml.com/plantuml` | No |
| `STRUCTURIZR_SERVER_URL` | Structurizr Local-compatible sidecar base URL used for `.dsl` previews | disabled | No |
| `COLLABMD_STRUCTURIZR_MIRROR_DIR` | Writable disposable mirror directory passed to Structurizr | `<vault>/.collabmd/structurizr` | No |
| `COLLABMD_STRUCTURIZR_TRUSTED_EXECUTABLE_DSL` | Allow Structurizr `!script` and `!plugin` directives; keep false for untrusted vaults | `false` | No |
| `COLLABMD_DRAWIO_BASE_URL` | diagrams.net base URL used for `.drawio` viewing and editing | `https://embed.diagrams.net` | No |
| `COLLABMD_WIKI_LINK_AUTO_CREATE` | Create missing markdown files when clicking unresolved wiki-links; set to `false` to disable | `true` | No |

### Search and uploads

| Variable | Description | Default | Required |
|----------|-------------|---------|----------|
| `COLLABMD_SEARCH_MAX_FILE_SIZE` | Maximum size of each file considered by global text search; supports bytes or `K`, `M`, and `G` suffixes | `1M` | No |
| `COLLABMD_SEARCH_MAX_BUFFER_BYTES` | Maximum output buffer per ripgrep invocation | `2097152` | No |
| `COLLABMD_MAX_PDF_UPLOAD_BYTES` | Maximum size of a PDF upload in bytes; other uploads remain limited to the default 8 MiB request-body limit | `52428800` | No |
| `COLLABMD_MAX_ARCHIVE_ENTRIES` | Maximum number of files/directories allowed in a single ZIP directory download | `10000` | No |
| `COLLABMD_MAX_BASE_QUERY_ROWS` | Maximum rows returned by a single Base query | `5000` | No |
| `COLLABMD_MAX_DOWNLOAD_FILE_BYTES` | Maximum file size in bytes for single-file downloads and image attachments | `268435456` | No |
| `COLLABMD_MAX_INITIAL_SYNC_BYTES` | Maximum initial Yjs sync payload size in bytes | `16777216` | No |

The server runs up to two content searches at once across all vaults and queues
up to eight more. Cancelling a queued search frees its place. When the queue
is full, exact text search returns HTTP 429. The quick switcher’s All tab
continues showing filename and heading matches and flags unavailable content.

Multi-keyword search collects paths in one combined scan. When a common word
fills the candidate list, one additional scan can narrow it by a missing word.
Each file must match all terms across its path and content. The server ranks
up to twice the requested file limit (100 candidates by default) and reports
partial results if the candidate or output limit is reached.

### Realtime and timeouts

| Variable | Description | Default | Required |
|----------|-------------|---------|----------|
| `WS_BASE_PATH` | WebSocket base path | `/ws` | No |
| `PUBLIC_WS_BASE_URL` | Public WebSocket URL override for reverse proxies | | No |
| `HTTP_KEEP_ALIVE_TIMEOUT_MS` | Keep-alive timeout | `5000` | No |
| `HTTP_HEADERS_TIMEOUT_MS` | Header read timeout | `60000` | No |
| `HTTP_REQUEST_TIMEOUT_MS` | Request timeout | `30000` | No |
| `WS_HEARTBEAT_INTERVAL_MS` | Heartbeat interval for evicting dead clients | `30000` | No |
| `WS_ROOM_IDLE_GRACE_MS` | Delay before closing empty collaboration rooms to disk | `60000` | No |
| `WS_MAX_BUFFERED_AMOUNT_BYTES` | Max outbound buffer per WebSocket | `16777216` | No |
| `WS_MAX_PAYLOAD_BYTES` | Max inbound WebSocket frame | `16777216` | No |

### Tunnel

| Variable | Description | Default | Required |
|----------|-------------|---------|----------|
| `CLOUDFLARED_BIN` | `cloudflared` binary path | `cloudflared` | No |
| `TUNNEL_TARGET_HOST` | Tunnel target host | `127.0.0.1` | No |
| `TUNNEL_TARGET_PORT` | Tunnel target port | `1234` | No |
| `TUNNEL_TARGET_URL` | Full tunnel target URL override | | No |
| `CLOUDFLARED_EXTRA_ARGS` | Extra `cloudflared` flags | | No |

### Multi-vault

Use display names without changing vault IDs or existing links:

```bash
COLLABMD_VAULTS="cool-project=/data/cool-project, notes=/data/notes"
COLLABMD_VAULT_NAME_COOL_PROJECT="Cool project"
COLLABMD_VAULT_DASHBOARD=true
```

The switcher popup searches names and IDs, including fuzzy matches; press Enter
to open the first match. The optional dashboard lets collaborators choose a vault
before the editor starts. Direct vault/file links bypass it, and it is disabled
for hosted workspaces. Without the dashboard, remembered-vault behavior remains.

To discover vaults at startup, omit `COLLABMD_VAULTS`, set
`COLLABMD_VAULT_DISCOVERY=marked`, and set `COLLABMD_VAULT_DIR` to the parent
directory (defaults to the current directory for discovery). `marked` includes
only immediate subfolders containing a real `.collabmd` directory (create it with
`mkdir .collabmd`; this directory also holds collaboration sidecars);
`all` includes every immediate non-hidden directory. Symlinked folders are skipped.
Folder names become vault IDs and must use letters, numbers, `.`, `_`, or `-`,
starting with a letter or number; use an explicit list to map other folder names.
Results are sorted by folder name; no matches fail startup rather than serving
the parent. Restart to discover additions. A positional CLI directory always
serves that one vault, and an explicit vault list takes precedence over discovery.
All discovered vaults share the configured authentication, just like listed vaults.

Vault APIs live at `/api/v/:vaultId/...` and realtime rooms at `/ws/v/:vaultId/:file`; unprefixed paths keep serving the first vault. With more than one vault the sidebar shows a vault switcher that reloads the workspace into the chosen vault (the open-file hash is preserved). Files, search, git status/commit, and git remote bootstrap (via `COLLABMD_GIT_REPO_URL_<VAULT_ID>`) are per-vault. Same auth and SSH key for every vault; agent, hosted, and Structurizr stay on the first vault. A primary-vault file literally at `v/<vaultId>/...` is shadowed by vault routing.


Open a vault directly with `http://host/?vault=obsidian`, using its configured ID.
Open a note with `http://host/?vault=obsidian&file=notes/example.md` (use `&`,
not a second `?`). The app normalizes file queries to the existing
`?vault=obsidian#file=notes%2Fexample.md` format; an existing hash route takes
precedence. Include the deployment base path when configured, for example
`http://host/docs/?vault=obsidian`.

The URL vault takes precedence over the remembered selection. Missing or unknown
IDs fall back to the remembered valid vault, then the server default. The selected
vault is written into the URL so links and other open tabs keep their own vault.
Right-click a file and choose **Copy as URL** to copy its full vault-specific link.
