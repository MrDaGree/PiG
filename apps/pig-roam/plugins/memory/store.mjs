// SPDX-License-Identifier: MIT
import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";

const limits = new Map([
  ["user", 1375],
  ["memory", 2200],
]);
const rendered = (entries) => entries.map((e) => e.text).join("\n§\n");
const chars = (text) => [...text].length;

export class Memory {
  constructor(directory, scope) {
    for (const key of ["owner", "workspace", "conversation"]) {
      if (!scope[key] || typeof scope[key] !== "string")
        throw new Error("Missing memory scope");
    }
    this.scope = scope;
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(join(directory, "memory.sqlite"));
    this.db.exec(`PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS stores (scope TEXT PRIMARY KEY, revision INTEGER NOT NULL, entries TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS snapshots (owner TEXT, workspace TEXT, conversation TEXT, block TEXT NOT NULL,
        PRIMARY KEY(owner,workspace,conversation));`);
  }

  static dropSnapshot(directory, conversation) {
    const db = new DatabaseSync(join(directory, "memory.sqlite"));
    try {
      db.exec("PRAGMA busy_timeout=5000");
      db.prepare("DELETE FROM snapshots WHERE conversation=?").run(
        conversation,
      );
    } finally {
      db.close();
    }
  }

  close() {
    this.db.close();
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

  key(target) {
    if (!limits.has(target)) throw new Error("Choose user or memory");
    return JSON.stringify([
      this.scope.owner,
      target,
      target === "user" ? "" : this.scope.workspace,
    ]);
  }

  read(target) {
    const row = this.db
      .prepare("SELECT * FROM stores WHERE scope=?")
      .get(this.key(target));
    const entries = row ? JSON.parse(row.entries) : [];
    return {
      entries,
      revision: row?.revision ?? 0,
      usage: chars(rendered(entries)),
      limit: limits.get(target),
    };
  }

  snapshot() {
    return this.transaction(() => {
      const key = [
        this.scope.owner,
        this.scope.workspace,
        this.scope.conversation,
      ];
      const saved = this.db
        .prepare(
          "SELECT block FROM snapshots WHERE owner=? AND workspace=? AND conversation=?",
        )
        .get(...key);
      if (saved) return saved.block;
      const blocks = [];
      for (const [target] of limits) {
        const { entries } = this.read(target);
        if (entries.length)
          blocks.push(target + " reference notes:\n" + rendered(entries));
      }
      const block = blocks.join("\n\n");
      this.db
        .prepare("INSERT INTO snapshots VALUES(?,?,?,?)")
        .run(...key, block);
      return block;
    });
  }

  clear(target, revision) {
    return this.transaction(() => {
      const current = this.read(target);
      if (current.revision !== revision) throw new Error("Stale revision");
      this.db
        .prepare(
          "INSERT INTO stores VALUES(?,?,?) ON CONFLICT(scope) DO UPDATE SET entries=excluded.entries, revision=excluded.revision",
        )
        .run(this.key(target), revision + 1, "[]");
      this.invalidate(target);
      return this.read(target);
    });
  }

  invalidate(target) {
    if (target === "user")
      this.db
        .prepare("DELETE FROM snapshots WHERE owner=?")
        .run(this.scope.owner);
    else
      this.db
        .prepare("DELETE FROM snapshots WHERE owner=? AND workspace=?")
        .run(this.scope.owner, this.scope.workspace);
  }

  edit(target, operations, expectedRevision) {
    if (
      !Array.isArray(operations) ||
      !operations.length ||
      operations.length > 64
    )
      throw new Error("Supply 1–64 operations");
    return this.transaction(() => {
      const current = this.read(target);
      if (
        expectedRevision !== undefined &&
        current.revision !== expectedRevision
      )
        throw new Error("Stale revision");
      const entries = structuredClone(current.entries);
      for (const op of operations) apply(entries, op);
      const usage = chars(rendered(entries));
      if (usage > current.limit) {
        const error = new Error(
          "Exceeds memory limit by " + (usage - current.limit) + " characters",
        );
        error.current = current;
        throw error;
      }
      this.db
        .prepare(
          "INSERT INTO stores VALUES(?,?,?) ON CONFLICT(scope) DO UPDATE SET revision=excluded.revision, entries=excluded.entries",
        )
        .run(this.key(target), current.revision + 1, JSON.stringify(entries));
      if (
        expectedRevision !== undefined &&
        operations.some((op) => op.action !== "add")
      )
        this.invalidate(target);
      return {
        entries,
        usage,
        limit: current.limit,
        revision: current.revision + 1,
      };
    });
  }
}

function apply(entries, op) {
  if (op.action === "add") {
    if (typeof op.content !== "string" || !op.content.trim())
      throw new Error("Empty entry");
    entries.push({ id: randomUUID(), text: op.content });
    return;
  }
  if (!["remove", "patch"].includes(op.action))
    throw new Error("Unknown memory operation");
  const byId = op.action === "remove" && typeof op.id === "string" && op.id;
  if (!byId && (typeof op.old_text !== "string" || !op.old_text))
    throw new Error("Missing old_text");
  const matches = entries.filter((entry) =>
    byId ? entry.id === op.id : entry.text.includes(op.old_text),
  );
  if (matches.length !== 1) throw new Error("Expected one matching entry");
  const entry = matches[0];
  if (op.action === "remove") {
    entries.splice(entries.indexOf(entry), 1);
    return;
  }
  const start = entry.text.indexOf(op.old_text);
  if (start !== entry.text.lastIndexOf(op.old_text))
    throw new Error("Ambiguous matching span");
  if (typeof op.content !== "string")
    throw new Error("Missing replacement text");
  entry.text =
    entry.text.slice(0, start) +
    op.content +
    entry.text.slice(start + op.old_text.length);
  if (!entry.text.trim()) throw new Error("Empty entry");
}
