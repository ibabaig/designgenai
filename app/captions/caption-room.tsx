"use client";

import { useCallback, useEffect, useMemo, useRef, useState, useTransition } from "react";
import { SCALE, type InputMethod, type RoomImage, type ScaleValue } from "@/lib/caption-room";
import { rateCaption } from "./actions";

// One caption at a time, the way the humor study runs: look, read, rate,
// then the reveal. Members rate; visitors can still open the reveal, so
// the room is worth walking through signed out.

type Step = { image: RoomImage; imageIndex: number; captionIndex: number; caption: RoomImage["captions"][number] };

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
const pct = (n: number, total: number) => (total > 0 ? Math.round((n / total) * 100) : 0);

export default function CaptionRoom({
  images,
  canVote,
  signInHref,
  day,
}: {
  images: RoomImage[];
  canVote: boolean;
  signInHref: string;
  day: string;
}) {
  const steps: Step[] = useMemo(
    () =>
      images.flatMap((image, imageIndex) =>
        image.captions.map((caption, captionIndex) => ({ image, imageIndex, captionIndex, caption }))
      ),
    [images]
  );

  const [values, setValues] = useState<Record<string, ScaleValue>>(() =>
    Object.fromEntries(
      steps.filter((s) => s.caption.myValue != null).map((s) => [s.caption.id, s.caption.myValue as ScaleValue])
    )
  );
  const [members, setMembers] = useState<Record<string, number[] | null>>(() =>
    Object.fromEntries(steps.map((s) => [s.caption.id, s.caption.members]))
  );
  const [peeked, setPeeked] = useState<Record<string, boolean>>({});
  // Members pick up where they left off; visitors start at the beginning.
  const [index, setIndex] = useState(() => {
    if (!canVote) return 0;
    const first = steps.findIndex((s) => s.caption.myValue == null);
    return first === -1 ? steps.length : first;
  });
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const shownAt = useRef<number>(0);

  const step = index < steps.length ? steps[index] : null;
  const rated = Object.keys(values).length;

  // When this caption appeared, for the study's time-to-vote measure.
  useEffect(() => {
    shownAt.current = performance.now();
  }, [index]);

  const vote = useCallback(
    (value: ScaleValue, method: InputMethod) => {
      if (!canVote || !step) return;
      const id = step.caption.id;
      const previous = values[id];
      const ms = performance.now() - shownAt.current;
      setValues((v) => ({ ...v, [id]: value }));
      setError(null);
      startTransition(async () => {
        const result = await rateCaption(id, value, ms, method);
        if (result.ok) {
          setMembers((m) => ({ ...m, [id]: result.members }));
        } else {
          setValues((v) => {
            const next = { ...v };
            if (previous) next[id] = previous;
            else delete next[id];
            return next;
          });
          setError(result.message);
        }
      });
    },
    [canVote, step, values]
  );

  const revealed = step ? values[step.caption.id] != null || peeked[step.caption.id] : false;

  const next = useCallback(() => {
    setError(null);
    setIndex((i) => Math.min(i + 1, steps.length));
  }, [steps.length]);
  const back = useCallback(() => {
    setError(null);
    setIndex((i) => Math.max(i - 1, 0));
  }, []);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return;
      if (/^[1-6]$/.test(e.key) && canVote) {
        e.preventDefault();
        vote(Number(e.key) as ScaleValue, "keyboard");
      } else if (e.key === "ArrowRight" && revealed) {
        e.preventDefault();
        next();
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        back();
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [canVote, vote, revealed, next, back]);

  if (!step) {
    return <RoomDone steps={steps} values={values} canVote={canVote} day={day} onRestart={() => setIndex(0)} />;
  }

  const { image, imageIndex, captionIndex, caption } = step;
  const myValue = values[caption.id] ?? null;
  const upcoming = steps[index + 1]?.image;

  return (
    <section className="caption-room" aria-label="The Caption Room">
      <div className="caption-progress" aria-live="polite">
        <span>
          Picture {imageIndex + 1} of {images.length} · caption {captionIndex + 1} of {image.captions.length}
        </span>
        {canVote && (
          <span>
            {rated} of {steps.length} rated today
          </span>
        )}
        <span className="caption-progress-bar" aria-hidden="true">
          <span style={{ width: `${pct(canVote ? rated : index, steps.length)}%` }} />
        </span>
      </div>

      <div className="caption-stage">
        <figure className="caption-plate">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            key={image.id}
            src={image.url}
            alt={image.description ?? "A picture from the Humor Project's study."}
          />
          {image.categories.length > 0 && (
            <figcaption>
              {image.categories.map((c) => (
                <span key={c}>{c}</span>
              ))}
            </figcaption>
          )}
        </figure>

        <div className="caption-card">
          <p className="museum-kicker">THE CAPTION</p>
          <blockquote className="caption-text">{caption.content}</blockquote>

          <fieldset className="caption-scale" disabled={!canVote}>
            <legend>How funny is it?</legend>
            {SCALE.map((s) => (
              <button
                key={s.value}
                type="button"
                className={myValue === s.value ? "is-chosen" : undefined}
                aria-pressed={myValue === s.value}
                onClick={() => vote(s.value as ScaleValue, "button")}
              >
                <kbd>{s.value}</kbd>
                {s.label}
              </button>
            ))}
          </fieldset>

          {!canVote && (
            <p className="caption-signin">
              <a href={signInHref}>Sign in to rate.</a> You can still see what the class said.
            </p>
          )}
          {error && <p role="alert">{error}</p>}

          {revealed ? (
            <Verdict caption={caption} myValue={myValue} members={members[caption.id] ?? null} />
          ) : (
            !canVote && (
              <button
                type="button"
                className="caption-peek"
                onClick={() => setPeeked((p) => ({ ...p, [caption.id]: true }))}
              >
                Show what the class said
              </button>
            )
          )}

          <div className="caption-nav">
            <button type="button" onClick={back} disabled={index === 0}>
              ← Back
            </button>
            <button type="button" className="caption-next" onClick={next} disabled={!revealed || pending}>
              {index === steps.length - 1 ? "Finish" : "Next →"}
            </button>
          </div>
        </div>
      </div>

      {/* Warm the cache for the next picture so it doesn't pop in. */}
      {upcoming && upcoming.id !== image.id && (
        // eslint-disable-next-line @next/next/no-img-element
        <img className="caption-preload" src={upcoming.url} alt="" aria-hidden="true" />
      )}
    </section>
  );
}

