-- Require the Terms of Service published on 2026-12-29 (adds the 18+ rule).
-- Everyone is asked to accept again. Earlier acceptances stay as history.
-- CREATE OR REPLACE keeps the owner and grants set by content_safety_v1.
begin;

do $$
begin
  if to_regprocedure('private.safety_required_terms()') is null
    or private.safety_required_terms() is distinct from '2026-12-25' then
    raise exception 'safety_required_terms differs from reviewed baseline';
  end if;
end $$;

create or replace function private.safety_required_terms() returns text language sql immutable security invoker set search_path='' as $$ select '2026-12-29'::text $$;

commit;
