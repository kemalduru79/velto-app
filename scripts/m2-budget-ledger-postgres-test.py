#!/usr/bin/env python3
"""Exercise the proposed budget ledger against disposable PostgreSQL sessions."""
import concurrent.futures
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import shutil
import tempfile
import time

ROOT = Path(__file__).resolve().parents[1]
TOOLS = Path(os.environ["VELTO_PG_BIN"]).resolve()
OWNER = "a1000000-0000-4000-8000-000000000001"
OTHER = "a2000000-0000-4000-8000-000000000002"
PROJECT = "b1000000-0000-4000-8000-000000000001"
BUILDS = [f"c1000000-0000-4000-8000-{i:012d}" for i in range(1,10)]
TARIFF = "openai-standard-global-responses-2026-12-12-v2"
EXA = "exa-auto-highlights-standard-2026-12-12-v1"
ZERO = "0" * 64

def run(args, **kw):
    return subprocess.run([str(TOOLS / args[0]), *args[1:]], text=True, capture_output=True, **kw)

def in_sql(value):
    return "'" + value.replace("'", "''") + "'"

def as_arg(value):
    return in_sql(json.dumps(value, separators=(",", ":"))) + "::jsonb"

with tempfile.TemporaryDirectory(prefix="velto-m2-pg-", dir="/tmp") as folder:
    work = Path(folder)
    cluster, socket = work / "data", work / "socket"
    socket.mkdir(mode=0o700)
    result = run(["initdb", "--no-locale", "--encoding=UTF8", "-U", "velto_test", "-D", str(cluster), "--auth=trust"])
    assert result.returncode == 0, result.stderr
    result = run(["pg_ctl", "-D", str(cluster), "-l", str(work/"postgres.log"), "-o",
                  f"-c listen_addresses='' -k {socket} -p 55483", "-w", "start"])
    assert result.returncode == 0, result.stderr + (work/"postgres.log").read_text()
    try:
        def query(script, *, expect_error=None):
            result = run(["psql", "-X", "-qAt", "-v", "ON_ERROR_STOP=1", "-h", str(socket),
                          "-p", "55483", "-U", "velto_test", "-d", "postgres"], input=script)
            if expect_error:
                assert result.returncode != 0 and re.search(expect_error, result.stderr), result.stderr
                return
            assert result.returncode == 0, result.stderr
            return [line for line in result.stdout.splitlines() if line]

        assert query("show listen_addresses;") == []
        print(query("show server_version;")[0] + " socket-only disposable server")
        query("""
        create role anon nologin;
        create role authenticated nologin;
        create role service_role nologin bypassrls;
        create schema auth;
        create table auth.users(id uuid primary key);
        create function auth.uid() returns uuid language sql as $$select null::uuid$$;
        create table public.velto_projects(id uuid primary key, owner_user_id uuid not null references auth.users(id));
        create table public.velto_credit_reservations(id uuid primary key);
        grant usage on schema public to service_role;
        grant select on public.velto_projects to service_role;
        """)
        for path in [
            "supabase/migrations/20261002175339_stage_0_19e1_creator_script_build_foundation.sql",
            "supabase/migrations/20260822100000_stage_0_10b_creator_economics.sql",
            "docs/m2-creator-script-budget-v1.proposal.sql",
        ]:
            query((ROOT/path).read_text())
        print("PASS actual economic and build migrations with a disposable ownership fixture")

        query(f"""
        insert into auth.users values ('{OWNER}'),('{OTHER}');
        insert into public.velto_projects values ('{PROJECT}','{OWNER}');
        insert into public.velto_creator_script_builds(id,owner_user_id,project_id,idempotency_key,
          expected_project_revision,strategy_fingerprint,language,requested_duration_seconds,
          snapshot_version,contract_versions,snapshot)
        select bid::uuid,'{OWNER}','{PROJECT}','creator-script-build-idempotency-v1:' || repeat(i::text,64),
          '2026-10-01 00:00Z','fixture','en',340,'creator-script-build-snapshot-v1','{{"test":"v1"}}',
          jsonb_build_object('snapshotVersion','creator-script-build-snapshot-v1','projectId','{PROJECT}',
            'expectedProjectRevision','2026-10-01 00:00Z','strategyFingerprint','fixture','language','en',
            'requestedDurationSeconds',340,'contractVersions','{{"test":"v1"}}'::jsonb)
        from unnest(array{str(BUILDS)}) with ordinality as ids(bid,i);
        insert into velto_script_budget.owner_periods values
          ('{OWNER}',date_trunc('month',clock_timestamp() at time zone 'UTC')::date,30000,6,7,'fixture-approval');
        insert into velto_script_budget.authorizations
        select id,'{OWNER}','{PROJECT}',date_trunc('month',clock_timestamp() at time zone 'UTC')::date,
          22000,case when id = '{BUILDS[5]}' then 1 else 3 end,
          case when id = '{BUILDS[5]}' then 1 else 3 end,
          clock_timestamp()+case when id = '{BUILDS[2]}' then interval '-1h' else interval '1h' end,
          '{TARIFF}',true,'{EXA}',
          '{{"creator_script_build_grounding_partition":{{"model":"gpt-6-luna","maxInputTokens":40000,"maxOutputTokens":4096,"maxCountRequests":3}}}}',
          'fixture-approval'
        from public.velto_creator_script_builds;
        """)
        query(f"set role anon; select public.velto_script_budget_scope_v1('{OWNER}','{PROJECT}','{BUILDS[0]}');",
              expect_error="permission denied")
        query("set role authenticated; select count(*) from velto_script_budget.attempts;", expect_error="permission denied")
        query("set role service_role; update velto_script_budget.authorizations set attempt_limit=9;", expect_error="permission denied")
        query("update velto_script_budget.authorizations set attempt_limit=9;", expect_error="SCRIPT_BUDGET_SCOPE_IMMUTABLE")
        print("PASS restricted RPC and immutable authorization")

        def attempt(build, logical, owner=OWNER):
            digest = hashlib.sha256(logical.encode()).hexdigest()
            return dict(ownerId=owner, projectId=PROJECT, buildId=build, provider="exa", model="auto",
                        operationType="creator_script_build_research", logicalOperationId=logical,
                        attemptKey="creator-script-build:exa:"+digest, requestSha256=digest,
                        pricingVersion=EXA, reservedMicroUsd=17000)

        def reserve(request, ending="commit", hold=False):
            result = query("begin; set local role service_role; select public.velto_script_budget_reserve_v1(" +
                as_arg(request) + ");" + ("select pg_sleep(0.6);" if hold else "") + ending + ";")
            return next((json.loads(line) for line in result if line.startswith("{")), None)

        candidates = [attempt(BUILDS[0],"race-a"), attempt(BUILDS[1],"race-b")]
        with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
            results = list(pool.map(lambda request: reserve(request, hold=True), candidates))
        winner = next((i for i, candidate in enumerate(results) if candidate), None)
        assert winner is not None and sum(bool(value) for value in results) == 1, results
        assert results[winner]["dispatchBeforeMs"] > time.time_ns() // 1000000
        assert query("select count(*) from public.velto_creator_economic_operations;") == ["1"]
        print("PASS competing physical transactions on two builds share one owner cap")

        def settlement(request, receipt, evidence):
            return dict(reservationId=receipt["reservationId"], ownerId=request["ownerId"], buildId=request["buildId"],
                        attemptKey=request["attemptKey"], requestSha256=request["requestSha256"], settlement=evidence)

        def reconcile(request, receipt, evidence, error=None):
            return query("set role service_role; select public.velto_script_budget_reconcile_v1(" +
                         as_arg(settlement(request,receipt,evidence)) + ");", expect_error=error)

        good = dict(state="settled", providerRequestId="fixture-provider-receipt",
                    providerCostUsd=0.007, billedMicroUsd=7000)
        winning = candidates[winner]
        assert reconcile(winning,results[winner],good) == ["t"]
        assert reconcile(winning,results[winner],good) == ["t"]
        assert reconcile(winning,results[winner],dict(good,providerRequestId="conflict")) == ["f"]
        assert reserve(dict(winning,requestSha256=ZERO)) is None
        assert reserve(attempt(BUILDS[2],"expired")) is None
        assert reserve(attempt(BUILDS[0],"not-owner",OTHER)) is None
        print("PASS expired scope, wrong ownership, conflicting fingerprint, idempotent settlement")

        rolled = attempt(BUILDS[1-winner],"rolled")
        assert reserve(rolled, ending="rollback")
        assert query("select count(*) from public.velto_creator_economic_operations;") == ["1"]
        held = reserve(rolled)
        assert held
        assert reserve(attempt(BUILDS[1-winner],"build-cap-denied")) is None
        unclear = dict(state="unresolved", providerRequestId=None, reason="DISPATCH_OUTCOME_UNKNOWN")
        assert reconcile(rolled,held,unclear) == ["t"]
        assert reserve(attempt(BUILDS[3],"owner-hold")) is None
        assert reconcile(rolled,held,good) == ["t"]
        print("PASS transaction rollback, per-build limit and unresolved billing hold")

        def openai_attempt(build, logical):
            paid = attempt(build,logical)
            paid.update(provider="openai",model="gpt-6-luna",pricingVersion=TARIFF,
                        operationType="creator_script_build_grounding_partition",
                        attemptKey=paid["attemptKey"].replace(":exa:",":openai:"),
                        outputBound=4096,reservedMicroUsd=9548)
            count = {key: paid[key] for key in ("buildId","ownerId","projectId","operationType",
                     "logicalOperationId","requestSha256","model")}
            count.update(apiProfile="openai-responses-standard-global-json-schema-v2",
                         countRequestSha256=hashlib.sha256((logical+"/count").encode()).hexdigest())
            granted, = query("set role service_role; select public.velto_script_budget_count_admit_v1("+as_arg(count)+");")
            receipt = json.loads(granted)
            count.update(countAttemptId=receipt["countAttemptId"],tokens=30000)
            assert query("set role service_role; select public.velto_script_budget_count_certify_v1("+as_arg(count)+");") == ["t"]
            paid["certificate"] = dict(receipt, model=count["model"], apiProfile=count["apiProfile"], tokens=30000)
            return paid

        counted = openai_attempt(BUILDS[3],"luna")
        assert reserve(dict(counted,reservedMicroUsd=9547)) is None
        expired = dict(counted, certificate=dict(counted["certificate"], expiresAtMs=1))
        assert reserve(expired) is None
        receipt = reserve(counted)
        assert receipt and receipt["dispatchBeforeMs"] == counted["certificate"]["expiresAtMs"]
        usage = dict(good,providerRequestId="fixture-openai-id",providerCostUsd=0.003716,
                     billedMicroUsd=3716,inputTokens=30000,outputTokens=1432,reasoningTokens=100,
                     cachedInputTokens=0,cacheWrite30mTokens=0,cacheWrite12hTokens=0)
        assert reconcile(counted,receipt,dict(usage,inputTokens=30001)) == ["f"]
        assert reconcile(counted,receipt,usage) == ["t"]
        print("PASS exact Luna quote, certificate expiry and bound usage at the durable boundary")

        assert reserve(dict(counted,buildId=BUILDS[0],logicalOperationId="copied-certificate",
                            attemptKey="creator-script-build:openai:"+("e"*64))) is None
        mock = openai_attempt(BUILDS[0],"bad-mirror")
        held = reserve(mock)
        assert held
        # Deliberately remove the ledger mirror in the test database only.
        query("delete from public.velto_creator_economic_operations where attempt_key=" + in_sql(mock["attemptKey"]) + ";")
        reconcile(mock,held,usage,"SCRIPT_BUDGET_MIRROR_MISSING_OR_CONFLICTED")
        assert query(f"select state from velto_script_budget.attempts where id='{held['reservationId']}';") == ["reserved"]
        print("PASS settlement and economic mirror roll back atomically on a failed mirror")
        # A second fixture owner keeps count-cap cases independent of the paid-ledger fixtures above.
        pilot_project = "b2000000-0000-4000-8000-000000000002"
        pilot_builds = [f"c2000000-0000-4000-8000-{i:012d}" for i in range(1,8)]
        query(f"""
        insert into public.velto_projects values ('{pilot_project}','{OTHER}');
        insert into public.velto_creator_script_builds(id,owner_user_id,project_id,idempotency_key,
          expected_project_revision,strategy_fingerprint,language,requested_duration_seconds,
          snapshot_version,contract_versions,snapshot)
        select bid::uuid,'{OTHER}','{pilot_project}','creator-script-build-idempotency-v1:' || repeat(i::text,64),
          '2026-10-01 00:00Z','fixture','en',340,'creator-script-build-snapshot-v1','{{"test":"v1"}}',
          jsonb_build_object('snapshotVersion','creator-script-build-snapshot-v1','projectId','{pilot_project}',
            'expectedProjectRevision','2026-10-01 00:00Z','strategyFingerprint','fixture','language','en',
            'requestedDurationSeconds',340,'contractVersions','{{"test":"v1"}}'::jsonb)
        from unnest(array{str(pilot_builds)}) with ordinality as ids(bid,i);
        insert into velto_script_budget.owner_periods values
          ('{OTHER}',date_trunc('month',clock_timestamp() at time zone 'UTC')::date,762112,1,8,'pilot-fixture');
        insert into velto_script_budget.authorizations
        select id,'{OTHER}','{pilot_project}',date_trunc('month',clock_timestamp() at time zone 'UTC')::date,
          762112,1,case when id in ('{pilot_builds[1]}','{pilot_builds[2]}','{pilot_builds[5]}') then 1 else 3 end,
          clock_timestamp()+case when id = '{pilot_builds[6]}' then interval '12 seconds' else interval '1h' end,
          '{TARIFF}',true,null,
          '{{"creator_script_build_grounding_partition":{{"model":"gpt-6-luna","maxInputTokens":32000,"maxOutputTokens":4096,"maxCountRequests":1}},
            "creator_script_build_grounding_coverage":{{"model":"gpt-6-luna","maxInputTokens":96000,"maxOutputTokens":12288,"maxCountRequests":1}},
            "creator_script_build_script_generation":{{"model":"gpt-6.1-sol","maxInputTokens":128000,"maxOutputTokens":8192,"maxCountRequests":1}}}}',
          'pilot-fixture'
        from public.velto_creator_script_builds where project_id = '{pilot_project}';
        """)
        query("set role authenticated; select public.velto_script_budget_count_admit_v1('{}');", expect_error="permission denied")
        query("set role anon; select count(*) from velto_script_budget.count_attempts;", expect_error="permission denied")
        query("set role service_role; delete from velto_script_budget.count_attempts;", expect_error="permission denied")
        query("set role service_role; update velto_script_budget.count_attempts set count_request_sha256 = '';",
              expect_error="permission denied")
        assert shutil.which("node"), "Node.js is required for the mock-transport bridge"
        node_env = dict(os.environ, VELTO_TEST_PG_SOCKET=str(socket), VELTO_TEST_PG_PORT="55483",
                        VELTO_TEST_COUNT_OWNER=OTHER, VELTO_TEST_COUNT_PROJECT=pilot_project,
                        VELTO_TEST_COUNT_BUILDS=json.dumps(pilot_builds))
        subprocess.run(["node","--experimental-strip-types",str(ROOT/"scripts/m2-count-admission-postgres-test.mjs")],
                       cwd=ROOT, env=node_env, check=True, timeout=60)
    finally:
        stop = run(["pg_ctl", "-D", str(cluster), "-m", "fast", "-w", "stop"])
        assert stop.returncode == 0, stop.stderr
        print("PASS isolated PostgreSQL shutdown")
