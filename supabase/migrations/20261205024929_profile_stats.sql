-- Profile stats: read-only public RPC returning follower/following COUNTS for any profile.
-- Counts only (two integers, no ids, no names). The follower/following LISTS stay private
-- (list_profile_connections remains authenticated-only and scoped to the caller).
-- Accepted risk (owner decision 2026-12-05): counts are public for any profile id; repeated polling of a
-- low-volume profile can hint at who followed it. Restrict to authenticated or coarsen counts if that matters.
-- The function is owned by a narrow role (same pattern as connection_rpc): no login, no RLS bypass,
-- column-limited SELECT on private.connection_follows only. An unknown or null id returns zeros.

create role profile_stats_rpc nologin noinherit nosuperuser nobypassrls;
grant usage on schema private to profile_stats_rpc;
grant select (follower_id, followed_id, enabled) on private.connection_follows to profile_stats_rpc;
create policy connection_follows_stats on private.connection_follows for select to profile_stats_rpc using (true);

create or replace function public.get_profile_stats(target_id uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'followers', (select count(*) from private.connection_follows f where f.followed_id = target_id and f.enabled),
    'following', (select count(*) from private.connection_follows f where f.follower_id = target_id and f.enabled)
  );
$$;

-- Ownership hand-off needs temporary membership and CREATE on the function's schema.
grant profile_stats_rpc to current_user;
grant create on schema public to profile_stats_rpc;
alter function public.get_profile_stats(uuid) owner to profile_stats_rpc;
revoke create on schema public from profile_stats_rpc;
revoke profile_stats_rpc from current_user;

-- Strip PUBLIC and Supabase default grants, then grant explicitly (same as the connection/profile RPCs).
revoke all on function public.get_profile_stats(uuid) from public, anon, authenticated;
grant execute on function public.get_profile_stats(uuid) to anon, authenticated;
