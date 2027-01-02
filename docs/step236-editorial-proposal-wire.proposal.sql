begin;

alter table velto_editorial_journal.child_slots
  add column proposal_wire_version text
  check (proposal_wire_version is null or
    (proposal_wire_version = 'support-reference-v1' and kind = 'proposal'
      and ordinal = 1 and dispatch_admitted_at is not null));

create function public.velto_creator_editorial_proposal_dispatch_v2(
  p_owner uuid, p_build uuid, p_parent text, p_child text, p_wire text
) returns text language plpgsql security definer set search_path = pg_catalog as $$
declare
  v_slot velto_editorial_journal.child_slots;
begin
  if p_wire is distinct from 'support-reference-v1' then
    raise exception 'CREATOR_SCRIPT_BUILD_EDITORIAL_WIRE_INVALID';
  end if;
  v_slot := velto_editorial_journal.lock_dispatched_child(p_owner,p_build,p_parent,p_child,'ISSUED');
  if v_slot.kind <> 'proposal' or v_slot.ordinal <> 1 or v_slot.proposal_wire_version is not null
    or jsonb_typeof(v_slot.binding#>'{authority,verifiedEvidenceInventory}') is distinct from 'array'
    or v_slot.binding#>'{authority,verifiedEvidenceInventory}' = '[]'::jsonb
  then raise exception 'CREATOR_SCRIPT_BUILD_EDITORIAL_WIRE_INELIGIBLE'; end if;
  update velto_editorial_journal.child_slots
    set phase='DISPATCHED', dispatch_admitted_at=clock_timestamp(), proposal_wire_version=p_wire
    where child_identity=p_child;
  return p_wire;
end;
$$;
revoke all on function public.velto_creator_editorial_proposal_dispatch_v2(uuid,uuid,text,text,text)
  from public, anon, authenticated, service_role;
grant execute on function public.velto_creator_editorial_proposal_dispatch_v2(uuid,uuid,text,text,text) to service_role;

commit;
