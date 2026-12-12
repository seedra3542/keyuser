import fs from 'node:fs';
import path from 'node:path';
import { keys } from './keys.js';
import { ui, c, banner, cols, trunc, visLen, setTitle, EXAMPLES } from './ui.js';
import { loadConfig, resolveConfig, PROVIDERS } from './config.js';
import { Session } from './agent.js';
import { readPrompt, loadHistory, saveHistory } from './input.js';
import { makeCommands, runSetup, modeLine } from './commands.js';
import { runBashDirect } from './shell.js';

const VERSION = '1.0.0';

const HELP = `keyuser ${VERSION} — a Claude Code-style coding agent that runs on your own API key

Usage
  keyuser [options] [prompt]
  echo "prompt" | keyuser --mode auto

Options
  -m, --model <id>      Model to use (e.g. claude-sonnet-4-5, gpt-4.1)
      --mode <mode>     manual (default) | auto | plan
  -p, --print <prompt>  Run one prompt non-interactively and exit
      --setup           Re-run provider / model / API key setup
  -v, --version         Print version
  -h, --help            Show this help

Environment
  KEYUSER_API_KEY, KEYUSER_MODEL, KEYUSER_BASE_URL
  ANTHROPIC_API_KEY, OPENAI_API_KEY, OPENROUTER_API_KEY   (used if nothing is saved)

Config is stored in ~/.keyuser/config.json.`;

function parseArgs(argv) {
  const f = { rest: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-h' || a === '--help') f.help = true;
    else if (a === '-v' || a === '--version') f.version = true;
    else if (a === '-m' || a === '--model') f.model = argv[++i];
    else if (a === '--mode') f.mode = argv[++i];
    else if (a === '-p' || a === '--print') { f.print = true; if (argv[i + 1] && !argv[i + 1].startsWith('-')) f.rest.push(argv[++i]); }
    else if (a === '--setup') f.setup = true;
    else f.rest.push(a);
  }
  return f;
}

/** Expand @file mentions: append file contents as context. */
function expandMentions(text, session) {
  const attached = [];
  let extra = '';
  for (const m of text.matchAll(/(?:^|\s)@([^\s]+)/g)) {
    const rel = m[1].replace(/[.,;:!?)]+$/, '');
    const abs = path.resolve(session.cwd, rel);
    if (attached.includes(abs) || !fs.existsSync(abs)) continue;
    try {
      const st = fs.statSync(abs);
      if (st.isDirectory()) {
        const list = fs.readdirSync(abs, { withFileTypes: true }).slice(0, 200).map((e) => e.name + (e.isDirectory() ? '/' : '')).join('\n');
        extra += `\n\n<directory path="${rel}">\n${list}\n</directory>`;
        ui.print(c.dim('  ⎿  ') + c.dim(`Listed ${rel}/`));
      } else if (st.size <= 300_000) {
        const buf = fs.readFileSync(abs);
        if (buf.subarray(0, 4000).includes(0)) continue;
        extra += `\n\n<file path="${rel}">\n${buf.toString('utf8')}\n</file>`;
        session.readFiles.set(abs, st.mtimeMs);
        ui.print(c.dim('  ⎿  ') + c.dim(`Attached ${rel} (${buf.toString('utf8').split('\n').length} lines)`));
      }
      attached.push(abs);
    } catch {}
  }
  return text + extra;
}

function echoUser(text) {
  const w = cols();
  const rows = text.split('\n');
  rows.forEach((r, i) => ui.print(c.userbg(trunc((i === 0 ? '❯ ' : '  ') + r, w - 1).padEnd(w - 1 + (r.length > w ? 0 : 0)))));
  ui.print('');
}

async function readStdin() {
  let s = '';
  for await (const chunk of process.stdin) s += chunk;
  return s;
}

