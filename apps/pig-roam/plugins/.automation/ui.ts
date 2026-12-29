import {
  defineFacet,
  registerView,
  registerPaletteAction,
  registerCodingInspectorTab,
} from "@pig-roam/app/v1/web";

export function panel(id, title, draw) {
  return defineFacet(({ shell }) => {
    const viewId = "roam." + id;
    const removeAction = registerPaletteAction({
      id: viewId + ".open",
      label: "Open " + title,
      category: "Plugins",
      run: () => {
        if (document.querySelector(".roam-frame")) {
          window.dispatchEvent(
            new CustomEvent("pig-roam:panel", { detail: { viewId } }),
          );
        } else {
          shell.setState({ activeInspectorTab: viewId });
          window.dispatchEvent(
            new CustomEvent("pig-roam:open-inspector", {
              detail: { viewId, tab: viewId },
            }),
          );
        }
      },
    });
    function render(el) {
      el.replaceChildren();
      if (shell.getState().isOwner === false) return;
      const status = document.createElement("output");
      const body = document.createElement("section");
      el.append(status, body);
      const context = {
        shell,
        body,
        report(message) {
          status.textContent = message;
        },
        action(request) {
          return shell.apiFetch("/api/plugin-actions/" + id, {
            method: "POST",
            body: JSON.stringify(request),
          });
        },
        button(parent, label, fn) {
          const button = document.createElement("button");
          button.type = "button";
          button.textContent = label;
          button.onclick = async () => {
            button.disabled = true;
            status.textContent = "";
            try {
              await fn();
            } catch (error) {
              status.textContent = error.message;
            } finally {
              button.disabled = false;
            }
          };
          parent.append(button);
          return button;
        },
      };
      Promise.resolve(draw(context)).catch((error) => {
        status.textContent = error.message;
      });
      return () => el.replaceChildren();
    }
    const removeView = registerView({
      id: viewId,
      title,
      slot: "inspector",
      render,
    });
    const removeTab = registerCodingInspectorTab({
      id: viewId,
      label: title,
      render,
    });
    return () => {
      removeTab();
      removeView();
      removeAction();
    };
  });
}

export function field(
  parent,
  label,
  initial = "",
  choices = null,
  type = "text",
) {
  const wrapper = document.createElement("label");
  wrapper.textContent = label + " ";
  const control = document.createElement(
    choices ? "select" : type === "textarea" ? "textarea" : "input",
  );
  if (choices)
    for (const [value, text] of choices) control.add(new Option(text, value));
  else if (type !== "textarea") control.type = type;
  control.value = initial;
  wrapper.append(control);
  parent.append(wrapper, document.createElement("br"));
  return control;
}

