"""RustDesk activity -> shared platform transfer-priority lease. No media or IDs persisted."""
import json
import os
import pathlib
import re
import subprocess
import sys
import time

RUNTIME = pathlib.Path('/run/atb')


def atomic_json(file, value):
    temp = file.with_name(file.name + '.' + str(os.getpid()) + '.tmp')
    fd = os.open(temp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o640)
    with os.fdopen(fd, 'w') as output:
        json.dump(value, output)
        output.flush()
        os.fsync(output.fileno())
    os.replace(temp, file)


def socket_peers(text):
    return {line.split()[3] for line in text.splitlines() if len(line.split()) >= 4}


class RelayActivity:
    def __init__(self):
        self.paired = set()
        self.last_active = None

    def ingest(self, message):
        paired = re.search(r'Relayrequest \S+ from (\S+) got paired', message)
        closed = re.search(r'Relay of (\S+) closed', message)
        if paired:
            self.paired.add(paired[1])
        if closed:
            self.paired.discard(closed[1])

    def sample(self, peers, desktop, now):
        # The authenticated pairing log is required; two TCP probes are not a session.
        relay = bool(self.paired & peers)
        endpoint = bool(isinstance(desktop, dict) and desktop.get('version') == 1 and
                        desktop.get('active') is True and now < desktop.get('expiresAt', 0) <= now + 30000)
        if relay or endpoint:
            self.last_active = now
        paused = self.last_active is not None and now - self.last_active < 8000
        return {'version': 1, 'paused': paused, 'expiresAt': now + 12000,
                'reason': 'remote-control' if paused else 'normal',
                'relayActive': relay, 'desktopActive': endpoint}


def receive_lease():
    """Fixed SSH command. Input has only a Boolean, never credentials/device identifiers."""
    destination = RUNTIME / 'rustdesk-desktop.json'
    last = 0
    for line in sys.stdin:
        if len(line) > 128:
            raise ValueError('invalid activity message')
        value = json.loads(line)
        if set(value) != {'active'} or not isinstance(value['active'], bool):
            raise ValueError('invalid activity message')
        now = int(time.time() * 1000)
        if now - last < 500:
            continue
        last = now
        atomic_json(destination, {'version': 1, 'active': value['active'], 'expiresAt': now + 12000})
        print('ok', flush=True)


def monitor():
    detector = RelayActivity()
    cursor = None
    while True:
        now = int(time.time() * 1000)
        try:
            args = ['journalctl', '-b', '-u', 'atb-rustdesk-hbbr.service', '-n', '3000', '-o', 'json', '--no-pager']
            if cursor:
                args += ['--after-cursor', cursor]
            logs = subprocess.check_output(args, text=True, timeout=5)
            for line in logs.splitlines():
                record = json.loads(line)
                if isinstance(record.get('MESSAGE'), str):
                    detector.ingest(record['MESSAGE'])
                cursor = record.get('__CURSOR', cursor)
            peers = socket_peers(subprocess.check_output(
                ['ss', '-Htn', 'state', 'established', '( sport = :21117 )'], text=True, timeout=5))
            # Remove long-dead historical endpoints; live pairs survive journal rotation.
            detector.paired.intersection_update(peers)
            try:
                desktop = json.loads((RUNTIME / 'rustdesk-desktop.json').read_text())
            except FileNotFoundError:
                desktop = None
            state = detector.sample(peers, desktop, now)
        except Exception:
            state = {'version': 1, 'paused': True, 'expiresAt': now + 12000, 'reason': 'activity-unavailable'}
        atomic_json(RUNTIME / 'transfer-priority.json', state)
        time.sleep(2)


if __name__ == '__main__':
    if sys.argv[1:] == ['--receive']:
        receive_lease()
    elif not sys.argv[1:]:
        monitor()
    else:
        raise SystemExit(2)
