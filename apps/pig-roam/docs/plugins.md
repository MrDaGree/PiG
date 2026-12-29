# PiG Roam Plugins

PiG Roam's web UI and backend extensions are assembled from plugins compiled at runtime by esbuild through Chord.

- **Built-in plugins** live under `<dataDir>/builtin-plugins/`.
- **User plugins** live under `<dataDir>/plugins/` (default `~/.pig-roam/default/plugins/`).

Plugins written for upstream's page import `@earendil-works/pi-roam/v1` (earlier `@earendil-works/p4/v1`) and most draw with React. The page part of such a plugin runs here without changes, as far as it uses what this app serves:

- Commands, page holds, translations and parts beside, in the footer of and under the message box work.
- Parts that replace or sit in other places of the page (an answer's foot, file viewers, settings, a session's side) are not drawn yet.
- A server or session part that imports from `@earendil-works` does not start.

The page loads upstream's library, with React, only while such a plugin is on. It is a separate file, so a page without these plugins has none of it. Like every plugin, one of these runs with your access once it is on: turn on only what you trust.

A new plugin for this app imports from `@pig-roam/app/v1` and `@pig-roam/app/v1/web` and draws with DOM calls.

## Memory, Scheduling and Webhooks

These optional plugins run on the Roam coordinator with Node 24 and the PiG harness. From the repository root, install any subset into the instance data directory. For the default instance run

```sh
node apps/pig-roam/plugins/install.mjs ~/.pig-roam/default memory scheduling webhooks
```

Choose **Apply** in Roam's plugin manager or restart the coordinator. As an owner, use **Open Memory**, **Open Scheduling** or **Open Webhooks** in the command palette. Re-running the installer replaces the package code. Plugin state lives separately under the instance’s `plugin-data/` directory. Back up the entire instance to keep conversations, vault secrets, admission records and plugin data together.

| Plugin | First use |
| --- | --- |
| Memory | Choose **Start private chat** and ask PiG to remember a preference or a workspace fact. Start another private chat to use it. The inspector lets you review, correct and forget individual entries or clear a store. Each conversation takes a snapshot on its first private turn. |
| Scheduling | Name a job, enter its workspace and instruction, and choose a five-field numeric cron expression with an IANA time zone or a whole-minute heartbeat. Preview the next three occurrences, save, then use **Run now** to try it immediately. The coordinator must be running for unattended execution. |
| Webhooks | Capture a test delivery or name a route, choose its authentication method, and list the scalar payload fields to send to PiG. An optional exact string filter limits which events start runs. Forward HTTPS requests for `/webhooks/<route-name>` to the plugin listener. |

For each job or webhook route choose **Use an existing session**, **Create once and reuse**, or **New every run**. Fresh sessions are the default. Selecting an ordinary existing session asks the owner to make it private. A deleted bound session produces an error in history. An uncertain turn after a crash is marked interrupted. Reused sessions carry their existing transcript. Automated turns receive only the selected read-only tools, with an empty grant by default.

The webhook listener defaults to `127.0.0.1:8644`. Set `PIG_ROAM_WEBHOOK_PORT` to change the port. For a container with a host-side TLS proxy, set `PIG_ROAM_WEBHOOK_HOST=0.0.0.0` inside the container and publish `127.0.0.1:8644:8644`. Configure the sender for JSON and the same signing secret. A first accepted delivery returns HTTP 202 with a receipt. Repeated delivery IDs or identical signed bodies on that route return the same receipt for seven days, so byte-identical events coalesce. **Refresh history** shows execution status and links to admitted sessions.

**Inspect an unknown sender.** Open **Webhooks → Start capture** and copy the capture path. Append it to the externally reachable HTTPS origin that forwards to the webhook listener, paste that URL into your service, and trigger a test. Choose **Show deliveries** to see the request method, header names and values, query parameter names, content type and body. Credential-like header values are masked. The last five requests are kept in memory for ten minutes, with a 16 KiB body preview per request. Binary previews use base64. **Clear capture** erases the samples and closes the URL. Capture accepts arbitrary body formats and never starts a session.

