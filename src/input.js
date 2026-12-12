import fs from 'node:fs';
import path from 'node:path';
import { keys } from './keys.js';
import { c, cols, trunc, visLen, ui } from './ui.js';
import { suggestFiles } from './files.js';
import { HOME } from './config.js';

const out = (s) => process.stdout.write(s);
const HIST_FILE = path.join(HOME, 'history.json');

export function loadHistory() {
  try { return JSON.parse(fs.readFileSync(HIST_FILE, 'utf8')).slice(-500); } catch { return []; }
}
export function saveHistory(h) {
  try { fs.mkdirSync(HOME, { recursive: true }); fs.writeFileSync(HIST_FILE, JSON.stringify(h.slice(-500))); } catch {}
}

/** Wrap the buffer into visual rows and locate the cursor. */
function layout(buf, cur, width) {
  const cw = Math.max(8, width - 3);
  const rows = [];
  let idx = 0;
  for (const line of buf.split('\n')) {
    let start = 0;
    do { rows.push({ text: line.slice(start, start + cw), abs: idx + start }); start += cw; } while (start < line.length);
    idx += line.length + 1;
  }
  let r = 0;
  for (let i = 0; i < rows.length; i++) if (rows[i].abs <= cur) r = i;
  return { rows, curRow: r, curCol: cur - rows[r].abs };
}

const SHORTCUTS = [
  ['/ for commands', 'shift+tab switch mode'],
  ['@ for file paths', 'esc interrupt / dismiss'],
  ['! for shell command', 'ctrl+c clear · twice to exit'],
  ['\\⏎ or alt+⏎ newline', '↑/↓ history'],
];

/**
 * Prompt editor with slash-command and @file autocomplete.
 * opts: { commands, cwd, history, footer(width), onCycleMode() }
 * Resolves to the entered string, or null when the user exits.
 */
