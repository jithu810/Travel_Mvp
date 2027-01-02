-- New accounts keep the display name typed at email sign-up (user metadata key display_name).
-- Google sends its name under other keys (full_name, name). Those are not read here: a Google name becomes
-- public only when the person saves it in Edit profile. Existing profiles are not changed.
-- CREATE OR REPLACE keeps the owner, grants and the on_auth_user_created trigger.
begin;

do $$
begin
  if to_regprocedure('public.handle_new_user()') is null
    or (select position('insert into public.profiles(id,username) values(new.id,''traveler_''' in prosrc)
      from pg_proc where oid = to_regprocedure('public.handle_new_user()')) = 0 then
    raise exception 'handle_new_user differs from reviewed baseline';
  end if;
end $$;

create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  typed text;
begin
  -- Only text counts. Line breaks, control characters and invisible spaces become one space.
  if jsonb_typeof(new.raw_user_meta_data->'display_name') = 'string' then
    typed := btrim(regexp_replace(new.raw_user_meta_data->>'display_name', '[\s\u0001-\u001F\u007F-\u00A0\u1680\u2000-\u200B\u2028\u2029\u202F\u205F\u3000\uFEFF]+', ' ', 'g'));
  end if;
  -- At most 80 characters (profiles_display_name_length), so a long name can never stop a sign-up.
  insert into public.profiles(id,username,display_name) values(
    new.id,
    'traveler_' || right(replace(new.id::text,'-',''),21),
    nullif(btrim(left(typed,80)),'')
  ) on conflict(id) do nothing;
  return new;
end; $$;

commit;