export async function main(argv) {
  const flags = parseArgs(argv);
  if (flags.help) return console.log(HELP);
  if (flags.version) return console.log(VERSION);
  if (flags.mode && !['manual', 'auto', 'plan'].includes(flags.mode)) { console.error('--mode must be manual, auto or plan'); process.exit(2); }

  const cwd = process.cwd();
  const tty = !!process.stdin.isTTY && !!process.stdout.isTTY;
  const cfg = resolveConfig(loadConfig(), flags);
  const session = new Session(cfg, cwd);
  const memoryFile = ['KEYUSER.md', 'CLAUDE.md', 'AGENTS.md'].find((f) => fs.existsSync(path.join(cwd, f)));
  const history = loadHistory();
  const app = { banner: () => banner({ version: VERSION, cwd, model: cfg.model, provider: (PROVIDERS[cfg.provider]?.label || cfg.provider).replace(/ \(.*\)/, ''), apiKey: cfg.apiKey, memory: memoryFile, historyCount: history.length }) };

  const restore = () => keys.stop();
  process.on('exit', restore);
  process.on('SIGTERM', () => process.exit(143));
  process.on('SIGHUP', () => process.exit(129));

  /* ---- non-interactive ---- */
  if (!tty) {
    let prompt = flags.rest.join(' ');
    if (!process.stdin.isTTY) { const piped = (await readStdin()).trim(); prompt = [prompt, piped].filter(Boolean).join('\n\n'); }
    if (!prompt) { console.error('No prompt given. Run `keyuser --help`.'); process.exit(2); }
    if (!cfg.apiKey || !cfg.model) { console.error('Not configured. Run `keyuser` interactively once, or set KEYUSER_API_KEY and KEYUSER_MODEL.'); process.exit(2); }
    if (!flags.mode) session.mode = session.mode === 'manual' ? 'manual' : session.mode;
    await session.run(expandMentions(prompt, session));
    return;
  }

  keys.start();
  if (flags.setup || !cfg.apiKey || !cfg.model) {
    const ok = await runSetup(session, { first: !cfg.apiKey || !cfg.model });
    if (!ok) { ui.print(c.dim('Setup cancelled.')); keys.stop(); return; }
    ui.print('');
  }

  app.banner();

  const commands = makeCommands(session, app);

  const footer = (W, st) => {
    setTitle(`keyuser — ${session.mode}`);
    if (st.exitArm) return '  ' + c.yellow('Press Ctrl-C again to exit');
    if (st.bash) return '  ' + c.accent('! ') + c.dim('bash mode — runs the command directly');
    const m = session.mode;
    const lead = m === 'auto' ? c.green('⏵⏵ ' + c.bold('auto')) : m === 'plan' ? c.blue('⏸ ' + c.bold('plan')) : c.accent('⏵⏵ ' + c.bold('manual'));
    const edits = m === 'auto' ? 'auto' : m === 'plan' ? 'blocked' : session.allowEdits ? 'allowed' : 'ask';
    const dot = c.dim(' · ');
    return '  ' + lead + dot + c.dim(`model: ${cfg.model}`) + dot + c.dim(`edits: ${edits}`) + dot + c.dim('? for help') + dot + c.dim('tab to complete');
  };

  let pending = flags.print ? flags.rest.join(' ') : flags.rest.join(' ');
  let first = true;
  const oneShot = !!flags.print;

  for (;;) {
    let text;
    if (first && pending) { text = pending; first = false; echoUser(text); }
    else {
      first = false;
      text = await readPrompt({ commands, cwd, history, footer, placeholder: EXAMPLES[Math.floor(Math.random() * EXAMPLES.length)], onCycleMode: () => session.cycleMode() });
      if (text === null) break;
      text = text.trimEnd();
      if (!text.trim()) continue;
      if (history[history.length - 1] !== text) history.push(text);
      saveHistory(history);
      echoUser(text);
    }

    if (text.startsWith('/')) {
      const [name, ...rest] = text.slice(1).split(/\s+/);
      const cmd = commands.find((x) => x.name === name || (x.alias || []).includes(name));
      if (!cmd) { ui.err(`Unknown command: /${name}. Try /help`); continue; }
      const r = await cmd.run(rest.join(' ').trim());
      if (r?.exit) break;
      if (r?.prompt) await session.run(r.prompt);
      ui.print('');
      continue;
    }
    if (text.startsWith('!')) {
      await runBashDirect(text.slice(1).trim(), session);
      ui.print('');
      continue;
    }
    await session.run(expandMentions(text, session));
    ui.print('');
    if (oneShot) break;
  }
  keys.stop();
  ui.print(c.dim('Goodbye!'));
  process.exit(0);
}
