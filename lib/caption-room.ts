import type { createClient } from "@/lib/supabase/server";

type DbClient = Awaited<ReturnType<typeof createClient>>;

// THE CAPTION ROOM. Images and captions from the Humor Project's study
// (a slice of the course's teaching snapshot, migration 014), voted on
// with the study's own six-point scale.
//
// The scale, in the study's order. A ballot stores position + 1, and an
// archive caption's class_scale holds the class's counts in this order.
export const SCALE = [
  { value: 1, label: "Didn’t get it" },
  { value: 2, label: "Not funny at all" },
  { value: 3, label: "Not very funny" },
  { value: 4, label: "Meh" },
  { value: 5, label: "Funny" },
  { value: 6, label: "Very funny" },
] as const;

export type ScaleValue = 1 | 2 | 3 | 4 | 5 | 6;
export type InputMethod = "button" | "keyboard" | "swipe";

export function isScaleValue(v: unknown): v is ScaleValue {
  return typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= 6;
}

export type RoomCaption = {
  id: string;
  content: string;
  // Only the descriptive house flavors have a description to show;
  // see scripts/build-caption-archive.mjs.
  voice: string | null;
  classScale: number[]; // six counts
  classUp: number;
  classDown: number;
  members: number[] | null; // six counts, or null under three voters
  myValue: ScaleValue | null;
};

export type RoomImage = {
  id: string;
  url: string;
  description: string | null;
  categories: string[];
  captions: RoomCaption[];
};

// The room turns over at midnight in New York, where the museum is.
export function roomDay(now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/New_York",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now); // en-CA formats as YYYY-MM-DD
}

function sixCounts(rows: { value: number; n: number }[]): number[] {
  const out = [0, 0, 0, 0, 0, 0];
  for (const r of rows) if (r.value >= 1 && r.value <= 6) out[r.value - 1] += r.n;
  return out;
}

// Membership tallies for some captions. The database returns nothing for a
// caption with fewer than three ballots, so a lone voter stays private.
export async function membersVerdict(
  db: DbClient,
  captionIds: string[]
): Promise<Map<string, number[]>> {
  const out = new Map<string, number[]>();
  if (captionIds.length === 0) return out;
  const { data, error } = await db.rpc("caption_room_tallies", { p_caption_ids: captionIds });
  if (error) throw new Error(`Could not count the room's ballots: ${error.message}`);
  const grouped = new Map<string, { value: number; n: number }[]>();
  for (const r of (data ?? []) as { caption_id: string; value: number; n: number }[]) {
    grouped.set(r.caption_id, [...(grouped.get(r.caption_id) ?? []), r]);
  }
  for (const [id, rows] of grouped) out.set(id, sixCounts(rows));
  return out;
}

export async function loadRoom(
  db: DbClient,
  day: string,
  memberId: string | null
): Promise<RoomImage[]> {
  const { data: picks, error } = await db.rpc("caption_room_day", { p_day: day });
  if (error) throw new Error(`Could not open the Caption Room: ${error.message}`);
  const order = (picks ?? []) as {
    image_position: number;
    caption_position: number;
    image_id: string;
    caption_id: string;
  }[];
  if (order.length === 0) return [];

  const imageIds = [...new Set(order.map((p) => p.image_id))];
  const captionIds = order.map((p) => p.caption_id);

  const [images, captions, categories, ballots, members] = await Promise.all([
    db.from("archive_images").select("id, url, description, category_ids").in("id", imageIds),
    db
      .from("archive_captions")
      .select("id, content, class_up, class_down, class_scale, archive_flavors(slug, description)")
      .in("id", captionIds),
    db.from("archive_categories").select("id, name"),
    memberId
      ? db.from("caption_ballots").select("caption_id, value").in("caption_id", captionIds)
      : Promise.resolve({ data: [], error: null }),
    membersVerdict(db, captionIds),
  ]);
  for (const r of [images, captions, categories, ballots]) {
    if (r.error) throw new Error(`Could not open the Caption Room: ${r.error.message}`);
  }

  const catName = new Map(
    ((categories.data ?? []) as { id: number; name: string }[]).map((c) => [c.id, c.name])
  );
  const mine = new Map(
    ((ballots.data ?? []) as { caption_id: string; value: number }[]).map((b) => [
      b.caption_id,
      b.value as ScaleValue,
    ])
  );
  type CaptionRow = {
    id: string;
    content: string;
    class_up: number;
    class_down: number;
    class_scale: number[];
    archive_flavors: { slug: string; description: string | null } | null;
  };
  const captionById = new Map(
    ((captions.data ?? []) as unknown as CaptionRow[]).map((c) => [c.id, c])
  );
  const imageById = new Map(
    ((images.data ?? []) as { id: string; url: string; description: string | null; category_ids: number[] }[]).map(
      (i) => [i.id, i]
    )
  );

  const room: RoomImage[] = [];
  for (const imageId of imageIds) {
    const img = imageById.get(imageId);
    if (!img) continue;
    const caps: RoomCaption[] = [];
    for (const p of order.filter((o) => o.image_id === imageId)) {
      const c = captionById.get(p.caption_id);
      if (!c) continue;
      caps.push({
        id: c.id,
        content: c.content,
        voice: c.archive_flavors?.description ?? null,
        classScale: c.class_scale,
        classUp: c.class_up,
        classDown: c.class_down,
        members: members.get(c.id) ?? null,
        myValue: mine.get(c.id) ?? null,
      });
    }
    if (caps.length === 0) continue;
    room.push({
      id: img.id,
      url: img.url,
      description: img.description,
      categories: img.category_ids.map((id) => catName.get(id)).filter((n): n is string => Boolean(n)),
      captions: caps,
    });
  }
  return room;
}
