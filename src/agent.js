import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { streamChat, ApiError } from './providers.js';
import { TOOLS, toolByName, resolvePath, inside, shown, isDangerous, isReadOnlyCommand, commandPrefix, hasChain } from './tools.js';
import { ui, c, MdStream, trunc, cols } from './ui.js';
import { keys } from './keys.js';
import { select } from './input.js';

export const MODES = ['manual', 'auto', 'plan'];

function projectMemory(cwd) {
  let out = '';
  for (const f of ['KEYUSER.md', 'CLAUDE.md', 'AGENTS.md']) {
    try { out += `\n\n# Project instructions (${f})\n${fs.readFileSync(path.join(cwd, f), 'utf8').slice(0, 20000)}`; } catch {}
  }
  return out;
}

export function buildSystemPrompt(cwd) {
  const git = fs.existsSync(path.join(cwd, '.git'));
  return `You are keyuser, an interactive command-line coding agent. You help the user with software engineering tasks inside their project directory by reading, searching, creating and editing files and running shell commands with the tools provided.

# Style
- Be concise and direct; your output is shown in a terminal. Markdown is rendered. No emojis unless asked.
- Do the work, then give a short summary of what you changed. Don't narrate every step or repeat file contents back.
- When referencing code use the form path:line.

# Working with code
- Explore before changing: use glob, grep, list_dir and read_file rather than guessing paths or contents.
- ALWAYS read a file with read_file before editing or overwriting it. Prefer edit_file for changes to existing files; use write_file only for new files or full rewrites.
- Match the surrounding code's conventions, libraries and style. Don't add comments, files or abstractions that weren't asked for.
- After making changes, verify them when practical (run the tests, build, linter or the program itself).
- Make independent tool calls in the same turn when possible.
- Paths may be relative to the working directory. Each bash call runs in a fresh shell, so don't rely on cd or exported variables persisting. Never run interactive commands.

# Permissions
- The user may run you in "manual" mode (they approve each edit/command), "auto" mode (everything runs without asking), or "plan" mode (read-only: you may only explore and must present a plan).
- If a tool call is denied, do not retry the same action. Briefly say what you'd like to do and ask how to proceed.

# Environment
- Working directory: ${cwd}
- Git repository: ${git ? 'yes' : 'no'}
- Platform: ${process.platform} (${os.release()}), shell: bash
- Today's date: ${new Date().toISOString().slice(0, 10)}${projectMemory(cwd)}`;
}

const sleep = (ms, signal) => new Promise((res) => { const t = setTimeout(res, ms); signal?.addEventListener('abort', () => { clearTimeout(t); res(); }, { once: true }); });

export class Session {
  constructor(cfg, cwd) {
    this.cfg = cfg; this.cwd = cwd;
    this.messages = [];
    this.usage = { input: 0, output: 0, requests: 0 };
    this.readFiles = new Map();
    this.allowEdits = false; this.allowOutside = false;
    this.allowedCmds = new Set();
    this.mode = cfg.mode || 'manual';
    this.interactive = !!process.stdin.isTTY;
  }
  get mode() { return this._mode; }
  set mode(m) { this._mode = m; this.cfg.mode = m; }
  cycleMode() { this.mode = MODES[(MODES.indexOf(this.mode) + 1) % MODES.length]; return this.mode; }
  reset() { this.messages = []; this.readFiles.clear(); this.allowEdits = false; this.allowOutside = false; this.allowedCmds.clear(); }

