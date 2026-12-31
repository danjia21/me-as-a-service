import { voiceName } from "./voice.ts";
import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

export function settings(env: NodeJS.ProcessEnv) {
  function number(name: string, fallback: number, scale = 1) {
    const n = Number(env[name] ?? fallback) * scale;
    if (!Number.isSafeInteger(n) || n <= 0) throw Error("Invalid " + name);
    return n;
  }
  const origin = env.PUBLIC_ORIGIN ?? "http://localhost:3000";
  if (
    new URL(origin).origin !== origin ||
    (env.NODE_ENV === "production" && !origin.startsWith("https://"))
  )
    throw Error("Set PUBLIC_ORIGIN to your HTTPS origin");
  return {
    origin,
    legacyHost: env.LEGACY_HOST?.toLowerCase(),
    voice: env.HOSTED_VOICE === "true",
    voiceName: voiceName(env.VOICE_NAME || "ash"),
    proxyHops: env.TRUSTED_PROXY_HOPS
      ? number("TRUSTED_PROXY_HOPS", 1)
      : (false as const),
    path: env.USAGE_DB_PATH ?? ".data/usage.sqlite",
    day: number("DAILY_BUDGET_USD", 3, 1e6),
    month: number("MONTHLY_BUDGET_USD", 30, 1e6),
    session: number("MAX_SESSION_COST_USD", 0.75, 1e6),
    maxSessions: number("MAX_CONCURRENT_SESSIONS", 20),
    turns: number("MAX_SESSION_TURNS", 40),
    lifetime: number("MAX_SESSION_MINUTES", 20, 60000),
    idle: number("IDLE_MINUTES", 5, 60000),
    joins: number("JOINS_PER_HOUR", 5),
    rpm: number("TURNS_PER_MINUTE", 12),
    segmentsPerMinute: number("TRANSCRIPTION_SEGMENTS_PER_MINUTE", 30),
    perIP: number("SESSIONS_PER_IP", 2),
  };
}
export type Config = ReturnType<typeof settings>;
export class Budget {
  db: DatabaseSync;
  config: Config;
  constructor(config: Config) {
    this.config = config;
    mkdirSync(dirname(config.path), { recursive: true });
    this.db = new DatabaseSync(config.path);
    this.db.exec(
      "CREATE TABLE IF NOT EXISTS usage(day TEXT PRIMARY KEY, cost INTEGER NOT NULL)",
    );
  }
  reserve(session: { spent: number }, amount: number) {
    const day = new Date().toISOString().slice(0, 10);
    const month = day.slice(0, 7);
    const { config, db } = this;
    if (session.spent + amount > config.session) return;
    // One atomic check and write. Failures and restarts keep the full reservation.
    const result = db
      .prepare(
        `INSERT INTO usage(day,cost)
 SELECT ?,? WHERE
 COALESCE((SELECT cost FROM usage WHERE day=?),0)+?<=?
 AND COALESCE((SELECT SUM(cost) FROM usage WHERE day LIKE ?),0)+?<=?
 ON CONFLICT(day) DO UPDATE SET cost=cost+excluded.cost`,
      )
      .run(
        day,
        amount,
        day,
        amount,
        config.day,
        month + "%",
        amount,
        config.month,
      );
    if (!result.changes) return;
    session.spent += amount;
    return (actual: number) => {
      if (!Number.isSafeInteger(actual) || actual < 0)
        throw Error("Invalid usage");
      db.prepare("UPDATE usage SET cost=cost+? WHERE day=?").run(
        actual - amount,
        day,
      );
      session.spent += actual - amount;
    };
  }
}

// Bound memory for anonymous traffic, including requests from rotating addresses.
export function windowLimit(max: number, period: number) {
  const hits = new Map<string, number[]>();
  function allow(ip: string, now = Date.now()) {
    const recent = (hits.get(ip) ?? []).filter((t) => t > now - period);
    if (recent.length >= max) return false;
    if (!hits.has(ip) && hits.size >= 4096) {
      for (const [key, times] of hits)
        if (times[times.length - 1] <= now - period) hits.delete(key);
      if (hits.size >= 4096) return false;
    }
    hits.set(ip, [...recent, now]);
    return true;
  }
  allow.retryAfterMs = (ip: string, now = Date.now()) =>
    Math.max(1, (hits.get(ip)?.[0] ?? now) + period - now);
  return allow;
}
