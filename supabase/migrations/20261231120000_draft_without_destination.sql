-- LOCAL REVIEW PROPOSAL. No live execution authorized; a live apply needs separate approval naming the project.
-- Purpose: public.save_journey accepts a private draft that has no destination yet.
-- Decision (2026-12-31): a missing destination is allowed only when status is 'draft' AND destination_slug is null AND
-- destination_latitude and destination_longitude are null or absent (destination_name is already null on that branch).
-- Everything else is rejected as before with 22023: publishing without a destination, an unknown slug without a name,
-- an empty-string slug, and coordinates without a name. Only that branch of the function changes; owner, ACL and config
-- stay. No table, constraint, grant or policy changes (the journeys destination columns already allow all null).
-- Effect on copies: copy_journey validates through save_journey, so copying a legacy published row without any
-- destination now yields a private draft without one instead of 22023 (standalone_copy_journey_selected still refuses).
-- Requires PostgreSQL 16+ (GRANT ... WITH INHERIT/SET; live is 17.11).
-- Rollback: re-run ONLY the save_journey "create or replace function" statement of 20261202120000_recs_v0_schema.sql,
-- not the whole recs file, with the same temporary journey_rpc membership. Drafts already saved without a destination
-- stay valid rows, but could not be saved again until they are given one.
-- PII rule: no user data in RAISE text.
-- Recorded definition after this migration (md5 of pg_get_functiondef with CR removed, computed in PGlite; use as the
-- drift guard of the next migration that replaces it):
--   public.save_journey(jsonb)   7ce6a0f8973f1eb400acb530cb655023
begin;
set local lock_timeout = '5s';
set local statement_timeout = '5min';
do $$ begin
  if current_user is distinct from (select pg_get_userbyid(relowner) from pg_class where oid = 'public.journeys'::regclass) then
    raise exception 'Run this migration as the owner of public.journeys (live: postgres), not %', current_user;
  end if;
  if to_regrole('journey_rpc') is null then
    raise exception 'Execution role journey_rpc must exist';
  end if;
  -- Membership shape guard: the temporary GRANT below must ADD a row (grantor = current_user), never mutate an
  -- existing one. Refuse to run if a row granted by current_user already exists, and record the rows.
  if exists (select 1 from pg_auth_members m where m.member = current_user::regrole
      and m.roleid = 'journey_rpc'::regrole and m.grantor = current_user::regrole) then
    raise exception 'Membership drift: current_user already granted journey_rpc to itself';
  end if;
  perform set_config('draftdest.membership_snapshot', (select coalesce(jsonb_agg(jsonb_build_array(m.grantor::regrole::text,
      m.admin_option, m.inherit_option, m.set_option) order by m.grantor::regrole::text), '[]')::text
    from pg_auth_members m where m.member = current_user::regrole and m.roleid = 'journey_rpc'::regrole), true);
  -- Refuse to replace a body that differs from the recorded live definition.
  if md5(replace(pg_get_functiondef('public.save_journey(jsonb)'::regprocedure), chr(13), '')) is distinct from '4550a26f13f8410a5884afdce6a717c7' then
    raise exception 'Function drift: save_journey differs from the recorded definition';
  end if;
  perform set_config('draftdest.function_snapshot', (select jsonb_build_array(p.proowner::regrole::text, p.prosecdef,
      p.proconfig, p.proacl::text)::text from pg_proc p where p.oid = 'public.save_journey(jsonb)'::regprocedure), true);
end $$;

-- Migration-only capability to replace a journey_rpc-owned function; removed at the end.
grant journey_rpc to current_user with inherit true, set true;

-- The recs v0 definition; only the missing-destination branch differs.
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
  elsif dest_name is null and not (desired_status = 'draft' and payload->>'destination_slug' is null
    and payload->>'destination_latitude' is null and payload->>'destination_longitude' is null) then
    raise exception 'Invalid destination' using errcode = '22023'; end if;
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

-- Verification: any mismatch aborts the whole migration.
do $verify$
declare me name := current_user;
begin
  if (select jsonb_build_array(p.proowner::regrole::text, p.prosecdef, p.proconfig, p.proacl::text)
        from pg_proc p where p.oid = 'public.save_journey(jsonb)'::regprocedure)
      is distinct from current_setting('draftdest.function_snapshot')::jsonb
    or not exists (select 1 from pg_proc where oid = 'public.save_journey(jsonb)'::regprocedure and proowner = 'journey_rpc'::regrole
        and prosecdef and proconfig @> array['search_path=""'] and proconfig @> array['lock_timeout=5s'])
    or has_function_privilege('anon','public.save_journey(jsonb)','EXECUTE')
    or not has_function_privilege('authenticated','public.save_journey(jsonb)','EXECUTE')
    or exists (select 1 from pg_proc f cross join lateral aclexplode(coalesce(f.proacl, acldefault('f', f.proowner))) a
        left join pg_roles r on r.oid = a.grantee where f.oid = 'public.save_journey(jsonb)'::regprocedure
        and a.grantee <> f.proowner and (a.is_grantable or coalesce(r.rolname,'PUBLIC') not in ('authenticated','service_role'))) then
    raise exception 'Draft destination drift: save_journey ownership, config or ACL';
  end if;
  if md5(replace(pg_get_functiondef('public.save_journey(jsonb)'::regprocedure), chr(13), '')) is distinct from '7ce6a0f8973f1eb400acb530cb655023' then
    raise exception 'Draft destination drift: the new save_journey definition was not installed';
  end if;
  -- Smoke test as the client role, with the identity cleared for this transaction: each call stops before any write.
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claims', '', true);
  execute 'set local role authenticated';
  begin
    perform public.save_journey('null'::jsonb);
    raise exception 'Smoke test: save_journey accepted invalid input';
  exception when invalid_parameter_value then null;
  end;
  begin
    perform public.save_journey('{"id":"00000000-0000-0000-0000-000000000001","title":"x","duration_days":1,"status":"draft","traveler_type":"solo","stops":[]}'::jsonb);
    raise exception 'Smoke test: save_journey accepted a missing identity';
  exception when invalid_authorization_specification then null;
  end;
  execute format('set local role %I', me);
end $verify$;

revoke journey_rpc from current_user;

-- Post-revoke membership check: the rows are exactly what they were before.
do $members$ begin
  if exists (select 1 from pg_auth_members m where m.member = current_user::regrole and m.roleid = 'journey_rpc'::regrole
      and (m.inherit_option or m.set_option or m.grantor = current_user::regrole))
    or (select coalesce(jsonb_agg(jsonb_build_array(m.grantor::regrole::text, m.admin_option, m.inherit_option, m.set_option)
        order by m.grantor::regrole::text), '[]')
      from pg_auth_members m where m.member = current_user::regrole and m.roleid = 'journey_rpc'::regrole)
      is distinct from current_setting('draftdest.membership_snapshot')::jsonb then
    raise exception 'Membership drift: journey_rpc memberships differ from the original shape';
  end if;
end $members$;
commit;
