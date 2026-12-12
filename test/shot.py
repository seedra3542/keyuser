#!/usr/bin/env python3
"""Run keyuser in a pty, replay a script, and save the final screen as HTML (colors preserved)."""
import os, pty, sys, time, json, select, struct, fcntl, termios, html
import pyte
script = json.load(open(sys.argv[1])); outp = sys.argv[2]
cols, rows = 100, int(os.environ.get('ROWS', 34))
env = dict(os.environ, TERM='xterm-256color', COLORTERM='truecolor', HOME='/tmp/khome')
pid, fd = pty.fork()
if pid == 0:
    os.chdir('/tmp/kproj'); os.execvpe('node', ['node', '/home/user/keyuser/bin/keyuser.js'], env)
fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack('HHHH', rows, cols, 0, 0))
screen = pyte.Screen(cols, rows); stream = pyte.ByteStream(screen)
def pump(t):
    end = time.time() + t
    while time.time() < end:
        r, _, _ = select.select([fd], [], [], 0.05)
        if r:
            try: stream.feed(os.read(fd, 65536))
            except OSError: return
pump(1)
for op, arg in script:
    if op == 'send': os.write(fd, arg.encode().decode('unicode_escape').encode('latin1')); pump(0.3)
    else: pump(arg)
def col(c, d):
    if c == 'default': return d
    return '#' + c if len(c) == 6 and all(x in '0123456789abcdef' for x in c) else c
rowsh = []
for y in range(rows):
    line = ''
    for x in range(cols):
        ch = screen.buffer[y][x]
        fg, bg = col(ch.fg, '#d4d4d4'), col(ch.bg, '#262626')
        if ch.reverse: fg, bg = bg, fg
        style = f'color:{fg};' + (f'background:{bg};' if bg != '#262626' else '') + ('font-weight:bold;' if ch.bold else '')
        line += f'<span style="{style}">{html.escape(ch.data) or " "}</span>'
    rowsh.append(line)
while rowsh and 'x' not in ''.join(screen.buffer[len(rowsh)-1][x].data for x in range(cols)).replace(' ', 'x')[:0] + ('x' if ''.join(screen.buffer[len(rowsh)-1][x].data for x in range(cols)).strip() else ''):
    rowsh.pop()
open(outp, 'w').write('<html><body style="margin:0;background:#262626"><pre id="win" style="margin:0;padding:14px 16px;font:15px/1.17 \'DejaVu Sans Mono\',Menlo,monospace;color:#d4d4d4;background:#262626;width:max-content">' + '\n'.join(rowsh) + '</pre></body></html>')
os.write(fd, b'\x03\x03')
