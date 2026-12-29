// SPDX-License-Identifier: MIT
import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { createConnection } from "node:net";
import { join } from "node:path";

export function socketCall(dataDir, request, signal) {
  return new Promise((resolve, reject) => {
    const socket = createConnection({
      path: join(dataDir, "server.sock"),
      signal,
    });
    let reply = "";
    socket.setTimeout(8000, () =>
      socket.destroy(new Error("Coordinator request timed out")),
    );
    socket.setEncoding("utf8");
    socket.on("connect", () =>
      socket.write(JSON.stringify({ ...request, kind: "plugin-turn" }) + "\n"),
    );
    socket.on("error", reject);
    socket.on("data", (part) => {
      reply += part;
      if (reply.length > 65536)
        return socket.destroy(new Error("Oversized coordinator response"));
      if (!reply.includes("\n")) return;
      try {
        const value = JSON.parse(reply);
        if (value.error) throw new Error(value.error);
        resolve(value);
      } catch (error) {
        reject(error);
      }
      socket.destroy();
    });
    socket.on("close", () =>
      reject(new Error("Coordinator closed the connection")),
    );
  });
}

class CapacityError extends Error {}

const week = 7 * 86400000;
export class Service {
  constructor(plugin, dataDir, options) {
    this.plugin = plugin;
    this.options = options;
    this.dataDir = dataDir;
    const directory = join(dataDir, "plugin-data", plugin);
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(join(directory, "service.sqlite"));
    this.db.exec(`PRAGMA busy_timeout=5000;
      PRAGMA foreign_keys=ON;
      CREATE TABLE IF NOT EXISTS cleanup(id TEXT PRIMARY KEY, expires INTEGER NOT NULL, request TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS cleanup_expiry ON cleanup(expires);

      CREATE TABLE IF NOT EXISTS sources(id TEXT PRIMARY KEY, config TEXT NOT NULL, due INTEGER);
      CREATE INDEX IF NOT EXISTS due_sources ON sources(due);
      CREATE TABLE IF NOT EXISTS runs(id TEXT PRIMARY KEY, source TEXT NOT NULL, delivery TEXT, digest TEXT,
        created INTEGER NOT NULL, status TEXT NOT NULL, payload TEXT, result TEXT NOT NULL,
        UNIQUE(source,delivery), UNIQUE(source,digest));
      CREATE TABLE IF NOT EXISTS delivery_ids(source TEXT, delivery TEXT, run TEXT REFERENCES runs(id) ON DELETE CASCADE, PRIMARY KEY(source,delivery));
      CREATE INDEX IF NOT EXISTS delivery_run ON delivery_ids(run);
      CREATE INDEX IF NOT EXISTS pending_runs ON runs(status,created);`);
  }

  source(id) {
    const row = this.db
      .prepare("SELECT config FROM sources WHERE id=?")
      .get(id);
    return row && JSON.parse(row.config);
  }

  transaction(fn) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const value = fn();
      this.db.exec("COMMIT");
      return value;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  async manage(envelope) {
    const { request, owner, signIn } = envelope;
    if (request?.action === "save" || request?.action === "resume") {
      const config =
        request.action === "resume" ? this.source(request.id) : request;
      if (!config) throw new Error("Unknown source");
      const { workspace, destination, conversation } = config;
      await socketCall(this.dataDir, {
        plugin: this.plugin,
        operation: "validate",
        owner,
        signIn,
        workspace,
        destination,
        conversation,
      });
      if (this.options.secretRequired) {
        const { secret } = await socketCall(this.dataDir, {
          plugin: this.plugin,
          operation: "secret",
          source: request.id,
        });
        this.options.validateSecret?.(config, secret);
      }
    }
    return this.action(envelope);
  }

