"""Run only against a new socket-only disposable cluster."""
import concurrent.futures
import json
import os
from pathlib import Path
import subprocess
import tempfile

root = Path(__file__).resolve().parents[1]
bin_dir = Path(os.environ["VELTO_PG_BIN"])
owner = "11111111-1111-4111-8111-111111111111"
project = "22222222-2222-4222-8222-222222222222"
policy = "creator-script-build-editorial-adjudication-recovery-v3"

with tempfile.TemporaryDirectory(prefix="step236-pg-", dir="/tmp") as folder:
    data = Path(folder) / "data"
    def run(command, *args, **kw):
        return subprocess.run([str(bin_dir / command), *args], text=True, capture_output=True, **kw)
    r = run("initdb", "-D", str(data), "--auth=trust", "--no-locale", "-U", "velto_test")
    assert r.returncode == 0, r.stderr
    r = run("pg_ctl", "-D", str(data), "-l", folder + "/server.log", "-o",
            f"-c listen_addresses='' -k {folder} -p 55483", "-w", "start")
    assert r.returncode == 0, r.stderr
    try:
        def sql(text, error=None):
            r = run("psql", "-XqAt", "-v", "ON_ERROR_STOP=1", "-h", folder, "-p", "55483",
                    "-U", "velto_test", "-d", "postgres", input=text)
            if error:
                assert r.returncode and error in r.stderr, r.stderr
                return
            assert not r.returncode, r.stderr
            return r.stdout.strip()
        sql(f"""
        create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
        create schema auth; create table auth.users(id uuid primary key);
        create function auth.uid() returns uuid language sql as $$select null::uuid$$;
        create table public.velto_projects(id uuid primary key, owner_user_id uuid not null, updated_at timestamptz, flow_type text);
        create table public.velto_credit_reservations(id uuid primary key);
        grant select on public.velto_projects to service_role;
        insert into auth.users values ('{owner}');
        insert into public.velto_projects values ('{project}','{owner}',now(),'creator_lab');
        """)
        for f in ["20261002175339_stage_0_19e1_creator_script_build_foundation.sql",
                  "20261213090000_creator_editorial_journal_transactions_v1.sql",
                  "20260822100000_stage_0_10b_creator_economics.sql"]:
            sql((root/"supabase/migrations"/f).read_text())
        sql((root/"docs/m2-creator-script-budget-v1.proposal.sql").read_text())
        def fixture(n, eligible=True, issue=True):
            b = f"33333333-3333-4333-8333-{n:012d}"
            pv = "creator-script-build-editorial-proposal-v3"
            parent = sql(f"select velto_editorial_journal.operation_id('{b}','creator_editorial_proposal_v2',repeat('f',64),'{pv}')")
            sql(f"""
            insert into public.velto_creator_script_builds(id,owner_user_id,project_id,idempotency_key,
            expected_project_revision,strategy_fingerprint,language,requested_duration_seconds,snapshot_version,contract_versions,snapshot,state)
            values ('{b}','{owner}','{project}','creator-script-build-idempotency-v1:'||lpad('{n}',64,'0'),
            '2027-01-01Z','fixture','en',600,'creator-script-build-snapshot-v1','{{"test":"v1"}}',
            jsonb_build_object('snapshotVersion','creator-script-build-snapshot-v1','projectId','{project}',
            'expectedProjectRevision','2027-01-01T00:00:00+00:00','strategyFingerprint','fixture','language','en',
            'requestedDurationSeconds',600,'contractVersions','{{"test":"v1"}}'::jsonb),'REQUESTED');
            update public.velto_creator_script_builds set state='SNAPSHOTTED' where id='{b}';
            update public.velto_creator_script_builds set state='RESEARCH_READY' where id='{b}';
            insert into public.velto_creator_script_build_operations
            (operation_identity,build_id,owner_user_id,stage,operation_type,semantic_fingerprint,contract_version)
            values ('{parent}','{b}','{owner}','editorial','creator_editorial_proposal_v2',repeat('f',64),'{pv}');
            """)
            binding = json.dumps(dict(buildId=b,parentOperationId=parent,kind="proposal",ordinal=1,
                policyVersion=policy,reconciliationVersion="claim-proposition-authority-v2",
                authority={"verifiedEvidenceInventory":[{"spanId":"s","requiredSpanIds":[]}]} if eligible else {},
                priorRejection=None), sort_keys=True, separators=(",",":"))
            child = sql(f"select velto_editorial_journal.operation_id('{b}','creator_editorial_proposal_attempt',velto_editorial_journal.hash_text('{binding}'),'{policy}')")
            args = f"'{owner}','{b}','{parent}','{child}'"
            request = f"select public.velto_creator_editorial_child_request_v1('{owner}','{b}','{parent}','{binding}','{child}',null)"
            if issue:
                assert json.loads(sql(request))["created"]
            return args, child, request
        old = fixture(1)
        sql(f"set role service_role; select public.velto_creator_editorial_child_dispatch_v1({old[0]});")
        before = sql("select to_jsonb(s) from velto_editorial_journal.child_slots s")
        sql((root/"docs/step236-editorial-proposal-wire.proposal.sql").read_text())
        assert before == sql("select to_jsonb(s)-'proposal_wire_version' from velto_editorial_journal.child_slots s")
        def new_call(f, wire="support-reference-v1"):
            return f"select public.velto_creator_editorial_proposal_dispatch_v2({f[0]},'{wire}');"
        sql(new_call(old), "SLOT_RECONCILIATION_REQUIRED")
        f = fixture(2)
        sql("set role authenticated; "+new_call(f), "permission denied")
        sql("set role service_role; select * from velto_editorial_journal.child_slots", "permission denied")
        sql(new_call(f,"bad"), "WIRE_INVALID")
        sql(new_call(f).replace(owner,project), "NOT_OWNED")
        sql(new_call(f).replace(f[1],"bad-child"), "LOGICAL_SLOT_CONFLICT")
        sql(new_call(fixture(3,False)), "WIRE_INELIGIBLE")
        sql("begin; "+new_call(f)+"rollback;")
        assert sql(f"select phase from velto_editorial_journal.child_slots where child_identity='{f[1]}'") == "ISSUED"
        assert sql("set role service_role; "+new_call(f)) == "support-reference-v1"
        assert not json.loads(sql(f[2]))["created"]
        sql(new_call(f), "SLOT_RECONCILIATION_REQUIRED")
        fingerprint = sql(f"select semantic_fingerprint from public.velto_creator_script_build_operations where operation_identity='{f[1]}'")
        outcome = '{"items":[]}'
        sql(f"set role service_role; select public.velto_creator_editorial_child_finish_v1({f[0]},'COMPLETED','{outcome}',null);")
        reused = json.loads(sql(f[2]))
        assert not reused["created"] and reused["record"]["result_reference"] == dict(
            policyVersion=policy,fingerprint=fingerprint,outcome=json.loads(outcome))
        sql(new_call(f), "SLOT_RECONCILIATION_REQUIRED")
        g = fixture(4)
        old_rpc = f"select public.velto_creator_editorial_child_dispatch_v1({g[0]});"
        def race(command):
            try:
                return sql("set role service_role; "+command)
            except AssertionError as e:
                assert "SLOT_RECONCILIATION_REQUIRED" in str(e), str(e)
                return None
        with concurrent.futures.ThreadPoolExecutor(2) as pool:
            results = list(pool.map(race,[old_rpc,new_call(g)]))
        assert sum(x is not None for x in results)==1
        print("PASS actual PostgreSQL: old rows preserved, permissions, wrong scope, rollback, legacy/replay refusal, old/new concurrency")
        # An unresolved attempt fences the entire owner; exercise it last.
        for n, mode in enumerate(["success","expired","count-error","low-budget","legacy","claim-lost","unknown"], 10):
            args, child, _ = fixture(n, issue=False)
            b = f"33333333-3333-4333-8333-{n:012d}"
            parent = args.split(",")[2].strip("'")
            op = "creator_script_build_editorial_proposal"
            limit = json.dumps({key:dict(model="gpt-6-luna",maxInputTokens=96000,maxOutputTokens=8192,maxCountRequests=1)
                               for key in [op,"creator_script_build_claim_origin_adjudication"]})
            sql(f"""
            insert into velto_script_budget.owner_periods values
              ('{owner}',date_trunc('month',now() at time zone 'UTC')::date,3000000,96,58,'fixture')
              on conflict do nothing;
            insert into velto_script_budget.authorizations values
              ('{b}','{owner}','{project}',date_trunc('month',now() at time zone 'UTC')::date,
              {1 if mode=="low-budget" else 300000},2,2,clock_timestamp()+interval '{'-1 minute' if mode=="expired" else '1 minute'}',
              'openai-standard-global-responses-2026-12-12-v2',true,null,'{limit}','fixture');
            """)
            subprocess.run(["node","--experimental-strip-types",str(root/"scripts/step237-editorial-economics.mjs")],
                           cwd=root,check=True,env={**os.environ,"STEP237_FIXTURE":json.dumps(
                               dict(folder=folder,owner=owner,project=project,build=b,parent=parent,child=child,mode=mode))})
    finally:
        run("pg_ctl","-D",str(data),"-m","fast","-w","stop")
