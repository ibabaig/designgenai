import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { ProfileRepository, isComplete } from "@/lib/profiles";
import { loadRoom, roomDay } from "@/lib/caption-room";
import CaptionRoom from "./caption-room";
import "../museum.css";
import "../galleries.css";
import "./captions.css";

// PUBLIC, like every room in the museum: anyone can look at the pictures
// and see what the class said. Rating is for members, enforced by the
// server action and by RLS on caption_ballots.
export const dynamic = "force-dynamic";

export const metadata = {
  title: "The Caption Room — Museum of Digital Archives",
  description:
    "Rate AI-written captions on the Humor Project study's six-point scale, then see what Columbia students said.",
};

export default async function CaptionRoomPage() {
  const supabase = await createClient();
  const { data } = await supabase.auth.getClaims();
  const userId = (data?.claims?.sub as string | undefined) ?? null;
  const profile = userId ? await new ProfileRepository(supabase).findById(userId) : null;
  const canVote = Boolean(userId && isComplete(profile));

  const day = roomDay();
  const images = await loadRoom(supabase, day, canVote ? userId : null);
  const captionCount = images.reduce((n, i) => n + i.captions.length, 0);

  const signInHref = userId ? "/onboarding" : "/login?next=/captions";

  return (
    <main className="museum-page caption-room-page">
      <header className="museum-header">
        <p>MUSEUM OF DIGITAL ARCHIVES · THE CAPTION ROOM</p>
        <h1>The Caption Room.</h1>
        <p>
          For a year, Columbia students rated AI-written captions for these
          pictures in the Humor Project&apos;s study: more than 6,000 captions
          and 360,000 ratings. Today {images.length} pictures come out of storage,
          with {captionCount} of their captions.
        </p>
        <p>
          Read a caption and say how funny it is, on the study&apos;s own
          six-point scale. Then see what the class said, and what the
          museum&apos;s members said.
        </p>
        <p className="caption-room-hint">
          New pictures every day at midnight. On a keyboard, 1–6 rates and →
          moves on.
        </p>
        <nav className="museum-nav">
          <Link href="/gallery">Today&apos;s hanging</Link>
          <Link href="/permanent">The permanent collection</Link>
          {!canVote && (
            <Link href={signInHref}>
              {userId ? "Complete your profile to rate" : "Member sign in to rate"}
            </Link>
          )}
        </nav>
      </header>

      {images.length === 0 ? (
        <section className="museum-empty">
          <p>The Caption Room is being rehung. Please come back shortly.</p>
        </section>
      ) : (
        <CaptionRoom images={images} canVote={canVote} signInHref={signInHref} day={day} />
      )}
    </main>
  );
}
