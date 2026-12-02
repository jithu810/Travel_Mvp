-- LOCAL REVIEW PROPOSAL (P31, Recs v0 W1). No live execution authorized; a live apply needs separate approval naming the project.
-- Recommendations v0 database layer: interest tags, journey tags, editor picks, feed preferences.
--
-- Decisions encoded here (2026-12-02):
--  * Journey tags have two sources: 'creator' (set through save_journey) and 'editor' (owner SQL only).
--    save_journey replaces ONLY the creator rows of a journey; editor rows are never touched by clients.
--    If a creator tag duplicates an existing editor tag, the editor row stays (primary key conflict, do nothing).
--  * save_journey: payload key "tags" absent = keep existing tags; present = JSON array of at most 5 distinct strings,
--    each an interest_tags slug that is active, or already a creator tag of the caller's journey, else 'Invalid journey' (22023); an empty array clears the creator tags.
--    A JSON null value is rejected like any non-array.
--  * Copies (copy_journey, copy_journey_selected) copy ALL source tags as source 'creator' through one installer-created
--    helper private.copy_journey_tags(source, target) owned by journey_rpc. customize_stops_rpc gets EXECUTE on that helper
--    only (no table privileges, no policies), so the live customize-stops policy/privilege capture stays unchanged.
--  * Feed preferences: set_feed_preferences replaces the "picked" flags only; learned weights are kept. Rows with
--    picked = false and learned = 0 are deleted. p_skipped = true requires empty tags and a null traveler type, clears
--    all picks and the traveler type, sets skipped_at and clears onboarded_at. p_skipped = false sets onboarded_at
--    (first time kept) and clears skipped_at. A null p_tags is treated as an empty list.
--  * No pg_cron / pgvector / postgis needed.
-- PII rule: no user data in RAISE text.
-- Recorded definitions after this migration (md5 of pg_get_functiondef with CR removed, computed in PGlite; use as the
-- drift guard of the next migration that replaces them):
--   public.save_journey(jsonb)                                   4550a26f13f8410a5884afdce6a717c7
--   public.copy_journey(uuid)                                    a16a3fcd55c25e2e2db36e82df071a54
--   private.standalone_copy_journey_selected(uuid,uuid[],uuid)   d1cf990fa41bab1dee792b866c362361
--  * Inactive tags: save_journey rejects an inactive slug unless it is already a creator tag of the owner's journey, so a
--    round trip of stored tags still saves after a tag is retired.
--  * service_role has SELECT only on interest_tags and journey_tags; editor tags and picks are written by owner SQL.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '5min';
do $$ begin
  if current_user is distinct from (select pg_get_userbyid(relowner) from pg_class where oid = 'public.journeys'::regclass) then
    raise exception 'Run this migration as the owner of public.journeys (live: postgres), not %', current_user;
  end if;
  if to_regrole('journey_rpc') is null or to_regrole('customize_stops_rpc') is null then
    raise exception 'Execution roles journey_rpc and customize_stops_rpc must exist before recs v0';
  end if;
  -- Membership shape guard: the temporary GRANT below must ADD a row (grantor = current_user), never mutate the
  -- existing admin-only row. Refuse to run if a row granted by current_user already exists, and record the rows.
  if exists (select 1 from pg_auth_members m where m.member = current_user::regrole
      and m.roleid in ('journey_rpc'::regrole, 'customize_stops_rpc'::regrole) and m.grantor = current_user::regrole) then
    raise exception 'Membership drift: current_user already granted journey_rpc or customize_stops_rpc to itself';
  end if;
  perform set_config('recs.membership_snapshot', (select coalesce(jsonb_agg(jsonb_build_array(m.roleid::regrole::text, m.grantor::regrole::text,
      m.admin_option, m.inherit_option, m.set_option) order by m.roleid::regrole::text, m.grantor::regrole::text), '[]')::text
    from pg_auth_members m where m.member = current_user::regrole
      and m.roleid in ('journey_rpc'::regrole, 'customize_stops_rpc'::regrole)), true);
  if to_regrole('rec_rpc') is not null then
    raise exception 'Role rec_rpc already exists; inspect manually, nothing changed';
  end if;
  -- Refuse to replace function bodies that differ from the recorded live definitions (md5 of pg_get_functiondef, CR removed).
  if md5(replace(pg_get_functiondef('public.save_journey(jsonb)'::regprocedure), chr(13), '')) is distinct from 'b7514b00c4c5a189eb73641585bdbec3'
    or md5(replace(pg_get_functiondef('public.copy_journey(uuid)'::regprocedure), chr(13), '')) is distinct from '281b4745cb466f2d02f23bfbec91327b'
    or md5(replace(pg_get_functiondef('private.standalone_copy_journey_selected(uuid,uuid[],uuid)'::regprocedure), chr(13), '')) is distinct from 'b9a95cb7700305d411fc587cfee49514' then
    raise exception 'Function drift: save_journey, copy_journey or standalone_copy_journey_selected differs from the recorded definition';
  end if;
end $$;

-- 1. Execution role and identity helper (installer-owned, EXECUTE for rec_rpc only).
create role rec_rpc nologin noinherit nosuperuser nocreatedb nocreaterole nobypassrls;
grant usage on schema public, private to rec_rpc;
create function private.rec_uid() returns uuid
language sql stable security definer set search_path = '' as $$ select auth.uid() $$;
revoke all on function private.rec_uid() from public, anon, authenticated, service_role;
do $acl$ declare g name; begin
  for g in select distinct r.rolname from pg_proc f cross join lateral aclexplode(coalesce(f.proacl, acldefault('f', f.proowner))) a
    join pg_roles r on r.oid = a.grantee
    where f.oid = 'private.rec_uid()'::regprocedure and a.grantee <> f.proowner loop
    execute format('revoke all on function private.rec_uid() from %I', g);
  end loop;
end $acl$;
grant execute on function private.rec_uid() to rec_rpc;

-- Migration-only capabilities for replacing/transferring function ownership; removed at the end.
grant journey_rpc, customize_stops_rpc, rec_rpc to current_user with inherit true, set true;
grant create on schema private to journey_rpc, rec_rpc;

-- 2. Tables.
create table public.interest_tags (
  slug text primary key check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and length(slug) <= 40),
  label text not null check (length(label) between 1 and 60),
  sort smallint not null,
  active boolean not null default true
);
insert into public.interest_tags(slug, label, sort) values
  ('beach','Beaches',10),('mountains','Mountains',20),('nature-wildlife','Nature & Wildlife',30),
  ('trekking','Trekking & Hiking',40),('adventure-sports','Adventure Sports',50),('food','Food & Drink',60),
  ('nightlife','Nightlife',70),('culture-heritage','Culture & Heritage',80),('spiritual-pilgrimage','Spiritual & Pilgrimage',90),
  ('backwaters-lakes','Backwaters & Lakes',100),('road-trip','Road Trips',110),('city-break','City Breaks',120),
  ('budget','Budget Travel',130),('luxury','Luxury',140),('photography','Photography',150),
  ('festivals','Festivals & Events',160),('wellness-relax','Wellness & Relaxation',170),('offbeat','Offbeat Places',180);

