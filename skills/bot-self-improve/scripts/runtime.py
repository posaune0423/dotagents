"""Shared process and filesystem boundaries for the bot-local CLI."""

import json
import os
from pathlib import Path
import selectors
import stat
import subprocess
import tempfile
from time import monotonic


# Whitespace used by the existing command and evidence formats.
TEXT_SPACE = "\t\n\v\f\r \u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff"


class CliError(Exception):
    """An error message safe to print without exposing local input."""


def obj(value):
    return value if isinstance(value, dict) else {}


def reject_constant(_):
    raise ValueError("Invalid JSON constant.")


def decode_json(data):
    return json.loads(data, parse_constant=reject_constant)


def json_text(value, *, pretty=False):
    # Match the existing compact on-disk representation and preserve escaped lone surrogates.
    options = {"indent": 2} if pretty else {"separators": (",", ":")}
    return json.dumps(value, ensure_ascii=False, **options).encode("utf-8", "backslashreplace").decode("utf-8")


def utf16_length(text):
    return len(text.encode("utf-16-le", "surrogatepass")) // 2


def lstat(path):
    try:
        return path.lstat()
    except FileNotFoundError:
        return None


def local_directory(path, *, create=False):
    if create:
        path.mkdir(mode=0o700, exist_ok=True)
    info = lstat(path)
    if info is None:
        return False
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
        raise CliError("Expected a real directory owned by the current user with mode 0700.")
    return True


def read_json(path, message):
    try:
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        with os.fdopen(fd, "rb") as source:
            if not stat.S_ISREG(os.fstat(source.fileno()).st_mode):
                raise ValueError
            data = source.read(64 * 1024 + 1)
            if len(data) > 64 * 1024:
                raise ValueError
        return decode_json(data.decode("utf-8", "replace"))
    except (OSError, ValueError) as error:
        raise CliError(message) from error


def publish(path, value):
    with tempfile.TemporaryDirectory(prefix=".pending-", dir=path.parent) as temp:
        staged = Path(temp) / "record.json"
        fd = os.open(staged, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(fd, "w", encoding="utf-8") as dest:
            dest.write(json_text(value) + "\n")
        try:
            os.link(staged, path)
        except FileExistsError:
            return False
    return True


def command_output(argv, timeout):
    """Read only bounded CLI output, without forwarding stderr or inheriting stdin."""
    limit = 4 * 1024 * 1024
    deadline = monotonic() + timeout
    with subprocess.Popen(argv, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE) as child:
        try:
            output = bytearray()
            with selectors.DefaultSelector() as streams:
                streams.register(child.stdout, selectors.EVENT_READ, True)
                streams.register(child.stderr, selectors.EVENT_READ, False)
                stderr_size = 0
                while streams.get_map():
                    remaining = deadline - monotonic()
                    if remaining <= 0:
                        raise TimeoutError
                    for key, _ in streams.select(remaining):
                        chunk = os.read(key.fd, 65_536)
                        if not chunk:
                            streams.unregister(key.fileobj)
                        elif key.data:
                            output.extend(chunk)
                        else:
                            stderr_size += len(chunk)
                        if max(len(output), stderr_size) > limit:
                            raise ValueError("CLI output exceeded the limit.")
            if child.wait(timeout=max(0, deadline - monotonic())) != 0:
                raise ValueError("CLI exited unsuccessfully.")
            return output.decode("utf-8", "replace")
        except BaseException:
            if child.poll() is None:
                child.kill()
            raise
