import fs from 'node:fs';
import path from 'node:path';

export const SKIP_DIRS = new Set(['node_modules', '.git', '.hg', '.svn', '__pycache__', '.venv', 'venv', '.next', '.cache', 'target']);
export const COMPLETE_SKIP = new Set([...SKIP_DIRS, 'dist', 'build', 'coverage', '.idea', '.vscode', '.turbo']);

/** Breadth-first walk. Returns [{rel, dir}] with forward-slash relative paths. */
export function walk(root, { skip = SKIP_DIRS, max = 20000, maxDepth = 12, dirs = false } = {}) {
  const out = [];
  const queue = [['', 0]];
  while (queue.length && out.length < max) {
    const [rel, depth] = queue.shift();
    let ents;
    try { ents = fs.readdirSync(path.join(root, rel), { withFileTypes: true }); } catch { continue; }
    ents.sort((a, b) => a.name.localeCompare(b.name));
    for (const e of ents) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (skip.has(e.name)) continue;
        if (dirs) out.push({ rel: r, dir: true });
        if (depth < maxDepth) queue.push([r, depth + 1]);
      } else if (e.isFile() || e.isSymbolicLink()) {
        out.push({ rel: r, dir: false });
      }
      if (out.length >= max) break;
    }
  }
  return out;
}

export function globToRegex(glob) {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const ch = glob[i];
    if (ch === '*') {
      if (glob[i + 1] === '*') {
        if (glob[i + 2] === '/') { re += '(?:.*/)?'; i += 2; } else { re += '.*'; i += 1; }
      } else re += '[^/]*';
    } else if (ch === '?') re += '[^/]';
    else if (ch === '{') {
      const end = glob.indexOf('}', i);
      if (end > i) { re += '(?:' + glob.slice(i + 1, end).split(',').map(escapeRe).join('|') + ')'; i = end; }
      else re += '\\{';
    } else re += escapeRe(ch);
  }
  return new RegExp('^' + re + '$');
}
const escapeRe = (s) => s.replace(/[.+^${}()|[\]\\]/g, '\\$&');

/** Pattern without a slash matches the basename anywhere (like `*.js`). */
export function matcher(pattern) {
  const hasSlash = pattern.includes('/');
  const re = globToRegex(hasSlash ? pattern.replace(/^\.\//, '') : pattern);
  return hasSlash ? (rel) => re.test(rel) : (rel) => re.test(rel.slice(rel.lastIndexOf('/') + 1));
}

let cache = { root: null, at: 0, list: [] };
/** Entries for @file completion, cached for a few seconds. */
export function completionEntries(root) {
  if (cache.root !== root || Date.now() - cache.at > 5000) {
    cache = { root, at: Date.now(), list: walk(root, { skip: COMPLETE_SKIP, dirs: true, max: 8000, maxDepth: 8 }) };
  }
  return cache.list;
}

export function suggestFiles(root, query, limit = 50) {
  const q = query.toLowerCase();
  const scored = [];
  for (const e of completionEntries(root)) {
    const rel = e.dir ? e.rel + '/' : e.rel;
    const low = rel.toLowerCase();
    const base = low.slice(low.lastIndexOf('/', low.length - 2) + 1);
    let score;
    if (!q) score = e.rel.includes('/') ? 5 : 0;
    else if (low.startsWith(q)) score = 0;
    else if (base.startsWith(q)) score = 1;
    else if (low.includes(q)) score = 2;
    else if (subseq(low, q)) score = 3;
    else continue;
    scored.push([score, rel.length, rel, e.dir]);
  }
  scored.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  return scored.slice(0, limit).map(([, , rel, dir]) => ({ path: rel, dir }));
}
function subseq(s, q) { let i = 0; for (const ch of s) if (ch === q[i] && ++i === q.length) return true; return !q.length; }
