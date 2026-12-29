"""Offline Scientific Runtime v2 admission persistence.

A trusted supervisor must supply and exclusively control a private root descriptor.
Same-UID processes with independent write access to that root are outside this
contract. The returned evidence carries no dispatch authority.
"""

import hashlib
import json
import os
import re
import stat
import sys
from contextlib import contextmanager
from dataclasses import dataclass, field
from threading import Lock
from typing import Optional


VERSION = 'scientific-admission-v2'
MAX_REQUEST_BYTES = 1_000_000
_DIRECTORY_FLAGS = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC
_NEW_FILE_FLAGS = os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW | os.O_CLOEXEC
_READ_FILE_FLAGS = os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW | os.O_CLOEXEC


class AdmissionError(Exception):
    """A bounded failure code. An ambiguous reservation is never retried."""


@dataclass(frozen=True)
class OfflineAdmission:
    operation_id: str
    request_sha256: str
    admission_sha256: str


@contextmanager
def _owned_fd(fd):
    try:
        yield fd
    finally:
        os.close(fd)


def _directory_identity(fd):
    result = os.fstat(fd)
    if (not stat.S_ISDIR(result.st_mode) or result.st_uid != os.geteuid()
            or stat.S_IMODE(result.st_mode) != 0o700):
        raise AdmissionError('UNTRUSTED_DIRECTORY')
    return result.st_dev, result.st_ino


def _verify_child(parent_fd, name, child_fd):
    entry = os.stat(name, dir_fd=parent_fd, follow_symlinks=False)
    if not stat.S_ISDIR(entry.st_mode) or (entry.st_dev, entry.st_ino) != _directory_identity(child_fd):
        raise AdmissionError('DIRECTORY_BINDING_CHANGED')


def _record_bytes(record):
    return (json.dumps(record, sort_keys=True, separators=(',', ':'), allow_nan=False) + '\n').encode('utf-8')


def _write_new(directory_fd, name, data):
    _directory_identity(directory_fd)
    with _owned_fd(os.open(name, _NEW_FILE_FLAGS, 0o600, dir_fd=directory_fd)) as fd:
        entry = os.fstat(fd)
        if (not stat.S_ISREG(entry.st_mode) or entry.st_uid != os.geteuid()
                or stat.S_IMODE(entry.st_mode) != 0o600 or entry.st_nlink != 1):
            raise AdmissionError('UNTRUSTED_RECORD')
        remaining = memoryview(data)
        while remaining:
            written = os.write(fd, remaining)
            if written <= 0:
                raise OSError('short write')
            remaining = remaining[written:]
        os.fsync(fd)
    os.fsync(directory_fd)


def _admission_records(operation_id, request_sha256, request_identity_sha256, profile_sha256):
    if (not isinstance(operation_id, str) or not re.fullmatch(r'[A-Za-z0-9_-]{1,80}', operation_id)
            or not all(isinstance(value, str) and re.fullmatch(r'[0-9a-f]{64}', value)
                       for value in (request_sha256, request_identity_sha256, profile_sha256))):
        raise AdmissionError('INVALID_ADMISSION_INPUT')
    fields = {'version': VERSION, 'operationId': operation_id, 'requestSha256': request_sha256,
              'requestIdentitySha256': request_identity_sha256, 'profileSha256': profile_sha256,
              'ordinal': 1, 'automaticRetry': False, 'liveAuthorization': False}
    reservation = _record_bytes({**fields, 'state': 'RESERVED'})
    marker = _record_bytes({**fields, 'state': 'OFFLINE_CONSUMED_NO_DISPATCH',
                            'reservationSha256': hashlib.sha256(reservation).hexdigest()})
    return reservation, marker


def persist_offline_admission(root_fd, expected_root, operation_id, request_bytes, *,
                              request_sha256, request_identity_sha256, profile_sha256):
    """Persist exact prevalidated v2 request bytes and ordinal-one consumption.

    The supervisor owns request and profile validation. This provider binds those
    identities to the received bytes and to the exclusive operation reservation.
    """
    if type(request_bytes) is not bytes or not 0 < len(request_bytes) <= MAX_REQUEST_BYTES:
        raise AdmissionError('INVALID_ADMISSION_INPUT')
    reservation, marker = _admission_records(operation_id, request_sha256, request_identity_sha256, profile_sha256)
    if hashlib.sha256(request_bytes).hexdigest() != request_sha256:
        raise AdmissionError('REQUEST_DIGEST_MISMATCH')
    with _owned_fd(os.dup(root_fd)) as root:
        if _directory_identity(root) != expected_root:
            raise AdmissionError('ROOT_IDENTITY_MISMATCH')
        try:
            try:
                _write_new(root, operation_id + '.reserved', reservation)
            except FileExistsError:
                raise AdmissionError('OPERATION_ALREADY_RESERVED') from None
            os.mkdir(operation_id, 0o700, dir_fd=root)
            os.fsync(root)
            with _owned_fd(os.open(operation_id, _DIRECTORY_FLAGS, dir_fd=root)) as run:
                _verify_child(root, operation_id, run)
                _write_new(run, 'request.json', request_bytes)
                _verify_child(root, operation_id, run)
                _write_new(run, 'attempt-0001-consumed.json', marker)
                _verify_child(root, operation_id, run)
                if _directory_identity(root) != expected_root:
                    raise AdmissionError('ROOT_IDENTITY_MISMATCH')
        except OSError:
            # A partial reservation or marker remains terminal. Preserve it for reconciliation.
            raise AdmissionError('ADMISSION_RECONCILIATION_REQUIRED') from None
    return OfflineAdmission(operation_id, request_sha256, hashlib.sha256(marker).hexdigest())


