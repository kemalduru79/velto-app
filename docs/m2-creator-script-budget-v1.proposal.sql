-- Reviewable migration proposal. Install only after separate approval.
begin;
create schema velto_script_budget;
revoke all on schema velto_script_budget from public, anon, authenticated;
grant usage on schema velto_script_budget to service_role;

create table velto_script_budget.owner_periods (
  owner_user_id uuid not null references auth.users(id) on delete restrict,
  period_month date not null check (extract(day from period_month) = 1),
  cap_micro_usd bigint not null check (cap_micro_usd between 1 and 9007199254740991),
  attempt_limit integer not null check (attempt_limit > 0),
  count_request_limit integer not null default 0 check (count_request_limit >= 0),
  approval_reference text not null check (length(approval_reference) between 1 and 200),
  primary key (owner_user_id, period_month)
);
create table velto_script_budget.authorizations (
  build_id uuid primary key,
  owner_user_id uuid not null,
  project_id uuid not null references public.velto_projects(id) on delete restrict,
  period_month date not null,
  cap_micro_usd bigint not null check (cap_micro_usd between 1 and 9007199254740991),
  attempt_limit integer not null check (attempt_limit > 0),
  count_request_limit integer not null default 0 check (count_request_limit >= 0),
  expires_at timestamptz not null check (isfinite(expires_at)),
  openai_tariff text not null check (openai_tariff = 'openai-standard-global-responses-2026-12-12-v2'),
  count_approved boolean not null,
  exa_tariff text check (exa_tariff = 'exa-auto-highlights-standard-2026-12-12-v1'),
  approved_operations jsonb not null check (jsonb_typeof(approved_operations) = 'object' and approved_operations <> '{}'::jsonb),
  approval_reference text not null check (length(approval_reference) between 1 and 200),
  foreign key (build_id, owner_user_id)
    references public.velto_creator_script_builds(id, owner_user_id) on delete restrict,
  foreign key (owner_user_id, period_month)
    references velto_script_budget.owner_periods(owner_user_id, period_month) on delete restrict
);
-- A row consumes one permanent allowance from the moment admission commits.
-- A null token total means the count could not be certified, including unknown dispatch outcomes.
create table velto_script_budget.count_attempts (
  id uuid primary key default gen_random_uuid(),
  build_id uuid not null references velto_script_budget.authorizations(build_id) on delete restrict,
  owner_user_id uuid not null,
  project_id uuid not null references public.velto_projects(id) on delete restrict,
  period_month date not null,
  operation_type text not null check (length(operation_type) between 1 and 160),
  logical_operation_id text not null check (length(logical_operation_id) between 1 and 240),
  model text not null check (model in ('gpt-6-luna','gpt-6.1-sol')),
  request_sha256 text not null check (request_sha256 ~ '^[0-9a-f]{64}$'),
  count_request_sha256 text not null check (count_request_sha256 ~ '^[0-9a-f]{64}$'),
  issued_at_ms bigint not null check (issued_at_ms > 0),
  expires_at_ms bigint not null check (expires_at_ms - issued_at_ms between 1 and 60000),
  certified_input_tokens integer check (certified_input_tokens > 0),
  unique (build_id, logical_operation_id),
  unique (build_id, count_request_sha256),
  foreign key (owner_user_id, period_month)
    references velto_script_budget.owner_periods(owner_user_id, period_month) on delete restrict
);
create index on velto_script_budget.count_attempts (owner_user_id, period_month);
create table velto_script_budget.attempts (
  id uuid primary key default gen_random_uuid(),
  build_id uuid not null references velto_script_budget.authorizations(build_id) on delete restrict,
  owner_user_id uuid not null,
  period_month date not null,
  provider text not null check (provider in ('openai', 'exa')),
  operation_type text not null check (length(operation_type) between 1 and 160),
  logical_operation_id text not null check (length(logical_operation_id) between 1 and 240),
  attempt_key text not null unique check (attempt_key ~ '^creator-script-build:(openai|exa):[0-9a-f]{64}$'),
  request_sha256 text not null check (request_sha256 ~ '^[0-9a-f]{64}$'),
  model text not null check (length(model) between 1 and 160),
  tariff text not null,
  count_attempt_id uuid unique references velto_script_budget.count_attempts(id) on delete restrict,
  count_request_sha256 text check (count_request_sha256 ~ '^[0-9a-f]{64}$'),
  certified_input_tokens integer check (certified_input_tokens > 0),
  max_output_tokens integer check (max_output_tokens > 0),
  reserved_micro_usd bigint not null check (reserved_micro_usd between 1 and 9007199254740991),
  state text not null default 'reserved' check (state in ('reserved','unresolved','settled')),
  billed_micro_usd bigint check (billed_micro_usd between 0 and reserved_micro_usd),
  settlement jsonb,
  created_at timestamptz not null default clock_timestamp(),
  unique (build_id, provider, logical_operation_id),
  check (split_part(attempt_key, ':', 2) = provider),
  check ((provider = 'openai') = (count_attempt_id is not null)),
  foreign key (owner_user_id, period_month)
    references velto_script_budget.owner_periods(owner_user_id, period_month) on delete restrict,
  check ((state = 'settled') = (billed_micro_usd is not null)),
  check ((state = 'reserved') = (settlement is null))
);
create index on velto_script_budget.attempts (owner_user_id, period_month);
create index on velto_script_budget.attempts (build_id);
create index on velto_script_budget.attempts (owner_user_id) where state in ('reserved','unresolved');
alter table velto_script_budget.owner_periods enable row level security;
alter table velto_script_budget.authorizations enable row level security;
alter table velto_script_budget.attempts enable row level security;
alter table velto_script_budget.count_attempts enable row level security;
revoke all on all tables in schema velto_script_budget from public, anon, authenticated, service_role;
grant select on all tables in schema velto_script_budget to service_role;
grant insert (build_id, owner_user_id, project_id, period_month, operation_type, logical_operation_id, model,
  request_sha256, count_request_sha256, issued_at_ms, expires_at_ms), update (certified_input_tokens)
  on velto_script_budget.count_attempts to service_role;