  action({ owner, signIn, request, event }) {
    if (event) return {};
    const { action, id } = request;
    if (action === "list") {
      return {
        sources: this.db
          .prepare("SELECT config,due FROM sources ORDER BY id")
          .all()
          .map((r) => ({
            ...JSON.parse(r.config),
            due: r.due,
            signIn: undefined,
          })),
        runs: this.db
          .prepare(
            "SELECT id,source,created,status,result FROM runs ORDER BY created DESC,rowid DESC LIMIT 200",
          )
          .all()
          .map((r) => ({ ...r, ...JSON.parse(r.result), result: undefined })),
      };
    }
    if (action === "preview" && this.options.preview)
      return this.options.preview(request);
    if (typeof id !== "string" || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(id))
      throw new Error("Use a lowercase name with letters, digits and hyphens");
    const prior = this.source(id);
    if (action === "run" && this.options.clock) {
      if (!prior?.enabled) throw new Error("Enable the job first");
      return this.enqueue(prior, prior.prompt);
    }
    if (action === "cancel") {
      this.db
        .prepare(
          "UPDATE runs SET status=CASE WHEN status='queued' THEN 'cancelled' ELSE 'cancelling' END,payload=CASE WHEN status='queued' THEN NULL ELSE payload END WHERE id=? AND status IN ('queued','submitting','running')",
        )
        .run(id);
      return { ok: true };
    }
    if (action === "delete" || action === "pause" || action === "resume") {
      if (!prior) throw new Error("Unknown source");
      if (action === "delete")
        return this.transaction(() => {
          this.db.prepare("DELETE FROM sources WHERE id=?").run(id);
          this.discardPending(id);
          return { ok: true };
        });
      return this.save(
        { ...prior, enabled: action === "resume" },
        prior,
        owner,
        signIn,
      );
    }
    if (action !== "save") throw new Error("Unknown action");
    return this.save(request, prior, owner, signIn);
  }

  discardPending(id) {
    this.db
      .prepare(
        "UPDATE runs SET status='cancelled',payload=NULL WHERE source=? AND status='queued'",
      )
      .run(id);
  }

  save(input, prior, owner, signIn) {
    const {
      id,
      workspace,
      prompt,
      conversation = "",
      destination = "fresh",
      enabled = prior?.enabled ?? true,
      tools = [],
    } = input;
    if (
      typeof workspace !== "string" ||
      !workspace.trim() ||
      typeof prompt !== "string" ||
      !prompt.trim() ||
      prompt.length > 12000
    )
      throw new Error(
        "Provide a workspace and a prompt of at most 12,000 characters",
      );
    if (
      !["existing", "fresh", "reuse"].includes(destination) ||
      (destination === "existing" && !/^[1-9]\d*$/.test(conversation))
    )
      throw new Error("Invalid session destination");
    if (
      !Array.isArray(tools) ||
      !tools.every((t) => ["read", "ls", "find", "grep"].includes(t))
    )
      throw new Error("Unsupported tool grant");
    if (typeof enabled !== "boolean")
      throw new Error("Enabled must be true or false");
    const sourceLimit = this.options.clock ? 10000 : 200;
    if (
      !prior &&
      this.db.prepare("SELECT count(*) AS n FROM sources").get().n >=
        sourceLimit
    )
      throw new Error("Maximum of " + sourceLimit + " sources");
    const sameDestination =
      prior &&
      prior.workspace === workspace &&
      prior.destination === destination &&
      prior.conversation === conversation &&
      prior.owner === owner;
    const binding = sameDestination ? prior.binding : randomUUID();
    const config = {
      id,
      owner,
      signIn,
      workspace,
      prompt,
      conversation,
      destination,
      enabled,
      tools,
      binding,
      revision: (prior?.revision ?? 0) + 1,
      ...this.options.fields(input, prior),
    };
    const due =
      enabled && this.options.clock
        ? this.options.clock(config)(Date.now())
        : null;
    return this.transaction(() => {
      if (!enabled || this.options.clock) this.discardPending(id);
      this.db
        .prepare(
          "INSERT INTO sources VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET config=excluded.config,due=excluded.due",
        )
        .run(id, JSON.stringify(config), due);
      this.wake?.();
      return { id, due };
    });
  }