create table public.journey_tags (
  journey_id uuid not null references public.journeys(id) on delete cascade,
  tag_slug text not null references public.interest_tags(slug),
  source text not null check (source in ('creator','editor')),
  created_at timestamptz not null default now(),
  primary key (journey_id, tag_slug)
);
create index journey_tags_tag_idx on public.journey_tags(tag_slug, journey_id);

create table private.editor_picks (
  journey_id uuid primary key references public.journeys(id) on delete cascade,
  rank smallint not null,
  added_at timestamptz not null default now()
);

create table private.user_preferences (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  traveler_type text check (traveler_type in ('solo','couple','friends','family')),
  onboarded_at timestamptz,
  skipped_at timestamptz,
  updated_at timestamptz not null default now(),
  check (onboarded_at is null or skipped_at is null)
);

create table private.user_interests (
  user_id uuid not null references public.profiles(id) on delete cascade,
  tag_slug text not null references public.interest_tags(slug),
  picked boolean not null default false,
  learned real not null default 0 check (learned >= 0 and learned <= 1),
  updated_at timestamptz not null default now(),
  primary key (user_id, tag_slug)
);

alter table public.interest_tags enable row level security;
alter table public.journey_tags enable row level security;
alter table private.editor_picks enable row level security;
alter table private.user_preferences enable row level security;
alter table private.user_interests enable row level security;

-- Strip every non-owner grantee (Supabase default ACLs add anon/authenticated/service_role), then grant minimally.
revoke all on public.interest_tags, public.journey_tags from public, anon, authenticated, service_role;
do $tacl$
declare tbl text; g name;
begin
  foreach tbl in array array['private.editor_picks','private.user_preferences','private.user_interests'] loop
    execute format('revoke all on table %s from public', tbl);
    for g in select distinct r.rolname from pg_class c cross join lateral aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a
      join pg_roles r on r.oid = a.grantee where c.oid = tbl::regclass and a.grantee <> c.relowner loop
      execute format('revoke all on table %s from %I', tbl, g);
    end loop;
  end loop;
end $tacl$;
grant select on public.interest_tags to anon, authenticated, service_role, journey_rpc, rec_rpc;
grant select on public.journey_tags to anon, authenticated, service_role;
grant select, insert, delete on public.journey_tags to journey_rpc;
grant select, insert, update on private.user_preferences to rec_rpc;
grant select, insert, update, delete on private.user_interests to rec_rpc;

create policy interest_tags_read on public.interest_tags for select to anon, authenticated, journey_rpc, rec_rpc using (true);
create policy journey_tags_read on public.journey_tags for select to anon, authenticated using (
  exists (select 1 from public.journeys j where j.id = journey_id
    and (j.status = 'published' or j.user_id = (select auth.uid()))));
create policy journey_tags_rpc_read on public.journey_tags for select to journey_rpc using (
  exists (select 1 from public.journeys j where j.id = journey_id));
create policy journey_tags_rpc_insert on public.journey_tags for insert to journey_rpc with check (
  source = 'creator' and exists (select 1 from public.journeys j where j.id = journey_id and j.user_id = (select private.journey_rpc_uid())));
create policy journey_tags_rpc_delete on public.journey_tags for delete to journey_rpc using (
  source = 'creator' and exists (select 1 from public.journeys j where j.id = journey_id and j.user_id = (select private.journey_rpc_uid())));

create policy user_preferences_rec_select on private.user_preferences for select to rec_rpc using (user_id = (select private.rec_uid()));
create policy user_preferences_rec_insert on private.user_preferences for insert to rec_rpc with check (user_id = (select private.rec_uid()));
create policy user_preferences_rec_update on private.user_preferences for update to rec_rpc
  using (user_id = (select private.rec_uid())) with check (user_id = (select private.rec_uid()));
create policy user_interests_rec_select on private.user_interests for select to rec_rpc using (user_id = (select private.rec_uid()));
create policy user_interests_rec_insert on private.user_interests for insert to rec_rpc with check (user_id = (select private.rec_uid()));
create policy user_interests_rec_update on private.user_interests for update to rec_rpc
  using (user_id = (select private.rec_uid())) with check (user_id = (select private.rec_uid()));
create policy user_interests_rec_delete on private.user_interests for delete to rec_rpc using (user_id = (select private.rec_uid()));

-- 3. Tag copy helper (journey_rpc-owned definer). Used by copy_journey and by the selected-stops copy.
create function private.copy_journey_tags(p_source uuid, p_target uuid) returns void
language plpgsql security definer set search_path = '' set lock_timeout = '5s' as $$
declare v_uid uuid := (select private.journey_rpc_uid());
begin
  if v_uid is null then raise exception 'Authentication required' using errcode = '28000'; end if;
  if p_source is null or p_target is null
    or not exists (select 1 from public.journeys t where t.id = p_target and t.user_id = v_uid and t.copied_from_journey_id = p_source) then
    raise exception 'Journey not found' using errcode = 'P0002';
  end if;
  insert into public.journey_tags(journey_id, tag_slug, source)
    select p_target, g.tag_slug, 'creator' from public.journey_tags g
      join public.interest_tags i on i.slug = g.tag_slug and i.active where g.journey_id = p_source
    on conflict do nothing;
end;
$$;
revoke all on function private.copy_journey_tags(uuid, uuid) from public, anon, authenticated, service_role;
alter function private.copy_journey_tags(uuid, uuid) owner to journey_rpc;
grant execute on function private.copy_journey_tags(uuid, uuid) to journey_rpc, customize_stops_rpc;

-- 4. Replaced functions. Bodies are the recorded live definitions plus the tag lines marked "recs v0".
create or replace function public.save_journey(payload jsonb)
returns jsonb language plpgsql security definer set search_path = '' set lock_timeout = '5s' as $$
declare
  jid uuid;
  uid uuid := (select private.journey_rpc_uid());
  current_row public.journeys%rowtype;
  item jsonb;
  media text;
  old_photos text[];
  desired_status text;
  saved_at timestamptz;
  dest_name text;
  dest_lat double precision;
  dest_lng double precision;
  tag_slugs text[]; -- recs v0
