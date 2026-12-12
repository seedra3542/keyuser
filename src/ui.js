import { c, COLOR, TRUECOLOR, stripAnsi, visLen, trunc, wrapAnsi } from './ui-style.js';
export { c, stripAnsi, visLen, trunc, wrapAnsi };

const stdout = process.stdout;
export const cols = () => stdout.columns || 80;
const IS_TTY = !!stdout.isTTY;

const WORDS = ['Thinking', 'Pondering', 'Working', 'Cooking', 'Tinkering', 'Reasoning', 'Computing', 'Brewing'];
const FRAMES = ['·', '✢', '✳', '✶', '✻', '✽', '✻', '✶', '✳', '✢'];

export const fmtTok = (n) => (n >= 1000 ? (n / 1000).toFixed(n >= 10000 ? 0 : 1) + 'k' : String(n));
export const fmtTime = (s) => (s >= 60 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${s}s`);

class Spinner {
  active = false; tokens = 0; label = 'Thinking'; hint = 'esc to interrupt';
  start(label) {
    if (!IS_TTY) return;
    this.stop();
    this.label = label || WORDS[Math.floor(Math.random() * WORDS.length)];
    this.t0 = Date.now(); this.tokens = 0; this.i = 0; this.active = true;
    stdout.write('\x1b[?25l');
    this.draw();
    this.timer = setInterval(() => { this.i++; this.draw(); }, 110);
  }
  setLabel(l) { this.label = l; if (this.active) this.draw(); }
  addTokens(n) { this.tokens += n; }
  draw() {
    if (!this.active) return;
    const el = Math.floor((Date.now() - this.t0) / 1000);
    const bits = [fmtTime(el)];
    if (this.tokens > 0) bits.push(`↓ ${fmtTok(Math.round(this.tokens))} tokens`);
    bits.push(this.hint);
    const line = `${c.accent(FRAMES[this.i % FRAMES.length])} ${c.accent(this.label + '…')} ${c.dim('(' + bits.join(' · ') + ')')}`;
    stdout.write('\r\x1b[2K' + trunc(line, cols() - 1));
  }
  stop() {
    if (!this.active) return;
    clearInterval(this.timer); this.active = false;
    stdout.write('\r\x1b[2K\x1b[?25h');
  }
}

export const ui = {
  spinner: new Spinner(),
  write(s) {
    if (IS_TTY) s = s.replace(/\r?\n/g, '\r\n');
    if (this.spinner.active) { stdout.write('\r\x1b[2K' + s); this.spinner.draw(); } else stdout.write(s);
  },
  print(s = '') { this.write(s + '\n'); },
  raw(s) { stdout.write(s); },
  err(msg) { this.print(c.red('✗ ') + c.red(msg)); },
  note(msg) { this.print(c.dim(msg)); },
};

/* ---------- markdown ---------- */

function inline(s) {
  const codes = [];
  s = s.replace(/`([^`\n]+)`/g, (_, code) => { codes.push(code); return `\u0000${codes.length - 1}\u0000`; });
  s = s.replace(/\*\*([^*\n]+?)\*\*/g, (_, t) => c.bold(t));
  s = s.replace(/(^|[^\w*])\*([^\s*][^*\n]*?)\*(?![\w*])/g, (_, p, t) => p + c.italic(t));
  s = s.replace(/(^|[^\w])_([^\s_][^_\n]*?)_(?![\w])/g, (_, p, t) => p + c.italic(t));
  s = s.replace(/\[([^\]\n]+)\]\((https?:[^)\s]+)\)/g, (_, t, u) => c.underline(t) + c.dim(` (${u})`));
  s = s.replace(/\u0000(\d+)\u0000/g, (_, i) => c.cyan(codes[+i]));
  return s;
}