  /* ---------- request with retry ---------- */
  async request(signal, tools = TOOLS, extra = {}) {
    const spinner = ui.spinner;
    let md = null;
    const onText = (t) => { if (!md) md = new MdStream(); md.push(t); };
    for (let attempt = 0; ; attempt++) {
      try {
        spinner.start();
        this.prune();
        const res = await streamChat(this.cfg, {
          system: buildSystemPrompt(this.cwd), messages: this.messages, tools, signal,
          onText: extra.silent ? undefined : onText, onProgress: (n) => spinner.addTokens(n / 4),
        });
        md?.end();
        this.usage.input += res.usage.input; this.usage.output += res.usage.output; this.usage.requests++;
        spinner.stop();
        return res;
      } catch (e) {
        md?.end(); spinner.stop();
        if (signal.aborted || e.name === 'AbortError') throw Object.assign(new Error('aborted'), { aborted: true });
        const retriable = e instanceof ApiError ? e.retriable : false;
        if (retriable && attempt < 3) {
          const wait = e.retryAfter ? e.retryAfter * 1000 : 1000 * 2 ** attempt;
          ui.note(`  ${e.message.split('\n')[0]} — retrying in ${Math.round(wait / 1000)}s (${attempt + 1}/3)…`);
          await sleep(wait, signal);
          if (signal.aborted) throw Object.assign(new Error('aborted'), { aborted: true });
          md = null;
          continue;
        }
        throw e;
      }
    }
  }

  /** Shrink old tool output when the conversation gets large. */
  prune() {
    const est = JSON.stringify(this.messages).length / 4;
    if (est < 120000) return;
    const keep = this.messages.length - 8;
    this.messages.forEach((m, i) => {
      if (i >= keep) return;
      for (const b of m.content) if (b.type === 'tool_result' && String(b.content).length > 300) b.content = String(b.content).slice(0, 200) + '\n[older output trimmed to save context]';
    });
  }

  /* ---------- main loop ---------- */
  async run(userText) {
    this.messages.push({ role: 'user', content: [{ type: 'text', text: userText }] });
    const ac = new AbortController();
    this.ac = ac;
    const handler = (k) => {
      if (k.name === 'escape' || (k.ctrl && k.name === 'c')) { if (!ac.signal.aborted) ac.abort(); }
      else if (k.name === 'shifttab') ui.note(`  mode → ${this.cycleMode()}`);
    };
    keys.push(handler);
    try {
      for (let turn = 0; turn < 100; turn++) {
        const res = await this.request(ac.signal);
        const assistant = { role: 'assistant', content: res.content.length ? res.content : [{ type: 'text', text: '(no response)' }] };
        this.messages.push(assistant);
        if (res.stopReason === 'max_tokens') ui.print(c.yellow('⚠ ') + c.dim('Response was cut off by the output token limit.'));
        const uses = res.content.filter((b) => b.type === 'tool_use');
        if (!uses.length) break;
        const results = [];
        for (const tu of uses) {
          if (ac.signal.aborted) { results.push({ type: 'tool_result', tool_use_id: tu.id, content: 'Interrupted by user before running.', is_error: true }); continue; }
          results.push(await this.execTool(tu, ac.signal));
        }
        this.messages.push({ role: 'user', content: results });
        if (ac.signal.aborted) throw Object.assign(new Error('aborted'), { aborted: true });
        if (turn === 99) ui.print(c.yellow('⚠ ') + c.dim('Stopped after 100 steps. Say "continue" to keep going.'));
      }
    } catch (e) {
      if (e.aborted) {
        ui.print(c.dim('  ⎿  ') + c.red('Interrupted by user'));
        this.messages.push({ role: 'user', content: [{ type: 'text', text: '[Request interrupted by user]' }] });
      } else {
        ui.err(e.message || String(e));
        if (e instanceof ApiError && [401, 403].includes(e.status)) ui.note('  Check your API key and model with /login');
        if (e instanceof ApiError && e.status === 404) ui.note('  Model or endpoint not found. Try /models or /login');
        this.rollbackFailedTurn();
      }
    } finally {
      keys.pop(handler);
      ui.spinner.stop();
      this.ac = null;
    }
  }

  rollbackFailedTurn() {
    // Remove a trailing user message with no assistant reply so history stays valid.
    const last = this.messages[this.messages.length - 1];
    if (last?.role === 'user' && last.content.every((b) => b.type === 'text')) this.messages.pop();
  }

