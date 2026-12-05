-- Profile stats v2: add a `friends` count (additive; `followers` and `following` keep their meaning).
-- friends = mutual accepted buddy connections (app name "Buddies"), i.e. rows in private.connection_friendships
-- where the target is user_low or user_high. Count only: the friends LIST stays private
-- (list_profile_connections remains authenticated-only and scoped to the caller).
-- Accepted risk (owner decision 2026-12-05): counts are public for any profile id; repeated polling of a
-- low-volume profile can hint at who connected. Restrict to authenticated or coarsen counts if that matters.
-- Same narrow owner role as 20261205024929_profile_stats: column-limited SELECT only, no write grants.

grant select (user_low, user_high) on private.connection_friendships to profile_stats_rpc;
create policy connection_friendships_stats on private.connection_friendships for select to profile_stats_rpc using (true);

-- The function is owned by profile_stats_rpc, so replacing it needs temporary membership (to SET ROLE)
-- and CREATE on the schema. Both are revoked right after.
grant profile_stats_rpc to current_user;
grant create on schema public to profile_stats_rpc;
set role profile_stats_rpc;
create or replace function public.get_profile_stats(target_id uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'followers', (select count(*) from private.connection_follows f where f.followed_id = target_id and f.enabled),
    'following', (select count(*) from private.connection_follows f where f.follower_id = target_id and f.enabled),
    'friends', (select count(*) from private.connection_friendships fr where fr.user_low = target_id or fr.user_high = target_id)
  );
$$;
-- ACL must be set while acting as the owner: after the membership is revoked the migrator is not the owner
-- and REVOKE/GRANT become warning-only no-ops. This also repairs the PUBLIC EXECUTE left live by
-- 20261205024929_profile_stats (its ACL lines ran after the membership was revoked).
revoke all on function public.get_profile_stats(uuid) from public, anon, authenticated;
grant execute on function public.get_profile_stats(uuid) to anon, authenticated;
reset role;
revoke create on schema public from profile_stats_rpc;
revoke profile_stats_rpc from current_user;
