import { defineFacet } from "@pig-roam/app/v1/web";

export default defineFacet(({ registerView }) => {
  // Product extension: explicit desktop destination for a new chat.
  registerView({
    id: "pig-roam.mac.inspector",
    slot: "inspector",
    title: "Mac",
    order: 74,
    render(el, { shell, state }) {
      const current = document.createElement("p");
      const status = document.createElement("p");
      const help = document.createElement("details");
      const summary = document.createElement("summary");
      summary.textContent = "How to connect a Mac";
      const instructions = document.createElement("ol");
      help.className = "roam-mac-pairing";
      for (const text of [
        "Set PIG_ROAM_PAIR_KEY on the coordinator to a private key generated with openssl rand -hex 32, then restart it.",
        "Allow WebSocket upgrades on /api/mac/connect through your HTTPS proxy.",
        "Save the configuration below on your Mac as ~/.config/pig-roam/mac.json. Use the same key. Leave projects empty for ad hoc chats.",
        'Start the Mac worker with pig-roam worker "$HOME/.config/pig-roam/mac.json", then tap Refresh here.',
      ]) {
        const item = document.createElement("li");
        item.textContent = text;
        instructions.append(item);
      }
      const sample = document.createElement("pre");
      sample.className = "roam-mac-example";
      sample.textContent = JSON.stringify({
        coordinator: window.location?.origin || "https://roam.example.org",
        key: "REPLACE_WITH_PRIVATE_PAIRING_KEY",
        projects: {},
        commands: {},
      }, null, 2);
      help.append(summary, instructions, sample);
      const projects = document.createElement("select");
      projects.setAttribute("aria-label", "Mac project");
      const start = document.createElement("button");
      start.type = "button";
      start.className = "roam-button";
      start.textContent = "New chat on Mac";
      const refresh = document.createElement("button");
      refresh.type = "button";
      refresh.className = "roam-button";
      refresh.textContent = "Refresh";
      let disposed = false;
      function show(chat) {
        const selected = chat.durableConversations.find(c => c.id === chat.activeDurableId);
        current.textContent = "Current chat · " + (selected?.macTarget || "Coordinator");
      }
      async function discover() {
        start.disabled = true;
        refresh.disabled = true;
        try {
          const mac = await shell.apiFetch("/api/mac/projects");
          if (disposed) return;
          status.textContent = !mac.paired ? "Pair a Mac on the coordinator first." : mac.online ? "Mac online" : "Mac offline";
          help.open = !mac.online;
          if (mac.online && mac.commands?.length) status.textContent += " · Commands: " + mac.commands.join(", ");
          projects.replaceChildren();
          for (const name of ["", ...(mac.projects || [])]) {
            const option = document.createElement("option");
            option.value = name;
            option.textContent = name || "No project · new scratch folder";
            projects.append(option);
          }
          start.disabled = !mac.online;
        } catch (err) { status.textContent = String(err); }
        finally { refresh.disabled = false; }
      }
      start.onclick = async () => {
        start.disabled = true;
        try {
          const chat = await shell.createDurableConversation({
            title: "Mac · " + (projects.value || "No project"), mac: { project: projects.value },
          });
          if (!chat) throw new Error("Mac chat could not be created");
          if (!disposed) status.textContent = "Ready to send on Mac";
        } catch (err) { status.textContent = String(err); }
        finally { start.disabled = false; }
      };
      refresh.onclick = discover;
      el.replaceChildren(current, status, projects, start, refresh, help);
      show(state);
      void discover();
      const unsubscribe = shell.subscribe(show);
      return () => { disposed = true; unsubscribe(); };
    },
  });
});