  enqueue(
    config,
    prompt,
    delivery = null,
    digest = null,
    status = "queued",
    metadata = {},
  ) {
    if (
      this.db
        .prepare(
          "SELECT count(*) AS n FROM runs WHERE status IN ('queued','submitting','running','cancelling')",
        )
        .get().n >= 200
    )
      throw new CapacityError("Queue full");
    if (this.db.prepare("SELECT count(*) AS n FROM runs").get().n >= 20000)
      throw new CapacityError("Receipt capacity reached");
    const id = randomUUID();
    const payload =
      status === "queued"
        ? JSON.stringify({
            plugin: this.plugin,
            title: config.id,
            source: config.binding,
            revision: config.revision,
            trigger: id,
            owner: config.owner,
            signIn: config.signIn,
            destination: config.destination,
            conversation: config.conversation,
            workspace: config.workspace,
            prompt,
            tools: config.tools,
          })
        : null;
    this.db
      .prepare("INSERT INTO runs VALUES(?,?,?,?,?,?,?,?)")
      .run(
        id,
        config.id,
        delivery,
        digest,
        Date.now(),
        status,
        payload,
        JSON.stringify(metadata),
      );
    this.wake?.();
    return { id, status };
  }

  tick(now) {
    if (!this.options.clock) return;
    for (const row of this.db
      .prepare(
        "SELECT config,due FROM sources WHERE due<=? ORDER BY due,id LIMIT 200",
      )
      .all(now)) {
      const config = JSON.parse(row.config);
      const clock = this.options.clock(config);
      const meta = clock.due(row.due, now);
      const next = clock(now);
      const active = this.db
        .prepare(
          "SELECT 1 FROM runs WHERE source=? AND status IN ('running','submitting','queued','cancelling')",
        )
        .get(config.id);
      this.transaction(() => {
        this.enqueue(
          config,
          config.prompt,
          config.binding + "-" + config.revision + "-" + meta.scheduled,
          null,
          active ? "skipped-overlap" : "queued",
          meta,
        );
        this.db
          .prepare("UPDATE sources SET due=? WHERE id=?")
          .run(next, config.id);
      });
    }
  }

