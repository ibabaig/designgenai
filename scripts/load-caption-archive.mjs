// Loads the Caption Room's archive into Supabase.
//
//   node scripts/build-caption-archive.mjs <path-to-03-data.sql>   # once
//   node --env-file=.env.local scripts/load-caption-archive.mjs
//
// Reads sql_supabase/data/014_caption_archive_data.json and upserts it, so
// running it twice changes nothing. Needs migration 014 applied first.
//
// Uses SUPABASE_SERVICE_ROLE_KEY because the archive tables are read-only
// to every signed-in role by design (014 grants nobody insert). The key is
// read from the environment and never printed.

import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createClient } from "@supabase/supabase-js";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) {
  console.error("Set NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY (node --env-file=.env.local …).");
  process.exit(1);
}

const file = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "sql_supabase", "data", "014_caption_archive_data.json");
const data = JSON.parse(readFileSync(file, "utf8"));
const db = createClient(url, key, { auth: { persistSession: false } });

async function upsert(table, rows, size = 500) {
  for (let i = 0; i < rows.length; i += size) {
    const { error } = await db.from(table).upsert(rows.slice(i, i + size), { onConflict: "id" });
    if (error) throw new Error(`${table} rows ${i}–${i + size}: ${error.message}`);
  }
  const { count, error } = await db.from(table).select("id", { count: "exact", head: true });
  if (error) throw new Error(`${table} count: ${error.message}`);
  console.log(`${table}: sent ${rows.length}, table now holds ${count}`);
}

// Parents first: captions reference images and flavors.
await upsert("archive_categories", data.categories);
await upsert("archive_flavors", data.flavors);
await upsert("archive_images", data.images);
await upsert("archive_captions", data.captions);
