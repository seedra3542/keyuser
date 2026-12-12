/** Raw stdin key parser with a handler stack (top handler gets events). */
const CSI = /^\x1b\[([0-9;?]*)([A-Za-z~])/;
const SS3 = /^\x1bO([A-Za-z])/;
const LETTER = { A: 'up', B: 'down', C: 'right', D: 'left', H: 'home', F: 'end', Z: 'shifttab' };
const TILDE = { 1: 'home', 3: 'delete', 4: 'end', 5: 'pageup', 6: 'pagedown', 7: 'home', 8: 'end' };

export class Keys {
  stack = [];
  pasting = false;
  pasteBuf = '';
  started = false;

  start() {
    if (this.started || !process.stdin.isTTY) return;
    this.started = true;
    process.stdin.setRawMode(true);
    process.stdin.setEncoding('utf8');
    process.stdin.resume();
    process.stdin.on('data', (d) => this.feed(d));
    process.stdout.write('\x1b[?2004h');
  }
  stop() {
    if (!this.started) return;
    this.started = false;
    process.stdout.write('\x1b[?2004l\x1b[?25h');
    try { process.stdin.setRawMode(false); } catch {}
    process.stdin.pause();
  }
  push(h) { this.stack.push(h); }
  pop(h) { const i = this.stack.lastIndexOf(h); if (i >= 0) this.stack.splice(i, 1); }
  emit(k) { const h = this.stack[this.stack.length - 1]; if (h) h(k); }

  feed(s) {
    let i = 0;
    while (i < s.length) {
      if (this.pasting) {
        const end = s.indexOf('\x1b[201~', i);
        if (end < 0) { this.pasteBuf += s.slice(i); return; }
        this.pasteBuf += s.slice(i, end);
        this.pasting = false;
        this.emit({ name: 'paste', text: this.pasteBuf.replace(/\r\n?/g, '\n') });
        i = end + 6; continue;
      }
      const ch = s[i];
      if (ch === '\x1b') {
        const rest = s.slice(i);
        if (rest.startsWith('\x1b[200~')) { this.pasting = true; this.pasteBuf = ''; i += 6; continue; }
        let m = CSI.exec(rest);
        if (m) { i += m[0].length; this.csi(m[1], m[2]); continue; }
        m = SS3.exec(rest);
        if (m) { i += 3; this.emit({ name: LETTER[m[1]] || 'unknown' }); continue; }
        if (rest.length > 1 && rest[1] !== '[') {
          const nx = rest[1]; i += 2;
          if (nx === '\r') this.emit({ name: 'return', meta: true });
          else if (nx === '\x7f') this.emit({ name: 'backspace', meta: true });
          else this.emit({ name: nx, meta: true });
          continue;
        }
        i += 1; this.emit({ name: 'escape' }); continue;
      }
      const code = ch.charCodeAt(0);
      if (code < 32 || code === 127) {
        i++;
        if (ch === '\r') this.emit({ name: 'return' });
        else if (ch === '\n') this.emit({ name: 'newline' });
        else if (ch === '\t') this.emit({ name: 'tab' });
        else if (ch === '\x7f' || ch === '\b') this.emit({ name: 'backspace' });
        else this.emit({ name: String.fromCharCode(code + 96), ctrl: true });
        continue;
      }
      let j = i;
      while (j < s.length) { const cc = s.charCodeAt(j); if (cc < 32 || cc === 127) break; j++; }
      this.emit({ name: 'text', text: s.slice(i, j) });
      i = j;
    }
  }
  csi(params, final) {
    const parts = params.split(';');
    const mod = parts[1] ? parseInt(parts[1], 10) - 1 : 0;
    const k = { ctrl: !!(mod & 4), meta: !!(mod & 2), shift: !!(mod & 1) };
    if (final === '~') { this.emit({ name: TILDE[parts[0]] || 'unknown', ...k }); return; }
    if (final === 'u') {
      const cp = parseInt(parts[0], 10);
      if (cp === 13) return this.emit({ name: 'return', ...k });
      if (cp === 27) return this.emit({ name: 'escape' });
      if (cp === 9) return this.emit({ name: k.shift ? 'shifttab' : 'tab' });
      if (cp >= 32 && !k.ctrl && !k.meta) return this.emit({ name: 'text', text: String.fromCodePoint(cp) });
      if (k.ctrl && cp >= 97 && cp <= 122) return this.emit({ name: String.fromCharCode(cp), ctrl: true });
      return;
    }
    const name = LETTER[final];
    if (name) this.emit({ name, ...k });
  }
}

export const keys = new Keys();
