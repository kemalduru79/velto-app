"""Real filesystem tests for the offline, non-dispatching admission provider."""

import hashlib
import importlib.util
import json
import multiprocessing
import os
from pathlib import Path
import stat
import sys
import tempfile
import unittest
from unittest.mock import patch


MODULE_PATH = Path(__file__).parent / 'scientific-review' / 'scientific_admission_v2.py'
SPEC = importlib.util.spec_from_file_location('scientific_admission_v2', MODULE_PATH)
provider = importlib.util.module_from_spec(SPEC)
sys.modules[SPEC.name] = provider
SPEC.loader.exec_module(provider)
REQUEST = b'{"method":"synthetic", "value":1}\n'
REQUEST_IDENTITY = '1' * 64
PROFILE = '2' * 64


def digest(data):
    return hashlib.sha256(data).hexdigest()


def admit(fd, root, operation_id='operation', data=REQUEST, **override):
    arguments = {'request_sha256': digest(data), 'request_identity_sha256': REQUEST_IDENTITY,
                 'profile_sha256': PROFILE, **override}
    return provider.persist_offline_admission(fd, root, operation_id, data, **arguments)


def child(root_path, root_identity, operation_id, gate, queue):
    fd = os.open(root_path, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        gate.wait(10)
        admit(fd, root_identity, operation_id)
        queue.put('ADMITTED')
    except provider.AdmissionError as error:
        queue.put(str(error))
    finally:
        os.close(fd)


class AdmissionTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='scientific-admission-v2-')
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name) / 'root'
        self.root.mkdir(mode=0o700)
        self.fd = os.open(self.root, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        self.addCleanup(os.close, self.fd)
        root = os.fstat(self.fd)
        self.identity = root.st_dev, root.st_ino

    def admit(self, operation_id='operation', data=REQUEST, **override):
        return admit(self.fd, self.identity, operation_id, data, **override)

    def test_exact_request_and_offline_receipt_binding(self):
        admission = self.admit()
        run = self.root / 'operation'
        ledger = self.root / 'operation.reserved'
        marker = run / 'attempt-0001-consumed.json'
        self.assertEqual((run / 'request.json').read_bytes(), REQUEST)
        self.assertEqual(admission.request_sha256, digest(REQUEST))
        self.assertEqual(admission.admission_sha256, digest(marker.read_bytes()))
        marker_record = json.loads(marker.read_bytes())
        self.assertEqual(marker_record['reservationSha256'], digest(ledger.read_bytes()))
        self.assertEqual(marker_record['state'], 'OFFLINE_CONSUMED_NO_DISPATCH')
        for entry in (marker, ledger):
            record = json.loads(entry.read_bytes())
            self.assertEqual(record['version'], 'scientific-admission-v2')
            self.assertEqual(record['operationId'], 'operation')
            self.assertEqual(record['requestIdentitySha256'], REQUEST_IDENTITY)
            self.assertEqual(record['profileSha256'], PROFILE)
            self.assertEqual(record['requestSha256'], digest(REQUEST))
            self.assertEqual(record['ordinal'], 1)
            self.assertFalse(record['automaticRetry'])
            self.assertFalse(record['liveAuthorization'])
        self.assertEqual(stat.S_IMODE(run.stat().st_mode), 0o700)
        for entry in (ledger, marker, run / 'request.json'):
            self.assertEqual(stat.S_IMODE(entry.stat().st_mode), 0o600)
            self.assertEqual(entry.stat().st_nlink, 1)

    def test_invalid_contract_has_no_reservation(self):
        controls = [('../x', REQUEST, {}), ('operation', b'', {}),
                    ('operation', b'x' * (provider.MAX_REQUEST_BYTES + 1), {}),
                    ('operation', REQUEST, {'profile_sha256': 'x'}),
                    ('operation', REQUEST, {'request_identity_sha256': 'x'})]
        for name, data, options in controls:
            with self.subTest(name=name, length=len(data), options=options):
                with self.assertRaisesRegex(provider.AdmissionError, '^INVALID_ADMISSION_INPUT$'):
                    self.admit(name, data, **options)
        with self.assertRaisesRegex(provider.AdmissionError, '^REQUEST_DIGEST_MISMATCH$'):
            self.admit(request_sha256='0' * 64)
        self.assertEqual(list(self.root.iterdir()), [])

    def test_replaced_root_descriptor_rejected(self):
        self.root.rename(self.root.with_name('moved'))
        self.root.mkdir(mode=0o700)
        alternative = os.open(self.root, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        try:
            with self.assertRaisesRegex(provider.AdmissionError, '^ROOT_IDENTITY_MISMATCH$'):
                admit(alternative, self.identity)
        finally:
            os.close(alternative)
        self.assertEqual(list(self.root.iterdir()), [])

    def test_replay_after_move_and_with_other_payload(self):
        self.admit()
        (self.root / 'operation').rename(self.root / 'moved')
        for data in (REQUEST, b'{"method":"other"}'):
            with self.assertRaisesRegex(provider.AdmissionError, '^OPERATION_ALREADY_RESERVED$'):
                self.admit(data=data)
        self.assertFalse((self.root / 'operation').exists())

    def test_existing_reservation_symlink_never_followed(self):
        target = self.root / 'external'
        target.write_bytes(b'unchanged')
        (self.root / 'operation.reserved').symlink_to(target)
        with self.assertRaisesRegex(provider.AdmissionError, '^OPERATION_ALREADY_RESERVED$'):
            self.admit()
        self.assertEqual(target.read_bytes(), b'unchanged')
        self.assertFalse((self.root / 'operation').exists())

    def test_existing_run_symlink_leaves_reservation_terminal(self):
        target = self.root / 'external'
        target.mkdir(mode=0o700)
        (self.root / 'operation').symlink_to(target, target_is_directory=True)
        with self.assertRaisesRegex(provider.AdmissionError, '^ADMISSION_RECONCILIATION_REQUIRED$'):
            self.admit()
        self.assertTrue((self.root / 'operation.reserved').is_file())
        self.assertEqual(list(target.iterdir()), [])
        with self.assertRaisesRegex(provider.AdmissionError, '^OPERATION_ALREADY_RESERVED$'):
            self.admit()

    def test_partial_reservation_write_is_terminal(self):
        write = os.write
        writes = 0

        def short_then_fail(fd, data):
            nonlocal writes
            writes += 1
            if writes == 1:
                return write(fd, data[:5])
            raise OSError('injected partial write')

        with patch('os.write', side_effect=short_then_fail):
            with self.assertRaisesRegex(provider.AdmissionError, '^ADMISSION_RECONCILIATION_REQUIRED$'):
                self.admit()
        self.assertEqual((self.root / 'operation.reserved').stat().st_size, 5)
        with self.assertRaisesRegex(provider.AdmissionError, '^OPERATION_ALREADY_RESERVED$'):
            self.admit()

    def test_fsync_order(self):
        fsync = os.fsync
        identities = []

        def record(fd):
            identities.append(os.fstat(fd).st_ino)
            fsync(fd)

        with patch('os.fsync', side_effect=record):
            self.admit()
        run = self.root / 'operation'
        root_inode = self.root.stat().st_ino
        run_inode = run.stat().st_ino
        self.assertEqual(identities, [(self.root / 'operation.reserved').stat().st_ino,
            root_inode, root_inode, (run / 'request.json').stat().st_ino, run_inode,
            (run / 'attempt-0001-consumed.json').stat().st_ino, run_inode])

    def test_final_directory_fsync_error_never_issues_receipt(self):
        fsync = os.fsync
        calls = 0

        def fail_last(fd):
            nonlocal calls
            calls += 1
            if calls == 7:
                raise OSError('injected fsync failure')
            fsync(fd)

        with patch('os.fsync', side_effect=fail_last):
            with self.assertRaisesRegex(provider.AdmissionError, '^ADMISSION_RECONCILIATION_REQUIRED$'):
                self.admit()
        self.assertEqual(calls, 7)
        with self.assertRaisesRegex(provider.AdmissionError, '^OPERATION_ALREADY_RESERVED$'):
            self.admit()

    def test_run_replacement_during_request_is_rejected(self):
        fsync = os.fsync
        calls = 0

        def replace_before_marker(fd):
            nonlocal calls
            calls += 1
            fsync(fd)
            if calls == 5:
                (self.root / 'operation').rename(self.root / 'moved')
                (self.root / 'operation').mkdir(mode=0o700)

        with patch('os.fsync', side_effect=replace_before_marker):
            with self.assertRaisesRegex(provider.AdmissionError, '^DIRECTORY_BINDING_CHANGED$'):
                self.admit()
        self.assertEqual(list((self.root / 'operation').iterdir()), [])
        self.assertFalse((self.root / 'moved' / 'attempt-0001-consumed.json').exists())
        with self.assertRaisesRegex(provider.AdmissionError, '^OPERATION_ALREADY_RESERVED$'):
            self.admit()

    def test_one_admission_across_eight_competing_processes(self):
        context = multiprocessing.get_context('fork')
        gate = context.Event()
        queue = context.Queue()
        self.addCleanup(queue.close)
        processes = [context.Process(target=child, args=(self.root, self.identity, 'operation', gate, queue))
                     for _ in range(8)]
        for process in processes:
            process.start()
            self.addCleanup(self.join_process, process)
        gate.set()
        admitted = [queue.get(timeout=10) for _ in processes]
        self.assertCountEqual(admitted, ['ADMITTED'] + ['OPERATION_ALREADY_RESERVED'] * 7)
        for process in processes:
            process.join(timeout=10)
            self.assertEqual(process.exitcode, 0)

    @staticmethod
    def join_process(process):
        if process.is_alive():
            process.terminate()
        process.join(timeout=10)


class RecoveryTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='scientific-admission-recovery-')
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name) / 'root'
        self.root.mkdir(mode=0o700)
        self.fd = os.open(self.root, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        self.addCleanup(os.close, self.fd)
        info = os.fstat(self.fd)
        self.identity = info.st_dev, info.st_ino
        self.supervisor = provider.OfflineAdmissionSupervisor(self.fd, self.identity, supervisor_uid=os.geteuid())
        self.addCleanup(self.supervisor.close)
        self.binding = {'request_sha256': digest(REQUEST), 'request_identity_sha256': REQUEST_IDENTITY,
                        'profile_sha256': PROFILE}

    def admit(self):
        return self.supervisor.admit('operation', REQUEST, **self.binding)

    def observe(self, **override):
        observation = self.supervisor.observe('operation', **{**self.binding, **override})
        self.assertFalse(observation.retry_authorized)
        self.assertFalse(observation.live_authorization)
        return observation

    def test_absence_observation_does_not_authorize_replay(self):
        self.assertEqual(self.observe().status, 'NO_RESERVATION_OBSERVED')
        self.assertEqual(list(self.root.iterdir()), [])

    def test_completed_observation_binds_exact_prior_admission(self):
        admitted = self.admit()
        observation = self.observe()
        self.assertEqual(observation.status, 'OFFLINE_CONSUMPTION_OBSERVED')
        self.assertEqual(observation.admission_sha256, admitted.admission_sha256)
        for override in [{'request_sha256': digest(b'other')}, {'profile_sha256': '0' * 64},
                         {'request_identity_sha256': '4' * 64}]:
            with self.subTest(override=override):
                self.assertEqual(self.observe(**override).status, 'RECONCILIATION_REQUIRED')
        with self.assertRaisesRegex(provider.AdmissionError, '^OPERATION_ALREADY_RESERVED$'):
            self.admit()

    def test_partial_reservation_remains_terminal_and_is_preserved(self):
        ledger = self.root / 'operation.reserved'
        ledger.touch(mode=0o600)
        self.assertEqual(self.observe().status, 'RECONCILIATION_REQUIRED')
        self.assertEqual(ledger.read_bytes(), b'')
        with self.assertRaisesRegex(provider.AdmissionError, '^OPERATION_ALREADY_RESERVED$'):
            self.admit()

    def test_moved_run_is_unresolved_then_old_id_stays_blocked(self):
        self.admit()
        (self.root / 'operation').rename(self.root / 'relocated')
        self.assertEqual(self.observe().status, 'RECONCILIATION_REQUIRED')
        with self.assertRaisesRegex(provider.AdmissionError, '^OPERATION_ALREADY_RESERVED$'):
            self.admit()

    def test_run_without_ledger_is_ambiguous(self):
        self.admit()
        (self.root / 'operation.reserved').unlink()
        self.assertEqual(self.observe().status, 'RECONCILIATION_REQUIRED')

    def test_recovery_rejects_tampered_request(self):
        self.admit()
        (self.root / 'operation' / 'request.json').write_bytes(b'tampered')
        self.assertEqual(self.observe().status, 'RECONCILIATION_REQUIRED')

    def test_recovery_rejects_nonregular_and_linked_request(self):
        self.admit()
        request = self.root / 'operation' / 'request.json'
        request.unlink()
        os.mkfifo(request, 0o600)
        self.assertEqual(self.observe().status, 'RECONCILIATION_REQUIRED')
        request.unlink()
        other = self.root / 'other'
        other.touch(mode=0o600)
        request.symlink_to(other)
        self.assertEqual(self.observe().status, 'RECONCILIATION_REQUIRED')
        self.assertEqual(other.read_bytes(), b'')

    def test_open_reservation_removed_during_observation_is_ambiguous(self):
        self.admit()
        (self.root / 'operation').rename(self.root / 'relocated')
        ledger = self.root / 'operation.reserved'
        original_read = os.read
        def remove_in_read(fd, size):
            payload = original_read(fd, size)
            if ledger.exists():
                ledger.unlink()
            return payload
        with patch('os.read', side_effect=remove_in_read):
            self.assertEqual(self.observe().status, 'RECONCILIATION_REQUIRED')

    def test_root_permission_change_during_observation_is_ambiguous(self):
        self.admit()
        original_read = os.read
        def change_permissions(fd, size):
            payload = original_read(fd, size)
            self.root.chmod(0o755)
            return payload
        try:
            with patch('os.read', side_effect=change_permissions):
                self.assertEqual(self.observe().status, 'RECONCILIATION_REQUIRED')
        finally:
            self.root.chmod(0o700)

    def test_uid_and_closed_supervisor_fail_closed(self):
        with self.assertRaisesRegex(provider.AdmissionError, '^SUPERVISOR_IDENTITY_MISMATCH$'):
            provider.OfflineAdmissionSupervisor(self.fd, self.identity, supervisor_uid=os.geteuid() + 1)
        self.supervisor.close()
        with self.assertRaisesRegex(provider.AdmissionError, '^SUPERVISOR_CLOSED$'):
            self.observe()

    def test_supervisor_rejects_nonconcrete_root_identity(self):
        class CounterfeitIdentity:
            def __eq__(self, _):
                return True
        with self.assertRaisesRegex(provider.AdmissionError, '^INVALID_ROOT_IDENTITY$'):
            provider.OfflineAdmissionSupervisor(self.fd, CounterfeitIdentity(), supervisor_uid=os.geteuid())

    def test_fork_does_not_transfer_supervisor_capability(self):
        context = multiprocessing.get_context('fork')
        queue = context.Queue()
        self.addCleanup(queue.close)
        def try_inherited_capability():
            try:
                self.supervisor.observe('operation', **self.binding)
            except provider.AdmissionError as error:
                queue.put(str(error))
        process = context.Process(target=try_inherited_capability)
        process.start()
        self.addCleanup(AdmissionTests.join_process, process)
        self.assertEqual(queue.get(timeout=10), 'SUPERVISOR_IDENTITY_MISMATCH')
        process.join(timeout=10)
        self.assertEqual(process.exitcode, 0)


if __name__ == '__main__':
    unittest.main(verbosity=2)
