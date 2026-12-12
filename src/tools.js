import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { walk, matcher } from './files.js';
import { diffLines, countChanges, renderDiff } from './diff.js';
import { c } from './ui-style.js';

const MAX_OUT = 30000;

export function resolvePath(p, cwd) {
  if (typeof p !== 'string' || !p) throw new Error('path is required');
  if (p === '~' || p.startsWith('~/')) p = path.join(os.homedir(), p.slice(1));
  return path.resolve(cwd, p);
}
export const inside = (abs, cwd) => { const r = path.relative(cwd, abs); return r === '' || (!r.startsWith('..') && !path.isAbsolute(r)); };
export const shown = (abs, cwd) => (inside(abs, cwd) ? path.relative(cwd, abs) || '.' : abs);
const lines = (s) => { if (s === '') return []; const a = s.split('\n'); if (a[a.length - 1] === '') a.pop(); return a; };
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

function clip(s, max = MAX_OUT) {
  if (s.length <= max) return s;
  const head = Math.floor(max * 0.6), tail = max - head;
  return s.slice(0, head) + `\n… [${s.length - max} characters truncated] …\n` + s.slice(-tail);
}

function readText(abs) {
  const buf = fs.readFileSync(abs);
  if (buf.subarray(0, 8000).includes(0)) throw new Error('file looks binary; cannot read as text');
  return buf.toString('utf8');
}

/* ---- edit helpers (shared by preview and run) ---- */
function prepareWrite(args, ctx) {
  const abs = resolvePath(args.path, ctx.cwd);
  if (typeof args.content !== 'string') return { error: 'content must be a string' };
  let old = null;
  if (fs.existsSync(abs)) {
    if (fs.statSync(abs).isDirectory()) return { error: `${args.path} is a directory` };
    if (!ctx.readFiles.has(abs)) return { error: `File ${args.path} already exists. Read it with read_file first, then use edit_file (or write_file to overwrite).` };
    const mt = fs.statSync(abs).mtimeMs;
    if (ctx.readFiles.get(abs) !== mt) return { error: `${args.path} changed since you last read it. Read it again before overwriting.` };
    old = readText(abs);
  }
  return { abs, old, next: args.content };
}

function prepareEdit(args, ctx) {
  const abs = resolvePath(args.path, ctx.cwd);
  let { old_string: o, new_string: n } = args;
  if (typeof o !== 'string' || typeof n !== 'string') return { error: 'old_string and new_string must be strings' };
  if (!fs.existsSync(abs)) {
    if (o === '') return { abs, old: null, next: n };
    return { error: `File not found: ${args.path}` };
  }
  if (fs.statSync(abs).isDirectory()) return { error: `${args.path} is a directory` };
  if (!ctx.readFiles.has(abs)) return { error: `You must read ${args.path} with read_file before editing it.` };
  const st = fs.statSync(abs);
  if (ctx.readFiles.get(abs) !== st.mtimeMs) return { error: `${args.path} changed since you last read it. Read it again before editing.` };
  const old = readText(abs);
  if (o === n) return { error: 'old_string and new_string are identical.' };
  if (o === '') return { error: 'old_string is empty but the file exists. Provide the text to replace.' };
  if (old.includes('\r\n') && !o.includes('\r\n')) { o = o.replace(/\n/g, '\r\n'); n = n.replace(/\n/g, '\r\n'); }
  const count = old.split(o).length - 1;
  if (count === 0) return { error: `old_string not found in ${args.path}. It must match exactly, including whitespace and indentation. Re-read the file and try again.` };
  if (count > 1 && !args.replace_all) return { error: `old_string appears ${count} times in ${args.path}. Add surrounding context to make it unique, or set replace_all=true.` };
  const next = args.replace_all ? old.split(o).join(n) : old.replace(o, () => n);
  return { abs, old, next };
}

function applyWrite(p, ctx, verbWhenNew) {
  fs.mkdirSync(path.dirname(p.abs), { recursive: true });
  fs.writeFileSync(p.abs, p.next);
  ctx.readFiles.set(p.abs, fs.statSync(p.abs).mtimeMs);
  const a = p.old === null ? [] : lines(p.old), b = lines(p.next);
  const ops = diffLines(a, b);
  const { add, del } = countChanges(ops);
  const rel = shown(p.abs, ctx.cwd);
  let summary;
  if (p.old === null) summary = `${verbWhenNew} ${rel} (${plural(b.length, 'line')})`;
  else summary = `Updated ${rel} with ${plural(add, 'addition')} and ${plural(del, 'removal')}`;
  return {
    content: p.old === null ? `Created ${rel}` : `Updated ${rel}`,
    summary,
    extra: p.old === null ? previewNew(b) : renderDiff(ops),
  };
}
function previewNew(b) {
  const ops = b.slice(0, 14).map((text) => ({ t: '+', text }));
  const r = renderDiff(ops, { maxLines: 14 });
  if (b.length > 14) r.push('     ' + c.dim('… +' + (b.length - 14) + ' more lines'));
  return r;
}
function previewWrite(p) {
  if (p.old === null) return previewNew(lines(p.next));
  return renderDiff(diffLines(lines(p.old), lines(p.next)));
}

