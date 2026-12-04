import { Client, type QueryResultRow } from "pg";
import { getCloudflareContext } from "@opennextjs/cloudflare";

/**
 * Database access for Cloudflare Workers.
 *
 * Workers cannot reuse a database connection across requests, so instead of one shared Pool
 * every query (or transaction) opens its own connection and closes it when done.
 *
 * - If a Hyperdrive binding named HYPERDRIVE exists (see wrangler.jsonc), it is used: Hyperdrive
 *   keeps warm pooled connections to Neon, so each request connects fast.
 * - Otherwise DATABASE_URL is used directly. Use Neon's *pooled* connection string
 *   (the host contains "-pooler").
 *
 * The exported `db` keeps the same shape the API routes already use:
 *   db.query(sql, params)            -> one-off query
 *   const c = await db.connect()     -> client for a transaction; call c.release() when done
 */

function connectionString(): { url: string; direct: boolean } {
  try {
    const env = getCloudflareContext().env as { HYPERDRIVE?: { connectionString: string } };
    if (env.HYPERDRIVE?.connectionString) return { url: env.HYPERDRIVE.connectionString, direct: false };
  } catch {
    // Not running inside a Worker (e.g. `next dev` without bindings): fall back to DATABASE_URL.
  }
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not configured");
  return { url, direct: true };
}

function newClient(): Client {
  const { url, direct } = connectionString();
  return new Client({
    connectionString: url,
    connectionTimeoutMillis: 5000,
    // Hyperdrive handles TLS to Neon itself; a direct connection to Neon must use TLS.
    ssl: direct && url.includes("neon.tech") ? { rejectUnauthorized: true } : undefined,
  });
}

export type DbClient = Client & { release: () => void };

export const db = {
  async query<R extends QueryResultRow = QueryResultRow>(text: string, params?: unknown[]) {
    const c = newClient();
    await c.connect();
    try {
      return await c.query<R>(text, params);
    } finally {
      await c.end().catch(() => {});
    }
  },

  async connect(): Promise<DbClient> {
    const c = newClient();
    await c.connect();
    return Object.assign(c, {
      release: () => {
        c.end().catch(() => {});
      },
    });
  },
};
