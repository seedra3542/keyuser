const useColor = !!process.stdout.isTTY && !process.env.NO_COLOR;
const sgr = (o) => (s) => (useColor ? `\x1b[${o}m${s}\x1b[0m` : String(s));

export const c = {
  bold: sgr('1'), dim: sgr('2'), italic: sgr('3'), underline: sgr('4'),
  accent: sgr('38;5;208'), olive: sgr('38;5;142'), red: sgr('38;5;203'), green: sgr('38;5;77'), yellow: sgr('38;5;221'),
  blue: sgr('38;5;111'), gray: sgr('38;5;245'), cyan: sgr('38;5;116'), purple: sgr('38;5;141'),
  userbg: (s) => (useColor ? `\x1b[48;5;237m${s}\x1b[0m` : String(s)),
};
export const COLOR = useColor;
export const TRUECOLOR = useColor && /truecolor|24bit/i.test(process.env.COLORTERM || '');

const ANSI = /\x1b\[[0-9;?]*[A-Za-z]/g;
export const stripAnsi = (s) => String(s).replace(ANSI, '');
export const visLen = (s) => { let n = 0; for (const ch of stripAnsi(s)) n += wide(ch) ? 2 : 1; return n; };
function wide(ch) {
  const cp = ch.codePointAt(0);
  return cp >= 0x1100 && (cp <= 0x115f || (cp >= 0x2e80 && cp <= 0xa4cf) || (cp >= 0xac00 && cp <= 0xd7a3) ||
    (cp >= 0xf900 && cp <= 0xfaff) || (cp >= 0xfe30 && cp <= 0xfe6f) || (cp >= 0xff00 && cp <= 0xff60) ||
    (cp >= 0xffe0 && cp <= 0xffe6) || (cp >= 0x1f300 && cp <= 0x1faff));
}

/** Truncate to a visible width, keeping ANSI sequences intact. */
export function trunc(s, w) {
  if (visLen(s) <= w) return s;
  let out = '', n = 0;
  const re = /\x1b\[[0-9;?]*[A-Za-z]|[^\x1b]/gu;
  let m;
  while ((m = re.exec(s))) {
    const t = m[0];
    if (t[0] === '\x1b') { out += t; continue; }
    const cw = wide(t) ? 2 : 1;
    if (n + cw > w - 1) break;
    out += t; n += cw;
  }
  return out + '…' + (useColor ? '\x1b[0m' : '');
}

/** Word-wrap an ANSI string. Re-opens active styles on continuation lines. */
export function wrapAnsi(s, width, indent = '') {
  if (width < 10) width = 10;
  const lines = [];
  let line = '', len = 0, active = '';
  const track = (word) => {
    for (const m of word.matchAll(ANSI)) active = m[0] === '\x1b[0m' ? '' : active + m[0];
  };
  const words = s.split(' ');
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    const wl = visLen(w);
    if (len > 0 && len + 1 + wl > width) {
      lines.push(line + (active ? '\x1b[0m' : ''));
      line = indent + active; len = visLen(indent);
    } else if (i > 0 && (len > 0 || line)) { line += ' '; len += 1; }
    line += w; len += wl;
    track(w);
  }
  lines.push(line);
  return lines;
}