  async compact() {
    if (this.messages.length < 2) return ui.note('Nothing to compact.');
    const ac = new AbortController();
    const h = (k) => { if (k.name === 'escape' || (k.ctrl && k.name === 'c')) ac.abort(); };
    keys.push(h);
    const saved = this.messages;
    try {
      this.messages = [...saved, { role: 'user', content: [{ type: 'text', text: 'Summarize our conversation so far so work can continue from the summary alone: the user\'s goals, key decisions, files read/changed (with paths), commands run and their outcomes, current state, and next steps. Be thorough but compact.' }] }];
      ui.spinner.start('Compacting');
      let text = '';
      const res = await streamChat(this.cfg, { system: buildSystemPrompt(this.cwd), messages: this.messages, tools: [], signal: ac.signal, onProgress: (n) => ui.spinner.addTokens(n / 4) });
      ui.spinner.stop();
      text = res.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
      this.usage.input += res.usage.input; this.usage.output += res.usage.output;
      this.messages = [{ role: 'user', content: [{ type: 'text', text: `Summary of the conversation so far:\n\n${text}\n\nContinue from here.` }] }, { role: 'assistant', content: [{ type: 'text', text: 'Understood. I have the context from the summary and will continue from there.' }] }];
      ui.print(c.green('✓ ') + `Conversation compacted (${text.length} characters of summary).`);
    } catch (e) {
      this.messages = saved;
      ui.spinner.stop();
      if (!(e.name === 'AbortError')) ui.err(e.message); else ui.note('Compact cancelled.');
    } finally { keys.pop(h); }
  }

  /* ---------- tools ---------- */
  async ask(title, options) {
    if (!this.interactive) return options.length - 1;
    const i = await select({ title, options, cancel: options.length - 1 });
    return i;
  }

  /** Returns null if allowed, or a string reason if denied. */
  async authorize(tool, args, plan) {
    const mode = this.mode;
    const target = tool.target(args);
    const rel = (p) => shown(p, this.cwd);
    if (tool.kind === 'read') {
      let abs; try { abs = resolvePath(args.path || '.', this.cwd); } catch { return null; }
      if (tool.name === 'glob' && !args.path) return null;
      if (!inside(abs, this.cwd) && mode !== 'auto' && !this.allowOutside) {
        const i = await this.ask(c.bold(`Allow reading outside the project? `) + c.dim(abs), [{ label: 'Yes' }, { label: 'Yes, and don\'t ask again this session' }, { label: 'No' }]);
        if (i === 0) return null;
        if (i === 1) { this.allowOutside = true; return null; }
        return 'User denied access to files outside the project directory.';
      }
      return null;
    }
    if (mode === 'plan') {
      if (tool.kind === 'exec' && isReadOnlyCommand(args.command || '')) return null;
      return 'Plan mode is active: only read-only exploration is allowed. Do not modify anything. Finish exploring, present your plan to the user, and wait for them to switch out of plan mode (shift+tab).';
    }
    if (tool.kind === 'edit') {
      const abs = plan.abs;
      const outside = !inside(abs, this.cwd);
      if (mode === 'auto' && !outside) return null;
      if (mode === 'manual' && this.allowEdits && !outside) return null;
      const q = plan.verb === 'create' ? `Do you want to create ${c.bold(rel(abs))}?` : `Do you want to make this edit to ${c.bold(rel(abs))}?`;
      const opts = [{ label: 'Yes' }, { label: outside ? 'Yes (just this once — file is outside the project)' : 'Yes, allow all edits during this session', hint: '(shift+tab → auto)' }, { label: 'No, and tell keyuser what to do differently', hint: '(esc)' }];
      if (outside) opts.splice(1, 1);
      const i = await this.ask((outside ? c.yellow('⚠ Outside project directory. ') : '') + q, opts);
      if (i === 0) return null;
      if (i === 1 && !outside) { this.allowEdits = true; return null; }
      return 'User denied permission to make this change. Do not retry it; ask the user how they would like to proceed.';
    }
    if (tool.kind === 'exec') {
      const cmd = args.command || '';
      const danger = isDangerous(cmd);
      if (mode === 'auto' && !danger) return null;
      if (mode === 'manual' && !danger) {
        if (isReadOnlyCommand(cmd)) return null;
        if (!hasChain(cmd) && [...this.allowedCmds].some((p) => cmd === p || cmd.startsWith(p + ' '))) return null;
      }
      const prefix = commandPrefix(cmd);
      const opts = [{ label: 'Yes' }];
      const canRemember = !danger && !hasChain(cmd);
      if (canRemember) opts.push({ label: `Yes, and don't ask again for ${c.bold(prefix)} commands` });
      opts.push({ label: 'No, and tell keyuser what to do differently', hint: '(esc)' });
      const i = await this.ask((danger ? c.red('⚠ Potentially destructive command. ') : '') + c.bold('Do you want to run this command?'), opts);
      if (i === 0) return null;
      if (canRemember && i === 1) { this.allowedCmds.add(prefix); return null; }
      return 'User denied permission to run this command. Do not retry it; ask the user how they would like to proceed.';
    }
    return null;
  }

