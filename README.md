# MoDA — the Museum of Digital Archives

**MODA GALLERY APP** · Professor Chilton's class humor project (`designgenai` on Vercel)

A museum where every work on the wall was made by an AI model, and the
visitors decide what is worth keeping. Members commission jokes, poems,
prints and film stills from a model, vote on what everyone else made, and
each night the winner of every department is acquired into a permanent
collection that anyone can browse.

This is the visitor-facing app. It is one of three that share one Supabase
database:

| App | Repo | For |
| --- | --- | --- |
| **The museum** (this one) | `ibabaig/designgenai` | Visitors and members |
| The admin area | [`ibabaig/adminmoda`](https://github.com/ibabaig/adminmoda) | Superadmins: data, media, settings |
| The prompt chain tool | [`ibabaig/promptmoda`](https://github.com/ibabaig/promptmoda) | Superadmins: building and testing prompts |

Built with Next.js 16 (App Router), Supabase (Postgres, Auth, Storage, RLS),
Google Gemini and Vercel.

---

## How the museum works

- **One wing a day.** A different gallery opens every day with one shared
  subject, such as *the famous modern artworks in this museum's historical
  collection*. All four departments work on that subject.
- **Four departments.** Humour and Poetry hang text. Prints and Film hang
  vector images drawn by the model in SVG, restricted to the museum's five
  inks so the collection looks like one institution.
- **Twenty-four schools.** Each department has six schools (Deadpan,
  Absurdist, Haiku, Sonnet, Risograph, Neo-Noir…). Picking a school is how
  a member steers the work without writing a prompt.
- **The house commission.** At midnight the museum commissions one work per
  department itself, so no gallery is ever empty. It is the baseline the
  members vote against.
- **Three commissions a day.** Each member gets three across the whole
  museum, so choosing where to spend them is part of it. A failed
  generation does not count.
- **Voting.** Members vote up or down on any work except their own.
- **Acquisition.** At midnight the top-voted work in each department joins
  the permanent collection, credited to the member who commissioned it. A
  day nobody voted is recorded too, in the exhibition history.

## Features

| Where | What you can do | Who |
| --- | --- | --- |
| `/` **Hello** | The landing exhibition, *HELLO, WORLD.* | Anyone |
| `/gallery` **Today** | Today's wing, its subject and all four departments | Anyone |
| `/captions` **Captions** | The Caption Room: rate the Humor Project study's captions, then see what the class and members said | Looking and the class verdict: anyone. Rating: members |
| `/gallery/[department]` | Read today's works, vote, commission, reword, withdraw | Reading: anyone. Acting: members |
| `/permanent` **Collection** | Every acquired work, by department, with credit lines | Anyone |
| `/archive` **Archive** | Each day's result per department, including empty days | Anyone |
| `/cafe` **Café** | Order a drink from twelve countries and take a seat with a note | Members |
| `/collection` **Historical** | The MoMA catalogue the museum riffs on | Anyone |
| `/profile` | Name and avatar | Members |
| Header **Admin** tab | Opens the admin area | Superadmins only |

### Watching the curator write (new)

Commissioning used to show a spinner. Now the commission panel streams the
generation as it happens, drawn as a code editor in the museum's own
colours:

1. the request: subject, school, model and its settings;
2. the model's thinking, as code comments (for models that think);
3. the work arriving chunk by chunk. Jokes and poems appear in the
   museum's serif; Prints and Film show the SVG source being drawn, tag by
   tag.

If Google's model is busy, the panel says so ("the press is busy (503);
trying again in 2s") instead of freezing. Each call has a 90 s timeout and
two retries.

### Rewording your own work (new)

After a joke or poem is hung, an editor opens under it with the text
filled in. Members can also press **Reword** on their own humour or poetry
on the wall.

- **Limits:** 280 characters for humour, 900 for poetry, shown on a meter
  that fills and turns red near the end ("212 / 280 · 68 left").
- Typing past the limit is refused. A paste keeps only what fits and never
  cuts the end of the work.
- Only your own text work, only today, and only until it is acquired.
- A reworded work says **"reworded by the member"** on the wall, and the
  model's original wording stays one click away under **As the model wrote
  it**.

The database enforces all of this as well as the page (migration 012): an
update policy, plus a trigger that lets members change the wording and
nothing else, applies the same limits, and keeps the original.

### The Caption Room (new)

`/captions` brings the course's Humor Project study into the museum. For a
year Columbia students rated AI-written captions for a set of pictures; the
museum keeps a slice of that archive (452 pictures, 6,200 captions, with
the class's ratings) and puts ten pictures out every day.

- **One caption at a time**, the way the study runs: look at the picture,
  read the caption, rate it on the study's six-point scale (*Didn't get it*
  to *Very funny*). Keys 1–6 rate, ← and → move.
- **"The class said."** After you rate, the room shows how the class rated
  the same caption, with your answer highlighted, and the museum members'
  verdict once at least three members have rated it.
- **Same room for everyone each day.** The pictures change at midnight
  (New York time), chosen by a hash of the date, so members can compare
  notes. Only captions the class actually rated are shown.
- **Visitors** can walk the room and open the class verdict; rating needs a
  member account. Members can change their rating; nobody can delete one.
- **What is recorded:** the rating, how long it took, and whether it came
  from a button or the keyboard, mirroring the study's own vote events.

**Where the data comes from.** `scripts/build-caption-archive.mjs` reads the
course's teaching snapshot (`03-data.sql`) and keeps public pictures with
public captions. It drops refusal text from image descriptions, hides
captions that match a short list of offensive patterns (`is_hidden`,
superadmins can still see them), and replaces flavor names that contain
people's names with `flavor-<id>`. The extract is written to
`sql_supabase/data/`, which is git-ignored: the teaching data is not
committed to this public repository. `scripts/load-caption-archive.mjs`
upserts it with the service-role key.

```bash
node scripts/build-caption-archive.mjs path/to/03-data.sql
node --env-file=.env.local scripts/load-caption-archive.mjs
```

**Database (migration 014).** Four read-only archive tables
(`archive_images`, `archive_captions`, `archive_flavors`,
`archive_categories`), `caption_ballots` for members' ratings (own rows
only, visible captions only, values 1–6, one per member per caption), and
two functions: `caption_room_day(date)` picks the day's room, and
`caption_room_tallies(ids)` returns member counts only for captions with
three or more ratings, so a lone member's rating is never exposed.

---

## Security model

- **Every page is public to read; every action is gated.** Server actions
  and the streaming endpoint check the session with `getClaims()` (never
  `getSession()`) and require a completed profile.
- **Row-level security is the second, independent gate.** A forged request
  straight to the database still cannot submit as another member, exceed
  three a day, vote on its own work, or edit someone else's.
- **Model-written SVG is never trusted.** It is sanitised against an
  allowlist of elements and colours, then rendered through an `<img>`
  `data:` URI, where browsers do not run scripts.
- **Sign-up gate.** Only allowed email domains and individually
  whitelisted addresses can create an account (managed in the admin area).

## Prompts live in the database

The prompts are not in the code. Each department draws a **prompt chain**
from the database by weighted mix, assembles it from ordered steps, and
fills placeholders such as `{{wing.subject}}` and `{{school.direction}}`.
Every attempt writes a `generation_requests` row and an `llm_responses`
row (tokens, latency, finish reason, sanitiser verdict), which the admin
area reports on. Chains are edited in the prompt chain tool, weights in the
admin area.

The model is set per chain. All museum chains currently use
`gemini-flash-lite-latest`.

---

## Running it

`.env.local` needs:

| Variable | Used for |
| --- | --- |
| `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Everything a visitor does, under RLS |
| `GEMINI_API_KEY` | Generation (server only, never `NEXT_PUBLIC_`) |
| `SUPABASE_SERVICE_ROLE_KEY`, `CRON_SECRET` | The midnight job only |
| `NEXT_PUBLIC_ADMIN_URL` | Where the header's Admin tab points |

```bash
npm install
npm run dev                  # http://localhost:3000
```

Database migrations run in order in the Supabase SQL editor: `008` (this
repo, `sql_supabase/`), `009`–`011` and `013` (in `adminmoda/supabase/` and
`promptmoda/supabase/`), then `012` (this repo).

Vercel: environment variables as above, a daily cron for
`/api/cron/daily-commission` (`vercel.json`), and **Deployment Protection
turned off** so visitors see the museum, not Vercel's login.
