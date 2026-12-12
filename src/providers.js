/**
 * Streaming chat for Anthropic and OpenAI-compatible APIs.
 * Internal message format is Anthropic-style:
 *   {role, content:[{type:'text'|'tool_use'|'tool_result', ...}]}
 */
export class ApiError extends Error {
  constructor(message, status, retryAfter) { super(message); this.status = status; this.retryAfter = retryAfter; }
  get retriable() { return !this.status || this.status === 429 || this.status >= 500; }
}

export function maxTokensFor(model, cfg) {
  if (cfg.maxTokens) return cfg.maxTokens;
  if (/claude-3-(opus|haiku)/.test(model)) return 4096;
  if (/claude-3-5/.test(model)) return 8192;
  return 16000;
}

async function post(url, headers, body, signal) {
  let res;
  try {
    res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body), signal });
  } catch (e) {
    if (e.name === 'AbortError' || signal?.aborted) throw e;
    const why = e.cause?.code || e.cause?.message || e.message;
    throw new ApiError(`Network error talking to ${new URL(url).host}: ${why}`, 0);
  }
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    let msg = text.slice(0, 500);
    try { const j = JSON.parse(text); msg = j.error?.message || j.message || (typeof j.error === 'string' ? j.error : msg); } catch {}
    const ra = Number(res.headers.get('retry-after'));
    throw new ApiError(`${res.status} ${res.statusText}: ${msg}`.trim(), res.status, ra > 0 ? ra : undefined);
  }
  return res;
}

async function* sse(res) {
  const dec = new TextDecoder();
  let buf = '';
  for await (const chunk of res.body) {
    buf += dec.decode(chunk, { stream: true });
    let i;
    while ((i = buf.search(/\r?\n\r?\n/)) >= 0) {
      const block = buf.slice(0, i);
      buf = buf.slice(i).replace(/^\r?\n\r?\n/, '');
      let event = 'message', data = '';
      for (const line of block.split(/\r?\n/)) {
        if (line.startsWith('event:')) event = line.slice(6).trim();
        else if (line.startsWith('data:')) data += (data ? '\n' : '') + line.slice(5).replace(/^ /, '');
      }
      if (data) yield { event, data };
    }
  }
}

const parseJson = (s) => { try { return s ? JSON.parse(s) : {}; } catch { return { __parse_error: s }; } };

/* ---------------- Anthropic ---------------- */
async function anthropic(cfg, { system, messages, tools, signal, onText, onProgress }) {
  const msgs = messages.map((m) => ({ role: m.role, content: m.content.map((b) => ({ ...b })) }));
  const last = msgs[msgs.length - 1];
  if (last) last.content[last.content.length - 1].cache_control = { type: 'ephemeral' };
  const body = {
    model: cfg.model,
    max_tokens: maxTokensFor(cfg.model, cfg),
    system: [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }],
    messages: msgs,
    stream: true,
  };
  if (tools?.length) body.tools = tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters }));
  const base = cfg.endpoint.replace(/\/v1$/, '');
  const res = await post(`${base}/v1/messages`, { 'x-api-key': cfg.apiKey, 'anthropic-version': '2023-06-01' }, body, signal);

  const content = [];
  const usage = { input: 0, output: 0 };
  let stopReason = 'end_turn';
  const cur = {};
  for await (const { event, data } of sse(res)) {
    const d = parseJson(data);
    if (event === 'message_start') {
      const u = d.message?.usage || {};
      usage.input = (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0);
    } else if (event === 'content_block_start') {
      const b = d.content_block;
      cur[d.index] = b.type === 'tool_use' ? { type: 'tool_use', id: b.id, name: b.name, json: '' } : { type: b.type === 'text' ? 'text' : 'skip', text: '' };
    } else if (event === 'content_block_delta') {
      const b = cur[d.index];
      if (!b) continue;
      if (d.delta.type === 'text_delta') { b.text += d.delta.text; onText?.(d.delta.text); onProgress?.(d.delta.text.length); }
      else if (d.delta.type === 'input_json_delta') { b.json += d.delta.partial_json; onProgress?.(d.delta.partial_json.length); }
    } else if (event === 'content_block_stop') {
      const b = cur[d.index];
      if (!b || b.type === 'skip') continue;
      if (b.type === 'text') { if (b.text) content.push({ type: 'text', text: b.text }); }
      else content.push({ type: 'tool_use', id: b.id, name: b.name, input: parseJson(b.json) });
    } else if (event === 'message_delta') {
      if (d.delta?.stop_reason) stopReason = d.delta.stop_reason;
      if (d.usage?.output_tokens) usage.output = d.usage.output_tokens;
    } else if (event === 'error') {
      throw new ApiError(d.error?.message || 'stream error', d.error?.type === 'overloaded_error' ? 529 : 500);
    }
  }
  return { content, stopReason, usage };
}

