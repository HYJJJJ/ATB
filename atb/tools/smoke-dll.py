"""Load a Windows RustDesk DLL in this short-lived process; no core/UI startup."""
import argparse
import ctypes as c
import hashlib
import json
import os
from pathlib import Path


class Object(c.Structure):
    pass


class Array(c.Structure):
    _fields_ = [('length', c.c_ssize_t), ('values', c.POINTER(c.POINTER(Object)))]


class Value(c.Union):
    _fields_ = [('boolean', c.c_bool), ('array', Array), ('align', c.c_uint64 * 5)]


Object._fields_ = [('kind', c.c_int32), ('value', Value)]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('dll', type=Path)
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    path = args.dll.resolve(strict=True)
    result = {'sha256': hashlib.sha256(path.read_bytes()).hexdigest(), 'checks': {}}
    with os.add_dll_directory(str(path.parent)):
        lib = c.CDLL(str(path))
        release = lib.free_WireSyncReturn
        release.argtypes = [c.POINTER(Object)]
        release.restype = None
        for name, expected in [('wire_main_has_hwcodec', True),
                               ('wire_main_has_vram', True),
                               ('wire_is_selinux_enforcing', False)]:
            query = getattr(lib, name)
            query.argtypes = []
            query.restype = c.POINTER(Object)
            returned = query()
            assert returned
            try:
                obj = returned.contents
                assert obj.kind == 6 and obj.value.array.length == 2
                value, success = [obj.value.array.values[i].contents for i in range(2)]
                assert value.kind == success.kind == 1
                assert success.value.boolean
                assert value.value.boolean == expected
                result['checks'][name] = bool(value.value.boolean)
            finally:
                release(returned)
    result['passed'] = True
    args.output.write_text(json.dumps(result, indent=2), encoding='utf-8')
    print(json.dumps(result))


if __name__ == '__main__':
    main()