export class MdStream {
  constructor({ prefix = '● ', indent = '  ' } = {}) {
    this.prefix = prefix; this.indent = indent; this.buf = ''; this.first = true;
    this.fence = false; this.table = []; this.lastBlank = true;
  }
  push(t) {
    this.buf += t;
    let i;
    while ((i = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, i).replace(/\r$/, '');
      this.buf = this.buf.slice(i + 1);
      this.line(line);
    }
  }
  end() {
    if (this.buf) { this.line(this.buf); this.buf = ''; }
    this.flushTable();
  }
  get width() { return Math.max(20, cols() - this.indent.length - 1); }
  emit(text) {
    ui.print((this.first ? this.prefix : this.indent) + text);
    this.first = false; this.lastBlank = false;
  }
  blank() { if (!this.lastBlank && !this.first) { ui.print(''); this.lastBlank = true; } }
  line(raw) {
    if (this.fence) {
      if (/^\s*```/.test(raw)) { this.fence = false; return; }
      this.emit('  ' + c.cyan(raw.replace(/\t/g, '  ')));
      return;
    }
    if (/^\s*\|.*\|\s*$/.test(raw)) { this.table.push(raw); return; }
    this.flushTable();
    if (/^\s*```/.test(raw)) {
      this.fence = true;
      const lang = raw.trim().slice(3).trim();
      if (lang) this.emit(c.dim(lang));
      return;
    }
    if (!raw.trim()) return this.blank();
    let m;
    if ((m = /^(#{1,6})\s+(.*)$/.exec(raw))) {
      this.blank();
      const t = inline(m[2]);
      return this.emit(m[1].length === 1 ? c.bold(c.underline(stripAnsi(t))) : c.bold(stripAnsi(t)));
    }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(raw)) return this.emit(c.dim('─'.repeat(Math.min(40, this.width))));
    if ((m = /^\s*>\s?(.*)$/.exec(raw))) {
      for (const l of wrapAnsi(inline(m[1]), this.width - 2)) this.emit(c.dim('▎ ') + c.italic(stripAnsi(l)));
      return;
    }
    if ((m = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(raw))) {
      const lead = m[1] + (/\d/.test(m[2]) ? m[2] + ' ' : '• ');
      const hang = ' '.repeat(lead.length);
      const lines = wrapAnsi(inline(m[3]), this.width - lead.length, '');
      lines.forEach((l, i) => this.emit((i ? hang : m[1] + c.accent(lead.trim()) + ' ') + l));
      return;
    }
    for (const l of wrapAnsi(inline(raw), this.width)) this.emit(l);
  }
  flushTable() {
    if (!this.table.length) return;
    const rows = this.table.map((r) => r.trim().replace(/^\||\|$/g, '').split('|').map((x) => x.trim()));
    this.table = [];
    const isSep = (r) => r.every((x) => /^:?-{2,}:?$/.test(x));
    const body = rows.filter((r) => !isSep(r));
    const hasHeader = rows.length > 1 && isSep(rows[1]);
    const n = Math.max(...body.map((r) => r.length));
    const cells = body.map((r) => Array.from({ length: n }, (_, i) => inline(r[i] || '')));
    const widths = Array.from({ length: n }, (_, i) => Math.max(...cells.map((r) => visLen(r[i]))));
    const total = widths.reduce((a, b) => a + b, 0) + 3 * n + 1;
    if (total > this.width + 1) { for (const r of body) this.emit(c.dim(r.join(' │ '))); return; }
    const b = (l, m, r) => c.gray(l + widths.map((w) => '─'.repeat(w + 2)).join(m) + r);
    this.emit(b('┌', '┬', '┐'));
    cells.forEach((r, ri) => {
      this.emit(c.gray('│') + r.map((x, i) => ' ' + (hasHeader && ri === 0 ? c.bold(stripAnsi(x)) : x) + ' '.repeat(widths[i] - visLen(x)) + ' ').join(c.gray('│')) + c.gray('│'));
      if (hasHeader && ri === 0 && cells.length > 1) this.emit(b('├', '┼', '┤'));
    });
    this.emit(b('└', '┴', '┘'));
  }
}

/* ---------- orange pixel cat (half-block rendering) ---------- */
const CAT = [
  '..OO........OO..',
  '..OOO......OOO..',
  '..OOOOOOOOOOOO..',
  '..OOOOOOOOOOOO..',
  '..OWWOOOOOOWWO..',
  '..OWKOOOOOOKWO..',
  'WWOOOOOPPOOOOOWW',
  '.WOOOOOKKOOOOOW.',
  '..OOOOOKKOOOOO..',
  '................',
];
const PAL = {
  O: { rgb: [242, 140, 40], x: 208 }, D: { rgb: [196, 100, 24], x: 166 }, W: { rgb: [244, 244, 244], x: 255 },
  K: { rgb: [26, 26, 46], x: 234 }, P: { rgb: [255, 150, 180], x: 218 },
};
const colorCode = (ch, bg) => {
  const p = PAL[ch];
  return TRUECOLOR ? `${bg ? 48 : 38};2;${p.rgb.join(';')}` : `${bg ? 48 : 38};5;${p.x}`;
};
export function catLines() {
  const out = [];
  for (let y = 0; y < CAT.length; y += 2) {
    let line = '';
    for (let x = 0; x < CAT[y].length; x++) {
      const t = CAT[y][x], b = CAT[y + 1][x];
      if (t === '.' && b === '.') line += ' ';
      else if (b === '.') line += `\x1b[${colorCode(t, false)}m▀\x1b[0m`;
      else if (t === '.') line += `\x1b[${colorCode(b, false)}m▄\x1b[0m`;
      else if (t === b) line += `\x1b[${colorCode(t, false)}m█\x1b[0m`;
      else line += `\x1b[${colorCode(t, false)};${colorCode(b, true)}m▀\x1b[0m`;
    }
    out.push(line);
  }
  return out;
}

const TIPS = [
  'Press shift+tab to switch between manual, auto and plan mode.',
  'Type @ to attach a file, or ! to run a shell command directly.',
  'Run `/init` to generate a KEYUSER.md describing this project.',
  'Run `/compact` when the conversation gets long to free up context.',
  'Esc interrupts the agent at any time. Ctrl+C twice exits.',
  'Use `/model` to switch models mid-conversation.',
];
export const EXAMPLES = [
  'Try "explain how this project is structured"', 'Try "fix the failing tests"',
  'Try "add input validation to @src/index.js"', 'Try "write a README for this project"',
  'Try "find and fix any TODO comments"',
];

export function banner({ version, cwd, model, provider, apiKey, memory, historyCount }) {
  const home = process.env.HOME || '';
  const shortCwd = home && cwd.startsWith(home) ? '~' + cwd.slice(home.length) : cwd;
  const W = cols();
  ui.print('');
  if (COLOR) {
    const cat = catLines();
    const text = [
      '', c.bold('keyuser') + ' ' + c.dim('v' + version),
      `${model} ${c.dim('·')} ${provider} ${c.dim('·')} key ${c.olive('√')}`,
      c.dim(shortCwd), '',
    ];
    cat.forEach((l, i) => ui.print(' ' + l + '   ' + trunc(text[i], Math.max(10, W - 22))));
  } else {
    ui.print(`keyuser v${version} · ${model} · ${provider}\n${shortCwd}`);
  }
  ui.print('');
  const row = (label, detail, ok = true) => ui.print('  ' + (ok ? c.olive('√') : c.dim('○')) + ' ' + label.padEnd(10) + ' ' + c.dim(detail));
  row('Model API', `${provider} · key …${String(apiKey).slice(-4)}`);
  row('Tools', 'read · write · edit · glob · grep · bash');
  row('Project', memory ? `${memory} loaded` : 'no KEYUSER.md — run /init to create one', !!memory);
  row('Autofill', `/ commands · @ files · ${historyCount} history entries`);
  ui.print('');
  ui.print(c.accent('▌') + ' ' + c.bold('Tip:') + ' ' + TIPS[Math.floor(Math.random() * TIPS.length)].replace(/`([^`]+)`/g, (_, x) => c.accent(x)));
  ui.print('');
}

export function setTitle(t) { if (IS_TTY) stdout.write(`\x1b]0;${t}\x07`); }
