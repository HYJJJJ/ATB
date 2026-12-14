import base64
import binascii
import ipaddress
import os
import re
import sys


def server_address(value):
    if re.fullmatch(r"[0-9a-fA-F:.]+", value):
        try:
            ipaddress.ip_address(value)
            return value
        except ValueError:
            pass
    match = re.fullmatch(r"(\[[0-9a-fA-F:.]+\]|[A-Za-z0-9.-]{1,253})(?::([0-9]{1,5}))?", value)
    if not match:
        raise ValueError("Invalid RustDesk server address")
    host, port = match.groups()
    if host.startswith("["):
        ipaddress.IPv6Address(host[1:-1])
    elif not all(re.fullmatch(r"[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?", part)
                 for part in host.split(".")):
        raise ValueError("Invalid RustDesk server name")
    if port and not 1 <= int(port) <= 65535:
        raise ValueError("Invalid RustDesk server port")
    return value


def profile():
    values = (
        server_address(os.environ.get("ATB_RUSTDESK_ID_SERVER", "")),
        server_address(os.environ.get("ATB_RUSTDESK_RELAY_SERVER", "")),
        os.environ.get("ATB_RUSTDESK_PUBLIC_KEY", ""),
    )
    public_key = values[2]
    try:
        key_bytes = base64.b64decode(public_key, validate=True)
    except (ValueError, binascii.Error):
        key_bytes = b""
    if len(key_bytes) != 32 or base64.b64encode(key_bytes).decode("ascii") != public_key:
        raise ValueError("RustDesk requires a 32-byte base64 public server key")
    return dict(zip(("custom-rendezvous-server", "relay-server", "key"), values))


if __name__ == "__main__":
    try:
        profile()
    except ValueError:
        # Address parsing exceptions may contain an input value.
        print("Set valid RustDesk ID server, relay server and public key build variables.", file=sys.stderr)
        sys.exit(1)