grant insert, update (state, billed_micro_usd, settlement) on velto_script_budget.attempts to service_role;

create function velto_script_budget.immutable_scope()
returns trigger language plpgsql security invoker set search_path = pg_catalog as $$
begin
  raise exception 'SCRIPT_BUDGET_SCOPE_IMMUTABLE';
end $$;
create trigger immutable_scope before update or delete on velto_script_budget.authorizations
  for each row execute function velto_script_budget.immutable_scope();
create trigger immutable_scope before update or delete on velto_script_budget.owner_periods
  for each row execute function velto_script_budget.immutable_scope();
revoke all on function velto_script_budget.immutable_scope() from public, anon, authenticated;

create function velto_script_budget.count_certification_once()
returns trigger language plpgsql security invoker set search_path = pg_catalog as $$
begin
  if old.certified_input_tokens is not null or new.certified_input_tokens is null then
    raise exception 'SCRIPT_BUDGET_COUNT_CERTIFICATION_IMMUTABLE';
  end if;
  return new;
end $$;
create trigger count_certification_once before update of certified_input_tokens on velto_script_budget.count_attempts
  for each row execute function velto_script_budget.count_certification_once();
create trigger count_no_delete before delete on velto_script_budget.count_attempts
  for each row execute function velto_script_budget.immutable_scope();
revoke all on function velto_script_budget.count_certification_once() from public, anon, authenticated, service_role;

create function public.velto_script_budget_scope_v1(p_owner uuid, p_project uuid, p_build uuid)
returns jsonb language sql security invoker set search_path = pg_catalog as $$
  select jsonb_build_object('openaiTariff', a.openai_tariff, 'countApproved', a.count_approved,
    'countRequestLimit', a.count_request_limit, 'exaTariff', a.exa_tariff, 'operationLimits', a.approved_operations)
  from velto_script_budget.authorizations a
  join public.velto_creator_script_builds b on b.id = a.build_id and b.owner_user_id = a.owner_user_id and b.project_id = a.project_id
  join public.velto_projects p on p.id = b.project_id and p.owner_user_id = b.owner_user_id
  where a.build_id = p_build and a.owner_user_id = p_owner and a.project_id = p_project
    and b.state not in ('FAILED','STALE','PERSISTED','ACCEPTED')
    and a.expires_at > clock_timestamp()
    and a.period_month = date_trunc('month', clock_timestamp() at time zone 'UTC')::date
$$;

create function public.velto_script_budget_count_admit_v1(p jsonb)
returns jsonb language plpgsql security invoker set search_path = pg_catalog as $$
declare
  b uuid := (p->>'buildId')::uuid;
  o uuid := (p->>'ownerId')::uuid;
  j uuid := (p->>'projectId')::uuid;
  op text := p->>'operationType';
  authz velto_script_budget.authorizations%rowtype;
  limits jsonb;
  owner_limit integer;
  owner_count bigint;
  build_count bigint;
  operation_count bigint;
  issued_ms bigint;
  expires_ms bigint;
  count_id uuid;
