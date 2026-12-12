import { toolByName } from './tools.js';
import { ui, c } from './ui.js';

/** `!command` — run directly (no model), still shows output. */
export async function runBashDirect(cmd, session) {
  if (!cmd) return ui.note('Usage: !<shell command>');
  const ac = new AbortController();
  const ctx = { cwd: session.cwd, readFiles: session.readFiles, signal: ac.signal };
  const r = await toolByName('bash').run({ command: cmd }, ctx);
  const out = r.content === '(no output)' ? '' : r.content;
  if (out) ui.print(out.split('\n').map((l) => '  ' + l).join('\n'));
  else ui.print(c.dim('  (no output)'));
}
