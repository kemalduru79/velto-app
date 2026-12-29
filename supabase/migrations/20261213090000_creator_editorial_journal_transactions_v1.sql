begin;

create schema velto_editorial_journal;
revoke all on schema velto_editorial_journal from public, anon, authenticated, service_role;

alter table public.velto_creator_script_build_operations
  add constraint velto_script_operation_scoped_identity_key unique (owner_user_id, build_id, operation_identity);

create table velto_editorial_journal.child_slots (
  owner_user_id uuid not null,
  build_id uuid not null,
  parent_identity text not null,
  kind text not null check (kind in ('proposal','adjudication','grounding')),
  ordinal integer not null check (ordinal = 1 or (kind in ('adjudication','grounding') and ordinal = 2)),
  child_identity text not null unique,
  binding jsonb not null check (jsonb_typeof(binding) = 'object'),
  first_identity text,
  first_outcome_sha256 text check (first_outcome_sha256 ~ '^[0-9a-f]{64}$'),
  phase text not null default 'ISSUED'
    check (phase in ('ISSUED','DISPATCHED','COMPLETED','FAILED','OUTCOME_UNCERTAIN','QUARANTINED')),
  dispatch_admitted_at timestamptz,
  outcome_sha256 text check (outcome_sha256 ~ '^[0-9a-f]{64}$'),
  created_at timestamptz not null default clock_timestamp(),
  primary key (owner_user_id,build_id,parent_identity,kind,ordinal),
  foreign key (owner_user_id,build_id,parent_identity)
    references public.velto_creator_script_build_operations (owner_user_id,build_id,operation_identity),
  foreign key (owner_user_id,build_id,child_identity)
    references public.velto_creator_script_build_operations (owner_user_id,build_id,operation_identity),
  foreign key (owner_user_id,build_id,first_identity)
    references public.velto_creator_script_build_operations (owner_user_id,build_id,operation_identity),
  foreign key (build_id,owner_user_id) references public.velto_creator_script_builds (id,owner_user_id) on delete restrict,
  check ((first_identity is not null) = (kind = 'grounding' and ordinal = 2)),
  check ((first_identity is null) = (first_outcome_sha256 is null)),
  check ((outcome_sha256 is not null) = (phase = 'COMPLETED')),
  check (phase in ('ISSUED','QUARANTINED') or dispatch_admitted_at is not null)
);
revoke all on table velto_editorial_journal.child_slots from public, anon, authenticated, service_role;

create function velto_editorial_journal.hash_text(p_text text)
returns text language sql immutable strict set search_path = pg_catalog as $$
  select encode(sha256(convert_to(p_text,'UTF8')),'hex')
$$;

create function velto_editorial_journal.operation_id(p_build uuid,p_type text,p_fingerprint text,p_version text)
returns text language sql immutable strict set search_path = pg_catalog as $$
  select 'creator-script-build-operation-v1:' || velto_editorial_journal.hash_text(
    format('{"buildId":%s,"contractVersion":%s,"operationType":%s,"semanticFingerprint":%s,"stage":"editorial"}',
      to_json(p_build),to_json(p_version),to_json(p_type),to_json(p_fingerprint)))
$$;

create function velto_editorial_journal.lock_build(p_owner uuid,p_build uuid)
returns text language plpgsql set search_path = pg_catalog as $$
declare
  v_state text;
begin
  select state into v_state from public.velto_creator_script_builds
    where id=p_build and owner_user_id=p_owner for update;
  if not found then raise exception 'CREATOR_SCRIPT_BUILD_NOT_OWNED'; end if;
  return v_state;
end;
$$;

create function velto_editorial_journal.lock_parent(p_owner uuid,p_build uuid,p_parent text,p_kind text)
returns void language plpgsql set search_path = pg_catalog as $$
declare
  v_parent public.velto_creator_script_build_operations;
begin
  select * into v_parent from public.velto_creator_script_build_operations
    where owner_user_id=p_owner and build_id=p_build and operation_identity=p_parent for update;
  if not found or v_parent.stage <> 'editorial' or v_parent.operation_type <> 'creator_editorial_proposal_v2'
    or v_parent.contract_version <> 'creator-script-build-editorial-proposal-v3'
    or v_parent.operation_identity <> velto_editorial_journal.operation_id(
      p_build,v_parent.operation_type,v_parent.semantic_fingerprint,v_parent.contract_version)
    or not (v_parent.state = 'COMPLETED' or (p_kind <> 'grounding' and v_parent.state = 'PENDING'))
  then
    raise exception 'CREATOR_SCRIPT_BUILD_EDITORIAL_PARENT_IDENTITY_INVALID';
  end if;
