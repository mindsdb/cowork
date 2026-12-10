"""QA only: apply a candidate fix to the installed anton's AppContainer startup hook.

The hook's realpath fallback imports ctypes lazily; on Python 3.13 ctypes imports
sysconfig, whose import calls realpath, so the lazy import meets a half-built
ctypes and every cell that imports ctypes dies. Loading ctypes before the hook
replaces _getfinalpathname avoids that. Run with the target Python.
"""
import importlib.util, pathlib

path = pathlib.Path(importlib.util.find_spec("anton.core.backends.appcontainer").origin)
text = path.read_text(encoding="utf-8")
old = "    import nt as _nt\n    import ntpath as _ntpath\n"
new = "    import ctypes as _anton_ctypes  # QA patch: load ctypes before the realpath hook needs it\n" + old
if new in text:
    print("already patched", path)
else:
    assert text.count(old) == 1, "hook anchor not found exactly once"
    path.write_text(text.replace(old, new), encoding="utf-8")
    print("patched", path)