begin
  if current_setting('transaction_isolation') <> 'read committed' then raise exception 'SCRIPT_BUDGET_ISOLATION_INVALID'; end if;
  if b is null or o is null or j is null or op is null or
     not coalesce(length(p->>'logicalOperationId') between 1 and 240, false) or
     coalesce(p->>'requestSha256','') !~ '^[0-9a-f]{64}$' or
     coalesce(p->>'countRequestSha256','') !~ '^[0-9a-f]{64}$' or
     p->>'apiProfile' is distinct from 'openai-responses-standard-global-json-schema-v2' or
     coalesce(p->>'model','') not in ('gpt-6-luna','gpt-6.1-sol') then return null; end if;
  perform pg_advisory_xact_lock(54801, hashtext(o::text));
  perform pg_advisory_xact_lock(54802, hashtext(b::text));
  if public.velto_script_budget_scope_v1(o,j,b) is null then return null; end if;
  select * into strict authz from velto_script_budget.authorizations where build_id = b;
  -- Count admission must not consume allowance for an operation the paid boundary forbids.
  if not coalesce(
    (p->>'model' = 'gpt-6-luna' and op = any(array[
        'creator_script_build_editorial_proposal',
        'creator_script_build_claim_origin_adjudication',
        'creator_script_build_editorial_grounding',
        'creator_script_build_grounding_partition',
        'creator_script_build_grounding_coverage',
        'creator_script_build_primary_coverage_selection'])) or
    (p->>'model' = 'gpt-6.1-sol' and op = any(array[
        'creator_script_build_script_generation',
        'creator_script_build_script_repair',
        'creator_script_build_final_semantic_review'])), false) then return null; end if;
  limits := authz.approved_operations->op;
  if not authz.count_approved or limits->>'model' is distinct from p->>'model' or
     not coalesce((limits->>'maxCountRequests')::integer > 0, false) then return null; end if;
  select count_request_limit into strict owner_limit from velto_script_budget.owner_periods
    where owner_user_id = o and period_month = authz.period_month;
  select count(*), count(*) filter (where build_id=b), count(*) filter (where build_id=b and operation_type=op)
    into owner_count, build_count, operation_count from velto_script_budget.count_attempts
    where owner_user_id=o and period_month=authz.period_month;
  if owner_count >= owner_limit or build_count >= authz.count_request_limit or
     operation_count >= (limits->>'maxCountRequests')::integer then return null; end if;
  issued_ms := floor(extract(epoch from clock_timestamp()) * 1000)::bigint;
  expires_ms := least(issued_ms + 60000, floor(extract(epoch from least(authz.expires_at,
    ((authz.period_month + interval '1 month') at time zone 'UTC'))) * 1000)::bigint);
  if expires_ms <= issued_ms then return null; end if;
  insert into velto_script_budget.count_attempts
    (build_id, owner_user_id, project_id, period_month, operation_type, logical_operation_id, model,
     request_sha256, count_request_sha256, issued_at_ms, expires_at_ms)
    values (b,o,j,authz.period_month,op,p->>'logicalOperationId',p->>'model',
      p->>'requestSha256',p->>'countRequestSha256',issued_ms,expires_ms)
    on conflict do nothing returning id into count_id;
  if count_id is null then return null; end if;
  return jsonb_build_object('countAttemptId',count_id,'issuedAtMs',issued_ms,'expiresAtMs',expires_ms,
    'requestSha256',p->>'requestSha256','countRequestSha256',p->>'countRequestSha256');
end $$;

create function public.velto_script_budget_count_certify_v1(p jsonb)
returns boolean language plpgsql security invoker set search_path = pg_catalog as $$
declare
  b uuid := (p->>'buildId')::uuid;
  o uuid := (p->>'ownerId')::uuid;
  j uuid := (p->>'projectId')::uuid;
  observed_tokens integer := (p->>'tokens')::integer;