  async execTool(tu, signal) {
    const tool = toolByName(tu.name);
    const args = tu.input || {};
    const result = (content, isError = false) => ({ type: 'tool_result', tool_use_id: tu.id, content, ...(isError ? { is_error: true } : {}) });
    if (!tool) { ui.print(c.red('● ') + `${tu.name}`); ui.print(c.dim('  ⎿  ') + c.red('Unknown tool')); return result(`Unknown tool: ${tu.name}`, true); }
    if (args.__parse_error !== undefined) return result('Tool arguments were not valid JSON. Retry with valid arguments.', true);

    let target = '';
    try { target = tool.target(args) || ''; if (['read_file', 'write_file', 'edit_file', 'list_dir'].includes(tool.name)) { const abs = resolvePath(args.path || '.', this.cwd); target = shown(abs, this.cwd); } } catch {}
    const header = `${c.bold(tool.label)}${c.dim('(')}${trunc(target, cols() - 20)}${c.dim(')')}`;
    ui.print(c.green('● ') + header);

    const ctx = { cwd: this.cwd, readFiles: this.readFiles, signal, onProgress: (l) => ui.spinner.setLabel(trunc(l || 'Running', 50)) };
    let plan = null;
    try {
      if (tool.plan) {
        plan = tool.plan(args, ctx);
        if (plan.error) { ui.print(c.dim('  ⎿  ') + c.red(trunc(plan.error, cols() - 8))); return result(plan.error, true); }
        for (const l of plan.preview) ui.print(l);
      }
      const denied = await this.authorize(tool, args, plan);
      if (denied) { ui.print(c.dim('  ⎿  ') + c.yellow(this.mode === 'plan' ? 'Blocked by plan mode' : 'User rejected this action')); return result(denied, true); }
      if (signal.aborted) return result('Interrupted by user before running.', true);
      if (tool.kind === 'exec') ui.spinner.start('Running');
      const r = await tool.run(args, ctx);
      ui.spinner.stop();
      const sum = signal.aborted && tool.kind === 'exec' ? null : r.summary;
      if (sum) ui.print(c.dim('  ⎿  ') + (r.isError ? c.red(sum) : c.dim(sum)));
      else if (r.isError && !signal.aborted) ui.print(c.dim('  ⎿  ') + c.red('Failed'));
      if (r.extra?.length && !plan) for (const l of r.extra) ui.print(r.isError ? c.red(l) : c.dim(l));
      if (r.extra?.length && plan && !r.isError) { /* diff already shown before approval */ }
      return result(r.content, r.isError);
    } catch (e) {
      ui.spinner.stop();
      ui.print(c.dim('  ⎿  ') + c.red(trunc(e.message, cols() - 8)));
      return result(`Error: ${e.message}`, true);
    }
  }
}
