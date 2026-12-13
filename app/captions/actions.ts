"use server";

import { requireCompleteProfile } from "@/lib/profiles";
import { isScaleValue, membersVerdict, type InputMethod } from "@/lib/caption-room";

export type RateResult =
  | { ok: true; members: number[] | null }
  | { ok: false; message: string };

const METHODS: InputMethod[] = ["button", "keyboard", "swipe"];

// Gate one is requireCompleteProfile() (a verified session and a name).
// Gate two is RLS on caption_ballots: own ballots only, visible captions
// only, values 1–6. A member may change their mind; nobody deletes.
export async function rateCaption(
  captionId: string,
  value: number,
  timeToVoteMs: number | null,
  inputMethod: InputMethod
): Promise<RateResult> {
  if (!isScaleValue(value)) return { ok: false, message: "Pick one of the six answers." };
  if (!METHODS.includes(inputMethod)) return { ok: false, message: "Unknown input." };
  if (!/^[0-9a-f-]{36}$/i.test(captionId)) return { ok: false, message: "No such caption." };
  const ms =
    typeof timeToVoteMs === "number" && Number.isFinite(timeToVoteMs)
      ? Math.min(Math.max(Math.round(timeToVoteMs), 0), 3_600_000)
      : null;

  try {
    const { supabase, userId } = await requireCompleteProfile();

    const row = { caption_id: captionId, value, time_to_vote_ms: ms, input_method: inputMethod };
    const { error } = await supabase.from("caption_ballots").insert(row);

    if (error?.code === "23505") {
      // Already rated: this is a change of mind.
      const { error: updateError } = await supabase
        .from("caption_ballots")
        .update({ value, time_to_vote_ms: ms, input_method: inputMethod, updated_at: new Date().toISOString() })
        .eq("caption_id", captionId)
        .eq("member_id", userId);
      if (updateError) throw new Error(updateError.message);
    } else if (error) {
      throw new Error(error.message);
    }

    const members = await membersVerdict(supabase, [captionId]);
    return { ok: true, members: members.get(captionId) ?? null };
  } catch (e) {
    // requireCompleteProfile() redirects by throwing; let that through.
    if (e && typeof e === "object" && "digest" in e) throw e;
    return { ok: false, message: e instanceof Error ? e.message : "Could not record that." };
  }
}