/* ---------------- OpenAI-compatible ---------------- */
function toOpenAI(system, messages) {
  const out = [{ role: 'system', content: system }];
  for (const m of messages) {
    if (m.role === 'assistant') {
      const text = m.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
      const calls = m.content.filter((b) => b.type === 'tool_use').map((b) => ({
        id: b.id, type: 'function', function: { name: b.name, arguments: JSON.stringify(b.input || {}) },
      }));
      const msg = { role: 'assistant', content: text || (calls.length ? null : '') };
      if (calls.length) msg.tool_calls = calls;
      out.push(msg);
    } else {
      for (const b of m.content) if (b.type === 'tool_result') out.push({ role: 'tool', tool_call_id: b.tool_use_id, content: String(b.content ?? '') });
      const text = m.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n');
      if (text) out.push({ role: 'user', content: text });
    }
  }
  return out;
}

async function openai(cfg, { system, messages, tools, signal, onText, onProgress }) {
  const body = { model: cfg.model, messages: toOpenAI(system, messages), stream: true, stream_options: { include_usage: true } };
  if (tools?.length) body.tools = tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } }));
  if (cfg.maxTokens) body.max_completion_tokens = cfg.maxTokens;
  const headers = { authorization: `Bearer ${cfg.apiKey}` };
  if (/openrouter\.ai/.test(cfg.endpoint)) { headers['x-title'] = 'keyuser'; }
  const res = await post(`${cfg.endpoint}/chat/completions`, headers, body, signal);

  let text = '', finish = null;
  const calls = [];
  const usage = { input: 0, output: 0 };
  for await (const { data } of sse(res)) {
    if (data.trim() === '[DONE]') break;
    const d = parseJson(data);
    if (d.error) throw new ApiError(d.error.message || JSON.stringify(d.error), d.error.code >= 400 ? d.error.code : 500);
    if (d.usage) { usage.input = d.usage.prompt_tokens || 0; usage.output = d.usage.completion_tokens || 0; }
    const ch = d.choices?.[0];
    if (!ch) continue;
    const dl = ch.delta || {};
    if (dl.content) { text += dl.content; onText?.(dl.content); onProgress?.(dl.content.length); }
    for (const tc of dl.tool_calls || []) {
      const i = tc.index ?? 0;
      const slot = (calls[i] ||= { id: '', name: '', args: '' });
      if (tc.id) slot.id = tc.id;
      if (tc.function?.name) slot.name += tc.function.name;
      if (tc.function?.arguments) { slot.args += tc.function.arguments; onProgress?.(tc.function.arguments.length); }
    }
    if (ch.finish_reason) finish = ch.finish_reason;
  }
  const content = [];
  if (text) content.push({ type: 'text', text });
  calls.filter(Boolean).forEach((c, i) => content.push({ type: 'tool_use', id: c.id || `call_${Date.now()}_${i}`, name: c.name, input: parseJson(c.args) }));
  const hasTools = content.some((b) => b.type === 'tool_use');
  return { content, stopReason: hasTools ? 'tool_use' : finish === 'length' ? 'max_tokens' : 'end_turn', usage };
}

export function streamChat(cfg, opts) {
  return cfg.kind === 'anthropic' ? anthropic(cfg, opts) : openai(cfg, opts);
}

/** List model ids from the provider (best effort). */
export async function listModels(cfg, signal) {
  const headers = cfg.kind === 'anthropic' ? { 'x-api-key': cfg.apiKey, 'anthropic-version': '2023-06-01' } : { authorization: `Bearer ${cfg.apiKey}` };
  const url = cfg.kind === 'anthropic' ? `${cfg.endpoint.replace(/\/v1$/, '')}/v1/models?limit=100` : `${cfg.endpoint}/models`;
  const res = await fetch(url, { headers, signal });
  if (!res.ok) throw new ApiError(`${res.status} ${res.statusText}`, res.status);
  const j = await res.json();
  return (j.data || j.models || []).map((m) => m.id || m.name).filter(Boolean).map((s) => String(s).replace(/^models\//, ''));
}
