<h1 align="center">PiG Roam</h1>

<p align="center">
  Go-native desktop, mobile, and web GUI for PiG in <code>PiG/apps/pig-roam</code>, mirroring upstream Pi Roam (<code>apps/p4</code>) with dynamic harness skins and six-language localization.
</p>

<p align="center">
  <a href="https://github.com/Pi-in-Go/PiG/actions/workflows/pig-roam-ci.yml"><img src="https://github.com/Pi-in-Go/PiG/actions/workflows/pig-roam-ci.yml/badge.svg?branch=main" alt="PiG Roam CI"></a>
  <img src="https://img.shields.io/badge/Go-1.27+-00ADD8" alt="Go: 1.27+">
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-blue" alt="License: MIT"></a>
  <br>
  <a href="https://github.com/earendil-works/pi"><img src="https://img.shields.io/badge/Upstream-Pi%20Roam%20(apps/p4)-8A2BE2" alt="Upstream: Pi Roam (apps/p4)"></a>
  <a href="https://pi-in-go.dev"><img src="https://img.shields.io/badge/PiG-pi--in--go.dev-25c99b" alt="PiG: pi-in-go.dev"></a>
</p>

---

PiG Roam puts your coding agents in one window: start a session, watch it work, answer it, and pick it up again from another screen. It runs on your computer. Open it as a desktop app, in a browser, or from your phone on the same network.