end;
$$;

alter function public.velto_creator_script_build_operation_request(uuid,uuid,text,text,text,text,text)
  set schema velto_editorial_journal;
alter function velto_editorial_journal.velto_creator_script_build_operation_request(uuid,uuid,text,text,text,text,text)
  set search_path = pg_catalog;
revoke all on function velto_editorial_journal.velto_creator_script_build_operation_request(uuid,uuid,text,text,text,text,text)
  from public, anon, authenticated, service_role;
revoke insert,update,delete,truncate,trigger,references on table public.velto_creator_script_build_operations from service_role;

create function public.velto_creator_script_build_operation_request(
  p_owner_user_id uuid,p_build_id uuid,p_operation_identity text,p_stage text,p_operation_type text,
  p_semantic_fingerprint text,p_contract_version text
) returns jsonb language plpgsql security definer set search_path = pg_catalog as $$
begin
  if p_operation_type in ('creator_editorial_proposal_attempt','creator_editorial_adjudication_attempt','creator_editorial_grounding_attempt')
  then raise exception 'CREATOR_SCRIPT_BUILD_EDITORIAL_GUARDED_RPC_REQUIRED'; end if;
  perform velto_editorial_journal.lock_build(p_owner_user_id,p_build_id);
  return velto_editorial_journal.velto_creator_script_build_operation_request(p_owner_user_id,p_build_id,
    p_operation_identity,p_stage,p_operation_type,p_semantic_fingerprint,p_contract_version);
end;
$$;

create function public.velto_creator_editorial_child_request_v1(
  p_owner uuid,p_build uuid,p_parent text,p_step_text text,p_operation text,p_first_step_text text
) returns jsonb language plpgsql security definer set search_path = pg_catalog as $$
declare
  c_policy constant text := 'creator-script-build-editorial-adjudication-recovery-v3';
  c_reconciliation constant text := 'claim-proposition-authority-v2';
  v_step jsonb := p_step_text::jsonb;
  v_first_step jsonb := p_first_step_text::jsonb;
  v_kind text := v_step->>'kind';
  v_ordinal integer := (v_step->>'ordinal')::integer;
  v_type text := 'creator_editorial_' || v_kind || '_attempt';
  v_hash text := velto_editorial_journal.hash_text(p_step_text);
  v_first text;
  v_first_hash text;
  v_first_bound boolean := false;
  v_first_row public.velto_creator_script_build_operations;
  v_child public.velto_creator_script_build_operations;
  v_slot velto_editorial_journal.child_slots;
  v_has_slot boolean;
  v_history text[];
  v_build_state text;
