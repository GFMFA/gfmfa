import type { Bindings } from "../src/core.ts";
import type { Job } from "../src/events.ts";
import { driveFake } from "./drive-fake.ts";
import { githubFake } from "./github-fake.ts";

// Faults are armed by successful provider calls, not by application SQL identifiers.
function database(db: D1Database, beforeWrite: () => void) {
  const wrapped = new WeakMap<
    D1PreparedStatement,
    { statement: D1PreparedStatement; write: boolean }
  >();
  function wrap(statement: D1PreparedStatement, write: boolean): D1PreparedStatement {
    const proxy = new Proxy(statement, {
      get(target, key) {
        if (key === "bind") return (...values: unknown[]) => wrap(target.bind(...values), write);
        const field = Reflect.get(target, key, target);
        if (typeof field !== "function") return field;
        return async (...args: unknown[]) => {
          if (write) beforeWrite();
          return field.apply(target, args);
        };
      },
    });
    wrapped.set(proxy, { statement, write });
    return proxy;
  }
  return new Proxy(db, {
    get(target, key) {
      if (key === "prepare")
        return (query: string) => wrap(db.prepare(query), !/^\s*(SELECT|PRAGMA)\b/i.test(query));
      if (key === "batch")
        return async (statements: D1PreparedStatement[]) => {
          if (statements.some((s) => wrapped.get(s)?.write)) beforeWrite();
          return db.batch(statements.map((s) => wrapped.get(s)?.statement ?? s));
        };
      const field = Reflect.get(target, key, target);
      return typeof field === "function" ? field.bind(target) : field;
    },
  });
}

export function boundary(db: D1Database) {
  const mail: Parameters<Bindings["EMAIL"]["send"]>[0][] = [];
  const jobs: Job[] = [];
  const faults = { email: false, queue: false, afterCommit: 0 };
  let countdown = 0;
  function committed() {
    if (faults.afterCommit) {
      countdown = faults.afterCommit;
      faults.afterCommit = 0;
    }
  }
  const DB = database(db, () => {
    if (countdown && --countdown === 0) throw Error("D1 unavailable");
  });
  const EMAIL: Bindings["EMAIL"] = {
    async send(message) {
      if (faults.email) throw Error("Email unavailable");
      mail.push(message);
      return { messageId: crypto.randomUUID() };
    },
  };
  const EVENTS: Bindings["EVENTS"] = {
    async send(job) {
      if (faults.queue) throw Error("Queue unavailable");
      jobs.push(structuredClone(job));
    },
  };
  const drive = driveFake(committed);
  const github = githubFake();
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = String(input);
    if (new URL(url).hostname.endsWith(".googleapis.com")) return drive.fetch(url, init);
    const result = await github.fetch(url, init);
    if (
      url.endsWith("/graphql") &&
      JSON.parse(String(init?.body)).query.startsWith("mutation") &&
      result.ok
    )
      committed();
    return result;
  };
  return { mail, jobs, faults, DB, EMAIL, EVENTS, github, drive, fetch };
}