  async drain(signal) {
    const rows = this.db
      .prepare(
        "SELECT id,source,status,payload,result FROM runs WHERE status IN ('queued','submitting','running','cancelling') ORDER BY created,rowid LIMIT 200",
      )
      .all();
    for (const row of rows) {
      signal.throwIfAborted();
      const payload = JSON.parse(row.payload);
      // Accepted work keeps its original destination. Later edits can narrow its grant.
      if (row.status === "queued") {
        if (
          this.options.clock &&
          this.db
            .prepare(
              "SELECT 1 FROM runs WHERE source=? AND status IN ('submitting','running','cancelling') LIMIT 1",
            )
            .get(row.source)
        )
          continue;
        const source = this.source(row.source);
        if (
          !source?.enabled ||
          source.owner !== payload.owner ||
          (this.options.clock && source.revision !== payload.revision)
        ) {
          this.db
            .prepare(
              "UPDATE runs SET status='cancelled',payload=NULL WHERE id=?",
            )
            .run(row.id);
          continue;
        }
        payload.tools = payload.tools.filter((tool) =>
          source.tools.includes(tool),
        );
      }

      if (
        row.status === "queued" &&
        !this.db
          .prepare(
            "UPDATE runs SET status='submitting',payload=? WHERE id=? AND status='queued'",
          )
          .run(JSON.stringify(payload), row.id).changes
      )
        continue;
      const operation =
        row.status === "queued"
          ? "submit"
          : row.status === "cancelling"
            ? "cancel"
            : "status";
      let result;
      try {
        result = await socketCall(
          this.dataDir,
          { ...payload, operation },
          signal,
        );
      } catch (error) {
        if (signal.aborted) throw error;
        // An interrupted exchange can have admitted the turn. Keep its key for reconciliation.
        if (
          error.code ||
          /timed out|closed the connection|coordinator unavailable/i.test(
            error.message,
          )
        )
          continue;
        if (
          error.message === "unknown admission" &&
          row.status === "submitting"
        ) {
          // The previous exchange ended before admission. Recheck the current
          // source, grant and captured destination before issuing a new submit.
          this.db
            .prepare(
              "UPDATE runs SET status='queued' WHERE id=? AND status='submitting'",
            )
            .run(row.id);
          continue;
        }
        result =
          row.status === "cancelling" && error.message === "unknown admission"
            ? { status: "cancelled" }
            : { status: "failed", error: error.message };
      }
      const live = this.db
        .prepare("SELECT status FROM runs WHERE id=?")
        .get(row.id);
      if (!live) continue;
      if (result.status === "busy") {
        if (live.status === "cancelling")
          this.db
            .prepare(
              "UPDATE runs SET status='cancelled',payload=NULL WHERE id=?",
            )
            .run(row.id);
        else
          this.db
            .prepare("UPDATE runs SET status='queued' WHERE id=?")
            .run(row.id);
        continue;
      }
      const metadata = JSON.parse(row.result);
      if (result.run && !metadata.started) metadata.started = Date.now();
      const ongoing = result.status === "running";
      if (!ongoing) metadata.finished = Date.now();
      const status =
        ongoing && live.status === "cancelling" ? "cancelling" : result.status;
      this.transaction(() => {
        if (!ongoing && result.run) {
          const { plugin, owner, source, trigger, destination } = payload;
          this.db.prepare("INSERT OR REPLACE INTO cleanup VALUES(?,?,?)").run(
            row.id,
            Date.now() + week,
            JSON.stringify({
              plugin,
              owner,
              source,
              trigger,
              destination,
              operation: "forget",
            }),
          );
        }
        this.db
          .prepare(
            "UPDATE runs SET status=?,result=?,payload=? WHERE id=? AND status=?",
          )
          .run(
            status,
            JSON.stringify({ ...metadata, ...result, status: undefined }),
            ongoing ? JSON.stringify(payload) : null,
            row.id,
            live.status,
          );
      });
    }
  }

  async work(signal) {
    while (!signal.aborted) {
      this.db
        .prepare("DELETE FROM runs WHERE created<? AND payload IS NULL")
        .run(Date.now() - week);
      for (const item of this.db
        .prepare(
          "SELECT id,request FROM cleanup WHERE expires<=? ORDER BY expires LIMIT 100",
        )
        .all(Date.now())) {
        try {
          await socketCall(this.dataDir, JSON.parse(item.request), signal);
          this.db.prepare("DELETE FROM cleanup WHERE id=?").run(item.id);
        } catch (error) {
          if (signal.aborted) throw error;
          break;
        }
      }
      await this.drain(signal);
      let saturated = false;
      try {
        this.tick(Date.now());
      } catch (error) {
        if (!(error instanceof CapacityError)) throw error;
        saturated = true; // Keep the due cursor for retry after capacity becomes available.
      }
      const due = this.db
        .prepare("SELECT min(due) AS next FROM sources")
        .get().next;
      const pending = this.db
        .prepare("SELECT 1 FROM runs WHERE payload IS NOT NULL LIMIT 1")
        .get();
      const delay = Math.min(
        pending ? 250 : 86400000,
        saturated
          ? 1000
          : due == null
            ? 86400000
            : Math.max(1, due - Date.now()),
      );
      await this.wait(delay, signal);
    }
  }

  wait(delay, signal) {
    signal.throwIfAborted();
    return new Promise((resolve) => {
      const finish = () => {
        clearTimeout(timer);
        signal.removeEventListener("abort", finish);
        this.wake = undefined;
        resolve();
      };
      const timer = setTimeout(finish, delay);
      this.wake = finish;
      signal.addEventListener("abort", finish, { once: true });
    });
  }
}
