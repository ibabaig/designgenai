-- 014 · The Caption Room
--
-- Brings the humor study's loop into the museum: an image, a caption, and
-- "how funny is it?" on the study's six-point scale.
--
-- Two halves:
--   1. The ARCHIVE: a small, anonymous slice of the course's Supabase
--      teaching snapshot (Oct 19, 2026). Public images, their public
--      captions, and per-caption vote TOTALS from the class. No profile ids,
--      no per-person votes, no auth rows. Read-only: rows arrive only through
--      sql_supabase/data/014_caption_archive_data.sql, which
--      scripts/build-caption-archive.mjs generates and git ignores.
--   2. BALLOTS: the museum's own members voting on those captions. Kept
--      apart from the archive, so the class's verdict stays a fixed record
--      and the membership's is a separate, growing one.
--
-- Run after 008–013. Safe to re-run.

-- ---------------------------------------------------------------------
-- 1. The archive
-- ---------------------------------------------------------------------

create table if not exists public.archive_categories (
  id   smallint primary key,
  name text not null
);

create table if not exists public.archive_flavors (
  id          bigint primary key,
  slug        text not null,
  description text
);

create table if not exists public.archive_images (
  id           uuid primary key,
  url          text not null check (url ~ '^https://'),
  description  text,
  category_ids smallint[] not null default '{}'
);
create index if not exists archive_images_categories_idx
  on public.archive_images using gin (category_ids);

-- class_scale holds the six study counts in the study's own order:
-- didn't get it, not funny at all, not very funny, meh, funny, very funny.
-- Position + 1 is the value a member's ballot stores.
create table if not exists public.archive_captions (
  id          uuid primary key,
  image_id    uuid not null references public.archive_images (id) on delete cascade,
  flavor_id   bigint references public.archive_flavors (id) on delete set null,
  content     text not null check (length(btrim(content)) > 0),
  written_at  timestamptz,
  class_up    integer not null default 0 check (class_up >= 0),
  class_down  integer not null default 0 check (class_down >= 0),
  class_scale integer[] not null default '{0,0,0,0,0,0}' check (cardinality(class_scale) = 6),
  -- Set at load time for captions matching sexual, slur or self-harm terms.
  -- Hidden captions never reach the Caption Room; superadmins can review
  -- them and change the flag.
  is_hidden   boolean not null default false
);
create index if not exists archive_captions_image_idx on public.archive_captions (image_id);

alter table public.archive_categories enable row level security;
alter table public.archive_flavors    enable row level security;
alter table public.archive_images     enable row level security;
alter table public.archive_captions   enable row level security;

-- Reading is public, like every room in the museum. Writing is nobody's
-- business but the loader (postgres, outside RLS) and, for one column,
-- superadmins.
revoke all on public.archive_categories, public.archive_flavors,
              public.archive_images, public.archive_captions from anon, authenticated;
grant select on public.archive_categories, public.archive_flavors,
                public.archive_images, public.archive_captions to anon, authenticated;
grant update (is_hidden) on public.archive_captions to authenticated;

drop policy if exists "anyone reads archive categories" on public.archive_categories;
create policy "anyone reads archive categories" on public.archive_categories
  for select to anon, authenticated using (true);

drop policy if exists "anyone reads archive flavors" on public.archive_flavors;
create policy "anyone reads archive flavors" on public.archive_flavors
  for select to anon, authenticated using (true);

drop policy if exists "anyone reads archive images" on public.archive_images;
create policy "anyone reads archive images" on public.archive_images
  for select to anon, authenticated using (true);

drop policy if exists "anyone reads visible archive captions" on public.archive_captions;
create policy "anyone reads visible archive captions" on public.archive_captions
  for select to anon, authenticated
  using (not is_hidden or (select public.is_superadmin()));

drop policy if exists "superadmins hide or show archive captions" on public.archive_captions;
create policy "superadmins hide or show archive captions" on public.archive_captions
  for update to authenticated
  using ((select public.is_superadmin()))
  with check ((select public.is_superadmin()));

-- ---------------------------------------------------------------------
-- 2. Ballots
-- ---------------------------------------------------------------------

create table if not exists public.caption_ballots (
  id              bigint generated always as identity primary key,
  member_id       uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  caption_id      uuid not null references public.archive_captions (id) on delete cascade,
  value           smallint not null check (value between 1 and 6),
  time_to_vote_ms integer check (time_to_vote_ms between 0 and 3600000),
  input_method    text not null check (input_method in ('button', 'keyboard', 'swipe')),
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  unique (member_id, caption_id)
);
create index if not exists caption_ballots_caption_idx on public.caption_ballots (caption_id);

