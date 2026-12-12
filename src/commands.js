import fs from 'node:fs';
import path from 'node:path';
import { c, ui, fmtTok } from './ui.js';
import { MODES } from './agent.js';
import { MODEL_SUGGESTIONS, PROVIDERS, saveConfig, finalize, detectProvider } from './config.js';
import { listModels } from './providers.js';
import { askLine, select } from './input.js';

const MODE_INFO = {
  manual: 'asks before every edit and command',
  auto: 'edits and runs commands without asking',
  plan: 'read-only: explore and propose a plan',
};

export function modeLine(mode) {
  if (mode === 'auto') return c.accent('⏵⏵ auto mode on') + c.dim(' (shift+tab to cycle)');
  if (mode === 'plan') return c.blue('⏸ plan mode on') + c.dim(' (shift+tab to cycle)');
  return c.dim('manual mode · asks before edits (shift+tab to cycle)');
}

/** Interactive provider / model / key setup. Returns true if saved. */
export async function runSetup(session, { first = false } = {}) {
  const cfg = session.cfg;
  if (first) {
    ui.print(c.accent('✻ ') + c.bold('Welcome to keyuser'));
    ui.print(c.dim('  Let\'s connect a model. Your key is stored in ~/.keyuser/config.json (chmod 600).'));
    ui.print('');
  }
  const model = await askLine({ label: c.accent('Model ') + c.dim(`(e.g. ${MODEL_SUGGESTIONS.slice(0, 3).join(', ')}) `) + '› ', initial: cfg.model || '' });
  if (!model) return false;
  const key = await askLine({ label: c.accent('API key ') + c.dim(cfg.apiKey ? '(enter to keep current) ' : '') + '› ', secret: true });
  if (key === null) return false;
  const apiKey = key || cfg.apiKey;
  if (!apiKey) { ui.err('An API key is required.'); return false; }
  const detected = detectProvider(model, apiKey);
  const names = Object.keys(PROVIDERS);
  const order = [detected, ...names.filter((n) => n !== detected)];
  const pi = await select({
    title: c.bold('Provider ') + c.dim(`(auto-detected: ${PROVIDERS[detected].label})`),
    options: order.map((n, i) => ({ label: PROVIDERS[n].label, hint: i === 0 ? 'detected' : '' })), initial: 0, cancel: -1,
  });
  if (pi < 0) return false;
  const provider = order[pi];
  let baseUrl = provider === 'custom' ? '' : (cfg.provider === provider ? cfg.baseUrl : '');
  if (provider === 'custom') {
    baseUrl = await askLine({ label: c.accent('Base URL ') + c.dim('(e.g. http://localhost:11434/v1) ') + '› ', initial: cfg.baseUrl || '' });
    if (!baseUrl) return false;
  }
  Object.assign(cfg, { model, apiKey, provider, baseUrl: baseUrl || undefined });
  finalize(cfg);
  saveConfig(cfg);
  ui.print(c.green('✓ ') + `Saved. Using ${c.bold(cfg.model)} via ${PROVIDERS[provider].label}.`);
  return true;
}

