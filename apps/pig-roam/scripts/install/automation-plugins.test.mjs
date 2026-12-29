// Run with PIG_BIN and PIG_ROAM_BIN pointing at the binaries built from this checkout.
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { installPlugin } from "../../plugins/install.mjs";
import { createServer } from "node:http";
import { once } from "node:events";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { createHmac } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";

test(
  "installed plugins operate through signed-in Roam, PiG print turns and signed HTTP deliveries",
  { timeout: 120000 },
  async (t) => {
    const root = mkdtempSync(
      join(process.platform === "win32" ? tmpdir() : "/tmp", "roam-e2e-"),
    );
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const data = join(root, "data"),
      home = join(root, "home"),
      bin = join(home, ".local", "bin"),
      agent = join(home, ".pig", "agent");
    mkdirSync(bin, { recursive: true });
    mkdirSync(agent, { recursive: true });
    symlinkSync(process.env.PIG_BIN, join(bin, "pig"));
    for (const id of ["memory", "webhooks", "scheduling"])
      installPlugin(data, id);
    const requests = [];
    let remember = false;
    const model = createServer(async (req, res) => {
      let raw = "";
      for await (const part of req) raw += part;
      requests.push(JSON.parse(raw));
      const delta = remember
        ? {
            role: "assistant",
            tool_calls: [
              {
                index: 0,
                id: "save-pref",
                type: "function",
                function: {
                  name: "roam_memory",
                  arguments: JSON.stringify({
                    target: "user",
                    operations: [
                      { action: "add", content: "Use metric units" },
                    ],
                  }),
                },
              },
            ],
          }
        : { role: "assistant", content: "fixture answer" };
      const finish_reason = remember ? "tool_calls" : "stop";
      remember = false;
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.end(
        "data: " +
          JSON.stringify({ choices: [{ index: 0, delta, finish_reason }] }) +
          "\n\ndata: [DONE]\n\n",
      );
    });
    model.listen(0, "127.0.0.1");
    await once(model, "listening");
    t.after(() => model.close());
    writeFileSync(
      join(agent, "models.json"),
      JSON.stringify({
        providers: {
          fixture: {
            baseUrl: "http://127.0.0.1:" + model.address().port,
            api: "openai-completions",
            apiKey: "fixture",
            models: [{ id: "test" }],
          },
        },
      }),
    );
    writeFileSync(
      join(agent, "settings.json"),
      JSON.stringify({ defaultProvider: "fixture", defaultModel: "test" }),
    );
    let roam, closed, link, headers;
    async function start() {
      roam = spawn(
        process.env.PIG_ROAM_BIN,
        [
          "server",
          "--data-dir",
          data,
          "--host",
          "127.0.0.1",
          "--port",
          "0",
          "--cwd",
          home,
        ],
        {
          env: {
            ...process.env,
            HOME: home,
            PATH: bin + delimiter + process.env.PATH,
            PIG_CODING_AGENT_DIR: agent,
            PI_CODING_AGENT_DIR: agent,
            PIG_ROAM_WEBHOOK_PORT: "0",
            PIG_NODE: process.execPath,
          },
          stdio: ["ignore", "pipe", "pipe"],
        },
      );
      closed = once(roam, "close");

      let stderr = "";
      roam.stderr.on("data", (part) => {
        stderr = (stderr + part).slice(-1500);
      });
      let chordStatus = "";
      link = null;
      for await (const line of createInterface({ input: roam.stdout })) {
        if (line.includes(". Open ")) link = new URL(line.split(". Open ")[1]);
        if (line.includes("Chord:")) {
          chordStatus = line.replace(/https?:[^ )]+/g, "[local]");
          break;
        }
      }
      assert.ok(link, stderr);
      headers = { "Content-Type": "application/json", Origin: link.origin };
      const login = await fetch(link, {
        method: "POST",
        headers,
        body: JSON.stringify({ token: link.hash.slice(1) }),
      });
      if (!login.ok)
        throw new Error(
          chordStatus + " " + (await login.text()) + " " + stderr,
        );
      headers.Authorization = "Bearer " + (await login.json()).token;
    }
    await start();
    t.after(async () => {
      roam.kill();
      await closed;
    });
    async function post(path, body) {
      const response = await fetch(link.origin + path, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(30000),
      });
      const text = await response.text();
      if (!response.ok) {
        const info = await (
          await fetch(link.origin + "/api/plugins", { headers })
        ).json();
        assert.fail(
          text +
            " " +
            JSON.stringify(
              info.plugins
                .filter((p) => p.source === "user")
                .map((p) => [p.name, p.error]),
            ),
        );
      }
      return text;
    }
    if (process.env.PIG_ROAM_TEST_PLAYWRIGHT) {
      const { chromium } = await import(process.env.PIG_ROAM_TEST_PLAYWRIGHT);
      const browser = await chromium.launch({
        channel: "chrome",
        headless: true,
      });
      try {
        const page = await browser.newPage();
        await page.addInitScript(
          (token) => localStorage.setItem("p4.sign-in", token),
          headers.Authorization.slice(7),
        );
        await page.goto(link.origin);
        await page.waitForSelector(".roam-frame", { timeout: 20000 });
        for (const [id, label] of [
          ["memory", "New entry"],
          ["scheduling", "Job name"],
          ["webhooks", "Route name"],
        ]) {
          await page.evaluate(
            (viewId) =>
              window.dispatchEvent(
                new CustomEvent("pig-roam:panel", { detail: { viewId } }),
              ),
            "roam." + id,
          );
          await page
            .getByLabel(label, { exact: true })
            .last()
            .waitFor({ timeout: 5000 });
          if (id === "memory") {
            await page
              .getByLabel("New entry")
              .last()
              .fill("Browser fixture preference");
            await page
              .getByRole("button", { name: "Add", exact: true })
              .last()
              .click();
            await page
              .getByRole("button", { name: "Forget", exact: true })
              .last()
              .click();
            await page
              .getByRole("button", { name: "Forget", exact: true })
              .last()
              .waitFor({ state: "detached" });
          }
          if (id === "webhooks") {
            await page
              .getByRole("button", { name: "Start capture", exact: true })
              .last()
              .click();
            const path = page
              .getByLabel("Capture path", { exact: true })
              .last();
            await page.waitForFunction(() =>
              Array.from(document.querySelectorAll("input")).some((el) =>
                el.value.startsWith("/webhooks/_inspect/"),
              ),
            );
            const capturePort = JSON.parse(
              await post("/api/plugin-actions/webhooks", { action: "list" }),
            ).port;
            const delivery = await fetch(
              "http://127.0.0.1:" + capturePort + (await path.inputValue()),
              {
                method: "POST",
                headers: {
                  "X-Sender-Event": "fixture-update",
                  "Content-Type": "application/xml",
                },
                body: "<sample>capture-fixture</sample>",
              },
            );
            assert.equal(delivery.status, 200);
            await page
              .getByRole("button", { name: "Show deliveries", exact: true })
              .last()
              .click();
            await page
              .locator("pre")
              .filter({ hasText: "capture-fixture" })
              .last()
              .waitFor();
            await page
              .locator("pre")
              .filter({ hasText: "fixture-update" })
              .last()
              .waitFor();
            await page
              .getByRole("button", { name: "Clear capture", exact: true })
              .last()
              .click();
            await page
              .getByLabel("Sample body for preview")
              .last()
              .fill(
                JSON.stringify({
                  repository: { full_name: "org/roam" },
                  deployment: { sha: "abc" },
                  deployment_status: { state: "success" },
                }),
              );
            await page
              .getByRole("button", { name: "Preview event fields" })
              .last()
              .click();
            await page
              .locator("output")
              .filter({ hasText: "org/roam" })
              .last()
              .waitFor();
          }
          if (id === "scheduling") {
            await page
              .getByRole("button", { name: "Preview next three" })
              .last()
              .click();
            await page
              .locator("output")
              .filter({ hasText: /T[0-9]{2}:/ })
              .last()
              .waitFor();
          }
        }
      } finally {
        await browser.close();
      }
    }
    const action = async (id, request) =>
      JSON.parse(await post("/api/plugin-actions/" + id, request));
    const chat = async (privateChat) =>
      JSON.parse(
        await post("/api/durable/conversations", {
          private: privateChat,
          cwd: home,
          model: "fixture/test",
        }),
      ).conversation.id;
    async function turn(id, prompt) {
      const start = requests.length;
      const result = await post("/api/chat/stream", {
        harness: "pig",
        durableConversationId: id,
        model: "fixture/test",
        prompt,
      });
      assert.ok(requests.length > start, result.slice(-1800));
      return requests[start];
    }
    const a = await chat(true);
    remember = true;
    const first = await turn(a, "Remember my units");
    assert.ok(
      first.tools?.some((t) => t.function.name === "roam_memory"),
      "missing memory tool",
    );
    const current = await action("memory", { action: "list", target: "user" });
    assert.equal(current.entries[0]?.text, "Use metric units");
    const system = (req) =>
      JSON.stringify(
        req.messages.filter((m) => ["system", "developer"].includes(m.role)),
      );
    assert.doesNotMatch(system(await turn(a, "continue")), /Use metric units/);
    const b = await chat(true);
    assert.match(system(await turn(b, "what units?")), /Use metric units/);
    const shared = await turn(await chat(false), "hello");
    assert.doesNotMatch(system(shared), /Use metric units/);
    assert.ok(!shared.tools?.some((t) => t.function.name === "roam_memory"));
    const job = {
      id: "brief",
      workspace: home,
      trigger: "heartbeat",
      minutes: 30,
      prompt: "Write the brief",
      destination: "existing",
      conversation: b,
    };
    await action("scheduling", { ...job, action: "save" });
    async function waitForRun(plugin, id) {
      for (let i = 0; i < 150; i++) {
        const run = (await action(plugin, { action: "list" })).runs.find(
          (r) => r.id === id,
        );
        if (run?.status === "succeeded") return run;
        assert.ok(
          !["failed", "interrupted", "cancelled"].includes(run?.status),
          JSON.stringify(run),
        );
        await sleep(100);
      }
      assert.fail("Run did not finish");
    }
    const scheduled = await action("scheduling", {
      action: "run",
      id: "brief",
    });
    assert.equal(
      (await waitForRun("scheduling", scheduled.id)).conversation,
      b,
    );
    assert.doesNotMatch(system(requests.at(-1)), /Use metric units/);
    assert.ok(
      !(requests.at(-1).tools || []).length,
      "tool grant must be empty",
    );
    await post("/api/secrets", {
      key: "plugin.webhooks.deploy",
      value: "local-test-only",
    });
    await action("webhooks", {
      action: "save",
      id: "deploy",
      workspace: home,
      prompt: "Summarize the event",
      destination: "fresh",
      event: "deployment_status",
      projection: ["state"],
    });
    let port = (await action("webhooks", { action: "list" })).port;
    await post("/api/secrets", {
      key: "plugin.webhooks.vendor",
      value: "fixture-token",
    });
    await action("webhooks", {
      action: "save",
      id: "vendor",
      workspace: home,
      prompt: "Describe the update",
      auth: "header",
      keyHeader: "X-Vendor-Key",
      format: "form",
      projection: ["state"],
      destination: "reuse",
    });
    const formEvent = await fetch(
      "http://127.0.0.1:" + port + "/webhooks/vendor",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          "X-Vendor-Key": "fixture-token",
        },
        body: "state=vendor+form&extra=unselected-value",
      },
    );
    assert.equal(formEvent.status, 202);
    await waitForRun("webhooks", (await formEvent.json()).receipt);
    assert.match(JSON.stringify(requests.at(-1).messages), /vendor form/);
    assert.doesNotMatch(
      JSON.stringify(requests.at(-1).messages),
      /unselected-value/,
    );
    if (process.env.PIG_ROAM_TEST_FASTAPI_PYTHON) {
      const postPlain = (url) =>
        fetch(url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ state: "fastapi-fixture" }),
        });
      const direct = await postPlain(
        "http://127.0.0.1:" + port + "/webhooks/deploy",
      );
      assert.equal(direct.status, 404);
      const script = fileURLToPath(
        new URL("../../examples/webhooks/fastapi_relay.py", import.meta.url),
      );
      const relay = spawn(process.env.PIG_ROAM_TEST_FASTAPI_PYTHON, [script], {
        env: {
          ...process.env,
          PIG_ROAM_WEBHOOK_PORT: String(port),
          RELAY_PORT: "0",
          ROAM_TEST_SECRET: "local-test-only",
        },
        stdio: ["ignore", "ignore", "pipe"],
      });
      const closed = once(relay, "close");
      try {
        let endpoint;
        for await (const line of createInterface({ input: relay.stderr })) {
          const address = line.match(
            /Uvicorn running on (http:\/\/127\.0\.0\.1:\d+)/,
          );
          if (address) {
            endpoint = address[1] + "/events";
            break;
          }
        }
        assert.ok(endpoint, "FastAPI relay failed to start");
        const forwarded = await postPlain(endpoint);
        assert.equal(forwarded.status, 202);
        const { receipt } = await forwarded.json();
        const retry = await postPlain(endpoint);
        assert.equal(retry.status, 200);
        assert.equal((await retry.json()).receipt, receipt);
        const completed = await waitForRun("webhooks", receipt);
        assert.ok(completed.conversation);
        assert.match(
          JSON.stringify(requests.at(-1).messages),
          /fastapi-fixture/,
        );
      } finally {
        relay.kill();
        await closed;
      }
    }
    const raw = JSON.stringify({
      state: "success",
      excluded: "unused-field-value",
    });
    const deliveryHeaders = {
      "X-Hub-Signature-256":
        "sha256=" +
        createHmac("sha256", "local-test-only").update(raw).digest("hex"),
      "X-GitHub-Delivery": "one",
      "X-GitHub-Event": "deployment_status",
    };
    const send = (body = raw, delivery = "one") =>
      fetch("http://127.0.0.1:" + port + "/webhooks/deploy", {
        method: "POST",
        headers: {
          ...deliveryHeaders,
          "X-Hub-Signature-256":
            "sha256=" +
            createHmac("sha256", "local-test-only").update(body).digest("hex"),
          "X-GitHub-Delivery": delivery,
        },
        body,
      });
    const accepted = await send();
    assert.equal(accepted.status, 202);
    const id = (await accepted.json()).receipt;
    const duplicate = await send();
    assert.equal(duplicate.status, 200);
    assert.equal((await duplicate.json()).receipt, id);
    const eventRun = await waitForRun("webhooks", id);
    assert.notEqual(eventRun.conversation, b);
    assert.doesNotMatch(
      JSON.stringify(requests.at(-1).messages),
      /unused-field-value|Use metric units/,
    );
    await action("scheduling", {
      ...job,
      id: "continuous",
      tools: ["read"],
      destination: "reuse",
      conversation: "",
      action: "save",
    });
    async function runJob(id) {
      const run = await action("scheduling", { action: "run", id });
      return waitForRun("scheduling", run.id);
    }
    const firstBound = await runJob("continuous");
    assert.deepEqual(
      requests.at(-1).tools.map((t) => t.function.name),
      ["read"],
    );
    roam.kill();
    await closed;
    // Represent a shutdown lasting two heartbeat intervals. The coordinator must
    // admit one catch-up turn without a browser request to run the job.
    const db = new DatabaseSync(
      join(data, "plugin-data", "scheduling", "service.sqlite"),
    );
    try {
      const row = db
        .prepare("SELECT config FROM sources WHERE id='continuous'")
        .get();
      const config = JSON.parse(row.config),
        interval = config.minutes * 60000;
      config.anchor = Date.now() - 2 * interval - 1000;
      db.prepare("UPDATE sources SET config=?,due=? WHERE id='continuous'").run(
        JSON.stringify(config),
        config.anchor + interval,
      );
    } finally {
      db.close();
    }
    await start();
    let caughtUp;
    for (let i = 0; i < 150 && !caughtUp; i++) {
      caughtUp = (await action("scheduling", { action: "list" })).runs.find(
        (r) => r.source === "continuous" && r.scheduled,
      );
      if (!caughtUp) await sleep(100);
    }
    assert.equal(caughtUp?.skipped, 1);
    assert.equal(
      (await waitForRun("scheduling", caughtUp.id)).conversation,
      firstBound.conversation,
    );
    const afterRestart = await runJob("continuous");
    assert.equal(afterRestart.conversation, firstBound.conversation);
    assert.notEqual(afterRestart.run, firstBound.run);
    assert.equal((await runJob("brief")).conversation, b);
    port = (await action("webhooks", { action: "list" })).port;
    const replay = await send();
    assert.equal(replay.status, 200);
    assert.equal((await replay.json()).receipt, id);
    const second = await send(JSON.stringify({ state: "pending" }), "two");
    assert.equal(second.status, 202);
    const fresh = await waitForRun("webhooks", (await second.json()).receipt);
    assert.notEqual(fresh.conversation, eventRun.conversation);
    // Exercise each destination from both trigger types.
    for (const destination of ["existing", "reuse"]) {
      await action("webhooks", {
        action: "save",
        id: "deploy",
        workspace: home,
        prompt: "Summarize the event",
        event: "deployment_status",
        projection: ["state"],
        destination,
        conversation: destination === "existing" ? b : "",
      });
      const deliveries = await Promise.all(
        ["first", "second"].map(async (label) => {
          const token = destination + "-" + label;
          const response = await send(JSON.stringify({ state: token }), token);
          assert.equal(response.status, 202);
          return (await response.json()).receipt;
        }),
      );
      const turns = await Promise.all(
        deliveries.map((id) => waitForRun("webhooks", id)),
      );
      assert.equal(turns[0].conversation, turns[1].conversation);
      assert.notEqual(turns[0].run, turns[1].run);
      if (destination === "existing") assert.equal(turns[0].conversation, b);
      else assert.notEqual(turns[0].conversation, b);
      for (const label of ["first", "second"])
        assert.match(
          JSON.stringify(requests.at(-1).messages),
          new RegExp(destination + "-" + label),
        );
    }
    await action("scheduling", {
      ...job,
      id: "fresh-job",
      action: "save",
      destination: "fresh",
      conversation: "",
    });
    const freshA = await runJob("fresh-job"),
      freshB = await runJob("fresh-job");
    assert.notEqual(freshA.conversation, freshB.conversation);
    for (const plugin of ["memory", "scheduling", "webhooks"])
      rmSync(join(data, "plugins", plugin), { recursive: true });
    await post("/api/plugins/apply", {});
    const removed = await fetch(
      link.origin + "/api/plugin-actions/scheduling",
      { method: "POST", headers, body: '{"action":"list"}' },
    );
    assert.ok(!removed.ok);
    await assert.rejects(send());
    const disabled = await turn(b, "Continue without optional plugins");
    assert.ok(!disabled.tools?.some((t) => t.function.name === "roam_memory"));
    assert.doesNotMatch(system(disabled), /Use metric units/);
  },
);
