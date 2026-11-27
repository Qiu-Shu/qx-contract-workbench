"""Own one Windows Harness process tree until all of its workers have exited."""
import ctypes
from ctypes import wintypes as win
from contextlib import ExitStack
import json
import msvcrt
import os
from pathlib import Path
import subprocess
import sys
import threading
import time
import _winapi

CREATE_SUSPENDED = 0x00000004
KILL_ON_JOB_CLOSE = 0x00002000
JOB_BASIC_ACCOUNTING = 1
JOB_EXTENDED_LIMIT = 9
kernel = ctypes.WinDLL('kernel32', use_last_error=True)


class BasicLimits(ctypes.Structure):
    _fields_ = [
        ('per_process_cpu', ctypes.c_int64), ('per_job_cpu', ctypes.c_int64),
        ('flags', win.DWORD), ('min_working_set', ctypes.c_size_t),
        ('max_working_set', ctypes.c_size_t), ('active_limit', win.DWORD),
        ('affinity', ctypes.c_size_t), ('priority', win.DWORD), ('scheduling', win.DWORD),
    ]


class ExtendedLimits(ctypes.Structure):
    _fields_ = [
        ('basic', BasicLimits), ('io_counters', ctypes.c_uint64 * 6),
        ('process_memory', ctypes.c_size_t), ('job_memory', ctypes.c_size_t),
        ('peak_process_memory', ctypes.c_size_t), ('peak_job_memory', ctypes.c_size_t),
    ]


class Accounting(ctypes.Structure):
    _fields_ = [
        ('cpu_times', ctypes.c_int64 * 4), ('page_faults', win.DWORD),
        ('total', win.DWORD), ('active', win.DWORD), ('terminated', win.DWORD),
    ]


def bind(name, result_type, *argument_types):
    fn = getattr(kernel, name)
    fn.argtypes = argument_types
    fn.restype = result_type
    return fn


create_job = bind('CreateJobObjectW', win.HANDLE, win.LPVOID, win.LPCWSTR)
set_job = bind('SetInformationJobObject', win.BOOL, win.HANDLE, ctypes.c_int, win.LPVOID, win.DWORD)
assign_job = bind('AssignProcessToJobObject', win.BOOL, win.HANDLE, win.HANDLE)
resume = bind('ResumeThread', win.DWORD, win.HANDLE)
terminate_job = bind('TerminateJobObject', win.BOOL, win.HANDLE, win.UINT)
query_job = bind('QueryInformationJobObject', win.BOOL, win.HANDLE, ctypes.c_int,
                 win.LPVOID, win.DWORD, ctypes.POINTER(win.DWORD))


def checked(ok):
    if not ok:
        raise ctypes.WinError(ctypes.get_last_error())
    return ok


def start_suspended(command):
    with ExitStack() as stack:
        null = stack.enter_context(open(os.devnull, 'rb'))
        handles = []
        me = _winapi.GetCurrentProcess()
        for stream in (null, sys.stdout, sys.stderr):
            handle = _winapi.DuplicateHandle(me, msvcrt.get_osfhandle(stream.fileno()), me,
                                             0, True, _winapi.DUPLICATE_SAME_ACCESS)
            stack.callback(_winapi.CloseHandle, handle)
            handles.append(handle)
        info = subprocess.STARTUPINFO(lpAttributeList={'handle_list': handles})
        info.dwFlags = subprocess.STARTF_USESTDHANDLES
        info.hStdInput, info.hStdOutput, info.hStdError = handles
        # Popen closes the primary thread handle. Keep it until job assignment
        # succeeds so the executable cannot start workers before it belongs to us.
        return _winapi.CreateProcess(command[0], subprocess.list2cmdline(command),
                                     None, None, True, CREATE_SUSPENDED | subprocess.CREATE_NO_WINDOW,
                                     None, None, info)


def watch_stdin(stop):
    try:
        # os.read avoids leaving a buffered Python file lock held during shutdown.
        os.read(sys.stdin.fileno(), 1)
    finally:
        stop.set()


def empty_job(job):
    checked(terminate_job(job, 1))
    accounting = Accounting()
    deadline = time.monotonic() + 15
    while True:
        checked(query_job(job, JOB_BASIC_ACCOUNTING, ctypes.byref(accounting), ctypes.sizeof(accounting), None))
        if accounting.active == 0:
            return
        if time.monotonic() >= deadline:
            raise TimeoutError('job still active')
        time.sleep(0.025)


def supervise(receipt, command):
    if not receipt.is_absolute() or not Path(command[0]).is_absolute() or receipt.exists():
        raise ValueError('invalid arguments')
    with ExitStack() as stack:
        job = checked(create_job(None, None))
        stack.callback(_winapi.CloseHandle, job)
        limits = ExtendedLimits()
        limits.basic.flags = KILL_ON_JOB_CLOSE
        checked(set_job(job, JOB_EXTENDED_LIMIT, ctypes.byref(limits), ctypes.sizeof(limits)))
        process, thread, pid, _ = start_suspended(command)
        stack.callback(_winapi.CloseHandle, process)
        stack.callback(_winapi.CloseHandle, thread)
        try:
            checked(assign_job(job, process))
        except OSError:
            _winapi.TerminateProcess(process, 1)
            raise
        if resume(thread) == 0xffffffff:
            raise ctypes.WinError(ctypes.get_last_error())

        stop = threading.Event()
        threading.Thread(target=watch_stdin, args=(stop,), daemon=True).start()
        while _winapi.WaitForSingleObject(process, 100) == _winapi.WAIT_TIMEOUT:
            if stop.is_set():
                break
        empty_job(job)
        if _winapi.WaitForSingleObject(process, 1000) != _winapi.WAIT_OBJECT_0:
            raise TimeoutError('process exit unconfirmed')
        code = _winapi.GetExitCodeProcess(process)
        report = {'schema': 1, 'wrapperPid': os.getpid(), 'hostPid': pid,
                  'exitCode': code, 'treeEmpty': True}
        temporary = receipt.with_name(receipt.name + '.' + str(os.getpid()) + '.tmp')
        with temporary.open('x', encoding='utf-8') as output:
            json.dump(report, output, separators=(',', ':'))
            output.flush()
            os.fsync(output.fileno())
        try:
            # On Windows rename fails if the caller reused an existing receipt.
            temporary.rename(receipt)
        finally:
            temporary.unlink(missing_ok=True)
        return code


if __name__ == '__main__':
    try:
        code = supervise(Path(sys.argv[1]), sys.argv[2:])
    except Exception:
        print('HOST_JOB_UNCONFIRMED', file=sys.stderr, flush=True)
        code = 1
    # Preserve the full Windows DWORD, including crash codes beyond signed int.
    _winapi.ExitProcess(code)
