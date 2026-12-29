"""Linux AMD64 qualification of UID separation and process-crash admission.

The CI harness creates only disposable local directories and two process UIDs.
Run under an isolated Linux test runner as root. Children drop all saved IDs.
"""

import grp
import hashlib
import json
import os
from pathlib import Path
import platform
import pwd
import signal
import sys
import tempfile
import traceback
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent / 'scientific-review'))
from scientific_admission_v2 import AdmissionError, linux_admission_supervisor


SUPERVISOR = 24781
WORKER = 24782
PAYLOAD = b'{"request":"linux-uid-isolation"}'
BINDING = {
    'request_sha256': hashlib.sha256(PAYLOAD).hexdigest(),
    'request_identity_sha256': '1' * 64,
    'profile_sha256': '2' * 64,
}


def identity(fd):
    entry = os.fstat(fd)
    return entry.st_dev, entry.st_ino


def reserved_test_ids():
    for uid in (SUPERVISOR, WORKER):
        for lookup in (pwd.getpwuid, grp.getgrgid):
            try:
                lookup(uid)
            except KeyError:
                continue
            raise RuntimeError('A qualification-test UID or GID is already allocated')


def as_child(uid, step):
    pid = os.fork()
    if pid == 0:
        try:
            os.setgroups([])
            os.setresgid(uid, uid, uid)
            os.setresuid(uid, uid, uid)
            if os.getresuid() != (uid,) * 3 or os.getresgid() != (uid,) * 3 or os.getgroups():
                raise RuntimeError('Privilege drop incomplete')
            step()
        except BaseException:
            traceback.print_exc()
            os._exit(1)
        os._exit(0)
    _, status = os.waitpid(pid, 0)
    return os.waitstatus_to_exitcode(status)


