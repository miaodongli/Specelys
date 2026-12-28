"""Atomically exchange two complete, same-filesystem release directories."""
import ctypes
import os
import sys

left, right = sys.argv[1:]
for path in (left, right):
    if not os.path.isdir(path) or os.path.realpath(path) != path:
        raise ValueError("unverified release directory")
if os.stat(left).st_dev != os.stat(right).st_dev:
    raise ValueError("different filesystems")
rename = ctypes.CDLL(None, use_errno=True).renameat2
rename.argtypes = [ctypes.c_int, ctypes.c_char_p, ctypes.c_int, ctypes.c_char_p, ctypes.c_uint]
AT_FDCWD, RENAME_EXCHANGE = -100, 2
if rename(AT_FDCWD, os.fsencode(left), AT_FDCWD, os.fsencode(right), RENAME_EXCHANGE):
    number = ctypes.get_errno()
    raise OSError(number, os.strerror(number))
for parent in {os.path.dirname(left), os.path.dirname(right)}:
    fd = os.open(parent, os.O_RDONLY | os.O_DIRECTORY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)
