#!/usr/bin/env python3
"""Drive keyuser in a pty and render the screen with pyte. Usage: drive.py <script.json>
script: list of ["send", "text"] / ["wait", seconds] / ["screen", "label"]"""
import os, pty, sys, time, json, select, struct, fcntl, termios
import pyte
script = json.load(open(sys.argv[1]))
env = dict(os.environ, TERM='xterm-256color', HOME=os.environ.get('KHOME','/tmp/khome'))
cols, rows = 100, 40
pid, fd = pty.fork()
if pid == 0:
    os.chdir(os.environ.get('KCWD', '/tmp/kproj'))
    os.execvpe('node', ['node', '/home/user/keyuser/bin/keyuser.js'] + json.loads(os.environ.get('KARGS','[]')), env)
fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack('HHHH', rows, cols, 0, 0))
screen = pyte.HistoryScreen(cols, rows, history=500)
stream = pyte.ByteStream(screen)
def pump(t):
    end = time.time() + t
    while time.time() < end:
        r, _, _ = select.select([fd], [], [], 0.05)
        if r:
            try: d = os.read(fd, 65536)
            except OSError: return False
            if not d: return False
            stream.feed(d)
    return True
def show(label):
    print(f'===== {label} =====')
    lines = [''.join(screen.buffer[y][x].data for x in range(cols)).rstrip() for y in range(rows)]
    while lines and not lines[-1]: lines.pop()
    hist = [''.join(h[x].data for x in range(cols)).rstrip() for h in screen.history.top]
    print('\n'.join((hist[-30:] if label.endswith('+hist') else []) + lines))
pump(1.0)
for step in script:
    op = step[0]
    if op == 'send':
        s = step[1].encode().decode('unicode_escape') if step[1].startswith('\\') or '\\x' in step[1] or '\\r' in step[1] else step[1]
        os.write(fd, s.encode()); pump(0.25)
    elif op == 'wait': pump(step[1])
    elif op == 'screen': show(step[1])
try: os.write(fd, b'\x03\x03'); pump(0.5)
except OSError: pass