begin
  if current_setting('transaction_isolation') <> 'read committed' then raise exception 'SCRIPT_BUDGET_ISOLATION_INVALID'; end if;
  if b is null or o is null or j is null or not coalesce(observed_tokens > 0, false) or
     p->>'apiProfile' is distinct from 'openai-responses-standard-global-json-schema-v2' then return false; end if;
  perform pg_advisory_xact_lock(54801, hashtext(o::text));
  perform pg_advisory_xact_lock(54802, hashtext(b::text));
  if public.velto_script_budget_scope_v1(o,j,b) is null then return false; end if;
  update velto_script_budget.count_attempts set certified_input_tokens = observed_tokens
    where id=(p->>'countAttemptId')::uuid and build_id=b and owner_user_id=o and project_id=j
      and model=p->>'model' and operation_type=p->>'operationType' and logical_operation_id=p->>'logicalOperationId'
      and request_sha256=p->>'requestSha256' and count_request_sha256=p->>'countRequestSha256'
      and certified_input_tokens is null and expires_at_ms > extract(epoch from clock_timestamp()) * 1000;
  return found;
end $$;

create function public.velto_script_budget_reserve_v1(p jsonb)
returns jsonb language plpgsql security invoker set search_path = pg_catalog as $$
declare
  b uuid := (p->>'buildId')::uuid;
  o uuid := (p->>'ownerId')::uuid;
  j uuid := (p->>'projectId')::uuid;
  amount bigint := (p->>'reservedMicroUsd')::bigint;
  authz velto_script_budget.authorizations%rowtype;
  period velto_script_budget.owner_periods%rowtype;
  limits jsonb;
  cert jsonb := p->'certificate';
  count_id uuid;
  input_tokens integer;
  output_tokens integer;
  input_rate integer;
  output_rate integer;
  quote bigint;
  owner_attempts bigint;
  build_attempts bigint;
  owner_exposure numeric;
  build_exposure numeric;
  rid uuid;
  dispatch_before_ms bigint;
  now_at timestamptz;
  request_operation text := p->>'operationType';
  request_provider text := p->>'provider';
  request_model text := p->>'model';
  request_tariff text := p->>'pricingVersion';