function Bars({
  counts,
  highlight,
  label,
}: {
  counts: number[];
  highlight: ScaleValue | null;
  label: string;
}) {
  const total = sum(counts);
  return (
    <table className="verdict-bars">
      <caption>
        {label} · {total.toLocaleString()} {total === 1 ? "rating" : "ratings"}
      </caption>
      <tbody>
        {SCALE.map((s, i) => (
          <tr key={s.value} className={highlight === s.value ? "is-mine" : undefined}>
            <th scope="row">{s.label}</th>
            <td>
              <span className="verdict-track">
                <span style={{ width: `${pct(counts[i], total)}%` }} />
              </span>
            </td>
            <td className="verdict-pct">{pct(counts[i], total)}%</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function Verdict({
  caption,
  myValue,
  members,
}: {
  caption: RoomImage["captions"][number];
  myValue: ScaleValue | null;
  members: number[] | null;
}) {
  const total = sum(caption.classScale);
  const funny = caption.classScale[4] + caption.classScale[5];

  return (
    <div className="verdict" aria-live="polite">
      {total > 0 ? (
        <>
          <p className="verdict-headline">
            {pct(funny, total)}% of the class found it funny or very funny.
            {myValue && (
              <>
                {" "}
                {pct(caption.classScale[myValue - 1], total)}% answered the same as you.
              </>
            )}
          </p>
          <Bars counts={caption.classScale} highlight={myValue} label="The class" />
        </>
      ) : (
        <p className="verdict-headline">
          The class voted ▲ {caption.classUp} · ▼ {caption.classDown}.
        </p>
      )}

      {members ? (
        <Bars counts={members} highlight={myValue} label="Members of the museum" />
      ) : (
        <p className="verdict-note">
          The members&apos; verdict appears once three members have rated this caption.
        </p>
      )}

      {caption.voice && <p className="verdict-note">Written in the voice: “{caption.voice}”</p>}
    </div>
  );
}

function RoomDone({
  steps,
  values,
  canVote,
  day,
  onRestart,
}: {
  steps: Step[];
  values: Record<string, ScaleValue>;
  canVote: boolean;
  day: string;
  onRestart: () => void;
}) {
  const ratedSteps = steps.filter((s) => values[s.caption.id] != null && sum(s.caption.classScale) > 0);
  const matchedTop = ratedSteps.filter((s) => {
    const counts = s.caption.classScale;
    const top = counts.indexOf(Math.max(...counts)) + 1;
    return values[s.caption.id] === top;
  }).length;
  const avgAgree =
    ratedSteps.length > 0
      ? Math.round(
          (ratedSteps.reduce((a, s) => a + s.caption.classScale[values[s.caption.id] - 1] / sum(s.caption.classScale), 0) /
            ratedSteps.length) *
            100
        )
      : 0;
  const date = new Date(`${day}T12:00:00`).toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" });

  return (
    <section className="caption-room caption-done">
      <p className="museum-kicker">THE ROOM CLOSES AT MIDNIGHT</p>
      <h2>That&apos;s {date}&apos;s room.</h2>
      {canVote && ratedSteps.length > 0 ? (
        <p>
          You rated {Object.keys(values).length} captions. Your answer matched the class&apos;s most common
          answer {matchedTop} {matchedTop === 1 ? "time" : "times"} out of {ratedSteps.length}, and on average{" "}
          {avgAgree}% of the class answered the same way you did.
        </p>
      ) : (
        <p>New pictures come out of storage at midnight.</p>
      )}
      <div className="caption-nav">
        <button type="button" onClick={onRestart}>
          ← Walk through again
        </button>
        <a className="caption-next" href="/gallery">
          Today&apos;s hanging →
        </a>
      </div>
    </section>
  );
}
