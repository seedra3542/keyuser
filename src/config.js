import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const HOME = path.join(os.homedir(), '.keyuser');
const FILE = path.join(HOME, 'config.json');

export const PROVIDERS = {
  anthropic: { label: 'Anthropic (Claude)', kind: 'anthropic', baseUrl: 'https://api.anthropic.com' },
  openai: { label: 'OpenAI', kind: 'openai', baseUrl: 'https://api.openai.com/v1' },
  openrouter: { label: 'OpenRouter', kind: 'openai', baseUrl: 'https://openrouter.ai/api/v1' },
  gemini: { label: 'Google Gemini', kind: 'openai', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai' },
  groq: { label: 'Groq', kind: 'openai', baseUrl: 'https://api.groq.com/openai/v1' },
  deepseek: { label: 'DeepSeek', kind: 'openai', baseUrl: 'https://api.deepseek.com/v1' },
  xai: { label: 'xAI (Grok)', kind: 'openai', baseUrl: 'https://api.x.ai/v1' },
  custom: { label: 'Other OpenAI-compatible (custom URL)', kind: 'openai', baseUrl: '' },
};

export const MODEL_SUGGESTIONS = [
  'claude-sonnet-4-5', 'claude-opus-4-1', 'claude-haiku-4-5', 'claude-sonnet-5-5', 'claude-opus-5-5',
  'gpt-4.1', 'gpt-4o', 'gpt-5', 'o4-mini',
  'gemini-2.5-pro', 'deepseek-chat', 'grok-4',
];

export function detectProvider(model = '', key = '') {
  if (key.startsWith('sk-ant-')) return 'anthropic';
  if (key.startsWith('sk-or-')) return 'openrouter';
  if (key.startsWith('gsk_')) return 'groq';
  if (key.startsWith('xai-')) return 'xai';
  if (key.startsWith('AIza')) return 'gemini';
  if (/^claude/i.test(model)) return 'anthropic';
  if (/^gemini/i.test(model)) return 'gemini';
  if (/^deepseek/i.test(model)) return 'deepseek';
  if (/^grok/i.test(model)) return 'xai';
  if (/\//.test(model)) return 'openrouter';
  return 'openai';
}

export function loadConfig() {
  try { return JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch { return {}; }
}

export function saveConfig(cfg) {
  fs.mkdirSync(HOME, { recursive: true, mode: 0o700 });
  const clean = { provider: cfg.provider, model: cfg.model, apiKey: cfg.apiKey, baseUrl: cfg.baseUrl || undefined, mode: cfg.mode };
  fs.writeFileSync(FILE, JSON.stringify(clean, null, 2), { mode: 0o600 });
  try { fs.chmodSync(FILE, 0o600); } catch {}
}

/** Merge saved config, env vars and CLI flags into a runtime config. */
export function resolveConfig(saved, flags = {}, env = process.env) {
  const cfg = { ...saved };
  if (!cfg.apiKey) {
    if (env.ANTHROPIC_API_KEY) { cfg.apiKey = env.ANTHROPIC_API_KEY; cfg.provider ||= 'anthropic'; }
    else if (env.OPENAI_API_KEY) { cfg.apiKey = env.OPENAI_API_KEY; cfg.provider ||= 'openai'; }
    else if (env.OPENROUTER_API_KEY) { cfg.apiKey = env.OPENROUTER_API_KEY; cfg.provider ||= 'openrouter'; }
  }
  if (env.KEYUSER_API_KEY) cfg.apiKey = env.KEYUSER_API_KEY;
  if (env.KEYUSER_MODEL) cfg.model = env.KEYUSER_MODEL;
  if (env.KEYUSER_BASE_URL) cfg.baseUrl = env.KEYUSER_BASE_URL;
  if (flags.model) cfg.model = flags.model;
  if (flags.mode) cfg.mode = flags.mode;
  if (cfg.apiKey && cfg.model) cfg.provider ||= detectProvider(cfg.model, cfg.apiKey);
  return finalize(cfg);
}

export function finalize(cfg) {
  const p = PROVIDERS[cfg.provider] || PROVIDERS.openai;
  cfg.kind = p.kind;
  cfg.endpoint = (cfg.baseUrl || p.baseUrl || '').replace(/\/+$/, '');
  cfg.mode ||= 'manual';
  return cfg;
}
