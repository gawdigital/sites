// The Worker's bindings. They exist only while a request is served, so nothing prerendered may ask for them.

/** The database (`DB` in `wrangler.jsonc`). Throws when there is none: no page has anything to show instead of it. */
export async function database(): Promise<D1Database> {
  const { env } = await import('cloudflare:workers');
  const { DB } = env as { DB?: D1Database };
  if (!DB) throw new Error('The Worker has no D1 binding "DB".');
  return DB;
}
