# keyuser

A Claude Code–style terminal coding agent that runs on **your own API key**.
Pick a model, paste a key, and chat with an agent that can read, search, write and
edit files in the current directory and run shell commands.

Zero dependencies — just Node 18+.

## Install

```bash
cd keyuser
./install.sh          # or: npm link
```

Then, in any project directory:

```bash
keyuser
```

First launch asks for **model** and **API key** (provider is auto-detected, you can override it).
Everything is saved to `~/.keyuser/config.json` (mode 600). Change it any time with `/login`.

## Providers

| Provider | Detected from | Notes |
|---|---|---|
| Anthropic | `sk-ant-…` key or `claude-*` model | native Messages API, prompt caching |
| OpenAI | default | |
| OpenRouter | `sk-or-…` key or `vendor/model` ids | |
| Gemini, Groq, DeepSeek, xAI | key prefix / model name | via their OpenAI-compatible endpoints |
| Custom | choose "Other" | any OpenAI-compatible URL (Ollama, LM Studio, vLLM, …) |

Env vars also work: `KEYUSER_API_KEY`, `KEYUSER_MODEL`, `KEYUSER_BASE_URL`, or the usual
`ANTHROPIC_API_KEY` / `OPENAI_API_KEY` / `OPENROUTER_API_KEY` when nothing is saved.

## Modes (`shift+tab` cycles, or `/mode`)

| Mode | Behaviour |
|---|---|
| **manual** | Reads run freely. Every edit/write and shell command asks first, showing a diff. "Yes, don't ask again" options for edits and for a command prefix (e.g. `npm test`). Harmless read-only commands (`ls`, `git status`, …) don't prompt. |
| **auto** | Edits and commands run without asking. Still asks for destructive commands (`rm -rf /`, `git push --force`, `sudo`, `curl … \| sh`, …) and for anything outside the project directory. |
| **plan** | Read-only. The agent explores and presents a plan; edits and commands are blocked. |

## Tools the agent has

`read_file` · `write_file` · `edit_file` (exact-match replace, must read first, detects stale files) ·
`list_dir` · `glob` · `grep` · `bash` (timeouts, interruptible)

## Using it

- `/` opens the command menu with autocomplete (`Tab` / `Enter` to accept, `↑↓` to move).
- `@` autocompletes file and folder paths; mentioned files are attached to your message.
- `!ls -la` runs a shell command directly, no model involved.
- `Esc` interrupts the agent. `Ctrl+C` clears the input; twice exits.
- `\` + `Enter` or `Alt+Enter` for a newline. Large pastes collapse to `[Pasted text #1 +40 lines]`.
- `↑` / `↓` prompt history (saved across sessions).
- Put project notes in `KEYUSER.md` (or `CLAUDE.md` / `AGENTS.md`) — they are loaded into every session. `/init` writes one for you.

| Command | |
|---|---|
| `/help` | commands & shortcuts |
| `/mode [manual\|auto\|plan]` | switch mode |
| `/model [id]` | show / switch model (autocompletes) |
| `/models` | list models from your provider |
| `/login` · `/key` | change provider/model/key · change just the key |
| `/clear` | new conversation |
| `/compact` | summarize history to free context |
| `/cost` | token usage this session |
| `/status` | current setup |
| `/init` | generate `KEYUSER.md` |
| `/exit` | quit |

## Non-interactive

```bash
keyuser -p "explain src/index.js"
echo "fix the failing test" | keyuser --mode auto
```

Without `--mode auto`, edits/commands are denied when there is no terminal to ask on.

## Tests

```bash
npm test                      # unit tests
node test/mock.mjs 8799 &     # fake Anthropic/OpenAI server
KHOME=/tmp/h KCWD=/tmp/p python3 test/drive.py script.json   # drive the TUI in a pty (needs `pip install pyte`)
```

> **Note:** keyuser can run arbitrary commands and modify files with your user's permissions.
> Use **manual** mode on projects you don't fully trust.

---

If this repo gets 10 stars, I'll update it.