It is the Go version of [Pi Roam](https://github.com/earendil-works/pi) and works with the [`pig`](https://pi-in-go.dev) agent.

## Install

**macOS and Linux** (also Android in Termux):

```sh
curl -fsSL https://raw.githubusercontent.com/Pi-in-Go/PiG/main/apps/pig-roam/install.sh | sh
```

**Windows**, in PowerShell:

```powershell
irm https://raw.githubusercontent.com/Pi-in-Go/PiG/main/apps/pig-roam/install.ps1 | iex
```

Or download `pig-roam-<version>-windows-amd64-setup.exe` (or `arm64`) from the [releases page](https://github.com/Pi-in-Go/PiG/releases?q=apps%2Fpig-roam) and run it.

You need nothing else first. PiG Roam runs on Node.js and the `pig` agent. The installer fetches each one only when your computer does not have it. Every download is checked before it is used, and nothing needs administrator rights.

## Start

Open **PiG Roam** from your applications, or run:

```sh
pig-roam
```

Then pick a model provider, sign in or paste a key, and choose **Coding** to start a session.

On a server without a screen, `pig-roam start` runs it in the background and prints a link to open in a browser.

## Guides

- [Using PiG Roam](docs/guide.md): sign-in, phones and other computers, updating, your data, and what to do when something is wrong
- [Plugins](docs/plugins.md), including [Memory, Scheduling and Webhooks](docs/plugins.md#memory-scheduling-and-webhooks), and [writing your own](docs/plugin-authoring.md)
- [Skins](docs/skin-shell-api.md)
- [How it differs from Pi Roam](docs/parity/DIVERGENCES.md)

## Build from source

You need this only to change PiG Roam itself. It takes Go 1.27 or newer.

```sh
GOWORK=off go build -o dist/pig-roam-cli ./cmd/pig-roam
GOWORK=off go -C cmd/pig-roam-desktop build -o ../../dist/pig-roam .
```

The first is the server and command, the second also opens the desktop window. [Releasing](docs/RELEASING.md) describes the packages.

## Layout

```text
cmd/pig-roam/          CLI, HTTP server, and web UI entry point (pig-roam-cli)
cmd/pig-roam-desktop/  native desktop & mobile shell (mygo WebView, dev.piingo.pigroam)
internal/              Chord runtime, Durable sessions, Things world, i18n (de/ja/zh/ko/es/fr), HTTP API, @pig-roam/* web entry
skins/                 dynamic GUI skins (@pig-roam/skin-*: Hermes, OpenCode, DSH)
scripts/               branding invariant gate (check-branding.py) and parity checker (check-portmap.py)
docs/parity/           canonical PORT_MAP.md, DIVERGENCES.md, inventory (*.jsonl), and handover
```

## Development

```sh
GOWORK=off go test -race -count=1 ./...
make branding-check
make portmap-check
```

## Upstream and license

Mirrors [earendil-works/pi](https://github.com/earendil-works/pi) `apps/p4` (Pi Roam). See [`provenance.json`](provenance.json), [`docs/parity/DIVERGENCES.md`](docs/parity/DIVERGENCES.md), and [`docs/parity/inventory/`](docs/parity/inventory/) for pinned scope and parity status.

## Run a remote coordinator

From apps/pig-roam on the remote machine, set your public origin and start the service.

```sh
export PIG_ROAM_PUBLIC_URL=https://roam.example.org
docker compose up --build -d
docker compose exec coordinator pig-roam owner-link
```

The image includes the PiG agent and Roam server. To build just the image, use `docker build -t pig-roam .`. Compose publishes only 127.0.0.1:8799. Put your authenticated HTTPS proxy on that host and forward the whole origin to this port. Preserve Host and Origin, enable WebSocket upgrades, disable response buffering for event streams and use HTTP/2 on the public side. The proxy must cover API and upgrade requests as well as the UI.

Open the one-use owner link with the public HTTPS origin in place of its local origin. Keep the path and fragment intact. Issue a fresh link for each browser or installed app that asks for one. Roam still uses its own owner session for privileged calls. Remote terminal access stays disabled by default.

On iPad open the site in Safari, choose Share → Add to Home Screen and open it as a web app. On a laptop use the browser's install command. The installed app needs a network connection. Chats and tools run on the coordinator. Set up the provider there. The home and workspace volumes preserve configuration and projects across container replacement. To use a checkout on the node, replace the workspace volume with a bind mount writable by UID 10001.

Start a turn in a saved conversation and switch to another conversation to send another prompt. Reopen a running conversation to follow its output. Follow-up prompts within one conversation still queue. Tap the context meter next to the cache percentage for the conversation breakdown.

### Docker skin selection

From `apps/pig-roam`, choose the initial workspace layout when building the coordinator:

```sh
PIG_ROAM_SKIN=hermes docker compose up -d --build coordinator
```

Use `hermes`, `opencode`, `dsh`, or `default` (stock Roam). For a standalone build use
`docker build --build-arg PIG_ROAM_SKIN=hermes -t pig-roam .`.
The image supplies the selected layout with the stock `pig` agent. Its original
agent's tools and capabilities require that separate harness. The layout is
installed at startup even with an existing home volume. Each browser remembers
its choice under Preferences → Appearance → Skin for that image layout.

### Docker skills and extensions

After a PiG chat starts, open **Global → Settings → Agent tools** to see
the extension tools PiG registered. Each switch applies to subsequent turns
across the coordinator, including scheduled turns. Reopen Settings after
running a turn with a newly installed extension. See the
[extension integration guide](docs/plugin-authoring.md#using-a-pig-extension-in-docker)
for discovery, scope and troubleshooting.

The Docker image includes two PiG extensions for Roam chat. They load from
`/opt/roam-plugins` on each print turn, including with an existing home volume.
No inspector tabs or separate plugin installation are needed.

- Ask “Use ast_grep to find calls matching console.log($MSG) in src.” The
  agent discovers the read-only tool via `tool_search` and runs structural
  searches or YAML scans through `codemode`. The image pins ast-grep 0.43.0.
- Send `/ponytail lite`, `/ponytail full`, `/ponytail ultra`, or `/ponytail off`
  as a chat message. Check with `/ponytail status`. An explicit mode belongs
  to that conversation. `/ponytail default lite` sets the shared default
  for sessions without an override. The initial default is full.
  Try `/ponytail-review HEAD` or `/ponytail-audit` for a one-time workflow.
  Commands run through the configured model and consume a turn.

To test both through the Roam chat API with a local model fixture, run
from this directory after building the coordinator:

```sh
docker run --rm --network none --entrypoint node -v "$PWD/scripts/install/plugins.test.mjs:/test.mjs:ro" "$(docker compose images -q coordinator)" --test /test.mjs
```

Set `PIG_ROAM_SKILLS` and `PIG_ROAM_EXTENSIONS` to install skills and PiG packages into the coordinator at startup. In `apps/pig-roam/.env` or the environment before `docker compose up`:

```sh
PIG_ROAM_SKILLS='danyuchn/asd-ste100-skill obra/superpowers'
PIG_ROAM_EXTENSIONS='git:github.com/DietrichGebert/ponytail'
```

`PIG_ROAM_SKILLS` holds package names for `npx skills add`. The container installs each skill globally into `~/.agents/skills`, where PiG finds user skills. `PIG_ROAM_EXTENSIONS` holds package sources for `pig install`, such as `git:` or `npm:` sources. Separate entries with spaces or commas. The container installs them once for each change of the two values, and retries an entry that fails on the next start. The home volume keeps the installed files. For a standalone run, pass both variables with `docker run -e`.
