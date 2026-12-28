# Authoring a PiG Roam Plugin

## Using a PiG extension in Docker

For an extension that already calls `pi.registerTool`, keep its existing PiG
entry point, parameters, execution code and tests. Install it through
`PIG_ROAM_EXTENSIONS` as described in the [Docker instructions](../README.md#docker-skills-and-extensions).
The coordinator also discovers ordinary PiG extensions in its agent directory.

1. Start a chat turn using the PiG harness. This loads the same extensions
   that will answer the request.
2. Open **Global → Settings → Agent tools** as the owner. Each extension
   tool shows its registered name, the source entry, exposure and description.
3. Turn a tool off. In a fresh turn, check that the model cannot invoke it.
   Turn it back on and repeat the request.

Use the lightest integration that fits the feature.

| Feature | Integration |
| --- | --- |
| Callable agent tool | Use PiG registration. Roam reads the tool automatically. |
| Commands or prompt hooks | Keep the PiG extension. For example, Ponytail responds to `/ponytail status` and supplies instructions. Only callable tools get switches. |
| Dedicated controls or result rendering | Add a companion web facet for the UI. Keep execution in the existing extension. |
| Live grants, a Thing or session worker state | Use the native Roam harness and Things mechanisms. Verify the feature through the active chat path. |

### How the tool switches work

The Docker launcher loads [a reporting extension](../plugins/tool-inventory.mjs)
on PiG print turns. At session start it reads `pi.getAllTools()` and atomically
replaces `extension-tools.json` in the coordinator data directory. It records
display metadata only. Opening Settings reads that snapshot without starting
an agent or loading project code. Before the first turn the list can be empty.
The last reporting session determines the displayed inventory. Projects with
different extensions can therefore show different lists on successive turns.

The owner-only `GET /api/tools` returns fixed tool switches in `ticks` and
discovered tools in `extensions`. To change a single registration the UI
sends `PUT /api/tools` with a body like the following.

```json
{"extension":{"name":"ast_grep","enabled":false}}
```

Roam stores disabled registrations alongside the existing switches in
`tools_policy.json`. It passes their names to PiG through `--exclude-tools`
on the next run. Disabled rows retain their last description so the owner can
restore them even while PiG omits them from discovery. A switch follows the
tool name across workspaces and package updates. It leaves running turns,
other tools, commands and hooks alone. Use installation controls to manage
which extension code can load. A tool switch cannot sandbox an extension or
prevent equivalent operations through other tools such as Bash.

The reporting extension preserves PiG's exposure. For example, the bundled
`ast_grep` uses `codemode`. It can be found with `tool_search` and called from
a script. Direct tools remain direct. Built-ins and MCP use their existing
controls. The bridge accepts literal names up to 128 characters containing
letters, digits, underscores, dots or hyphens, so a switch cannot inject a
wildcard or multiple names into the CLI filter.

The [container test](../scripts/install/plugins.test.mjs) signs in to a real
Roam server with a local model fixture. It exercises a plain TypeScript
extension and a codemode tool, including exclusion, restoration and actual
tool execution. Run it with the command in the Docker instructions.

## Native web plugins

A PiG Roam plugin is a directory inside your instance's `plugins/` folder (default `~/.pig-roam/default/plugins/`, or `<isolatedRoot>/data/default/plugins/` when using `--isolated-root`).

## 1. File Layout

```text
my-plugin/
  package.json   # Required: { "name": "@acme/my-plugin", "version": "0.1.0", "type": "module", "private": true }
  web.ts         # Browser UI facet importing "@pig-roam/app/v1/web"
  assets/        # Optional static files served at /plugins/@acme/my-plugin/assets/*
```

## 2. Example `web.ts`

```ts
import { defineFacet, registerView, registerPaletteAction, getShell } from "@pig-roam/app/v1/web";

export default defineFacet(() => {
  const sh = getShell();

  // 1. Top-level / inspector view
  const dView = registerView({
    id: "acme.panel",
    slot: "inspector",
    title: "Acme Panel",
    render(el) {
      el.textContent = "Hello from Acme";
    },
  });

  // 2. Sidebar section
  const dSide = sh.registerSessionSidebarExt({
    id: "acme.sidebar",
    order: 50,
    renderFooter(el) {
      el.textContent = "Acme sidebar footer";
    },
  });

  // 3. Custom transcript entry renderer
  const dEntry = sh.registerEntryRenderer({
    kind: "acme.note",
    render(el, entry) {
      el.textContent = String(entry?.text || "");
    },
  });

  // 4. Command palette action (Cmd+K / Ctrl+K)
  const dCmd = registerPaletteAction({
    id: "acme.command",
    label: "Run Acme Action",
    category: "Acme",
    run() {
      sh.setRoute("coding");
    },
  });

  // 5. Session setting control
  const dSet = sh.registerTranscriptHeaderExt({
    id: "acme.setting",
    renderSettings(el) {
      el.textContent = "Acme setting";
    },
  });

  // Return cleanup so hot reload and removal leave no stale UI
  return () => {
    dView();
    dSide();
    dEntry();
    dCmd();
    dSet();
  };
});
```

## 3. Apply, Hot Reload, Rollback & Remove

- **Load without restart**: click **Plugins · Apply** in the top bar or run `POST /api/plugins/apply` (or `pig-roam apply`).
- **Hot reload**: edit `web.ts` and run Apply again; Chord compiles a new content-hashed bundle and swaps it live.
- **Fault isolation**: syntax or build errors fail the apply and report the error in `/api/plugins` without taking down the server; runtime render errors in a view are caught in a `role="alert"` error box with collapsible details.
- **Remove**: delete the plugin directory and run Apply again to restore the stock UI.
