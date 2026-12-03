"""Windows endpoint activity heartbeat; authenticates using platform credentials on stdin."""
import base64
import hashlib
import ipaddress
import json
import pathlib
import subprocess
import sys
import time

SOCKET_PROBE = r"""$ErrorActionPreference='Stop'; $p=@(Get-Process -Name rustdesk -ErrorAction SilentlyContinue).Id; if (!$p) { '[]'; exit }; $r=@(Get-NetTCPConnection -State Established -ErrorAction Stop | Where-Object { $_.OwningProcess -in $p } | Select-Object RemoteAddress,RemotePort); ConvertTo-Json -InputObject $r -Compress"""


def media_active(rows, host, port):
    for row in rows:
        address = row['RemoteAddress']
        try:
            ip = ipaddress.ip_address(address.split('%')[0])
            if ip.is_loopback or getattr(ip, 'ipv4_mapped', None) and ip.ipv4_mapped.is_loopback:
                continue
        except ValueError:
            raise ValueError('invalid socket address')
        if address == host and row['RemotePort'] == port:
            continue  # ID registration is not a remote-control session.
        return True
    return False


def run(config):
    # Dependency directory is platform runtime data, never module-specific credentials.
    sys.path.insert(0, config['runtime'])
    import paramiko

    class PinnedHost(paramiko.MissingHostKeyPolicy):
        def missing_host_key(self, client, hostname, key):
            pin = 'SHA256:' + base64.b64encode(hashlib.sha256(key.asbytes()).digest()).decode().rstrip('=')
            if pin != config['hostKey']:
                raise paramiko.SSHException('host-key-mismatch')

    destination = pathlib.Path(config['statusFile'])
    destination.parent.mkdir(parents=True, exist_ok=True)

    def status(state):
        value = {'state': state, 'time': int(time.time() * 1000)}
        temp = destination.with_suffix('.tmp')
        temp.write_text(json.dumps(value), encoding='utf-8')
        temp.replace(destination)

    encoded = base64.b64encode(SOCKET_PROBE.encode('utf-16le')).decode()
    while True:
        client = paramiko.SSHClient()
        client.set_missing_host_key_policy(PinnedHost())
        try:
            client.connect(config['host'], port=config['port'], username=config['username'], password=config['password'],
                           look_for_keys=False, allow_agent=False, timeout=10, banner_timeout=10, auth_timeout=10)
            client.get_transport().set_keepalive(10)
            channel = client.get_transport().open_session(timeout=10)
            channel.settimeout(10)
            channel.exec_command('python3 /opt/freecamera/current/modules/rustdesk/deploy/activity-monitor.py --receive')
            reader = channel.makefile('r')
            while True:
                try:
                    result = subprocess.check_output(['powershell.exe', '-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
                                                     text=True, encoding='utf-8-sig', timeout=10,
                                                     creationflags=subprocess.CREATE_NO_WINDOW, stderr=subprocess.DEVNULL)
                    active = media_active(json.loads(result), config['idHost'], config['idPort'])
                except Exception:
                    active = True  # A failed probe must not compete with a possibly active session.
                channel.sendall(json.dumps({'active': active}) + '\n')
                if reader.readline().strip() != 'ok':
                    raise RuntimeError('activity-ack-missing')
                status('active' if active else 'idle')
                time.sleep(2)
        except Exception:
            status('reconnecting')
        finally:
            client.close()
        time.sleep(5)


if __name__ == '__main__':
    run(json.load(sys.stdin))