alter table public.caption_ballots enable row level security;

-- Ballots are private: a member sees and changes only their own. Nobody
-- deletes. anon gets nothing at all.
revoke all on public.caption_ballots from anon, authenticated;
grant select, insert on public.caption_ballots to authenticated;
grant update (value, time_to_vote_ms, input_method, updated_at) on public.caption_ballots to authenticated;

drop policy if exists "members cast own ballots" on public.caption_ballots;
create policy "members cast own ballots" on public.caption_ballots
  for insert to authenticated
  with check (
    member_id = (select auth.uid())
    and exists (select 1 from public.archive_captions c
                 where c.id = caption_ballots.caption_id and not c.is_hidden)
  );

drop policy if exists "members change own ballots" on public.caption_ballots;
create policy "members change own ballots" on public.caption_ballots
  for update to authenticated
  using (member_id = (select auth.uid()))
  with check (member_id = (select auth.uid()));

drop policy if exists "members read own ballots" on public.caption_ballots;
create policy "members read own ballots" on public.caption_ballots
  for select to authenticated
  using (member_id = (select auth.uid()));

drop policy if exists "superadmins read all ballots" on public.caption_ballots;
create policy "superadmins read all ballots" on public.caption_ballots
  for select to authenticated
  using ((select public.is_superadmin()));

-- ---------------------------------------------------------------------
-- 3. The membership's verdict, without exposing anyone's ballot
-- ---------------------------------------------------------------------
-- Counts per caption and value, and only for captions at least three
-- members have voted on: with one or two voters, a total would say how a
-- particular person voted. Security definer so it can count ballots the
-- caller cannot read; search_path pinned so it cannot be hijacked.

create or replace function public.caption_room_tallies(p_caption_ids uuid[])
returns table (caption_id uuid, value smallint, n integer)
language sql
stable
security definer
set search_path = ''
as $$
  with asked as (
    select unnest(p_caption_ids[1:200]) as id
  ),
  enough as (
    select b.caption_id
      from public.caption_ballots b
      join asked a on a.id = b.caption_id
      join public.archive_captions c on c.id = b.caption_id and not c.is_hidden
     group by b.caption_id
    having count(*) >= 3
  )
  select b.caption_id, b.value, count(*)::integer
    from public.caption_ballots b
    join enough e on e.caption_id = b.caption_id
   group by b.caption_id, b.value;
$$;

revoke all on function public.caption_room_tallies(uuid[]) from public;
grant execute on function public.caption_room_tallies(uuid[]) to anon, authenticated;

-- ---------------------------------------------------------------------
-- 4. Today's room
-- ---------------------------------------------------------------------
-- Which images and captions come out of storage on a given day. Stable for
-- the whole day (ordered by md5 of the date and the id), different the next
-- day, and the same for every visitor, so people can compare notes.
--
-- Only captions the class actually voted on are eligible, so the reveal
-- always has something to show, and only images with at least three of
-- them. Security invoker: RLS already keeps hidden captions out.

create or replace function public.caption_room_day(
  p_day       date,
  p_images    integer default 10,
  p_per_image integer default 4
)
returns table (image_position integer, caption_position integer, image_id uuid, caption_id uuid)
language sql
stable
security invoker
set search_path = ''
as $$
  with voted as (
    select c.id, c.image_id
      from public.archive_captions c
     where not c.is_hidden
       and c.class_up + c.class_down
           + (select coalesce(sum(x), 0) from unnest(c.class_scale) x) > 0
  ),
  pool as (
    select v.image_id from voted v group by v.image_id having count(*) >= 3
  ),
  picked as (
    select p.image_id,
           row_number() over (order by md5(p_day::text || p.image_id::text)) as pos
      from pool p
     order by md5(p_day::text || p.image_id::text)
     limit least(greatest(p_images, 1), 20)
  ),
  caps as (
    select v.image_id, v.id,
           row_number() over (partition by v.image_id
                              order by md5(p_day::text || v.id::text)) as cpos
      from voted v
      join picked p on p.image_id = v.image_id
  )
  select p.pos::integer, c.cpos::integer, p.image_id, c.id
    from picked p
    join caps c on c.image_id = p.image_id
   where c.cpos <= least(greatest(p_per_image, 1), 8)
   order by 1, 2;
$$;

revoke all on function public.caption_room_day(date, integer, integer) from public;
grant execute on function public.caption_room_day(date, integer, integer) to anon, authenticated;