class LinuxAdmissionQualification(unittest.TestCase):
    def setUp(self):
        self.scratch = tempfile.TemporaryDirectory(prefix='velto-admission-qualified-')
        self.addCleanup(self.scratch.cleanup)
        self.control = Path(self.scratch.name) / 'control'
        self.control.mkdir(mode=0o755)
        self.storage = self.control / 'ledger'
        self.storage.mkdir(mode=0o700)
        os.chown(self.storage, SUPERVISOR, SUPERVISOR)
        flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC
        self.control_fd = os.open(self.control, flags)
        self.storage_fd = os.open(self.storage, flags)
        self.addCleanup(os.close, self.control_fd)
        self.addCleanup(os.close, self.storage_fd)
        self.control_identity = identity(self.control_fd)
        self.storage_identity = identity(self.storage_fd)

    def context(self, **override):
        options = {'control_fd': self.control_fd, 'storage_name': 'ledger',
                   'expected_control': self.control_identity, 'expected_storage': self.storage_identity,
                   'supervisor_uid': SUPERVISOR, 'worker_uid': WORKER}
        return linux_admission_supervisor(**{**options, **override})

    def admit(self, operation_id):
        with self.context() as service:
            return service.admit(operation_id, PAYLOAD, **BINDING)

    def deny_replay(self, operation_id, expected_observation):
        with self.context() as service:
            record = service.observe(operation_id, **BINDING)
            self.assertEqual(record.status, expected_observation)
            self.assertFalse(record.live_authorization)
            self.assertFalse(record.retry_authorized)
            with self.assertRaisesRegex(AdmissionError, '^OPERATION_ALREADY_RESERVED$'):
                service.admit(operation_id, PAYLOAD, **BINDING)

    def test_worker_cannot_unlink_ledger_or_rename_root_including_with_directory_fds(self):
        self.assertEqual(as_child(SUPERVISOR, lambda: self.admit('protected')), 0)
        before = (self.storage / 'protected.reserved').read_bytes()

        def attacker():
            with self.assertRaises(PermissionError):
                os.unlink('protected.reserved', dir_fd=self.storage_fd)
            with self.assertRaises(PermissionError):
                os.rename('protected', 'moved', src_dir_fd=self.storage_fd, dst_dir_fd=self.storage_fd)
            with self.assertRaises(PermissionError):
                os.rename('ledger', 'moved-ledger', src_dir_fd=self.control_fd, dst_dir_fd=self.control_fd)
            with self.assertRaisesRegex(AdmissionError, '^LINUX_ADMISSION_UID_ISOLATION_REQUIRED$'):
                with self.context():
                    self.fail('Worker obtained admission authority')
        self.assertEqual(as_child(WORKER, attacker), 0)
        self.assertEqual((self.storage / 'protected.reserved').read_bytes(), before)
        self.assertEqual(as_child(SUPERVISOR, lambda: self.deny_replay('protected', 'OFFLINE_CONSUMPTION_OBSERVED')), 0)

    def test_worker_cannot_be_configured_with_supervisor_uid(self):
        def same_identity():
            with self.assertRaisesRegex(AdmissionError, '^LINUX_ADMISSION_UID_ISOLATION_REQUIRED$'):
                with self.context(worker_uid=SUPERVISOR):
                    self.fail('Shared UID accepted')
        self.assertEqual(as_child(SUPERVISOR, same_identity), 0)
        self.assertEqual(list(self.storage.iterdir()), [])

    def test_writable_control_ancestor_is_rejected(self):
        self.control.chmod(0o777)

        def attempt():
            with self.assertRaisesRegex(AdmissionError, '^LINUX_CONTROL_ROOT_UNTRUSTED$'):
                self.admit('unexpected')
        self.assertEqual(as_child(SUPERVISOR, attempt), 0)
        self.assertEqual(list(self.storage.iterdir()), [])

    def test_reopened_storage_requires_original_inode(self):
        self.storage.rename(self.control / 'retained')
        self.storage.mkdir(mode=0o700)
        os.chown(self.storage, SUPERVISOR, SUPERVISOR)

        def attempt():
            with self.assertRaisesRegex(AdmissionError, '^ROOT_IDENTITY_MISMATCH$'):
                self.admit('unexpected')
        self.assertEqual(as_child(SUPERVISOR, attempt), 0)
        self.assertEqual(list(self.storage.iterdir()), [])

    def test_recovery_rejects_unsafe_locator(self):
        def unsafe_locator():
            with self.assertRaisesRegex(AdmissionError, '^LINUX_STORAGE_NAME_INVALID$'):
                with self.context(storage_name='../ledger'):
                    self.fail('Traversal admitted')
        self.assertEqual(as_child(SUPERVISOR, unsafe_locator), 0)

    def test_no_replay_after_real_sigkill_at_each_fsynced_stage(self):
        for count, expected_state in [(2, 'RECONCILIATION_REQUIRED'), (5, 'RECONCILIATION_REQUIRED'),
                                      (7, 'OFFLINE_CONSUMPTION_OBSERVED')]:
            with self.subTest(fsync_count=count):
                name = f'kill-after-{count}'

                def crash():
                    original = os.fsync
                    calls = 0

                    def checkpoint(fd):
                        nonlocal calls
                        original(fd)
                        calls += 1
                        if calls == count:
                            os.kill(os.getpid(), signal.SIGKILL)
                    with patch('os.fsync', side_effect=checkpoint):
                        self.admit(name)
                    self.fail('Expected crash point missing')
                self.assertEqual(as_child(SUPERVISOR, crash), -signal.SIGKILL)
                ledger = json.loads((self.storage / (name + '.reserved')).read_bytes())
                self.assertEqual(ledger['requestSha256'], BINDING['request_sha256'])
                self.assertEqual(as_child(SUPERVISOR, lambda: self.deny_replay(name, expected_state)), 0)

    def test_relocation_by_trusted_control_does_not_reopen_operation(self):
        self.assertEqual(as_child(SUPERVISOR, lambda: self.admit('relocated')), 0)
        (self.storage / 'relocated').rename(self.storage / 'retained-operation')
        self.assertEqual(as_child(SUPERVISOR, lambda: self.deny_replay('relocated', 'RECONCILIATION_REQUIRED')), 0)


if __name__ == '__main__':
    if sys.platform != 'linux' or platform.machine() != 'x86_64' or os.geteuid() != 0:
        raise SystemExit('An isolated Linux AMD64 privileged test harness is required')
    reserved_test_ids()
    unittest.main(verbosity=2)