begin
  if jsonb_typeof(payload) is distinct from 'object' then raise exception 'Invalid journey' using errcode = '22023'; end if;
  jid := (payload->>'id')::uuid;
  desired_status := payload->>'status';
  if uid is null then raise exception 'Authentication required' using errcode = '28000'; end if;
  if jsonb_typeof(payload->'title') is distinct from 'string'
    or jsonb_typeof(payload->'duration_days') is distinct from 'number'
    or (payload->>'description' is not null and jsonb_typeof(payload->'description') <> 'string')
    or (payload->>'cover_image_path' is not null and jsonb_typeof(payload->'cover_image_path') <> 'string')
    or (payload->>'destination_name' is not null and jsonb_typeof(payload->'destination_name') <> 'string')
    then raise exception 'Invalid journey' using errcode = '22023'; end if;
  if jid is null or coalesce(desired_status,'') not in ('draft','published') or coalesce(length(trim(payload->>'title')),0) not between 1 and 200
    or coalesce(payload->>'traveler_type','') not in ('solo','couple','friends','family')
    or coalesce((payload->>'duration_days')::integer,0) not between 1 and 365 or length(coalesce(payload->>'description','')) > 5000
    or jsonb_typeof(payload->'stops') is distinct from 'array' then raise exception 'Invalid journey' using errcode = '22023'; end if;
  select name,lat,lng into dest_name,dest_lat,dest_lng from (values
    ('goa','Goa',15.49,73.83),('varkala','Varkala',8.74,76.72),('munnar','Munnar',10.09,77.06),('kochi','Kochi',9.97,76.28),('thenkasi','Thenkasi',8.96,77.31)
  ) as d(slug,name,lat,lng) where slug = payload->>'destination_slug';
  -- Reuse the existing destination columns for worldwide search results.
  if payload->>'destination_name' is not null then
    dest_name := trim(payload->>'destination_name');
    dest_lat := (payload->>'destination_latitude')::double precision;
    dest_lng := (payload->>'destination_longitude')::double precision;
    if length(dest_name) not between 1 and 200 or dest_lat is null or dest_lng is null
      or dest_lat not between -90 and 90 or dest_lng not between -180 and 180
      or coalesce(payload->>'destination_slug','') !~ '^[a-z0-9]+(-[a-z0-9]+)*$'
      or length(payload->>'destination_slug') > 200 then
      raise exception 'Invalid destination' using errcode = '22023';
    end if;
  elsif dest_name is null then raise exception 'Invalid destination' using errcode = '22023'; end if;
  if jsonb_array_length(payload->'stops') > 50 or (desired_status = 'published' and jsonb_array_length(payload->'stops') = 0) then raise exception 'Invalid stop count' using errcode = '22023'; end if;
  if (select count(distinct s->>'id') from jsonb_array_elements(payload->'stops') s) <> jsonb_array_length(payload->'stops') then raise exception 'Duplicate stops' using errcode = '22023'; end if;
  for item in select value from jsonb_array_elements(payload->'stops') loop
    if jsonb_typeof(item) is distinct from 'object'
      or jsonb_typeof(item->'name') is distinct from 'string'
      or jsonb_typeof(item->'sequence') is distinct from 'number'
      or (item->>'photo_path' is not null and jsonb_typeof(item->'photo_path') <> 'string')
      or (item->>'description' is not null and jsonb_typeof(item->'description') <> 'string') or length(coalesce(item->>'mapbox_place_id','')) > 500 or coalesce(length(trim(item->>'name')),0) not between 1 and 200 or (item->>'id')::uuid is null or length(coalesce(item->>'description','')) > 1000
      or (item->>'sequence')::integer is null or coalesce((item->>'latitude')::double precision,0) not between -90 and 90
      or coalesce((item->>'longitude')::double precision,0) not between -180 and 180
      or ((item->>'latitude') is null) <> ((item->>'longitude') is null) or (desired_status = 'published' and (item->>'latitude') is null)
      or ((item->>'rating') is not null and (item->>'rating')::numeric not between 0 and 5)
      or ((item->>'day_number') is not null and (item->>'day_number')::integer not between 1 and (payload->>'duration_days')::integer)
      then raise exception 'Invalid stop' using errcode = '22023'; end if;
  end loop;
  if exists(select 1 from jsonb_array_elements(payload->'stops') with ordinality as s(value,number) where (value->>'sequence')::integer <> number) then raise exception 'Invalid sequence' using errcode = '22023'; end if;
  -- recs v0: optional tags. Absent key keeps the stored tags; a present key must be an array of at most 5 distinct slugs, each active or already a creator tag of this owned journey.
  if payload ? 'tags' then
    if jsonb_typeof(payload->'tags') is distinct from 'array' or jsonb_array_length(payload->'tags') > 5
      or exists(select 1 from jsonb_array_elements(payload->'tags') as t(v) where jsonb_typeof(t.v) is distinct from 'string')
      then raise exception 'Invalid journey' using errcode = '22023'; end if;
    select coalesce(array_agg(t.v #>> '{}'), '{}'::text[]) into tag_slugs from jsonb_array_elements(payload->'tags') as t(v);
    if (select count(distinct s) from unnest(tag_slugs) s) <> cardinality(tag_slugs)
      or (select count(*) from public.interest_tags i where i.slug = any(tag_slugs)
        and (i.active or exists(select 1 from public.journey_tags g join public.journeys o on o.id = g.journey_id
          where g.journey_id = jid and g.tag_slug = i.slug and g.source = 'creator' and o.user_id = uid))) <> cardinality(tag_slugs)
      then raise exception 'Invalid journey' using errcode = '22023'; end if;
  end if;
  select * into current_row from public.journeys where id = jid and user_id = uid for update;
  if found then
    if (payload->>'updated_at')::timestamptz is distinct from current_row.updated_at then raise exception 'Draft changed; reload before saving' using errcode = '40001'; end if;
    select array_agg(photo_path) into old_photos from public.journey_stops where journey_id = jid;
  else
    if payload->>'updated_at' is not null then
      raise exception 'Draft changed; reload before saving' using errcode = '40001';
    end if;
    insert into public.journeys(id,user_id,title,description,destination_slug,destination_name,
      destination_latitude,destination_longitude,traveler_type,duration_days)
    values(jid,uid,trim(payload->>'title'),payload->>'description',payload->>'destination_slug',
      dest_name,dest_lat,dest_lng,payload->>'traveler_type',(payload->>'duration_days')::integer);
  end if;
  for media in select payload->>'cover_image_path' union all select value->>'photo_path' from jsonb_array_elements(payload->'stops') loop
    if media is not null then
      if length(media) > 2000 then raise exception 'Invalid image reference' using errcode = '22023'; end if;
      if not exists(select 1 from private.journey_media_authorizations a where a.journey_id = jid and a.media_path = media)
        or (media is distinct from current_row.cover_image_path and not coalesce(media = any(old_photos),false)) then
        if not starts_with(media,'journey-media/' || uid::text || '/' || jid::text || '/')
          or not exists(select 1 from storage.objects where bucket_id = 'journey-media' and name = substr(media,15)) then
          raise exception 'Invalid image reference' using errcode = '22023';
        end if;
      end if;
      insert into private.journey_media_authorizations(journey_id,media_path) values(jid,media) on conflict do nothing;
    end if;
  end loop;
  update public.journeys set title = trim(payload->>'title'),description = payload->>'description',
    destination_slug = payload->>'destination_slug',destination_name = dest_name,destination_latitude = dest_lat,destination_longitude = dest_lng,
    traveler_type = payload->>'traveler_type',duration_days = (payload->>'duration_days')::integer,cover_image_path = payload->>'cover_image_path',status = desired_status,
    published_at = case when desired_status = 'published' then coalesce(current_row.published_at,now()) else null end
    where id = jid and user_id = uid returning updated_at into saved_at;
  delete from public.journey_stops where journey_id = jid;
  insert into public.journey_stops(id,journey_id,sequence,name,description,latitude,longitude,mapbox_place_id,photo_path,rating,day_number)
    select id,jid,sequence,trim(name),description,latitude,longitude,mapbox_place_id,photo_path,rating,day_number
    from jsonb_to_recordset(payload->'stops') as s(id uuid,sequence integer,name text,description text,latitude double precision,longitude double precision,mapbox_place_id text,photo_path text,rating numeric,day_number integer);
  -- recs v0: replace only the creator tags; editor tags are kept.
  if tag_slugs is not null then
    delete from public.journey_tags where journey_id = jid and source = 'creator';
    insert into public.journey_tags(journey_id,tag_slug,source) select jid, s, 'creator' from unnest(tag_slugs) s on conflict do nothing;
  end if;
  delete from private.journey_media_authorizations a where a.journey_id = jid
    and a.media_path is distinct from (payload->>'cover_image_path')
    and not exists(select 1 from jsonb_array_elements(payload->'stops') s where s->>'photo_path' = a.media_path);
  return jsonb_build_object('id',jid,'status',desired_status,'updated_at',saved_at);
exception
  when deadlock_detected or lock_not_available then
    raise exception 'Journey busy; reload before saving' using errcode = '40001';
  when invalid_text_representation or numeric_value_out_of_range or datetime_field_overflow
    or invalid_datetime_format or check_violation or not_null_violation or foreign_key_violation then
    raise exception 'Invalid journey data' using errcode = '22023';
end;
$$;

create or replace function public.copy_journey(source_id uuid)
returns uuid language plpgsql security definer set search_path = '' set lock_timeout = '5s' as $$
declare new_id uuid; source jsonb;
begin
  if (select private.journey_rpc_uid()) is null then raise exception 'Authentication required' using errcode = '28000'; end if;
  -- Lock before snapshotting parent + children. Save takes the same parent lock.
  perform 1 from public.journeys where id = source_id and status = 'published' for share;
  if not found then raise exception 'Journey not found' using errcode = 'P0002'; end if;
  select to_jsonb(j) || jsonb_build_object('stops',coalesce((select jsonb_agg(to_jsonb(s) order by s.sequence) from public.journey_stops s where s.journey_id = j.id),'[]'::jsonb))
    into source from public.journeys j where j.id = source_id and j.status = 'published';
  if not found then raise exception 'Journey not found' using errcode = 'P0002'; end if;
  insert into public.journeys(user_id,title,description,destination_slug,destination_name,destination_latitude,destination_longitude,traveler_type,duration_days,cover_image_path,is_demo,copied_from_journey_id)
    values((select private.journey_rpc_uid()),source->>'title',source->>'description',source->>'destination_slug',source->>'destination_name',(source->>'destination_latitude')::double precision,(source->>'destination_longitude')::double precision,source->>'traveler_type',(source->>'duration_days')::integer,null,false,source_id)
    returning id into new_id;
  insert into public.journey_stops(journey_id,sequence,name,description,latitude,longitude,mapbox_place_id,photo_path,rating,day_number)
    select new_id,sequence,name,description,latitude,longitude,mapbox_place_id,null,rating,day_number
    from jsonb_to_recordset(source->'stops') as s(sequence integer,name text,description text,latitude double precision,longitude double precision,mapbox_place_id text,rating numeric,day_number integer) order by sequence;
  -- Apply the same complete validation as save, including legacy source bounds.
  perform public.save_journey(to_jsonb(j) || jsonb_build_object('stops', coalesce((
    select jsonb_agg(to_jsonb(s) order by s.sequence) from public.journey_stops s where s.journey_id = new_id), '[]'::jsonb)))
    from public.journeys j where j.id = new_id;
  -- recs v0: copy the source tags (as creator tags).
  perform private.copy_journey_tags(source_id, new_id);
  return new_id;
exception
  when deadlock_detected or lock_not_available then
    raise exception 'Journey busy; check drafts before retrying' using errcode = '40001';
  when check_violation or not_null_violation or numeric_value_out_of_range then
    raise exception 'Source journey needs repair before copying' using errcode = '22023';
end;
$$;

CREATE OR REPLACE FUNCTION private.standalone_copy_journey_selected(source_id uuid, selected_stop_ids uuid[], draft_id uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
 SET lock_timeout TO '5s'
AS $function$
declare
  uid uuid := (select private.customize_stops_jwt_uid());
  ids uuid[];
  receipt private.standalone_selected_copy_receipts%rowtype;
  source jsonb;
  stop_row jsonb;
  days integer;
begin
  if uid is null then raise exception 'Authentication required' using errcode='28000'; end if;
  if source_id is null or draft_id is null or source_id=draft_id or selected_stop_ids is null
    or cardinality(selected_stop_ids) not between 1 and 50 or array_ndims(selected_stop_ids)<>1 then
    raise exception 'Invalid selected stops' using errcode='22023';
  end if;
  if array_position(selected_stop_ids,null) is not null
    or (select count(distinct id) from unnest(selected_stop_ids) id)<>cardinality(selected_stop_ids) then
    raise exception 'Invalid selected stops' using errcode='22023';
  end if;
  select array_agg(id order by id) into ids from unnest(selected_stop_ids) id;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('standalone-selected-copy:' || draft_id::text,0));
  select r.* into receipt from private.standalone_selected_copy_receipts r
    where r.draft_id=standalone_copy_journey_selected.draft_id;
  if found then
    if receipt.user_id<>uid or receipt.source_id<>source_id or receipt.selected_stop_ids<>ids then
      raise exception 'Copy request does not match its original selection' using errcode='22023';
    end if;
    if not exists(select 1 from public.journeys j where j.id=draft_id and j.user_id=uid
      and j.copied_from_journey_id=source_id) then
      raise exception 'Previous copy is no longer available; check your journeys' using errcode='P0002';
    end if;
    return draft_id;
  end if;

  -- Lock parent metadata/publication/deletion, then read parent + requested
  -- children in ONE statement snapshot. Baseline direct child writes need not
  -- lock the parent: concurrent changes after this snapshot cannot alter JSON.
  -- No table-wide lock or dependency on hardened save_journey is introduced.
  perform 1 from public.journeys j where j.id=source_id and j.status='published' and not j.is_demo for share;
  if not found then raise exception 'Published journey not found' using errcode='P0002'; end if;
  select to_jsonb(j) || jsonb_build_object('stops',coalesce((
    select jsonb_agg(to_jsonb(s) order by s.sequence,s.id) from public.journey_stops s
    where s.journey_id=j.id and s.id=any(ids)), '[]'::jsonb)) into source
  from public.journeys j where j.id=source_id and j.status='published' and not j.is_demo;
  if not found then raise exception 'Published journey not found' using errcode='P0002'; end if;
  if jsonb_array_length(source->'stops')<>cardinality(ids) then
    raise exception 'Selection contains unavailable stops' using errcode='22023';
  end if;
  days := (source->>'duration_days')::integer;
  if coalesce(length(trim(source->>'title')),0) not between 1 and 200
    or length(coalesce(source->>'description',''))>5000 or coalesce(days,0) not between 1 and 365
    or coalesce(source->>'traveler_type','') not in ('solo','couple','friends','family') then
    raise exception 'Source metadata needs repair before copying' using errcode='22023';
  end if;
  if source->>'destination_name' is not null then
    if length(trim(source->>'destination_name')) not between 1 and 200
      or (source->>'destination_latitude')::double precision is null
      or (source->>'destination_longitude')::double precision is null
      or (source->>'destination_latitude')::double precision not between -90 and 90
      or (source->>'destination_longitude')::double precision not between -180 and 180
      or coalesce(source->>'destination_slug','') !~ '^[a-z0-9]+(-[a-z0-9]+)*$'
      or length(source->>'destination_slug')>200 then
      raise exception 'Source destination needs repair before copying' using errcode='22023';
    end if;
  elsif coalesce(source->>'destination_slug','') not in ('goa','varkala','munnar','kochi','thenkasi') then
    raise exception 'Source destination needs repair before copying' using errcode='22023';
  end if;
  for stop_row in select value from jsonb_array_elements(source->'stops') loop
    if coalesce(length(trim(stop_row->>'name')),0) not between 1 and 200
      or length(coalesce(stop_row->>'description',''))>1000 or length(stop_row->>'mapbox_place_id')>500
      or (stop_row->>'latitude')::double precision is null or (stop_row->>'longitude')::double precision is null
      or (stop_row->>'latitude')::double precision not between -90 and 90
      or (stop_row->>'longitude')::double precision not between -180 and 180
      or (stop_row->>'rating')::numeric not between 0 and 5
      or (stop_row->>'day_number')::integer not between 1 and days then
      raise exception 'Selected stop needs repair before copying' using errcode='22023';
    end if;
  end loop;

  insert into private.standalone_selected_copy_receipts(draft_id,user_id,source_id,selected_stop_ids)
    values(draft_id,uid,source_id,ids);
  -- Intentionally copy NO inherited media: no Storage grants/policy changes,
  -- legacy classification, existence helper or unverifiable reference trust.
  insert into public.journeys(id,user_id,title,description,destination_slug,destination_name,
    destination_latitude,destination_longitude,traveler_type,duration_days,cover_image_path,is_demo,copied_from_journey_id)
  values(draft_id,uid,source->>'title',source->>'description',source->>'destination_slug',source->>'destination_name',
    (source->>'destination_latitude')::double precision,(source->>'destination_longitude')::double precision,
    source->>'traveler_type',days,null,false,source_id);
  insert into public.journey_stops(journey_id,sequence,name,description,latitude,longitude,mapbox_place_id,photo_path,rating,day_number)
  select draft_id,number::integer,value->>'name',value->>'description',(value->>'latitude')::double precision,
    (value->>'longitude')::double precision,value->>'mapbox_place_id',null,
    (value->>'rating')::numeric,(value->>'day_number')::integer
  from jsonb_array_elements(source->'stops') with ordinality as selected(value,number) order by number;
  -- recs v0: copy the source tags (as creator tags).
  perform private.copy_journey_tags(source_id,draft_id);
  return draft_id;
exception
  when deadlock_detected or lock_not_available then
    raise exception 'Journey busy; check drafts before retrying' using errcode='40001';
  when unique_violation then
    raise exception 'Copy request conflicts with an existing request' using errcode='22023';
  when check_violation or not_null_violation or numeric_value_out_of_range then
    raise exception 'Source needs repair before copying' using errcode='22023';
end;
$function$;

-- 5. Feed preference functions (rec_rpc-owned definers) and public invoker wrappers.
create function private.get_feed_preferences() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_uid uuid := (select private.rec_uid());
begin
  if v_uid is null then raise exception 'Authentication required' using errcode = '28000'; end if;
  return jsonb_build_object(
    'traveler_type', (select p.traveler_type from private.user_preferences p where p.user_id = v_uid),
    'tags', coalesce((select jsonb_agg(u.tag_slug order by i.sort, u.tag_slug)
      from private.user_interests u join public.interest_tags i on i.slug = u.tag_slug
      where u.user_id = v_uid and u.picked), '[]'::jsonb),
    'onboarded_at', (select p.onboarded_at from private.user_preferences p where p.user_id = v_uid),
    'skipped_at', (select p.skipped_at from private.user_preferences p where p.user_id = v_uid));
end;
$$;

create function private.set_feed_preferences(p_tags text[], p_traveler_type text, p_skipped boolean)
returns jsonb language plpgsql volatile security definer set search_path = '' set lock_timeout = '5s' as $$
declare
  v_uid uuid := (select private.rec_uid());
  v_tags text[] := coalesce(p_tags, '{}'::text[]);
  v_skipped boolean := coalesce(p_skipped, false);
begin
  if v_uid is null then raise exception 'Authentication required' using errcode = '28000'; end if;
  if coalesce(array_ndims(v_tags), 1) <> 1 or cardinality(v_tags) > 8 or array_position(v_tags, null) is not null
    or (select count(distinct t) from unnest(v_tags) t) <> cardinality(v_tags)
    or (select count(*) from public.interest_tags i where i.slug = any(v_tags) and i.active) <> cardinality(v_tags)
    or (p_traveler_type is not null and p_traveler_type not in ('solo','couple','friends','family'))
    or (v_skipped and (cardinality(v_tags) > 0 or p_traveler_type is not null)) then
    raise exception 'Invalid preferences' using errcode = '22023';
  end if;
  -- The preferences upsert comes first: it serialises concurrent calls of the same user.
  insert into private.user_preferences as up(user_id, traveler_type, onboarded_at, skipped_at, updated_at)
    values (v_uid, p_traveler_type, case when v_skipped then null else now() end, case when v_skipped then now() end, now())
    on conflict (user_id) do update set
      traveler_type = excluded.traveler_type,
      onboarded_at = case when v_skipped then null else coalesce(up.onboarded_at, excluded.onboarded_at) end,
      skipped_at = excluded.skipped_at,
      updated_at = now();
  update private.user_interests set picked = false, updated_at = now()
    where user_id = v_uid and picked and tag_slug <> all(v_tags);
  insert into private.user_interests(user_id, tag_slug, picked, updated_at)
    select v_uid, t, true, now() from unnest(v_tags) t
    on conflict (user_id, tag_slug) do update set picked = true, updated_at = now();
  delete from private.user_interests where user_id = v_uid and not picked and learned = 0;
  return private.get_feed_preferences();
exception
  when deadlock_detected or lock_not_available then
    raise exception 'Preferences busy; retry' using errcode = '40001';
  when foreign_key_violation then
    raise exception 'Profile not found' using errcode = 'P0002';
  when check_violation or not_null_violation then
    raise exception 'Invalid preferences' using errcode = '22023';
end;
$$;

create function public.get_feed_preferences() returns jsonb
language sql stable security invoker set search_path = '' as $$ select private.get_feed_preferences(); $$;
create function public.set_feed_preferences(p_tags text[], p_traveler_type text, p_skipped boolean default false) returns jsonb
language sql volatile security invoker set search_path = '' as $$ select private.set_feed_preferences(p_tags, p_traveler_type, p_skipped); $$;

alter function private.get_feed_preferences() owner to rec_rpc;
alter function private.set_feed_preferences(text[], text, boolean) owner to rec_rpc;

-- 6. Final ACLs, run while the temporary memberships are still held.
revoke all on function public.save_journey(jsonb), public.copy_journey(uuid) from public, anon;
grant execute on function public.save_journey(jsonb), public.copy_journey(uuid) to authenticated;
do $acl$
declare item record; g name; grantee_list text;
begin
  for item in select * from (values
    ('private.rec_uid()', array['rec_rpc']),
    ('private.get_feed_preferences()', array['authenticated']),
    ('private.set_feed_preferences(text[],text,boolean)', array['authenticated']),
    ('public.get_feed_preferences()', array['authenticated']),
    ('public.set_feed_preferences(text[],text,boolean)', array['authenticated'])
  ) v(sig, grantees) loop
    if to_regprocedure(item.sig) is null then raise exception 'Expected recs function missing: %', item.sig; end if;
    execute format('revoke all on function %s from public', item.sig);
    for g in select distinct r.rolname from pg_proc p cross join lateral aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
      join pg_roles r on r.oid = a.grantee where p.oid = to_regprocedure(item.sig) and a.grantee <> p.proowner loop
      execute format('revoke all on function %s from %I', item.sig, g);
    end loop;
    select string_agg(quote_ident(x), ',') into grantee_list from unnest(item.grantees) x;
    if grantee_list is not null then execute format('grant execute on function %s to %s', item.sig, grantee_list); end if;
  end loop;
end $acl$;

-- 7. Verification: any mismatch aborts the whole migration.
do $verify$
declare me name := current_user;
begin
  revoke create on schema private from journey_rpc, rec_rpc;
  if exists (select 1 from pg_roles where rolname in ('journey_rpc','customize_stops_rpc','rec_rpc')
      and (rolcanlogin or rolinherit or rolsuper or rolcreatedb or rolcreaterole or rolbypassrls or rolreplication))
    or pg_has_role('anon','rec_rpc','MEMBER') or pg_has_role('authenticated','rec_rpc','MEMBER')
    or pg_has_role('anon','journey_rpc','MEMBER') or pg_has_role('authenticated','journey_rpc','MEMBER')
    or pg_has_role('anon','customize_stops_rpc','MEMBER') or pg_has_role('authenticated','customize_stops_rpc','MEMBER')
    or has_schema_privilege('rec_rpc','auth','USAGE') or has_schema_privilege('rec_rpc','storage','USAGE')
    or has_schema_privilege('rec_rpc','public','CREATE') or has_schema_privilege('rec_rpc','private','CREATE')
    or has_schema_privilege('journey_rpc','private','CREATE') or has_schema_privilege('customize_stops_rpc','private','CREATE') then
    raise exception 'Recs drift: execution role attributes, membership or schema privileges';
  end if;
  -- Ownership and RLS.
  if exists (select 1 from pg_class c join pg_roles r on r.oid = c.relowner
      where c.oid in ('public.interest_tags'::regclass,'public.journey_tags'::regclass,'private.editor_picks'::regclass,
        'private.user_preferences'::regclass,'private.user_interests'::regclass)
        and (not c.relrowsecurity or r.rolname in ('anon','authenticated','journey_rpc','customize_stops_rpc','rec_rpc')))
    or (select count(*) from pg_proc where proowner = 'rec_rpc'::regrole) <> 2 then
    raise exception 'Recs drift: table ownership, RLS or rec_rpc function set';
  end if;
  -- Client table privileges: read-only discovery tables, nothing on private tables.
  if not has_table_privilege('anon','public.interest_tags','SELECT') or not has_table_privilege('authenticated','public.interest_tags','SELECT')
    or not has_table_privilege('anon','public.journey_tags','SELECT') or not has_table_privilege('authenticated','public.journey_tags','SELECT')
    or has_table_privilege('anon','public.interest_tags','INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
    or has_table_privilege('authenticated','public.interest_tags','INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
    or has_table_privilege('anon','public.journey_tags','INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
    or not has_table_privilege('service_role','public.interest_tags','SELECT') or not has_table_privilege('service_role','public.journey_tags','SELECT')
    or has_table_privilege('service_role','public.interest_tags','INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
    or has_table_privilege('service_role','public.journey_tags','INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
    or has_any_column_privilege('service_role','public.interest_tags','INSERT,UPDATE') or has_any_column_privilege('service_role','public.journey_tags','INSERT,UPDATE')
    or has_table_privilege('authenticated','public.journey_tags','INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
    or has_any_column_privilege('anon','public.interest_tags','INSERT,UPDATE') or has_any_column_privilege('authenticated','public.interest_tags','INSERT,UPDATE')
    or has_any_column_privilege('anon','public.journey_tags','INSERT,UPDATE') or has_any_column_privilege('authenticated','public.journey_tags','INSERT,UPDATE')
    or has_table_privilege('anon','private.editor_picks','SELECT,INSERT,UPDATE,DELETE')
    or has_table_privilege('authenticated','private.editor_picks','SELECT,INSERT,UPDATE,DELETE')
    or has_table_privilege('anon','private.user_preferences','SELECT,INSERT,UPDATE,DELETE')
    or has_table_privilege('authenticated','private.user_preferences','SELECT,INSERT,UPDATE,DELETE')
    or has_table_privilege('anon','private.user_interests','SELECT,INSERT,UPDATE,DELETE')
    or has_table_privilege('authenticated','private.user_interests','SELECT,INSERT,UPDATE,DELETE')
    or has_any_column_privilege('anon','private.user_preferences','SELECT,INSERT,UPDATE') or has_any_column_privilege('authenticated','private.user_preferences','SELECT,INSERT,UPDATE')
    or has_any_column_privilege('anon','private.user_interests','SELECT,INSERT,UPDATE') or has_any_column_privilege('authenticated','private.user_interests','SELECT,INSERT,UPDATE')
    or has_any_column_privilege('anon','private.editor_picks','SELECT,INSERT,UPDATE') or has_any_column_privilege('authenticated','private.editor_picks','SELECT,INSERT,UPDATE') then
    raise exception 'Recs drift: client table privileges';
  end if;
  -- Execution-role table privileges.
  if not has_table_privilege('journey_rpc','public.journey_tags','SELECT,INSERT,DELETE')
    or has_table_privilege('journey_rpc','public.journey_tags','UPDATE,TRUNCATE,REFERENCES,TRIGGER')
    or has_any_column_privilege('customize_stops_rpc','public.journey_tags','SELECT,INSERT,UPDATE')
    or has_any_column_privilege('customize_stops_rpc','public.interest_tags','SELECT,INSERT,UPDATE')
    or not has_table_privilege('rec_rpc','public.interest_tags','SELECT')
    or has_table_privilege('rec_rpc','public.interest_tags','INSERT,UPDATE,DELETE')
    or has_any_column_privilege('rec_rpc','public.journey_tags','SELECT,INSERT,UPDATE')
    or has_any_column_privilege('rec_rpc','private.editor_picks','SELECT,INSERT,UPDATE')
    or not has_table_privilege('rec_rpc','private.user_preferences','SELECT,INSERT,UPDATE')
    or has_table_privilege('rec_rpc','private.user_preferences','DELETE,TRUNCATE,REFERENCES,TRIGGER')
    or not has_table_privilege('rec_rpc','private.user_interests','SELECT,INSERT,UPDATE,DELETE')
    or has_table_privilege('rec_rpc','private.user_interests','TRUNCATE,REFERENCES,TRIGGER')
    or has_any_column_privilege('journey_rpc','private.user_interests','SELECT') or has_any_column_privilege('journey_rpc','private.user_preferences','SELECT')
    or has_any_column_privilege('journey_rpc','private.editor_picks','SELECT') then
    raise exception 'Recs drift: execution role table privileges';
  end if;
  -- Ownership and ACL of every function this migration creates or replaces.
  if not exists (select 1 from pg_proc where oid = 'public.save_journey(jsonb)'::regprocedure and proowner = 'journey_rpc'::regrole and prosecdef
        and proconfig @> array['search_path=""'] and proconfig @> array['lock_timeout=5s'])
    or not exists (select 1 from pg_proc where oid = 'public.copy_journey(uuid)'::regprocedure and proowner = 'journey_rpc'::regrole and prosecdef
        and proconfig @> array['search_path=""'] and proconfig @> array['lock_timeout=5s'])
    or not exists (select 1 from pg_proc where oid = 'private.copy_journey_tags(uuid,uuid)'::regprocedure and proowner = 'journey_rpc'::regrole and prosecdef
        and proconfig @> array['search_path=""'])
    or not exists (select 1 from pg_proc where oid = 'private.standalone_copy_journey_selected(uuid,uuid[],uuid)'::regprocedure
        and proowner = 'customize_stops_rpc'::regrole and prosecdef and proconfig @> array['search_path=""'])
    or not exists (select 1 from pg_proc where oid = 'private.get_feed_preferences()'::regprocedure and proowner = 'rec_rpc'::regrole and prosecdef and proconfig @> array['search_path=""'])
    or not exists (select 1 from pg_proc where oid = 'private.set_feed_preferences(text[],text,boolean)'::regprocedure and proowner = 'rec_rpc'::regrole and prosecdef and proconfig @> array['search_path=""'])
    or exists (select 1 from pg_proc where oid in ('public.get_feed_preferences()'::regprocedure,'public.set_feed_preferences(text[],text,boolean)'::regprocedure)
        and (prosecdef or proowner <> (select relowner from pg_class where oid = 'public.journeys'::regclass)))
    or (select coalesce(jsonb_agg(jsonb_build_array(coalesce(r.rolname,'PUBLIC'), a.privilege_type, a.is_grantable) order by r.rolname), '[]')
        from pg_proc f cross join lateral aclexplode(coalesce(f.proacl, acldefault('f', f.proowner))) a left join pg_roles r on r.oid = a.grantee
        where f.oid = 'private.copy_journey_tags(uuid,uuid)'::regprocedure and a.grantee <> f.proowner)
        is distinct from '[["customize_stops_rpc","EXECUTE",false]]'::jsonb
    or (select coalesce(jsonb_agg(jsonb_build_array(coalesce(r.rolname,'PUBLIC'), a.privilege_type, a.is_grantable) order by r.rolname), '[]')
        from pg_proc f cross join lateral aclexplode(coalesce(f.proacl, acldefault('f', f.proowner))) a left join pg_roles r on r.oid = a.grantee
        where f.oid = 'private.standalone_copy_journey_selected(uuid,uuid[],uuid)'::regprocedure and a.grantee <> f.proowner)
        is distinct from '[["authenticated","EXECUTE",false]]'::jsonb
    or exists (select 1 from pg_proc f cross join lateral aclexplode(coalesce(f.proacl, acldefault('f', f.proowner))) a left join pg_roles r on r.oid = a.grantee
        where f.oid in ('public.get_feed_preferences()'::regprocedure,'public.set_feed_preferences(text[],text,boolean)'::regprocedure,
          'private.get_feed_preferences()'::regprocedure,'private.set_feed_preferences(text[],text,boolean)'::regprocedure)
          and a.grantee <> f.proowner and (a.is_grantable or coalesce(r.rolname,'PUBLIC') <> 'authenticated'))
    or has_function_privilege('anon','public.save_journey(jsonb)','EXECUTE') or has_function_privilege('anon','public.copy_journey(uuid)','EXECUTE')
    or not has_function_privilege('authenticated','public.save_journey(jsonb)','EXECUTE') or not has_function_privilege('authenticated','public.copy_journey(uuid)','EXECUTE')
    or has_function_privilege('anon','public.get_feed_preferences()','EXECUTE') or has_function_privilege('anon','public.set_feed_preferences(text[],text,boolean)','EXECUTE')
    or has_function_privilege('anon','private.copy_journey_tags(uuid,uuid)','EXECUTE') or has_function_privilege('authenticated','private.copy_journey_tags(uuid,uuid)','EXECUTE')
    or has_function_privilege('anon','private.rec_uid()','EXECUTE') or has_function_privilege('authenticated','private.rec_uid()','EXECUTE')
    or not has_function_privilege('rec_rpc','private.rec_uid()','EXECUTE') then
    raise exception 'Recs drift: function ownership or ACL';
  end if;
  -- Execution-role bodies must use the identity helpers, never auth.uid(); copy paths must not copy media.
  if exists (select 1 from pg_proc where proowner in ('journey_rpc'::regrole,'rec_rpc'::regrole) and prokind = 'f'
      and pg_get_functiondef(oid) ~* '"?\mauth"?\s*\.\s*"?uid"?\s*\(') then
    raise exception 'Execution-role functions must use their identity helper, not auth.uid()';
  end if;
  if pg_get_functiondef('public.copy_journey(uuid)'::regprocedure) ~ 'copy_(authorized_media|media_path)|journey_media_authorizations'
    or pg_get_functiondef('private.standalone_copy_journey_selected(uuid,uuid[],uuid)'::regprocedure) ~ 'copy_(authorized_media|media_path)|journey_media_authorizations'
    or pg_get_functiondef('public.copy_journey(uuid)'::regprocedure) !~ 'copy_journey_tags'
    or pg_get_functiondef('private.standalone_copy_journey_selected(uuid,uuid[],uuid)'::regprocedure) !~ 'copy_journey_tags' then
    raise exception 'Recs drift: copy paths must copy tags and no inherited media';
  end if;
  -- Policy set on the new tables (names are not evidence: roles and commands are checked too).
  if (select jsonb_agg(jsonb_build_array(tablename, policyname, cmd, (select string_agg(x, ',' order by x) from unnest(roles) x)) order by tablename, policyname)
      from pg_policies where (schemaname = 'public' and tablename in ('interest_tags','journey_tags'))
        or (schemaname = 'private' and tablename in ('editor_picks','user_preferences','user_interests')))
    is distinct from (select jsonb_agg(jsonb_build_array(t, p, c, r) order by t, p) from (values
      ('interest_tags','interest_tags_read','SELECT','anon,authenticated,journey_rpc,rec_rpc'),
      ('journey_tags','journey_tags_read','SELECT','anon,authenticated'),
      ('journey_tags','journey_tags_rpc_read','SELECT','journey_rpc'),
      ('journey_tags','journey_tags_rpc_insert','INSERT','journey_rpc'),
      ('journey_tags','journey_tags_rpc_delete','DELETE','journey_rpc'),
      ('user_preferences','user_preferences_rec_select','SELECT','rec_rpc'),
      ('user_preferences','user_preferences_rec_insert','INSERT','rec_rpc'),
      ('user_preferences','user_preferences_rec_update','UPDATE','rec_rpc'),
      ('user_interests','user_interests_rec_select','SELECT','rec_rpc'),
      ('user_interests','user_interests_rec_insert','INSERT','rec_rpc'),
      ('user_interests','user_interests_rec_update','UPDATE','rec_rpc'),
      ('user_interests','user_interests_rec_delete','DELETE','rec_rpc')) x(t, p, c, r)) then
    raise exception 'Recs drift: policies on the new tables';
  end if;
  if (select count(*) from public.interest_tags where active) <> 18 then
    raise exception 'Recs drift: interest tag seed';
  end if;
  -- Smoke test as the client roles, with the identity cleared for this transaction: each call stops at its identity check.
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claims', '', true);
  execute 'set local role authenticated';
  begin
    perform public.get_feed_preferences();
    raise exception 'Recs smoke test: get_feed_preferences accepted a missing identity';
  exception when invalid_authorization_specification then null;
  end;
  begin
    perform public.set_feed_preferences('{beach}'::text[], null, false);
    raise exception 'Recs smoke test: set_feed_preferences accepted a missing identity';
  exception when invalid_authorization_specification then null;
  end;
  begin
    perform public.save_journey('null'::jsonb);
    raise exception 'Recs smoke test: save_journey accepted invalid input';
  exception when invalid_parameter_value then null;
  end;
  begin
    perform public.save_journey('{"id":"00000000-0000-0000-0000-000000000001","title":"x","duration_days":1,"status":"draft","traveler_type":"solo","destination_slug":"goa","stops":[]}'::jsonb);
    raise exception 'Recs smoke test: save_journey accepted a missing identity';
  exception when invalid_authorization_specification then null;
  end;
  execute 'set local role anon';
  if (select count(*) from public.interest_tags) <> 18 then
    raise exception 'Recs smoke test: anon cannot read interest tags';
  end if;
  execute format('set local role %I', me);
end $verify$;

revoke journey_rpc, customize_stops_rpc, rec_rpc from current_user;

-- Post-revoke membership check: current_user keeps only the original admin-only rows (no INHERIT/SET, nothing it granted itself).
do $members$ begin
  if exists (select 1 from pg_auth_members m where m.member = current_user::regrole
      and m.roleid in ('journey_rpc'::regrole, 'customize_stops_rpc'::regrole, 'rec_rpc'::regrole)
      and (m.inherit_option or m.set_option or m.grantor = current_user::regrole))
    or (select coalesce(jsonb_agg(jsonb_build_array(m.roleid::regrole::text, m.grantor::regrole::text,
        m.admin_option, m.inherit_option, m.set_option) order by m.roleid::regrole::text, m.grantor::regrole::text), '[]')
      from pg_auth_members m where m.member = current_user::regrole
        and m.roleid in ('journey_rpc'::regrole, 'customize_stops_rpc'::regrole))
      is distinct from current_setting('recs.membership_snapshot')::jsonb
    or exists (select 1 from pg_auth_members m where m.roleid in ('journey_rpc'::regrole, 'customize_stops_rpc'::regrole)
      and m.member = current_user::regrole and not m.admin_option)
    or exists (select 1 from pg_auth_members m where m.roleid in ('journey_rpc'::regrole, 'customize_stops_rpc'::regrole, 'rec_rpc'::regrole)
      and (m.inherit_option or m.set_option)) then
    raise exception 'Membership drift: execution role memberships differ from the original shape';
  end if;
end $members$;
commit;