@dataclass(frozen=True)
class RecoveryObservation:
    status: str
    admission_sha256: Optional[str] = None
    retry_authorized: bool = field(init=False, default=False)
    live_authorization: bool = field(init=False, default=False)


def _stable_record(directory_fd, name, limit):
    with _owned_fd(os.open(name, _READ_FILE_FLAGS, dir_fd=directory_fd)) as fd:
        entry = os.fstat(fd)
        if (not stat.S_ISREG(entry.st_mode) or entry.st_uid != os.geteuid()
                or stat.S_IMODE(entry.st_mode) != 0o600 or entry.st_nlink != 1
                or not 0 < entry.st_size <= limit):
            raise AdmissionError('UNTRUSTED_RECORD')
        data = bytearray()
        while len(data) <= limit:
            part = os.read(fd, min(8192, limit + 1 - len(data)))
            if not part:
                break
            data.extend(part)
        try:
            linked = os.stat(name, dir_fd=directory_fd, follow_symlinks=False)
        except FileNotFoundError:
            raise AdmissionError('RECORD_IDENTITY_CHANGED') from None
        def fingerprint(value):
            return (value.st_dev, value.st_ino, value.st_mode, value.st_uid, value.st_nlink,
                    value.st_size, value.st_mtime_ns, value.st_ctime_ns)
        if (len(data) != entry.st_size or fingerprint(linked) != fingerprint(entry)
                or fingerprint(os.fstat(fd)) != fingerprint(entry)):
            raise AdmissionError('RECORD_IDENTITY_CHANGED')
        return bytes(data)


def _observe(root, operation_id, request_sha256, reservation, marker):
    try:
        saved_reservation = _stable_record(root, operation_id + '.reserved', len(reservation))
    except FileNotFoundError:
        try:
            os.stat(operation_id, dir_fd=root, follow_symlinks=False)
        except FileNotFoundError:
            return RecoveryObservation('NO_RESERVATION_OBSERVED')
        return RecoveryObservation('RECONCILIATION_REQUIRED')
    if saved_reservation != reservation:
        return RecoveryObservation('RECONCILIATION_REQUIRED')
    with _owned_fd(os.open(operation_id, _DIRECTORY_FLAGS, dir_fd=root)) as run:
        _verify_child(root, operation_id, run)
        request = _stable_record(run, 'request.json', MAX_REQUEST_BYTES)
        recorded = _stable_record(run, 'attempt-0001-consumed.json', len(marker))
        _verify_child(root, operation_id, run)
        if (hashlib.sha256(request).hexdigest() != request_sha256 or recorded != marker
                or _stable_record(root, operation_id + '.reserved', len(reservation)) != reservation):
            return RecoveryObservation('RECONCILIATION_REQUIRED')
    return RecoveryObservation('OFFLINE_CONSUMPTION_OBSERVED', hashlib.sha256(marker).hexdigest())