begin
  -- Under READ COMMITTED, subsequent statements see the transactions whose
  -- advisory locks they waited on. Owner lock precedes build lock everywhere.
  if current_setting('transaction_isolation') <> 'read committed' then raise exception 'SCRIPT_BUDGET_ISOLATION_INVALID'; end if;
  if b is null or o is null or j is null or amount is null or amount <= 0 then return null; end if;
  perform pg_advisory_xact_lock(54801, hashtext(o::text));
  perform pg_advisory_xact_lock(54802, hashtext(b::text));
  if public.velto_script_budget_scope_v1(o,j,b) is null then return null; end if;
  select * into strict authz from velto_script_budget.authorizations where build_id = b;
  select * into strict period from velto_script_budget.owner_periods
    where owner_user_id = o and period_month = authz.period_month;
  now_at := clock_timestamp();
  dispatch_before_ms := floor(extract(epoch from least(authz.expires_at,
    ((authz.period_month + interval '1 month') at time zone 'UTC'))) * 1000)::bigint;

  if request_provider = 'openai' then
    limits := authz.approved_operations->request_operation;
    input_tokens := (cert->>'tokens')::integer;
    output_tokens := (p->>'outputBound')::integer;
    if not authz.count_approved or request_tariff is distinct from authz.openai_tariff or
       limits->>'model' is distinct from request_model or
       cert->>'model' is distinct from request_model or cert->>'requestSha256' is distinct from p->>'requestSha256' or
       cert->>'apiProfile' is distinct from 'openai-responses-standard-global-json-schema-v2' or
       coalesce(cert->>'countRequestSha256','') !~ '^[0-9a-f]{64}$' or
       not coalesce((cert->>'issuedAtMs')::bigint <= extract(epoch from now_at)*1000 and
         (cert->>'expiresAtMs')::bigint > extract(epoch from now_at)*1000 and
         (cert->>'expiresAtMs')::bigint - (cert->>'issuedAtMs')::bigint between 1 and 60000, false) or
       not coalesce(input_tokens between 1 and (limits->>'maxInputTokens')::integer and
         output_tokens = (limits->>'maxOutputTokens')::integer and
         output_tokens between 1 and 128000 and input_tokens::bigint + output_tokens <= 1050000, false)
    then return null; end if;
    count_id := (cert->>'countAttemptId')::uuid;
    if not exists (select 1 from velto_script_budget.count_attempts c
      where c.id=count_id and c.build_id=b and c.owner_user_id=o and c.project_id=j
        and c.period_month=authz.period_month and c.operation_type=request_operation and c.logical_operation_id=p->>'logicalOperationId'
        and c.model=request_model and c.request_sha256=p->>'requestSha256' and c.count_request_sha256=cert->>'countRequestSha256'
        and c.issued_at_ms=(cert->>'issuedAtMs')::bigint and c.expires_at_ms=(cert->>'expiresAtMs')::bigint
        and c.certified_input_tokens=input_tokens) then return null; end if;
    if request_model = 'gpt-6-luna' and request_operation = any(array[
        'creator_script_build_editorial_proposal','creator_script_build_claim_origin_adjudication',
        'creator_script_build_editorial_grounding','creator_script_build_grounding_partition',
        'creator_script_build_grounding_coverage','creator_script_build_primary_coverage_selection']) then
      input_rate := case when input_tokens > 272000 then 500 else 250 end;
      output_rate := case when input_tokens > 272000 then 750 else 500 end;
    elsif request_model = 'gpt-6.1-sol' and request_operation = any(array[
        'creator_script_build_script_generation','creator_script_build_script_repair',
        'creator_script_build_final_semantic_review']) then
      input_rate := case when input_tokens > 272000 then 10000 else 5000 end;
      output_rate := case when input_tokens > 272000 then 15000 else 10000 end;
    else return null;
    end if;
    quote := (input_tokens::bigint * input_rate + output_tokens::bigint * output_rate + 999) / 1000;
    if amount <> quote then return null; end if;
    dispatch_before_ms := least(dispatch_before_ms, (cert->>'expiresAtMs')::bigint);
  elsif request_provider = 'exa' then
    if authz.exa_tariff is null or request_tariff is distinct from authz.exa_tariff or
       request_model is distinct from 'auto' or cert is not null or
       request_operation not in ('creator_script_build_research','creator_script_build_primary_acquisition') or
       amount <> 17000 then return null; end if;
  else return null;
  end if;

  if exists (select 1 from velto_script_budget.attempts
             where owner_user_id = o and
               (state = 'unresolved' or (state = 'reserved' and period_month < authz.period_month))) then return null; end if;
  select count(*), coalesce(sum(coalesce(billed_micro_usd,reserved_micro_usd)),0),
         count(*) filter (where build_id = b),
         coalesce(sum(coalesce(billed_micro_usd,reserved_micro_usd)) filter (where build_id = b),0)
    into owner_attempts, owner_exposure, build_attempts, build_exposure
    from velto_script_budget.attempts where owner_user_id = o and period_month = authz.period_month;
  if owner_attempts >= period.attempt_limit or build_attempts >= authz.attempt_limit or
     owner_exposure + amount > period.cap_micro_usd or build_exposure + amount > authz.cap_micro_usd
  then return null; end if;

  insert into velto_script_budget.attempts
    (build_id, owner_user_id, period_month, provider, operation_type, logical_operation_id, attempt_key,
     request_sha256, model, tariff, count_attempt_id, count_request_sha256, certified_input_tokens, max_output_tokens, reserved_micro_usd)
    values (b,o,authz.period_month,request_provider,request_operation,p->>'logicalOperationId',p->>'attemptKey',
     p->>'requestSha256',request_model,request_tariff,count_id,cert->>'countRequestSha256',input_tokens,output_tokens,amount)
    on conflict do nothing returning id into rid;
  if rid is null then return null; end if;
  insert into public.velto_creator_economic_operations
    (attempt_key,logical_operation_id,user_id,project_id,route,operation_type,provider,provider_tier,model,state,
     estimated_provider_cost_usd,provider_cost_usd,cost_status,pricing_version,pricing_as_of,quantities)
    values (p->>'attemptKey',p->>'logicalOperationId',o,j::text,'/api/creator-script-build',request_operation,
     request_provider,'standard',request_model,'dispatch_attempted',amount::numeric/1000000,amount::numeric/1000000,
     'estimated',request_tariff,date '2026-12-12',jsonb_strip_nulls(jsonb_build_object(
       'requestSha256',p->>'requestSha256','inputTokenUpperBound',input_tokens,'maxOutputTokens',output_tokens)));
  return jsonb_build_object('attemptKey',p->>'attemptKey','reservationId',rid,'dispatchBeforeMs',dispatch_before_ms);
end $$;