export const DANGEROUS = [
  /\brm\s+(-[a-z]*\s+)*-[a-z]*[rf][a-z]*\s+(-[a-z]+\s+)*(\/\*?|~\/?\*?|\$HOME|\*)(\s|$)/i,
  /\bmkfs\b/, /\bdd\s+[^|;]*of=\/dev\//, />\s*\/dev\/(sd|nvme|disk)/, /:\(\)\s*\{.*\};\s*:/,
  /\bgit\s+push\b[^|;&]*(--force\b|-f\b)/, /\bgit\s+reset\s+--hard\b/, /\bgit\s+clean\s+-[a-z]*f/,
  /\b(shutdown|reboot|halt)\b/, /\bchmod\s+-R\s+[0-7]*\s+\//, /\bsudo\b/,
  /\b(curl|wget)\b[^|;]*\|\s*(sudo\s+)?(ba|z|da)?sh\b/,
];
export const isDangerous = (cmd) => DANGEROUS.some((r) => r.test(cmd));
const SAFE_CMD = /^(ls|pwd|cat|head|tail|wc|echo|date|whoami|which|file|stat|du|df|tree|git (status|diff|log|branch|show|remote -v)|node -v|node --version|npm -v|python3? --version)(\s|$)/;
export const isReadOnlyCommand = (cmd) => SAFE_CMD.test(cmd.trim()) && !/[;&|><`$(]/.test(cmd.replace(/\|\s*(head|tail|wc|grep)[^|;&<>]*/g, ''));

export function commandPrefix(cmd) {
  const t = cmd.trim().split(/\s+/);
  return t.slice(0, /^(npm|npx|yarn|pnpm|git|docker|cargo|go|pip|python3?|node|make)$/.test(t[0]) && t[1] && !t[1].startsWith('-') ? 2 : 1).join(' ');
}
export const hasChain = (cmd) => /[;&|`\n]|\$\(/.test(cmd);

function runBash(cmd, ctx, timeout) {
  return new Promise((resolve) => {
    const win = process.platform === 'win32';
    const child = spawn(win ? cmd : 'bash', win ? [] : ['-c', cmd], {
      cwd: ctx.cwd, shell: win, stdio: ['ignore', 'pipe', 'pipe'], detached: !win,
      env: { ...process.env, PAGER: 'cat', GIT_PAGER: 'cat', GIT_TERMINAL_PROMPT: '0', CI: process.env.CI || '1', FORCE_COLOR: '0' },
    });
    let output = '', done = false, killedBy = null;
    const kill = () => { try { win ? child.kill() : process.kill(-child.pid, 'SIGKILL'); } catch { try { child.kill('SIGKILL'); } catch {} } };
    const onData = (d) => {
      output += d.toString();
      if (output.length > 4_000_000) output = output.slice(-2_000_000);
      const last = output.trimEnd().split('\n').pop();
      ctx.onProgress?.(last);
    };
    child.stdout.on('data', onData); child.stderr.on('data', onData);
    const timer = setTimeout(() => { killedBy = 'timeout'; kill(); }, timeout);
    const onAbort = () => { killedBy = 'abort'; kill(); };
    ctx.signal?.addEventListener('abort', onAbort, { once: true });
    const finish = (code) => {
      if (done) return; done = true;
      clearTimeout(timer); ctx.signal?.removeEventListener('abort', onAbort);
      resolve({ output, code, killedBy });
    };
    child.on('error', (e) => { output += `\n${e.message}`; finish(127); });
    child.on('close', (code) => finish(code));
  });
}

export const TOOLS = [
  {
    name: 'read_file', kind: 'read', label: 'Read',
    description: 'Read a text file from disk. Returns numbered lines (cat -n style). Use offset/limit for large files. Always read a file before editing it.',
    parameters: { type: 'object', properties: { path: { type: 'string', description: 'File path (relative to the project dir or absolute)' }, offset: { type: 'integer', description: '1-based line to start at' }, limit: { type: 'integer', description: 'Max lines to return (default 2000)' } }, required: ['path'] },
    target: (a) => a.path,
    async run(a, ctx) {
      const abs = resolvePath(a.path, ctx.cwd);
      if (!fs.existsSync(abs)) return { isError: true, content: `File not found: ${a.path}`, summary: 'File not found' };
      const st = fs.statSync(abs);
      if (st.isDirectory()) return { isError: true, content: `${a.path} is a directory. Use list_dir.`, summary: 'Is a directory' };
      if (st.size > 20_000_000) return { isError: true, content: 'File too large (>20MB)', summary: 'File too large' };
      const text = readText(abs);
      ctx.readFiles.set(abs, st.mtimeMs);
      if (text === '') return { content: '(file is empty)', summary: 'Read 0 lines' };
      const all = text.split('\n');
      const start = Math.max(1, a.offset || 1), limit = a.limit || 2000;
      const slice = all.slice(start - 1, start - 1 + limit);
      const body = slice.map((l, i) => `${String(start + i).padStart(6)}\t${l.length > 2000 ? l.slice(0, 2000) + '…' : l}`).join('\n');
      const more = all.length - (start - 1 + slice.length);
      return { content: body + (more > 0 ? `\n… (${more} more lines; use offset/limit to read further)` : ''), summary: `Read ${plural(slice.length, 'line')}${more > 0 ? ` (of ${all.length})` : ''}` };
    },
  },
  {
    name: 'write_file', kind: 'edit', label: 'Write',
    description: 'Create a new file or completely overwrite an existing one (existing files must be read first). Prefer edit_file for modifying existing files.',
    parameters: { type: 'object', properties: { path: { type: 'string' }, content: { type: 'string', description: 'Full file contents' } }, required: ['path', 'content'] },
    target: (a) => a.path,
    plan(a, ctx) { const p = prepareWrite(a, ctx); return p.error ? { error: p.error } : { abs: p.abs, preview: previewWrite(p), verb: p.old === null ? 'create' : 'overwrite' }; },
    async run(a, ctx) { const p = prepareWrite(a, ctx); if (p.error) return { isError: true, content: p.error, summary: p.error }; return applyWrite(p, ctx, 'Wrote'); },
  },
  {
    name: 'edit_file', kind: 'edit', label: 'Update',
    description: 'Replace an exact string in a file. old_string must match exactly once (unless replace_all). The file must have been read first. To create a file, use write_file.',
    parameters: { type: 'object', properties: { path: { type: 'string' }, old_string: { type: 'string', description: 'Exact text to replace' }, new_string: { type: 'string', description: 'Replacement text' }, replace_all: { type: 'boolean', description: 'Replace every occurrence' } }, required: ['path', 'old_string', 'new_string'] },
    target: (a) => a.path,
    plan(a, ctx) { const p = prepareEdit(a, ctx); return p.error ? { error: p.error } : { abs: p.abs, preview: previewWrite(p), verb: 'edit' }; },
    async run(a, ctx) { const p = prepareEdit(a, ctx); if (p.error) return { isError: true, content: p.error, summary: p.error }; return applyWrite(p, ctx, 'Created'); },
  },
  {
    name: 'list_dir', kind: 'read', label: 'List',
    description: 'List files and directories in a directory (non-recursive).',
    parameters: { type: 'object', properties: { path: { type: 'string', description: 'Directory (default: project dir)' } } },
    target: (a) => a.path || '.',
    async run(a, ctx) {
      const abs = resolvePath(a.path || '.', ctx.cwd);
      if (!fs.existsSync(abs)) return { isError: true, content: `Not found: ${a.path}`, summary: 'Not found' };
      if (!fs.statSync(abs).isDirectory()) return { isError: true, content: `${a.path} is not a directory`, summary: 'Not a directory' };
      const ents = fs.readdirSync(abs, { withFileTypes: true }).filter((e) => e.name !== '.git')
        .sort((x, y) => Number(y.isDirectory()) - Number(x.isDirectory()) || x.name.localeCompare(y.name));
      const body = ents.slice(0, 500).map((e) => (e.isDirectory() ? e.name + '/' : e.name)).join('\n');
      return { content: body || '(empty directory)', summary: `Listed ${ents.length} ${ents.length === 1 ? 'entry' : 'entries'}` };
    },
  },
  {
    name: 'glob', kind: 'read', label: 'Glob',
    description: 'Find files by glob pattern (e.g. "**/*.ts", "src/**/*.test.js", "*.md"). Sorted by most recently modified.',
    parameters: { type: 'object', properties: { pattern: { type: 'string' }, path: { type: 'string', description: 'Directory to search (default: project dir)' } }, required: ['pattern'] },
    target: (a) => a.pattern,
    async run(a, ctx) {
      const root = resolvePath(a.path || '.', ctx.cwd);
      if (!fs.existsSync(root)) return { isError: true, content: `Not found: ${a.path}`, summary: 'Not found' };
      const m = matcher(a.pattern);
      const hits = walk(root).filter((f) => m(f.rel)).map((f) => { let t = 0; try { t = fs.statSync(path.join(root, f.rel)).mtimeMs; } catch {} return [f.rel, t]; });
      hits.sort((x, y) => y[1] - x[1]);
      const list = hits.slice(0, 200).map((h) => h[0]);
      return { content: list.length ? list.join('\n') + (hits.length > 200 ? `\n… ${hits.length - 200} more` : '') : 'No files matched.', summary: `Found ${plural(hits.length, 'file')}` };
    },
  },
  {
    name: 'grep', kind: 'read', label: 'Search',
    description: 'Search file contents with a JavaScript regular expression. Returns file:line:text matches (max 200). Use "glob" to restrict files, output="files" to list only file names.',
    parameters: { type: 'object', properties: { pattern: { type: 'string', description: 'Regex to search for' }, path: { type: 'string', description: 'File or directory (default: project dir)' }, glob: { type: 'string', description: 'Only search files matching this glob' }, case_insensitive: { type: 'boolean' }, output: { type: 'string', enum: ['content', 'files'] } }, required: ['pattern'] },
    target: (a) => a.pattern,
    async run(a, ctx) {
      let re;
      try { re = new RegExp(a.pattern, a.case_insensitive ? 'i' : ''); } catch (e) { return { isError: true, content: `Invalid regex: ${e.message}`, summary: 'Invalid regex' }; }
      const root = resolvePath(a.path || '.', ctx.cwd);
      if (!fs.existsSync(root)) return { isError: true, content: `Not found: ${a.path}`, summary: 'Not found' };
      const isFile = fs.statSync(root).isFile();
      const files = isFile ? [{ rel: path.basename(root) }] : walk(root, { max: 50000 });
      const gm = a.glob ? matcher(a.glob) : null;
      const res = [], seen = new Set();
      let matches = 0;
      for (const f of files) {
        if (gm && !gm(f.rel)) continue;
        const p = isFile ? root : path.join(root, f.rel);
        let text;
        try { const st = fs.statSync(p); if (st.size > 2_000_000) continue; const buf = fs.readFileSync(p); if (buf.subarray(0, 4000).includes(0)) continue; text = buf.toString('utf8'); } catch { continue; }
        const ls = text.split('\n');
        for (let i = 0; i < ls.length; i++) {
          if (re.test(ls[i])) {
            matches++; seen.add(f.rel);
            if (a.output !== 'files' && res.length < 200) res.push(`${f.rel}:${i + 1}:${ls[i].length > 300 ? ls[i].slice(0, 300) + '…' : ls[i]}`);
            if (a.output === 'files') break;
          }
        }
        if (matches > 5000) break;
      }
      const content = a.output === 'files' ? [...seen].slice(0, 300).join('\n') : res.join('\n') + (matches > res.length ? `\n… ${matches - res.length} more matches` : '');
      return { content: content || 'No matches found.', summary: a.output === 'files' ? `Found ${plural(seen.size, 'file')}` : `Found ${plural(matches, 'match')} in ${plural(seen.size, 'file')}`.replace('matchs', 'matches') };
    },
  },
  {
    name: 'bash', kind: 'exec', label: 'Bash',
    description: 'Run a shell command in the project directory and return combined stdout/stderr. Each call starts a fresh shell (cd does not persist). Non-interactive only; default timeout 120s. Use for builds, tests, git, installs, etc.',
    parameters: { type: 'object', properties: { command: { type: 'string' }, timeout: { type: 'integer', description: 'Timeout in ms (max 600000)' }, description: { type: 'string', description: 'Short description of what the command does' } }, required: ['command'] },
    target: (a) => (a.command || '').split('\n')[0].slice(0, 120) + ((a.command || '').includes('\n') ? ' …' : ''),
    async run(a, ctx) {
      if (typeof a.command !== 'string' || !a.command.trim()) return { isError: true, content: 'command is required', summary: 'No command' };
      const { output, code, killedBy } = await runBash(a.command, ctx, Math.min(a.timeout || 120000, 600000));
      let content = clip(output.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '')).trimEnd();
      let isError = false, summary;
      if (killedBy === 'timeout') { content += `\n[command timed out]`; isError = true; summary = 'Timed out'; }
      else if (killedBy === 'abort') { content += `\n[command interrupted]`; isError = true; summary = 'Interrupted'; }
      else if (code !== 0) { content += `\n[exit code ${code}]`; isError = true; summary = `Exit code ${code}`; }
      const outLines = output.trimEnd() ? output.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '').trimEnd().split('\n') : [];
      const extra = outLines.slice(0, 8).map((l) => '     ' + (l.length > 160 ? l.slice(0, 160) + '…' : l));
      if (outLines.length > 8) extra.push('     ' + c.dim(`… +${outLines.length - 8} lines`));
      return { content: content || '(no output)', isError, summary: summary || (outLines.length ? undefined : '(no output)'), extra, bashOutput: true };
    },
  },
];

export const toolByName = (n) => TOOLS.find((t) => t.name === n);
