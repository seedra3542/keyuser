import { c, COLOR } from './ui-style.js';

/** Line diff. Returns ops [{t:' '|'-'|'+', text}] */
export function diffLines(a, b) {
  let s = 0;
  while (s < a.length && s < b.length && a[s] === b[s]) s++;
  let ea = a.length, eb = b.length;
  while (ea > s && eb > s && a[ea - 1] === b[eb - 1]) { ea--; eb--; }
  const A = a.slice(s, ea), B = b.slice(s, eb);
  const ops = a.slice(0, s).map((text) => ({ t: ' ', text }));
  if (A.length * B.length > 4_000_000) {
    A.forEach((text) => ops.push({ t: '-', text })); B.forEach((text) => ops.push({ t: '+', text }));
  } else {
    const n = A.length, m = B.length;
    const dp = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--)
      dp[i][j] = A[i] === B[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    let i = 0, j = 0;
    while (i < n && j < m) {
      if (A[i] === B[j]) { ops.push({ t: ' ', text: A[i] }); i++; j++; }
      else if (dp[i + 1][j] >= dp[i][j + 1]) ops.push({ t: '-', text: A[i++] });
      else ops.push({ t: '+', text: B[j++] });
    }
    while (i < n) ops.push({ t: '-', text: A[i++] });
    while (j < m) ops.push({ t: '+', text: B[j++] });
  }
  for (const text of a.slice(ea)) ops.push({ t: ' ', text });
  return ops;
}

export function countChanges(ops) {
  let add = 0, del = 0;
  for (const o of ops) { if (o.t === '+') add++; else if (o.t === '-') del++; }
  return { add, del };
}

const BG_DEL = COLOR ? '\x1b[48;5;52m\x1b[38;5;224m' : '';
const BG_ADD = COLOR ? '\x1b[48;5;22m\x1b[38;5;194m' : '';
const RESET = COLOR ? '\x1b[0m' : '';

/** Render ops as colored, numbered lines with context. */
export function renderDiff(ops, { context = 3, maxLines = 40, indent = '     ' } = {}) {
  let oldNo = 1, newNo = 1;
  const rows = ops.map((o) => {
    const no = o.t === '+' ? newNo : o.t === '-' ? oldNo : newNo;
    if (o.t !== '+') oldNo++;
    if (o.t !== '-') newNo++;
    return { ...o, no };
  });
  const keep = new Array(rows.length).fill(false);
  rows.forEach((r, i) => { if (r.t !== ' ') for (let k = Math.max(0, i - context); k <= Math.min(rows.length - 1, i + context); k++) keep[k] = true; });
  const width = String(Math.max(oldNo, newNo)).length;
  const out = [];
  let gap = false;
  rows.forEach((r, i) => {
    if (!keep[i]) { gap = true; return; }
    if (gap && out.length) out.push(indent + c.dim('⋯'));
    gap = false;
    const num = String(r.no).padStart(width);
    const text = r.text.length > 200 ? r.text.slice(0, 200) + '…' : r.text;
    if (r.t === '+') out.push(indent + c.dim(num) + ' ' + BG_ADD + '+ ' + text + RESET);
    else if (r.t === '-') out.push(indent + c.dim(num) + ' ' + BG_DEL + '- ' + text + RESET);
    else out.push(indent + c.dim(num + '   ' + text));
  });
  if (out.length > maxLines) {
    const more = out.length - maxLines;
    return [...out.slice(0, maxLines), indent + c.dim(`… +${more} more lines`)];
  }
  return out;
}