export function automationPanel(id, title) {
  return panel(id, title, async ({ shell, body, action, button, report }) => {
    const schedule = id === "scheduling";
    const state = shell.getState();
    const form = document.createElement("section"),
      list = document.createElement("section");
    body.append(form, list);
    const name = field(form, schedule ? "Job name" : "Route name");
    const workspace = field(form, "Workspace", state.cwd);
    const prompt = field(form, "Instructions", "", "", "textarea");
    const destination = field(form, "Session", "fresh", [
      ["fresh", "New every run"],
      ["reuse", "Create once and reuse"],
      ["existing", "Use an existing session"],
    ]);
    const { conversations: sessions } = await shell.apiFetch(
      "/api/durable/conversations",
    );
    const chat = field(form, "Existing session", "", [
      ["", "Choose a session"],
      ...sessions.filter((s) => !s.archived).map((s) => [s.id, s.title]),
    ]);
    const showSession = () => {
      chat.disabled = destination.value !== "existing";
    };
    showSession();
    destination.onchange = showSession;
    const optional = field(form, "Allowed read-only tools (comma-separated)");
    const controls = {};
    if (schedule) {
      controls.trigger = field(form, "Trigger", "cron", [
        ["cron", "Cron"],
        ["heartbeat", "Heartbeat"],
      ]);
      controls.cron = field(form, "Cron", "30 8 * * 1-5");
      controls.zone = field(
        form,
        "Time zone",
        Intl.DateTimeFormat().resolvedOptions().timeZone,
      );
      controls.minutes = field(form, "Heartbeat minutes", "30", null, "number");
    } else {
      const capture = document.createElement("section");
      body.prepend(capture);
      const path = field(capture, "Capture path");
      path.readOnly = true;
      const sampleView = document.createElement("pre");
      const showCapture = async (command) => {
        const result = await action({ action: command });
        path.value = result.path ?? "";
        sampleView.textContent = result.deliveries
          .map((item) => JSON.stringify(item, null, 2))
          .join("\n\n");
        if (command === "capture-start")
          report(
            "Send a test delivery to this path on your webhook listener within 10 minutes.",
          );
      };
      button(capture, "Start capture", () => showCapture("capture-start"));
      button(capture, "Show deliveries", () => showCapture("capture-read"));
      button(capture, "Clear capture", () => showCapture("capture-clear"));
      capture.append(sampleView);
      await showCapture("capture-read");
      controls.auth = field(form, "Authentication", "github", [
        ["github", "GitHub signature"],
        ["bearer", "Bearer token"],
        ["header", "Token in a custom header"],
        ["url", "Secret in webhook URL"],
      ]);
      controls.format = field(form, "Body format", "json", [
        ["json", "JSON object"],
        ["form", "URL-encoded form"],
        ["text", "Raw UTF-8 text (including XML)"],
      ]);
      controls.keyHeader = field(
        form,
        "Shared-secret header name",
        "X-Webhook-Token",
      );
      controls.event = field(form, "GitHub event", "deployment_status");
      controls.auth.onchange = () => {
        controls.format.disabled = controls.auth.value === "github";
        if (controls.format.disabled) controls.format.value = "json";
        controls.keyHeader.disabled = controls.auth.value !== "header";
        controls.event.disabled = controls.auth.value !== "github";
      };
      controls.auth.onchange();
      controls.projection = field(
        form,
        "Payload fields",
        "repository.full_name,deployment.sha,deployment_status.state",
      );
      controls.filterPath = field(form, "Optional filter field");
      controls.filterValue = field(form, "Filter value");
      controls.secret = field(
        form,
        "Webhook secret (set or rotate)",
        "",
        null,
        "password",
      );
    }
    const split = (value) =>
      value
        .split(",")
        .map((x) => x.trim())
        .filter(Boolean);
    function values() {
      const req = {
        id: name.value,
        workspace: workspace.value,
        prompt: prompt.value,
        destination: destination.value,
        conversation: destination.value === "existing" ? chat.value : "",
        tools: split(optional.value),
      };
      for (const [key, input] of Object.entries(controls)) {
        if (key === "secret") continue;
        req[key] =
          key === "projection"
            ? split(input.value)
            : key === "minutes"
              ? Number(input.value)
              : input.value;
      }
      return req;
    }
    if (schedule)
      button(form, "Preview next three", async () => {
        const times = await action({ ...values(), action: "preview" });
        report(
          times
            .map(
              (t) =>
                t +
                " · " +
                new Date(t).toLocaleString(undefined, {
                  timeZone: controls.zone.value,
                }),
            )
            .join(" | "),
        );
      });
    if (!schedule) {
      const sample = field(
        form,
        "Sample body for preview",
        "",
        null,
        "textarea",
      );
      button(form, "Preview event fields", async () => {
        const view = await action({
          ...values(),
          action: "preview",
          sample: sample.value,
        });
        report(
          view.status === "ignored"
            ? "Filtered event"
            : JSON.stringify(view.fields),
        );
      });
    }
    button(form, "Save", async () => {
      const req = values();
      if (destination.value === "existing") {
        const target = sessions.find((s) => s.id === chat.value);
        if (!target || target.cwd !== req.workspace)
          throw new Error("Choose a session in this workspace");
        if (!target.private) {
          if (
            !window.confirm(
              "Keep this session private to owners, including after future project sharing?",
            )
          )
            return;
          await shell.apiFetch(
            "/api/durable/conversations/" + target.id + "/private",
            { method: "POST", body: "{}" },
          );
          target.private = true;
        }
      }
      if (
        !schedule &&
        req.auth === "url" &&
        controls.secret.value &&
        !/^[A-Za-z0-9_-]{24,128}$/.test(controls.secret.value)
      )
        throw new Error(
          "URL authentication requires a random URL-safe secret of 24–128 characters.",
        );
      if (!schedule && controls.secret.value) {
        if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(req.id))
          throw new Error("Invalid route name");
        await shell.apiFetch("/api/secrets", {
          method: "POST",
          body: JSON.stringify({
            key: "plugin.webhooks." + req.id,
            value: controls.secret.value,
          }),
        });
        controls.secret.value = "";
      }
      await action({ ...req, action: "save" });
      await refresh();
      report("Saved");
    });
    function edit(config) {
      name.value = config.id;
      workspace.value = config.workspace;
      prompt.value = config.prompt;
      destination.value = config.destination;
      chat.value = config.conversation;
      optional.value = config.tools.join(",");
      for (const [key, input] of Object.entries(controls))
        if (key !== "secret") input.value = config[key] ?? "";
      if (!schedule) {
        controls.auth.value = config.auth ?? "github";
        controls.format.value = config.format ?? "json";
        controls.auth.onchange();
      }
      showSession();
    }
    async function refresh() {
      const result = await action({ action: "list" });
      list.replaceChildren();
      if (!schedule && result.port)
        list.append(
          "Webhook listener port " +
            result.port +
            ". Identical signed bodies share one receipt for seven days.",
        );
      const retention = document.createElement("p");
      retention.textContent =
        "Latest 200 runs · Seven-day history · Up to 20,000 receipts";
      list.append(retention);
      for (const source of result.sources) {
        const row = document.createElement("p");
        list.append(row);
        row.append(
          source.id + " · " + (source.enabled ? "Enabled" : "Paused") + " ",
        );
        button(row, "Edit", () => edit(source));
        if (schedule)
          button(row, "Run now", async () => {
            await action({ action: "run", id: source.id });
            await refresh();
          });
        button(row, source.enabled ? "Pause" : "Resume", async () => {
          await action({
            action: source.enabled ? "pause" : "resume",
            id: source.id,
          });
          await refresh();
        });
        button(row, "Delete", async () => {
          if (window.confirm("Delete " + source.id + "?")) {
            await action({ action: "delete", id: source.id });
            await refresh();
          }
        });
      }
      for (const run of result.runs) {
        const row = document.createElement("p");
        list.append(row);
        row.append(
          [
            run.source,
            new Date(run.created).toLocaleString(),
            run.status,
            run.error,
          ]
            .filter(Boolean)
            .join(" · ") + " ",
        );
        if (run.conversation)
          button(row, "Open session", () =>
            shell.selectDurableConversation(run.conversation),
          );
        if (["queued", "submitting", "running"].includes(run.status))
          button(row, "Cancel", async () => {
            await action({ action: "cancel", id: run.id });
            await refresh();
          });
      }
    }
    button(form, "Refresh history", refresh);
    await refresh();
  });
}
