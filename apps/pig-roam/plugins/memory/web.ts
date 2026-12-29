import { panel, field } from "./ui";

export default panel(
  "memory",
  "Memory",
  async ({ shell, body, action, button, report }) => {
    const workspace = shell.getState().cwd;
    const target = field(body, "Store", "user", [
      ["user", "Owner preferences"],
      ["memory", "Workspace notes"],
    ]);
    const entries = document.createElement("section");
    body.append(entries);
    const input = field(body, "New entry", "", null, "textarea");
    let revision;
    const edit = async (operations) => {
      if (revision === undefined)
        throw new Error("Wait for the selected store to load");
      await action({
        action: "edit",
        workspace,
        target: target.value,
        operations,
        revision,
      });
      await refresh();
    };
    async function refresh() {
      const selected = target.value;
      revision = undefined;
      entries.replaceChildren();
      const store = await action({
        action: "list",
        workspace,
        target: selected,
      });
      if (selected !== target.value) return;
      revision = store.revision;
      entries.replaceChildren();
      entries.append(store.usage + " / " + store.limit + " characters");
      for (const entry of store.entries) {
        const row = document.createElement("p");
        entries.append(row);
        const text = field(row, "Entry", entry.text, null, "textarea");
        button(row, "Save change", () =>
          edit([
            { action: "patch", old_text: entry.text, content: text.value },
          ]),
        );
        button(row, "Forget", () => edit([{ action: "remove", id: entry.id }]));
      }
      if (store.entries.length)
        button(entries, "Clear store", async () => {
          if (window.confirm("Forget every entry in this store?"))
            await action({
              action: "clear",
              workspace,
              target: target.value,
              revision,
            });
          await refresh();
        });
    }
    target.onchange = () => refresh().catch((error) => report(error.message));
    button(body, "Add", async () => {
      await edit([{ action: "add", content: input.value }]);
      input.value = "";
    });
    button(body, "Start private chat", async () => {
      const { conversation } = await shell.apiFetch(
        "/api/durable/conversations",
        {
          method: "POST",
          body: JSON.stringify({ private: true, cwd: workspace }),
        },
      );
      shell.setRoute("coding");
      await shell.selectDurableConversation(conversation);
    });
    await refresh();
  },
);
