# One-time world prep via RCON: sets morning
import os, socket, struct

SERVER_DIR = os.environ.get('SERVER_DIR', os.path.join(os.path.expanduser('~'), 'minecraft-server'))
pw = [l.split('=', 1)[1].strip() for l in
      open(os.path.join(SERVER_DIR, 'server.properties'))
      if l.startswith('rcon.password=')][0]


def rcon(cmd):
    s = socket.create_connection(('127.0.0.1', 25575), timeout=8)
    try:
        def send(t, b):
            p = b.encode()
            s.sendall(struct.pack('<iii', 10 + len(p), 9, t) + p + b'\x00\x00')

        def recvn(n):
            d = b''
            while len(d) < n:
                d += s.recv(n - len(d))
            return d

        def pkt():
            ln = struct.unpack('<i', recvn(4))[0]
            d = recvn(ln)
            return struct.unpack('<ii', d[:8]) + (d[8:-2].decode('utf8', 'replace'),)
        send(3, pw)
        while True:
            pid, pt, pb = pkt()
            if pt == 2:
                break
        send(2, cmd)
        while True:
            pid, pt, pb = pkt()
            if pt == 0:
                return pb
    finally:
        s.close()


print('time set day:', rcon('time set day')[:50])
print('done')
