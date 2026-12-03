"""Black-box tests for a local, isolated hbbs. Never contacts production devices."""
import argparse
import contextlib
import ipaddress
import os
import pathlib
import random
import socket
import subprocess
import tempfile
import time
import unittest


def varint(value):
    result = bytearray()
    while value > 127:
        result.append((value & 127) | 128)
        value >>= 7
    return bytes(result + bytes([value]))


def field(number, value):
    if isinstance(value, str):
        value = value.encode()
    if isinstance(value, int):
        return varint(number << 3) + varint(value)
    return varint(number << 3 | 2) + varint(len(value)) + value


def parse(data):
    def take(pos):
        value = shift = 0
        while pos < len(data) and shift < 70:
            b = data[pos]
            pos += 1
            value |= (b & 127) << shift
            if b < 128:
                return value, pos
            shift += 7
        raise ValueError('invalid varint')
    pos, result = 0, {}
    while pos < len(data):
        tag, pos = take(pos)
        if tag & 7 == 0:
            value, pos = take(pos)
        elif tag & 7 == 2:
            size, pos = take(pos)
            value = data[pos:pos + size]
            pos += size
            if len(value) != size:
                raise ValueError('truncated message')
        else:
            raise ValueError('unexpected wire type')
        result[tag >> 3] = value
    return result


def frame(data):
    width = 1 if len(data) <= 63 else 2 if len(data) <= 16383 else 3
    return ((len(data) << 2) | (width - 1)).to_bytes(width, 'little') + data


def read_exact(sock, size):
    result = b''
    while len(result) < size:
        part = sock.recv(size - len(result))
        if not part:
            raise EOFError('closed rendezvous stream')
        result += part
    return result


def read_message(sock):
    while True:
        first = read_exact(sock, 1)
        width = (first[0] & 3) + 1
        size = int.from_bytes(first + read_exact(sock, width - 1), 'little') >> 2
        if size > 65536:
            raise ValueError('oversized frame')
        result = parse(read_exact(sock, size))
        if 25 not in result:  # Optional server public-key greeting.
            return result


def v6(address='2001:db8::1234', port=32000):
    return ipaddress.IPv6Address(address).packed + port.to_bytes(2, 'little')


class RendezvousTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory(prefix='atb-hbbs-protocol-')
        self.addCleanup(self.directory.cleanup)
        for _ in range(100):
            self.port = random.randrange(22000, 45000)
            try:
                with contextlib.ExitStack() as stack:
                    for port in [self.port - 1, self.port, self.port + 2]:
                        sock = stack.enter_context(socket.socket())
                        sock.bind(('0.0.0.0', port))
                    udp = stack.enter_context(socket.socket(socket.AF_INET, socket.SOCK_DGRAM))
                    udp.bind(('0.0.0.0', self.port))
                break
            except OSError:
                continue
        else:
            self.fail('no free local ports')
        self.log = open(pathlib.Path(self.directory.name) / 'hbbs.log', 'wb')
        self.addCleanup(self.log.close)
        self.server = subprocess.Popen([BINARY, '-p', str(self.port), '-r',
                                       '127.0.0.1:21117', '-k', '_'],
                                      cwd=self.directory.name, stdout=self.log,
                                      stderr=subprocess.STDOUT,
                                      env={**os.environ, 'ALWAYS_USE_RELAY': 'N'})
        self.addCleanup(self.stop_server)
        for _ in range(100):
            if self.server.poll() is not None:
                self.fail('isolated hbbs exited: ' + pathlib.Path(self.log.name).read_text()[-1000:])
            try:
                with socket.create_connection(('127.0.0.1', self.port), .1):
                    break
            except OSError:
                time.sleep(.05)
        else:
            self.fail('isolated hbbs not ready')
        self.key = (pathlib.Path(self.directory.name) / 'id_ed25519.pub').read_text().strip()
        self.peer = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        self.peer.bind(('127.0.0.2', 0))
        self.peer.settimeout(1)
        self.addCleanup(self.peer.close)
        self.identity = 'atb-fixture-' + str(random.randrange(10**8, 10**9))
        self.peer.sendto(field(15, field(1, self.identity) + field(2, os.urandom(16)) +
                               field(3, os.urandom(32))), ('127.0.0.1', self.port))
        self.assertEqual(parse(parse(self.peer.recv(65536))[16]).get(1, 0), 0)
        self.peer.sendto(field(6, field(1, self.identity)), ('127.0.0.1', self.port))
        self.assertFalse(parse(parse(self.peer.recv(65536))[7]).get(2, 0))

    def stop_server(self):
        self.server.terminate()
        try:
            self.server.wait(3)
        except subprocess.TimeoutExpired:
            self.server.kill()
            self.server.wait()

    def request(self, *, udp_port=0, address=b'', force=False, nat=1, key=None, source='127.0.0.1'):
        controller = socket.create_connection(('127.0.0.1', self.port), 1, source_address=(source, 0))
        controller.settimeout(1)
        self.addCleanup(controller.close)
        payload = field(1, self.identity) + field(2, nat) + field(3, self.key if key is None else key)
        payload += field(6, '1.5.3') + field(7, udp_port) + field(8, int(force)) + field(10, address)
        controller.sendall(frame(field(8, payload)))
        return controller

    def offer(self):
        return parse(parse(self.peer.recv(65536))[9])

    def answer(self, offer, *, address=b'', identity=None, via_udp=True):
        payload = field(1, offer[1]) + field(2, identity or self.identity)
        payload += field(3, '127.0.0.1:21117') + field(4, 1) + field(5, '1.5.3') + field(7, address)
        if via_udp:
            self.peer.sendto(field(10, payload), ('127.0.0.1', self.port))
        else:
            sock = socket.socket()
            sock.bind(('127.0.0.2', 0))
            sock.settimeout(1)
            self.addCleanup(sock.close)
            sock.connect(('127.0.0.1', self.port))
            sock.sendall(frame(field(10, payload)))

    def test_udp_nat_reports_observed_source_port(self):
        self.peer.sendto(field(20, b''), ('127.0.0.1', self.port))
        try:
            response = parse(self.peer.recv(65536))
        except socket.timeout:
            self.fail('UDP TestNatRequest received no response')
        self.assertEqual(parse(response[21])[1], self.peer.getsockname()[1])

    def test_udp_and_ipv6_candidates_round_trip_on_request_tcp_stream(self):
        controller = self.request(udp_port=31000, address=v6())
        offer = self.offer()
        self.assertEqual(offer.get(4), 31000, 'UDP candidate discarded')
        self.assertEqual(offer.get(7), v6(), 'IPv6 candidate discarded')
        self.answer(offer, address=v6('2001:db8::5678', 33000))
        response = parse(read_message(controller)[11])
        self.assertEqual(response.get(9), 1, 'observed UDP response not marked UDP')
        self.assertEqual(response.get(11), v6('2001:db8::5678', 33000))

    def test_legacy_tcp_request_and_reply_still_work(self):
        controller = self.request()
        offer = self.offer()
        self.assertFalse(offer.get(4, 0))
        self.answer(offer, via_udp=False)
        response = parse(read_message(controller)[11])
        self.assertTrue(response[1])
        self.assertFalse(response.get(9, 0))

    def test_force_relay_does_not_offer_direct_candidates(self):
        self.request(udp_port=31000, address=v6(), force=True)
        offer = self.offer()
        self.assertEqual(offer.get(3), 2, 'explicit relay preference ignored')
        self.assertTrue(offer.get(5))
        self.assertFalse(offer.get(4, 0))
        self.assertFalse(offer.get(7, b''))

    def test_symmetric_ipv4_keeps_ipv6_opportunity(self):
        self.request(udp_port=31000, address=v6(), nat=2)
        offer = self.offer()
        self.assertEqual(offer.get(3), 2)
        self.assertEqual(offer.get(7), v6())

    def test_invalid_udp_and_ipv6_candidates_are_not_forwarded(self):
        self.request(udp_port=70000, address=b'bad-candidate')
        offer = self.offer()
        self.assertFalse(offer.get(4, 0))
        self.assertFalse(offer.get(7, b''))

    def test_wrong_server_key_is_rejected(self):
        controller = self.request(udp_port=31000, address=v6(), key='incorrect-fixture-key')
        self.assertEqual(parse(read_message(controller)[11]).get(3), 3)

    def test_unexpected_udp_sender_cannot_consume_pending_tcp_reply(self):
        controller = self.request(udp_port=31000, address=v6())
        offer = self.offer()
        self.answer(offer, identity='atb-wrong-fixture')
        controller.settimeout(.15)
        with self.assertRaises(socket.timeout):
            read_message(controller)
        controller.settimeout(1)
        self.answer(offer, address=v6())
        self.assertEqual(parse(read_message(controller)[11]).get(9), 1)

    def test_wrong_source_ip_cannot_consume_pending_tcp_reply(self):
        controller = self.request(udp_port=31000)
        offer = self.offer()
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as other:
            other.bind(('127.0.0.3', 0))
            payload = field(1, offer[1]) + field(2, self.identity) + field(5, '1.5.3')
            other.sendto(field(10, payload), ('127.0.0.1', self.port))
        controller.settimeout(.15)
        with self.assertRaises(socket.timeout):
            read_message(controller)
        controller.settimeout(1)
        self.answer(offer)
        self.assertEqual(parse(read_message(controller)[11]).get(9), 1)

    def test_expired_udp_answer_is_ignored(self):
        controller = self.request(udp_port=31000)
        offer = self.offer()
        time.sleep(30.1)
        self.answer(offer)
        controller.settimeout(.2)
        try:
            response = read_message(controller)
        except (socket.timeout, EOFError, ConnectionResetError):
            return  # The original TCP wait may already have expired too.
        self.fail('expired UDP answer was delivered: ' + str(list(response)))

    def test_local_network_exchange_preserves_ipv6_and_local_tcp(self):
        controller = self.request(address=v6(), source='127.0.0.2')
        offer = parse(parse(self.peer.recv(65536))[12])
        self.assertEqual(offer.get(3), v6())
        with socket.socket() as reply:
            reply.bind(('127.0.0.2', 0))
            reply.connect(('127.0.0.1', self.port))
            payload = field(1, offer[1]) + field(2, offer[1]) + field(3, '127.0.0.1:21117')
            payload += field(4, self.identity) + field(5, '1.5.3') + field(6, v6())
            reply.sendall(frame(field(13, payload)))
            response = parse(read_message(controller)[11])
        self.assertTrue(response.get(6))
        self.assertEqual(response.get(11), v6())

    def test_ipv6_candidate_survives_relay_reply_for_symmetric_ipv4(self):
        controller = self.request(address=v6(), nat=2)
        offer = self.offer()
        with socket.socket() as reply:
            reply.bind(('127.0.0.2', 0))
            reply.connect(('127.0.0.1', self.port))
            payload = field(1, offer[1]) + field(2, 'fixture-session') + field(3, '127.0.0.1:21117')
            payload += field(4, self.identity) + field(7, '1.5.3') + field(10, v6())
            reply.sendall(frame(field(19, payload)))
            self.assertEqual(parse(read_message(controller)[19]).get(10), v6())


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--binary', required=True)
    args, remaining = parser.parse_known_args()
    BINARY = str(pathlib.Path(args.binary).resolve())
    unittest.main(argv=['udp_rendezvous'] + remaining)