export function makeCommands(session, app) {
  const cmds = [
    { name: 'help', desc: 'Show commands and shortcuts', run() {
      ui.print(c.bold('Commands'));
      for (const x of cmds) ui.print('  ' + c.accent(('/' + x.name).padEnd(12)) + c.dim(x.desc));
      ui.print('');
      ui.print(c.bold('Shortcuts'));
      const rows = [['@file', 'attach a file or folder to your message'], ['!cmd', 'run a shell command directly'], ['shift+tab', 'cycle manual → auto → plan mode'], ['esc', 'interrupt the agent'], ['\\ + enter', 'newline (also alt+enter)'], ['↑ / ↓', 'prompt history'], ['ctrl+c', 'clear input · twice to exit']];
      for (const [k, d] of rows) ui.print('  ' + c.accent(k.padEnd(12)) + c.dim(d));
      ui.print('');
      ui.print(c.bold('Modes'));
      for (const m of MODES) ui.print('  ' + c.accent(m.padEnd(12)) + c.dim(MODE_INFO[m]));
    } },
    { name: 'clear', alias: ['new', 'reset'], desc: 'Clear conversation history and screen', run() { session.reset(); process.stdout.write('\x1b[2J\x1b[3J\x1b[H'); app.banner(); } },
    { name: 'mode', desc: 'Switch mode: manual, auto or plan', args: MODES.map((m) => ({ value: m, desc: MODE_INFO[m] })), run(a) {
      if (a && MODES.includes(a)) { session.mode = a; ui.print(c.green('✓ ') + `Mode: ${modeLine(a)}`); }
      else { ui.print(`Current mode: ${modeLine(session.mode)}`); ui.note('  Use /mode manual | auto | plan'); }
    } },
    { name: 'model', desc: 'Show or switch the model', args: () => [...new Set([session.cfg.model, ...MODEL_SUGGESTIONS])].map((m) => ({ value: m, desc: m === session.cfg.model ? 'current' : '' })), run(a) {
      if (!a) { ui.print(`Model: ${c.bold(session.cfg.model)} ${c.dim('via ' + PROVIDERS[session.cfg.provider]?.label)}`); return; }
      session.cfg.model = a;
      if (!session.cfg.baseUrl) { const p = detectProvider(a, session.cfg.apiKey); if (PROVIDERS[p].kind !== session.cfg.kind) { session.cfg.provider = p; } }
      finalize(session.cfg); saveConfig(session.cfg);
      ui.print(c.green('✓ ') + `Model set to ${c.bold(a)} ${c.dim('via ' + PROVIDERS[session.cfg.provider]?.label)}`);
    } },
    { name: 'models', desc: 'List models available from your provider', async run() {
      ui.spinner.start('Fetching models');
      try {
        const ids = await listModels(session.cfg, AbortSignal.timeout(15000));
        ui.spinner.stop();
        ids.sort().forEach((id) => ui.print('  ' + (id === session.cfg.model ? c.accent(id + ' ←') : id)));
        ui.note(`  ${ids.length} models · switch with /model <id>`);
      } catch (e) { ui.spinner.stop(); ui.err(`Couldn't list models: ${e.message}`); }
    } },
    { name: 'login', alias: ['setup', 'provider'], desc: 'Change provider, model or API key', async run() { await runSetup(session); } },
    { name: 'key', desc: 'Update just the API key', async run() {
      const k = await askLine({ label: c.accent('New API key › '), secret: true });
      if (!k) return ui.note('Unchanged.');
      session.cfg.apiKey = k; saveConfig(session.cfg); ui.print(c.green('✓ ') + 'API key updated.');
    } },
    { name: 'status', desc: 'Show current setup', run() {
      const cf = session.cfg;
      const row = (k, v) => ui.print('  ' + c.dim(k.padEnd(10)) + v);
      row('model', c.bold(cf.model)); row('provider', PROVIDERS[cf.provider]?.label || cf.provider); row('endpoint', cf.endpoint);
      row('api key', '…' + cf.apiKey.slice(-4)); row('mode', modeLine(session.mode)); row('cwd', session.cwd);
    } },
    { name: 'cost', alias: ['usage'], desc: 'Show token usage this session', run() {
      const u = session.usage;
      ui.print(`  ${c.dim('requests')} ${u.requests}   ${c.dim('input')} ${fmtTok(u.input)} tokens   ${c.dim('output')} ${fmtTok(u.output)} tokens`);
    } },
    { name: 'compact', desc: 'Summarize the conversation to free up context', async run() { await session.compact(); } },
    { name: 'init', desc: 'Create a KEYUSER.md describing this project', run() {
      return { prompt: 'Analyze this codebase (look at the directory layout, package/build files, README and a few key source files) and create a KEYUSER.md in the project root. It should be short and contain: what the project is, how to build/test/run it, the main directories, and any code conventions you can infer. Future sessions will load this file automatically.' };
    } },
    { name: 'exit', alias: ['quit', 'q'], desc: 'Exit keyuser', run() { return { exit: true }; } },
  ];
  return cmds;
}
