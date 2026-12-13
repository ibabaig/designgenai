// Builds the Caption Room's archive from the course's Supabase teaching
// snapshot (supabase-teaching-data/03-data.sql, Oct 19 2026).
//
//   node scripts/build-caption-archive.mjs <path-to-03-data.sql>
//
// Writes sql_supabase/data/014_caption_archive_data.sql, which is
// git-ignored: the teaching data stays out of this public repository, and
// anyone with the course ZIP can regenerate the same file.
//
// WHAT IS TAKEN, AND WHAT IS NOT
// The snapshot's own guide says the full restore belongs in a new, empty
// project. This takes a small, anonymous slice instead:
//   - images marked is_public, that have at least one public caption
//   - public captions on those images
//   - per caption, vote TOTALS only: up/down, and the six-point study scale
//   - the humor flavors and image categories those rows refer to
// No profile ids, no per-person votes, no auth rows, no demographics.

import { createReadStream, mkdirSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import path from "node:path";
import { fileURLToPath } from "node:url";

const src = process.argv[2];
if (!src) {
  console.error("usage: node scripts/build-caption-archive.mjs <03-data.sql>");
  process.exit(1);
}

// The study's scale, in the enum's own order (01-schema.sql). Position + 1
// is the 1–6 value the Caption Room stores.
const SCALE = ["didnt get it", "not funny at all", "not very funny", "meh", "funny", "very funny"];

const images = new Map();      // id -> { url, description, isPublic }
const captions = new Map();    // id -> { imageId, flavorId, content, createdAt, isPublic }
const updown = new Map();      // caption id -> [up, down]
const scale = new Map();       // caption id -> [6 counts]
const flavors = new Map();     // id -> { slug, description }
const categories = new Map();  // id -> name
const imageCats = new Map();   // image id -> Set(category id)

// COPY text format: tab-separated, \N for null, backslash escapes.
function unescape(v) {
  if (v === "\\N") return null;
  return v.replace(/\\(.)/g, (_, c) => ({ n: "\n", t: "\t", r: "\r", "\\": "\\" })[c] ?? c);
}

let table = null;
let cols = null;
const rl = createInterface({ input: createReadStream(src, "utf8"), crlfDelay: Infinity });

for await (const line of rl) {
  if (line.startsWith("COPY public.")) {
    const m = line.match(/^COPY public\.(\w+) \((.*)\) FROM stdin;$/);
    table = m ? m[1] : null;
    cols = m ? m[2].split(",").map((c) => c.trim()) : null;
    continue;
  }
  if (!table) continue;
  if (line === "\\.") { table = null; continue; }

  const parts = line.split("\t");
  const r = Object.fromEntries(cols.map((c, i) => [c, parts[i]]));

  switch (table) {
    case "images":
      images.set(r.id, {
        url: unescape(r.url),
        description: unescape(r.image_description),
        isPublic: r.is_public === "t",
      });
      break;
    case "captions":
      captions.set(r.id, {
        imageId: r.image_id,
        flavorId: r.humor_flavor_id === "\\N" ? null : Number(r.humor_flavor_id),
        content: unescape(r.content),
        createdAt: r.created_datetime_utc,
        isPublic: r.is_public === "t",
      });
      break;
    case "caption_votes": {
      const t = updown.get(r.caption_id) ?? [0, 0];
      if (Number(r.vote_value) > 0) t[0] += 1; else t[1] += 1;
      updown.set(r.caption_id, t);
      break;
    }
    case "study_caption_vote_events": {
      const i = SCALE.indexOf(unescape(r.vote_value));
      if (i < 0) break;
      const t = scale.get(r.caption_id) ?? [0, 0, 0, 0, 0, 0];
      t[i] += 1;
      scale.set(r.caption_id, t);
      break;
    }
    case "humor_flavors":
      flavors.set(Number(r.id), { slug: unescape(r.slug), description: unescape(r.description) });
      break;
    case "common_use_categories":
      categories.set(Number(r.id), unescape(r.name).trim());
      break;
    case "common_use_category_image_mappings": {
      if (r.image_id === "\\N" || r.common_use_category_id === "\\N") break;
      const s = imageCats.get(r.image_id) ?? new Set();
      s.add(Number(r.common_use_category_id));
      imageCats.set(r.image_id, s);
      break;
    }
  }
}

// The descriptions were written by a vision model and often open with a
// celebrity-check disclaimer, or are a refusal outright. Neither is useful
// as alt text.
function cleanDescription(d) {
  if (!d) return null;
  if (/^(I'?m|I am) (unable|sorry|not able)/i.test(d)) return null;
  const t = d
    .replace(/^I did not find any (famous|recognizable)[^.]*\.\s*/i, "")
    .replace(/\s+/g, " ")
    .trim();
  return t ? t.slice(0, 600) : null;
}

const keptCaptions = [...captions.entries()].filter(([, c]) => {
  if (!c.isPublic || !c.content || !c.content.trim()) return false;
  const img = images.get(c.imageId);
  return Boolean(img && img.isPublic && img.url);
});
// These were public in the Humor Project, but the museum is open to anyone
// with a link. Captions matching sexual, slur or self-harm/violence terms
// load HIDDEN rather than being dropped: they never reach the Caption Room,
// and a superadmin can still review them. Plain profanity stays visible.
const HIDE = [
  /\b(nut(ted)?|cum|horny|porn|sex(ual)?|dick|cock|pussy|tits|boobs|blowjob|thot|onlyfans)\b/i,
  /\b(n[i1]gg|f[a@]g|retard|tranny|chink|spic|kike|dyke)\w*/i,
  /\b(kill (my|your)self|kms|kys|suicide|shoot(ing)?|rape\w*)\b/i,
];
const isHidden = (text) => HIDE.some((re) => re.test(text));

// Many flavor slugs and descriptions name the students or staff who made
// them ("…-LYDIA-…", "bread-nabiha"). Profiles in the snapshot are
// anonymized; these names are not. Only the descriptive house flavors keep
// their name and description in this public table; the rest become
// flavor-<id>, with no description.
const SHAREABLE_FLAVOR = /^(flavor-[a-z-]+|first-day-intern-energy)$/;
for (const [id, f] of flavors) {
  if (!SHAREABLE_FLAVOR.test(f.slug ?? "")) flavors.set(id, { slug: `flavor-${id}`, description: null });
}

const keptImageIds = new Set(keptCaptions.map(([, c]) => c.imageId));
const keptFlavorIds = new Set(keptCaptions.map(([, c]) => c.flavorId).filter((x) => x != null));

const q = (v) => (v == null ? "null" : `'${String(v).replace(/'/g, "''")}'`);
const out = [];
out.push("-- Generated by scripts/build-caption-archive.mjs. Do not edit; do not commit.");
out.push("begin;");
out.push("delete from public.archive_captions; delete from public.archive_images;");
out.push("delete from public.archive_flavors; delete from public.archive_categories;");

const catRows = [...categories.entries()].map(([id, name]) => `(${id}, ${q(name)})`);
out.push(`insert into public.archive_categories (id, name) values\n${catRows.join(",\n")};`);

const flavRows = [...keptFlavorIds].filter((id) => flavors.has(id))
  .map((id) => `(${id}, ${q(flavors.get(id).slug)}, ${q(flavors.get(id).description?.trim() || null)})`);
if (flavRows.length) out.push(`insert into public.archive_flavors (id, slug, description) values\n${flavRows.join(",\n")};`);

function chunked(rows, head) {
  for (let i = 0; i < rows.length; i += 500) out.push(`${head}\n${rows.slice(i, i + 500).join(",\n")};`);
}

chunked(
  [...keptImageIds].map((id) => {
    const img = images.get(id);
    const cats = [...(imageCats.get(id) ?? [])].filter((c) => categories.has(c)).sort((a, b) => a - b);
    return `(${q(id)}, ${q(img.url)}, ${q(cleanDescription(img.description))}, '{${cats.join(",")}}')`;
  }),
  "insert into public.archive_images (id, url, description, category_ids) values"
);

chunked(
  keptCaptions.map(([id, c]) => {
    const [up, down] = updown.get(id) ?? [0, 0];
    const s = scale.get(id) ?? [0, 0, 0, 0, 0, 0];
    const flavor = c.flavorId != null && flavors.has(c.flavorId) ? c.flavorId : "null";
    return `(${q(id)}, ${q(c.imageId)}, ${flavor}, ${q(c.content.trim())}, ${q(c.createdAt)}, ${up}, ${down}, '{${s.join(",")}}', ${isHidden(c.content)})`;
  }),
  "insert into public.archive_captions (id, image_id, flavor_id, content, written_at, class_up, class_down, class_scale, is_hidden) values"
);
out.push("commit;");

const outDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "sql_supabase", "data");
mkdirSync(outDir, { recursive: true });
const outFile = path.join(outDir, "014_caption_archive_data.sql");
writeFileSync(outFile, out.join("\n\n") + "\n");

// The same rows as JSON, for scripts/load-caption-archive.mjs. The SQL file
// is for the Supabase SQL editor; the JSON is for loading over the API,
// since 1.6 MB of SQL is more than the editor takes comfortably.
const json = {
  categories: [...categories.entries()].map(([id, name]) => ({ id, name })),
  flavors: [...keptFlavorIds].filter((id) => flavors.has(id)).map((id) => ({
    id, slug: flavors.get(id).slug, description: flavors.get(id).description?.trim() || null,
  })),
  images: [...keptImageIds].map((id) => ({
    id,
    url: images.get(id).url,
    description: cleanDescription(images.get(id).description),
    category_ids: [...(imageCats.get(id) ?? [])].filter((c) => categories.has(c)).sort((a, b) => a - b),
  })),
  captions: keptCaptions.map(([id, c]) => ({
    id,
    image_id: c.imageId,
    flavor_id: c.flavorId != null && flavors.has(c.flavorId) ? c.flavorId : null,
    content: c.content.trim(),
    written_at: c.createdAt,
    class_up: (updown.get(id) ?? [0, 0])[0],
    class_down: (updown.get(id) ?? [0, 0])[1],
    class_scale: scale.get(id) ?? [0, 0, 0, 0, 0, 0],
    is_hidden: isHidden(c.content),
  })),
};
writeFileSync(path.join(outDir, "014_caption_archive_data.json"), JSON.stringify(json));

const withScale = keptCaptions.filter(([id]) => scale.has(id)).length;
const withUpdown = keptCaptions.filter(([id]) => updown.has(id)).length;
console.log(JSON.stringify({
  images: keptImageIds.size,
  captions: keptCaptions.length,
  captionsWithUpDown: withUpdown,
  captionsWithScale: withScale,
  hidden: keptCaptions.filter(([, c]) => isHidden(c.content)).length,
  flavors: flavRows.length,
  categories: catRows.length,
  file: outFile,
}, null, 1));
