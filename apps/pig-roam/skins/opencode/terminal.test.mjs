import { expect, mock, test } from "bun:test";
import { createMockShell, createTestDOM } from "../../internal/runtime/p4gui/dom_test_helper.mjs";

test("OpenCode opens a terminal from Home in either tab layout", async () => {
  let skin;
  const register = () => () => {};
  mock.module("@pig-roam/app/v1/web", () => ({
    defineFacet: fn => fn, registerSkin: spec => { skin = spec; return () => {}; },
    registerPaletteAction: register, registerShortcutHelp: register, escapeHtml: String,
  }));
  const { default: activate } = await import("./web.ts");
  const doc = createTestDOM();
  const create = doc.createElement;
  doc.createElement = tag => Object.assign(create(tag), { style: {} });
  globalThis.window = { addEventListener() {}, removeEventListener() {} };
  globalThis.cancelAnimationFrame = () => {};
  const shell = createMockShell({ renderBrandMark() {} });
  const dispose = activate({ shell });
  const store = globalThis.__opencodeSkinStore;
  store.set({ terminalSupported: true, view: "home" });
  const root = doc.createElement("div");
  const chrome = doc.createElement("div");
  for (const [tabLayout, host] of [["horizontal", chrome], ["vertical", root]]) {
    store.set({ tabLayout, bottomPanelOpen: false, sidebarOpen: true });
    const cleanup = skin.slots.layout(root, { shell });
    const closeChrome = skin.slots.chrome(chrome, { shell });
    const button = host.querySelector('[aria-label="Toggle terminal"]');
    expect(button).toBeTruthy();
    button.onclick();
    expect(root.querySelector("[data-opencode-terminal]")).toBeTruthy();
    closeChrome();
    cleanup();
  }
  dispose();
});