create function public.velto_script_budget_reconcile_v1(p jsonb)
returns boolean language plpgsql security invoker set search_path = pg_catalog as $$
declare
  b uuid := (p->>'buildId')::uuid;
  o uuid := (p->>'ownerId')::uuid;
  a velto_script_budget.attempts%rowtype;
  final jsonb := p->'settlement';
  next_state text := final->>'state';
  billed bigint := (final->>'billedMicroUsd')::bigint;
  actual numeric := (final->>'providerCostUsd')::numeric;
  input_tokens integer := (final->>'inputTokens')::integer;
  output_tokens integer := (final->>'outputTokens')::integer;
  reasoning integer := (final->>'reasoningTokens')::integer;
  cache_read integer := (final->>'cachedInputTokens')::integer;
  cache_short integer := (final->>'cacheWrite30mTokens')::integer;
  cache_long integer := (final->>'cacheWrite12hTokens')::integer;
  rows_changed bigint;
begin
  if current_setting('transaction_isolation') <> 'read committed' then raise exception 'SCRIPT_BUDGET_ISOLATION_INVALID'; end if;
  if b is null or o is null or next_state is null or next_state not in ('settled','unresolved') then return false; end if;
  perform pg_advisory_xact_lock(54801, hashtext(o::text));
  perform pg_advisory_xact_lock(54802, hashtext(b::text));
  select * into a from velto_script_budget.attempts
    where id = (p->>'reservationId')::uuid and build_id = b and owner_user_id = o and
          attempt_key = p->>'attemptKey' and request_sha256 = p->>'requestSha256';
  if not found then return false; end if;
  if a.settlement = final then return true; end if;
  if a.state = 'settled' or (a.state = 'unresolved' and next_state = 'unresolved') then return false; end if;
  if next_state = 'settled' then
    if coalesce(length(final->>'providerRequestId'),0) not between 1 and 240 or
       not coalesce(billed between 0 and a.reserved_micro_usd and actual >= 0 and ceil(actual * 1000000) = billed,false)
    then return false; end if;
    if a.provider = 'openai' and not coalesce(input_tokens between 1 and a.certified_input_tokens and
      output_tokens between 0 and a.max_output_tokens and reasoning between 0 and output_tokens and
      cache_read >= 0 and cache_short >= 0 and cache_long >= 0 and
      cache_read::bigint + cache_short + cache_long <= input_tokens,false) then return false; end if;
  elsif billed is not null or actual is not null or coalesce(final->>'reason','') not in
    ('DISPATCH_OUTCOME_UNKNOWN','USAGE_OR_TARIFF_UNVERIFIED','CERTIFICATE_EXPIRED_BEFORE_SEND') then return false;
  end if;
  update velto_script_budget.attempts set state = next_state,billed_micro_usd = billed,settlement = final where id = a.id;
  update public.velto_creator_economic_operations set
    state = case when next_state = 'settled' then 'settled' else 'dispatch_attempted' end,
    actual_provider_cost_usd = actual,
    provider_cost_usd = coalesce(actual,estimated_provider_cost_usd),
    cost_status = case when next_state = 'settled' then 'exact' else 'estimated' end,
    provider_request_id = final->>'providerRequestId',
    ambiguity_reason = final->>'reason',
    quantities = quantities || jsonb_strip_nulls(jsonb_build_object('inputTokens',input_tokens,
      'outputTokens',output_tokens,'reasoningTokens',reasoning,'cachedInputTokens',cache_read,
      'cacheWrite30mTokens',cache_short,'cacheWrite12hTokens',cache_long)),
    reconciled_at = case when next_state = 'settled' then clock_timestamp() else null end,
    updated_at = clock_timestamp()
    where attempt_key = a.attempt_key and logical_operation_id = a.logical_operation_id
      and state = 'dispatch_attempted';
  get diagnostics rows_changed = row_count;
  if rows_changed <> 1 then raise exception 'SCRIPT_BUDGET_MIRROR_MISSING_OR_CONFLICTED'; end if;
  return true;
end $$;

revoke all on function public.velto_script_budget_scope_v1(uuid,uuid,uuid),
  public.velto_script_budget_count_admit_v1(jsonb), public.velto_script_budget_count_certify_v1(jsonb),
  public.velto_script_budget_reserve_v1(jsonb), public.velto_script_budget_reconcile_v1(jsonb)
  from public, anon, authenticated;
grant execute on function public.velto_script_budget_scope_v1(uuid,uuid,uuid),
  public.velto_script_budget_count_admit_v1(jsonb), public.velto_script_budget_count_certify_v1(jsonb),
  public.velto_script_budget_reserve_v1(jsonb), public.velto_script_budget_reconcile_v1(jsonb) to service_role;
commit;