begin
  if v_kind is null or v_kind not in ('proposal','adjudication','grounding') or v_ordinal is null
    or not (v_ordinal = 1 or (v_kind in ('adjudication','grounding') and v_ordinal = 2))
    or v_step->>'policyVersion' is distinct from c_policy
    or v_step->>'reconciliationVersion' is distinct from c_reconciliation
    or v_step->>'buildId' is distinct from p_build::text or v_step->>'parentOperationId' is distinct from p_parent
    or not (v_step ? 'authority' and v_step ? 'priorRejection')
    or p_operation is distinct from velto_editorial_journal.operation_id(p_build,v_type,v_hash,c_policy)
  then raise exception 'CREATOR_SCRIPT_BUILD_EDITORIAL_CHILD_IDENTITY_INVALID'; end if;

  v_build_state := velto_editorial_journal.lock_build(p_owner,p_build);
  perform velto_editorial_journal.lock_parent(p_owner,p_build,p_parent,v_kind);

  if v_kind='grounding' and v_ordinal=2 then
    v_first_hash := v_step#>>'{priorRejection,firstOutcomeSha256}';
    if v_first_hash is null or v_first_hash !~ '^[0-9a-f]{64}$'
      or v_first_step is distinct from (v_step || jsonb_build_object('ordinal',1,'priorRejection',null,'authority',v_first_step->'authority'))
      or jsonb_typeof(v_first_step#>'{authority,pairs}') is distinct from 'array'
      or jsonb_typeof(v_step#>'{authority,pairs}') is distinct from 'array'
      or jsonb_typeof(v_step#>'{priorRejection,claimIds}') is distinct from 'array'
      or (v_step->'authority')-'pairs' is distinct from (v_first_step->'authority')-'pairs'
      or v_step#>'{authority,pairs}' is distinct from (
        select jsonb_agg(pair order by position)
        from jsonb_array_elements(v_first_step#>'{authority,pairs}') with ordinality pairs(pair,position)
        where (v_step#>'{priorRejection,claimIds}') ? (pair->>'claimId'))
    then raise exception 'CREATOR_SCRIPT_BUILD_EDITORIAL_FIRST_GROUNDING_INVALID'; end if;

    v_first := velto_editorial_journal.operation_id(p_build,v_type,velto_editorial_journal.hash_text(p_first_step_text),c_policy);
    select * into v_first_row from public.velto_creator_script_build_operations
      where owner_user_id=p_owner and build_id=p_build and operation_identity=v_first;
    if not found or v_first_row.state <> 'COMPLETED' or v_first_row.stage <> 'editorial'
      or v_first_row.operation_type <> v_type or v_first_row.contract_version <> c_policy
      or v_first_row.result_reference->>'policyVersion' is distinct from c_policy
      or v_first_row.semantic_fingerprint is distinct from velto_editorial_journal.hash_text(p_first_step_text)
      or v_first_row.result_reference->>'fingerprint' is distinct from v_first_row.semantic_fingerprint
    then raise exception 'CREATOR_SCRIPT_BUILD_EDITORIAL_FIRST_GROUNDING_INVALID'; end if;
    select true into v_first_bound from velto_editorial_journal.child_slots
      where owner_user_id=p_owner and build_id=p_build and parent_identity=p_parent and kind='grounding'
        and ordinal=1 and child_identity=v_first and phase='COMPLETED' and outcome_sha256=v_first_hash
        and binding=v_first_step;
    -- A legacy first outcome has no trustworthy stored digest. Do not authorize a new ordinal-two dispatch.
    if not coalesce(v_first_bound,false) then
      raise exception 'CREATOR_SCRIPT_BUILD_EDITORIAL_FIRST_GROUNDING_UNPROVEN';
    end if;
  elsif p_first_step_text is not null then
    raise exception 'CREATOR_SCRIPT_BUILD_EDITORIAL_FIRST_GROUNDING_INVALID';
  end if;

  select * into v_slot from velto_editorial_journal.child_slots
    where owner_user_id=p_owner and build_id=p_build and parent_identity=p_parent and kind=v_kind and ordinal=v_ordinal for update;
  v_has_slot := found;
  select array_agg(o.operation_identity order by o.operation_identity) into v_history
    from public.velto_creator_script_build_operations o
    where o.owner_user_id=p_owner and o.build_id=p_build and o.operation_type=v_type
      and not exists (select 1 from velto_editorial_journal.child_slots s where s.child_identity=o.operation_identity);
  if v_history is not null and (v_has_slot or v_history is distinct from array[p_operation]) then
    raise exception 'CREATOR_SCRIPT_BUILD_EDITORIAL_LEGACY_RECONCILIATION_REQUIRED';
  end if;

  if v_has_slot or v_history is not null then
    if v_has_slot and (v_slot.child_identity is distinct from p_operation or v_slot.binding is distinct from v_step
       or v_slot.first_identity is distinct from v_first or v_slot.first_outcome_sha256 is distinct from v_first_hash)
    then raise exception 'CREATOR_SCRIPT_BUILD_EDITORIAL_LOGICAL_SLOT_CONFLICT'; end if;
    select * into v_child from public.velto_creator_script_build_operations
      where owner_user_id=p_owner and build_id=p_build and operation_identity=p_operation;
    if not found or v_child.stage <> 'editorial' or v_child.operation_type <> v_type
      or v_child.semantic_fingerprint <> v_hash or v_child.contract_version <> c_policy
    then raise exception 'CREATOR_SCRIPT_BUILD_EDITORIAL_CHILD_IDENTITY_INVALID'; end if;
    if v_history is not null and (v_child.state <> 'COMPLETED'
      or v_child.result_reference->>'policyVersion' is distinct from c_policy
      or v_child.result_reference->>'fingerprint' is distinct from v_hash
      or v_child.result_reference->'outcome' is null or v_child.result_reference->'outcome'='null'::jsonb)
    then raise exception 'CREATOR_SCRIPT_BUILD_EDITORIAL_LEGACY_RECONCILIATION_REQUIRED'; end if;
    return jsonb_build_object('created',false,'record',to_jsonb(v_child));
  end if;

  if v_build_state in ('FAILED','PERSISTED','STALE') then raise exception 'CREATOR_SCRIPT_BUILD_OPERATION_TERMINAL'; end if;
  insert into public.velto_creator_script_build_operations
    (operation_identity,build_id,owner_user_id,stage,operation_type,semantic_fingerprint,contract_version)
    values (p_operation,p_build,p_owner,'editorial',v_type,v_hash,c_policy) returning * into v_child;
  insert into velto_editorial_journal.child_slots
    (owner_user_id,build_id,parent_identity,kind,ordinal,child_identity,binding,first_identity,first_outcome_sha256)
    values (p_owner,p_build,p_parent,v_kind,v_ordinal,p_operation,v_step,v_first,v_first_hash);
  return jsonb_build_object('created',true,'record',to_jsonb(v_child));
end;
$$;

create function velto_editorial_journal.lock_dispatched_child(p_owner uuid,p_build uuid,p_parent text,p_child text,p_phase text)
returns velto_editorial_journal.child_slots language plpgsql set search_path = pg_catalog as $$
declare
  v_slot velto_editorial_journal.child_slots;
  v_kind text;
begin
  if velto_editorial_journal.lock_build(p_owner,p_build) in ('FAILED','PERSISTED','STALE') then
    raise exception 'CREATOR_SCRIPT_BUILD_EDITORIAL_SLOT_RECONCILIATION_REQUIRED';
  end if;
  select kind into v_kind from velto_editorial_journal.child_slots
    where owner_user_id=p_owner and build_id=p_build and parent_identity=p_parent and child_identity=p_child;
  if not found then raise exception 'CREATOR_SCRIPT_BUILD_EDITORIAL_LOGICAL_SLOT_CONFLICT'; end if;
  perform velto_editorial_journal.lock_parent(p_owner,p_build,p_parent,v_kind);
  select * into strict v_slot from velto_editorial_journal.child_slots
    where owner_user_id=p_owner and build_id=p_build and parent_identity=p_parent and child_identity=p_child for update;
  if v_slot.phase <> p_phase then raise exception 'CREATOR_SCRIPT_BUILD_EDITORIAL_SLOT_RECONCILIATION_REQUIRED'; end if;
  perform 1 from public.velto_creator_script_build_operations
    where owner_user_id=p_owner and build_id=p_build and operation_identity=p_child and state='PENDING' for update;
  if not found then raise exception 'CREATOR_SCRIPT_BUILD_EDITORIAL_SLOT_RECONCILIATION_REQUIRED'; end if;
  return v_slot;
end;
$$;

create function public.velto_creator_editorial_child_dispatch_v1(p_owner uuid,p_build uuid,p_parent text,p_child text)
returns boolean language plpgsql security definer set search_path = pg_catalog as $$
begin
  perform velto_editorial_journal.lock_dispatched_child(p_owner,p_build,p_parent,p_child,'ISSUED');
  update velto_editorial_journal.child_slots
    set phase='DISPATCHED',dispatch_admitted_at=clock_timestamp() where child_identity=p_child;
  return true;
end;
$$;

create function public.velto_creator_editorial_child_finish_v1(
  p_owner uuid,p_build uuid,p_parent text,p_child text,p_state text,p_outcome_text text,p_failure jsonb
) returns jsonb language plpgsql security definer set search_path = pg_catalog as $$
declare
  v_slot velto_editorial_journal.child_slots;
  v_child public.velto_creator_script_build_operations;
  v_outcome jsonb := p_outcome_text::jsonb;
begin
  v_slot := velto_editorial_journal.lock_dispatched_child(p_owner,p_build,p_parent,p_child,'DISPATCHED');
  if p_state is null or p_state not in ('COMPLETED','FAILED','OUTCOME_UNCERTAIN')
    or (p_state='COMPLETED' and (v_outcome is null or v_outcome='null'::jsonb or p_failure is not null))
    or (p_state<>'COMPLETED' and (p_outcome_text is not null or jsonb_typeof(p_failure) is distinct from 'object'))
  then raise exception 'CREATOR_SCRIPT_BUILD_EDITORIAL_CHILD_RESULT_INVALID'; end if;
  update public.velto_creator_script_build_operations
    set state=p_state, result_reference=case when p_state='COMPLETED' then jsonb_build_object(
      'policyVersion',contract_version,'fingerprint',semantic_fingerprint,'outcome',v_outcome) end,
      failure=p_failure
    where operation_identity=v_slot.child_identity returning * into strict v_child;
  update velto_editorial_journal.child_slots set phase=p_state,
    outcome_sha256=velto_editorial_journal.hash_text(p_outcome_text) where child_identity=v_slot.child_identity;
  return to_jsonb(v_child);
end;
$$;

create function public.velto_creator_script_operation_transition_v1(
  p_owner uuid,p_build uuid,p_operation text,p_expected text,p_next text,p_result jsonb,p_failure jsonb
) returns jsonb language plpgsql security definer set search_path = pg_catalog as $$
declare
  v_operation public.velto_creator_script_build_operations;
  v_slot velto_editorial_journal.child_slots;
  v_failure jsonb;
begin
  perform velto_editorial_journal.lock_build(p_owner,p_build);
  select * into v_operation from public.velto_creator_script_build_operations
    where owner_user_id=p_owner and build_id=p_build and operation_identity=p_operation for update;
  if not found or v_operation.state is distinct from p_expected or p_next is null or p_next = p_expected then
    raise exception 'CREATOR_SCRIPT_BUILD_OPERATION_TRANSITION_CONFLICT';
  end if;
  if v_operation.operation_type in ('creator_editorial_proposal_attempt','creator_editorial_adjudication_attempt','creator_editorial_grounding_attempt')
  then raise exception 'CREATOR_SCRIPT_BUILD_EDITORIAL_GUARDED_RPC_REQUIRED'; end if;
  if v_operation.operation_type='creator_editorial_proposal_v2' then
    for v_slot in select * from velto_editorial_journal.child_slots
      where owner_user_id=p_owner and build_id=p_build and parent_identity=p_operation
        and phase in ('ISSUED','DISPATCHED') order by kind,ordinal for update
    loop
      if p_next not in ('FAILED','OUTCOME_UNCERTAIN') then
        raise exception 'CREATOR_SCRIPT_BUILD_EDITORIAL_PARENT_HAS_ACTIVE_CHILD';
      end if;
      v_failure := jsonb_build_object('category','MODEL_CONTRACT','stage','editorial',
        'operationId',v_slot.child_identity,'code','CREATOR_SCRIPT_BUILD_EDITORIAL_PARENT_INVALIDATED',
        'retryability',case v_slot.phase when 'DISPATCHED' then 'UNKNOWN_OUTCOME' else 'NON_RETRYABLE' end,
        'diagnostics',jsonb_build_object('dispatchAdmitted',v_slot.phase='DISPATCHED'));
      update public.velto_creator_script_build_operations
        set state=case v_slot.phase when 'DISPATCHED' then 'OUTCOME_UNCERTAIN' else 'FAILED' end, failure=v_failure
        where operation_identity=v_slot.child_identity and state='PENDING';
      if not found then raise exception 'CREATOR_SCRIPT_BUILD_EDITORIAL_SLOT_RECONCILIATION_REQUIRED'; end if;
      update velto_editorial_journal.child_slots set phase='QUARANTINED' where child_identity=v_slot.child_identity;
    end loop;
  end if;
  update public.velto_creator_script_build_operations set state=p_next,result_reference=p_result,failure=p_failure
    where operation_identity=p_operation returning * into strict v_operation;
  return to_jsonb(v_operation);
end;
$$;

revoke all on all functions in schema velto_editorial_journal from public, anon, authenticated, service_role;
revoke all on function public.velto_creator_script_build_operation_request(uuid,uuid,text,text,text,text,text),
  public.velto_creator_editorial_child_request_v1(uuid,uuid,text,text,text,text),
  public.velto_creator_editorial_child_dispatch_v1(uuid,uuid,text,text),
  public.velto_creator_editorial_child_finish_v1(uuid,uuid,text,text,text,text,jsonb),
  public.velto_creator_script_operation_transition_v1(uuid,uuid,text,text,text,jsonb,jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.velto_creator_script_build_operation_request(uuid,uuid,text,text,text,text,text),
  public.velto_creator_editorial_child_request_v1(uuid,uuid,text,text,text,text),
  public.velto_creator_editorial_child_dispatch_v1(uuid,uuid,text,text),
  public.velto_creator_editorial_child_finish_v1(uuid,uuid,text,text,text,text,jsonb),
  public.velto_creator_script_operation_transition_v1(uuid,uuid,text,text,text,jsonb,jsonb) to service_role;

commit;