**Enable live deliveries.** Select the authentication your sender supports. GitHub uses its signature, event and delivery headers. **Bearer token** reads the shared secret from `Authorization: Bearer …`. **Token in a custom header** uses the exact secret value from the named header. If the service only lets you set a URL, select **Secret in webhook URL**, generate a random URL-safe secret of 24–128 characters, and configure `/webhooks/<route>/<secret>` on the sender. Treat the entire URL as a credential and redact it from proxy access logs. For each generic mode, choose JSON or URL-encoded forms to project selected fields, or raw UTF-8 text to pass a text or XML body as the `body` field. Identical bodies share one receipt. A provider-specific signature requires its own verifier.

For a separate local forwarding example, see the [FastAPI relay](../examples/webhooks/README.md).

See the [per-plugin specifications](plugin-plans/README.md) for the destination and recovery contracts.

## Directory Layout

Each plugin is a directory containing `package.json` plus one or more entrypoints:

```text
my-plugin/
  package.json   # Required: { "name": "@scope/my-plugin", "type": "module", "private": true }
  web.ts         # Optional browser UI facet (imports "@pig-roam/app/v1/web")
  server.ts      # Optional server facet (imports "@pig-roam/app/v1")
  harness.json   # Optional harness manifest (binds a local CLI binary)
  assets/        # Optional static files served at /plugins/<pluginName>/assets/*
```
## Browser Plugin API (`@pig-roam/app/v1/web`)

A `web.ts` file exports `default defineFacet((host) => { ... })`. Returning a cleanup function disposes registrations on hot reload or removal.

Common helpers:

- `registerView({ id, slot, title, order?, render })` — contribute a view to `chrome`, `layout`, `home`, `sidebar`, `main`, `inspector`, `transcript`, or `composer`. On Home and Coding, `chrome` stands in the title bar and `layout` under the page, `home` under Home, `sidebar` over the sidebar's foot, `main` under what Coding starts, `transcript` over the chat and `composer` under its message field; `inspector` is a view of its own, in the inspector and in Search. A view goes, its cleanup run, when its plugin does.
- `registerTheme(tokens)` — override CSS custom properties on `:root`.
- `registerPaletteAction({ id, label, category, shortcut?, keywords?, run })` — add an entry to the `Cmd+K` command palette.
- `registerSkin(spec)` — register a replaceable UI skin:
  - `id`, `label`, `description?`, `harnessId?`
  - `tokens?: { dark?: Record<string, string>; light?: Record<string, string> }`
  - `css?: string` (adopted via constructable `CSSStyleSheet` with CSP nonce fallback)
  - `slots?: Partial<Record<SlotName, (el, ctx) => void | (() => void)>>`
  - `routes?: Array<{ id, label, render }>`
- `listSkins()`, `getActiveSkin()`, `setActiveSkin(id | null)` — inspect or switch the active skin (persisted in `localStorage`).
- `renderBrandMark(container?, opts?)` — render PiG's brand mark. If a skin replaces `chrome` without calling `renderBrandMark`, PiG Roam keeps the brand mark visible automatically.
- `shell.pluginAssetUrl(pluginName, assetPath)` — build `/plugins/<pluginName>/assets/<assetPath>` URLs for fonts, images, and license files shipped under `<pluginDir>/assets/`.

For the full skin shell state, interactive approval/clarify/form actions, structured transcript fields, session mutation actions, and `--isolated-root` usage, see [docs/skin-shell-api.md](./skin-shell-api.md).
## Harness Manifest (`harness.json`)

A plugin directory may include `harness.json` to expose an installed CLI binary to `/api/fleet` and `/api/chat/stream`:

```json
{
  "id": "pig-example-skin",
  "label": "Example Skin Harness",
  "binary": "pig-example-skin",
  "args": ["--skin-example"],
  "description": "Optional description",
  "capabilities": ["cli", "json-stream"],
  "accent": "#38bdf8"
}
```

- `id`, `label`, and `binary` (bare executable name, no path separators) are required.
- Invalid manifests are reported in `GET /api/plugins` (`status: "error"`, `harnessError`) without failing the server.
- When an active skin declares `harnessId`, PiG Roam selects that harness if installed, or displays which harness is missing and keeps the current one.

## Installing and Applying an Example

Copy one of the checked-in examples into your instance's `plugins/` directory and apply:

```bash
cp -R examples/plugins/hello ~/.pig-roam/default/plugins/hello
pig-roam apply
```

Remove the directory and run `pig-roam apply` again to unload it cleanly. See:

- `examples/plugins/hello/` — view, theme tokens, and palette action.
- `examples/plugins/skin-example/` — skin replacing `chrome` and `layout`, extra route, and `harness.json`.