class OfflineAdmissionSupervisor:
    """A process-bound offline capability over a separately trusted root.

    Supervisor process launch, exclusive UID ownership and power-loss durability
    must be qualified by deployment. Recovery is read-only and never authorizes
    either replay or real execution, even for an exact, complete prior admission.
    """

    def __init__(self, root_fd, expected_root, *, supervisor_uid):
        if type(supervisor_uid) is not int or supervisor_uid != os.geteuid():
            raise AdmissionError('SUPERVISOR_IDENTITY_MISMATCH')
        if (type(expected_root) is not tuple or len(expected_root) != 2
                or any(type(part) is not int for part in expected_root)):
            raise AdmissionError('INVALID_ROOT_IDENTITY')
        self._owner = (os.getpid(), supervisor_uid)
        self._identity = expected_root
        self._lock = Lock()
        copy = os.dup(root_fd)
        try:
            if _directory_identity(copy) != expected_root:
                raise AdmissionError('ROOT_IDENTITY_MISMATCH')
        except BaseException:
            os.close(copy)
            raise
        self._fd = copy

    def __enter__(self):
        return self

    def __exit__(self, *_):
        self.close()

    def _check_owner(self):
        if (os.getpid(), os.geteuid()) != self._owner:
            raise AdmissionError('SUPERVISOR_IDENTITY_MISMATCH')

    def close(self):
        self._check_owner()
        with self._lock:
            if self._fd is not None:
                fd, self._fd = self._fd, None
                os.close(fd)

    @contextmanager
    def _root(self):
        self._check_owner()
        with self._lock:
            if self._fd is None:
                raise AdmissionError('SUPERVISOR_CLOSED')
            fd = os.dup(self._fd)
        with _owned_fd(fd) as root:
            if _directory_identity(root) != self._identity:
                raise AdmissionError('ROOT_IDENTITY_MISMATCH')
            yield root

    def admit(self, operation_id, request_bytes, *, request_sha256, request_identity_sha256, profile_sha256):
        with self._root() as root:
            return persist_offline_admission(root, self._identity, operation_id, request_bytes,
                request_sha256=request_sha256, request_identity_sha256=request_identity_sha256,
                profile_sha256=profile_sha256)

    def observe(self, operation_id, *, request_sha256, request_identity_sha256, profile_sha256):
        records = _admission_records(operation_id, request_sha256, request_identity_sha256, profile_sha256)
        with self._root() as root:
            try:
                observation = _observe(root, operation_id, request_sha256, *records)
                if _directory_identity(root) != self._identity:
                    return RecoveryObservation('RECONCILIATION_REQUIRED')
                return observation
            except (OSError, AdmissionError):
                # An unreadable, relocated or partial prior attempt grants no authorization.
                return RecoveryObservation('RECONCILIATION_REQUIRED')


def _verify_linux_control(control, expected_identity):
    entry = os.fstat(control)
    if (type(expected_identity) is not tuple or len(expected_identity) != 2
            or any(type(part) is not int for part in expected_identity)
            or not stat.S_ISDIR(entry.st_mode) or entry.st_uid != 0 or entry.st_mode & 0o022
            or (entry.st_dev, entry.st_ino) != expected_identity):
        raise AdmissionError('LINUX_CONTROL_ROOT_UNTRUSTED')


class _LinuxAdmissionSupervisor(OfflineAdmissionSupervisor):
    def __init__(self, root, expected_root, supervisor_uid, control, expected_control, storage_name):
        super().__init__(root, expected_root, supervisor_uid=supervisor_uid)
        self._control = control
        self._expected_control = expected_control
        self._storage_name = storage_name

    @contextmanager
    def _root(self):
        self._check_owner()
        with self._lock:
            if self._fd is None:
                raise AdmissionError('SUPERVISOR_CLOSED')
            control_fd = os.dup(self._control)
        with _owned_fd(control_fd) as control, super()._root() as root:
            _verify_linux_control(control, self._expected_control)
            _verify_child(control, self._storage_name, root)
            yield root
            _verify_linux_control(control, self._expected_control)
            _verify_child(control, self._storage_name, root)


@contextmanager
def linux_admission_supervisor(control_fd, storage_name, expected_control, expected_storage, *,
                               supervisor_uid, worker_uid):
    """Guard offline storage beneath a pinned root-owned directory descriptor.

    A trusted launcher supplies identities from the host, never from a request.
    It must allocate the supervisor UID exclusively and launch the worker with
    the recorded, distinct host UID. This API performs no worker dispatch.
    """
    if sys.platform != 'linux':
        raise AdmissionError('LINUX_ADMISSION_PLATFORM_REQUIRED')
    if (type(supervisor_uid) is not int or type(worker_uid) is not int
            or min(supervisor_uid, worker_uid) <= 0 or supervisor_uid == worker_uid
            or os.getresuid() != (supervisor_uid,) * 3):
        raise AdmissionError('LINUX_ADMISSION_UID_ISOLATION_REQUIRED')
    if type(storage_name) is not str or not re.fullmatch(r'[A-Za-z0-9_-]{1,80}', storage_name):
        raise AdmissionError('LINUX_STORAGE_NAME_INVALID')
    with _owned_fd(os.dup(control_fd)) as control:
        _verify_linux_control(control, expected_control)
        with _owned_fd(os.open(storage_name, _DIRECTORY_FLAGS, dir_fd=control)) as storage:
            _verify_child(control, storage_name, storage)
            with _LinuxAdmissionSupervisor(storage, expected_storage, supervisor_uid, control,
                                           expected_control, storage_name) as supervisor:
                yield supervisor