export function readPrompt(opts) {
  const { commands, cwd, history, footer, onCycleMode, placeholder = '' } = opts;
  return new Promise((resolve) => {
    let buf = '', cur = 0, histIdx = -1, draft = '', sel = 0, dismissed = null;
    let showHelp = false, exitArm = false, exitTimer = null, prevLine = 0;
    const pastes = new Map();
    let pasteN = 0;

    function suggestions() {
      if (dismissed === buf) return { items: [] };
      if (buf.startsWith('/') && !buf.includes('\n')) {
        const sp = buf.indexOf(' ');
        if (sp === -1) {
          const q = buf.slice(1).toLowerCase();
          const items = commands
            .filter((x) => x.name.startsWith(q) || (x.alias || []).some((a) => a.startsWith(q)))
            .map((x) => ({ label: '/' + x.name, desc: x.desc, insert: '/' + x.name + (x.args ? ' ' : ''), submit: !x.args }));
          return { items, from: 0, to: buf.length };
        }
        const cmd = commands.find((x) => x.name === buf.slice(1, sp) || (x.alias || []).includes(buf.slice(1, sp)));
        if (cmd?.args) {
          const q = buf.slice(sp + 1).toLowerCase();
          const list = typeof cmd.args === 'function' ? cmd.args() : cmd.args;
          const items = list.filter((a) => a.value.toLowerCase().startsWith(q))
            .map((a) => ({ label: a.value, desc: a.desc, insert: buf.slice(0, sp + 1) + a.value, submit: true }));
          return { items, from: 0, to: buf.length };
        }
        return { items: [] };
      }
      const before = buf.slice(0, cur);
      const m = /(?:^|\s)@([^\s]*)$/.exec(before);
      if (m) {
        const q = m[1];
        const from = before.length - q.length - 1;
        const items = suggestFiles(cwd, q, 50).map((f) => ({
          label: f.path, desc: f.dir ? 'directory' : '', insert: '@' + f.path + (f.dir ? '' : ' '), submit: false,
        }));
        return { items, from, to: cur };
      }
      return { items: [] };
    }

    function render() {
      const W = cols();
      const { rows, curRow, curCol } = layout(buf, cur, W);
      const sg = suggestions();
      if (sel >= sg.items.length) sel = 0;
      const lines = [c.gray('─'.repeat(W))];
      rows.forEach((r, i) => {
        let t = r.text;
        if (i === 0 && buf.startsWith('/')) t = t.replace(/^\/\S*/, (x) => c.accent(x));
        if (i === 0 && buf.startsWith('!')) t = c.accent('!') + t.slice(1);
        lines.push((i === 0 ? c.accent('❯ ') : '  ') + (buf === '' && placeholder ? c.dim(placeholder) : t));
      });
      lines.push(c.gray('─'.repeat(W)));
      if (sg.items.length) {
        const maxShow = 8;
        const start = Math.max(0, Math.min(sel - 3, sg.items.length - maxShow));
        const shown = sg.items.slice(start, start + maxShow);
        const lw = Math.min(36, Math.max(...shown.map((x) => visLen(x.label))));
        shown.forEach((it, i) => {
          const on = start + i === sel;
          const pad = ' '.repeat(Math.max(0, lw - visLen(trunc(it.label, lw))));
          const l = '  ' + (on ? c.accent('❯ ' + trunc(it.label, lw)) : '  ' + trunc(it.label, lw)) + pad + '  ' + c.dim(it.desc || '');
          lines.push(trunc(l, W - 1));
        });
        if (sg.items.length > maxShow) lines.push(c.dim(`    (${sel + 1}/${sg.items.length})`));
      } else if (showHelp) {
        for (const [a, b] of SHORTCUTS) lines.push(c.dim('  ' + a.padEnd(26) + b));
      } else {
        lines.push(trunc(footer(W, { bash: buf.startsWith('!'), exitArm }), W - 1));
      }
      if (prevLine > 0) out(`\x1b[${prevLine}A`);
      out('\r\x1b[J');
      out(lines.join('\r\n'));
      const cursorLine = 1 + curRow;
      const up = lines.length - 1 - cursorLine;
      if (up > 0) out(`\x1b[${up}A`);
      out(`\r\x1b[${curCol + 3}G`);
      prevLine = cursorLine;
    }

    function clearBlock() {
      if (prevLine > 0) out(`\x1b[${prevLine}A`);
      out('\r\x1b[J');
      prevLine = 0;
    }

    function done(val) {
      keys.pop(handler);
      process.stdout.off('resize', render);
      clearTimeout(exitTimer);
      clearBlock();
      resolve(val);
    }

    const change = () => { sel = 0; dismissed = null; };
    const insert = (t) => { buf = buf.slice(0, cur) + t + buf.slice(cur); cur += t.length; change(); };
    const lineStart = () => buf.lastIndexOf('\n', cur - 1) + 1;
    const lineEnd = () => { const i = buf.indexOf('\n', cur); return i < 0 ? buf.length : i; };
    const wordLeft = () => { let i = cur; while (i > 0 && /\s/.test(buf[i - 1])) i--; while (i > 0 && !/\s/.test(buf[i - 1])) i--; return i; };
    const wordRight = () => { let i = cur; while (i < buf.length && /\s/.test(buf[i])) i++; while (i < buf.length && !/\s/.test(buf[i])) i++; return i; };

    function accept(sg, it) {
      buf = buf.slice(0, sg.from) + it.insert + buf.slice(sg.to);
      cur = sg.from + it.insert.length;
      change();
    }

    function expand(text) {
      return text.replace(/\[Pasted text #(\d+)[^\]]*\]/g, (m, n) => pastes.get(+n) ?? m);
    }

    function submit() {
      if (/\\$/.test(buf.slice(0, cur)) && cur === buf.length) {
        buf = buf.slice(0, -1) + '\n'; cur = buf.length; change(); return render();
      }
      const text = expand(buf);
      done(text);
    }

    function move(dir) {
      const { rows, curRow, curCol } = layout(buf, cur, cols());
      const tr = curRow + dir;
      if (tr < 0 || tr >= rows.length) return false;
      cur = rows[tr].abs + Math.min(curCol, rows[tr].text.length);
      return true;
    }

    function histNav(dir) {
      if (!history.length) return;
      if (dir < 0) {
        if (histIdx === -1) { draft = buf; histIdx = history.length; }
        histIdx = Math.max(0, histIdx - 1);
        buf = history[histIdx];
      } else {
        if (histIdx === -1) return;
        histIdx++;
        if (histIdx >= history.length) { histIdx = -1; buf = draft; } else buf = history[histIdx];
      }
      cur = buf.length; sel = 0; dismissed = buf;
    }

    function handler(k) {
      const sg = suggestions();
      const menu = sg.items.length > 0;
      if (!(k.ctrl && k.name === 'c')) { if (exitArm) { exitArm = false; clearTimeout(exitTimer); } }
      if (showHelp && !(k.name === 'text' && k.text === '?')) showHelp = false;

      if (k.name === 'text') {
        if (k.text === '?' && buf === '') { showHelp = !showHelp; return render(); }
        insert(k.text);
      } else if (k.name === 'paste') {
        const t = k.text;
        const nl = (t.match(/\n/g) || []).length;
        if (t.length > 800 || nl >= 5) {
          pastes.set(++pasteN, t);
          insert(`[Pasted text #${pasteN} +${nl + 1} lines]`);
        } else insert(t);
      } else if (k.name === 'return' && !k.meta && !k.shift) {
        if (menu) {
          const it = sg.items[sel];
          const current = buf.slice(sg.from, sg.to);
          if (it.insert !== current && it.insert.trimEnd() !== current) {
            accept(sg, it);
            if (!it.submit) return render();
          }
        }
        return submit();
      } else if (k.name === 'newline' || k.name === 'return') {
        insert('\n');
      } else if (k.name === 'tab') {
        if (menu) { accept(sg, sg.items[sel]); } else return;
      } else if (k.name === 'shifttab') {
        onCycleMode(); return render();
      } else if (k.name === 'backspace') {
        if (k.meta) { const i = wordLeft(); buf = buf.slice(0, i) + buf.slice(cur); cur = i; }
        else if (cur > 0) { buf = buf.slice(0, cur - 1) + buf.slice(cur); cur--; }
        change();
      } else if (k.name === 'delete') {
        buf = buf.slice(0, cur) + buf.slice(cur + 1); change();
      } else if (k.name === 'left') {
        cur = (k.ctrl || k.meta) ? wordLeft() : Math.max(0, cur - 1);
      } else if (k.name === 'right') {
        cur = (k.ctrl || k.meta) ? wordRight() : Math.min(buf.length, cur + 1);
      } else if (k.name === 'home' || (k.ctrl && k.name === 'a')) {
        cur = lineStart();
      } else if (k.name === 'end' || (k.ctrl && k.name === 'e')) {
        cur = lineEnd();
      } else if (k.name === 'up') {
        if (menu) sel = (sel - 1 + sg.items.length) % sg.items.length;
        else if (!move(-1)) histNav(-1);
      } else if (k.name === 'down') {
        if (menu) sel = (sel + 1) % sg.items.length;
        else if (!move(1)) histNav(1);
      } else if (k.name === 'escape') {
        if (menu) dismissed = buf;
        else if (buf) { buf = ''; cur = 0; change(); }
      } else if (k.meta && k.name === 'b') cur = wordLeft();
      else if (k.meta && k.name === 'f') cur = wordRight();
      else if (k.ctrl && k.name === 'k') { buf = buf.slice(0, cur) + buf.slice(lineEnd()); change(); }
      else if (k.ctrl && k.name === 'u') { const s = lineStart(); buf = buf.slice(0, s) + buf.slice(cur); cur = s; change(); }
      else if (k.ctrl && k.name === 'w') { const i = wordLeft(); buf = buf.slice(0, i) + buf.slice(cur); cur = i; change(); }
      else if (k.ctrl && k.name === 'j') insert('\n');
      else if (k.ctrl && k.name === 'l') { out('\x1b[2J\x1b[H'); prevLine = 0; }
      else if (k.ctrl && k.name === 'p') histNav(-1);
      else if (k.ctrl && k.name === 'n') histNav(1);
      else if (k.ctrl && k.name === 'd') { if (!buf) return done(null); buf = buf.slice(0, cur) + buf.slice(cur + 1); change(); }
      else if (k.ctrl && k.name === 'c') {
        if (buf) { buf = ''; cur = 0; change(); }
        else if (exitArm) return done(null);
        else { exitArm = true; exitTimer = setTimeout(() => { exitArm = false; render(); }, 2000); }
      } else return;
      render();
    }

    keys.push(handler);
    process.stdout.on('resize', render);
    render();
  });
}

/** Single-line input (optionally masked). Resolves to string, or null on cancel. */
export function askLine({ label, secret = false, initial = '' }) {
  return new Promise((resolve) => {
    let buf = initial;
    const draw = () => out('\r\x1b[2K' + label + (secret ? c.dim('•'.repeat(Math.min(buf.length, 60))) : buf));
    const h = (k) => {
      if (k.name === 'text' || k.name === 'paste') buf += k.text.replace(/\n/g, '').trim();
      else if (k.name === 'backspace') buf = buf.slice(0, -1);
      else if (k.name === 'return') { keys.pop(h); out('\r\n'); return resolve(buf.trim()); }
      else if ((k.ctrl && (k.name === 'c' || k.name === 'd')) || k.name === 'escape') { keys.pop(h); out('\r\n'); return resolve(null); }
      else if (k.ctrl && k.name === 'u') buf = '';
      draw();
    };
    keys.push(h); draw();
  });
}

/**
 * Arrow-key menu. options: [{label, hint?}]. Returns the chosen index,
 * or `cancel` (default -1) on Esc / Ctrl+C.
 */
export function select({ title, options, initial = 0, cancel = -1 }) {
  return new Promise((resolve) => {
    if (!process.stdin.isTTY) return resolve(cancel);
    let i = initial, drawn = 0;
    const render = () => {
      const lines = [];
      if (title) lines.push(title);
      options.forEach((o, n) => {
        const on = n === i;
        lines.push(trunc((on ? c.accent('❯ ') : '  ') + (on ? c.accent(`${n + 1}. ${o.label}`) : `${n + 1}. ${o.label}`) + (o.hint ? c.dim('  ' + o.hint) : ''), cols() - 1));
      });
      if (drawn) out(`\x1b[${drawn}A`);
      out('\r\x1b[J' + lines.join('\r\n'));
      drawn = lines.length - 1;
    };
    const finish = (v) => {
      keys.pop(h);
      if (drawn) out(`\x1b[${drawn}A`);
      out('\r\x1b[J');
      resolve(v);
    };
    const h = (k) => {
      if (k.name === 'up' || (k.name === 'text' && k.text === 'k') || k.name === 'shifttab') i = (i - 1 + options.length) % options.length;
      else if (k.name === 'down' || k.name === 'tab' || (k.name === 'text' && k.text === 'j')) i = (i + 1) % options.length;
      else if (k.name === 'return') return finish(i);
      else if (k.name === 'escape' || (k.ctrl && k.name === 'c')) return finish(cancel);
      else if (k.name === 'text' && /^[1-9]$/.test(k.text) && +k.text <= options.length) return finish(+k.text - 1);
      else return;
      render();
    };
    keys.push(h); render();
  });
}
