// Tiny mock of the Anthropic + OpenAI streaming APIs for testing keyuser offline.
import http from 'node:http';
const port = Number(process.argv[2] || 8799);

function script(userTexts, toolResults, lastTool) {
  const last = userTexts[userTexts.length - 1] || '';
  const n = toolResults;
  if (/make file/.test(last)) {
    if (n === 0) return [{ tool: 'write_file', input: { path: 'hello.txt', content: 'hello world\nsecond line\n' } }];
    return [{ text: 'Created `hello.txt` with **two lines**.' }];
  }
  if (/edit file/.test(last)) {
    if (n === 0) return [{ text: 'Let me read it first.\n' }, { tool: 'read_file', input: { path: 'hello.txt' } }];
    if (n === 1) return [{ tool: 'edit_file', input: { path: 'hello.txt', old_string: 'second line', new_string: 'edited line' } }];
    return [{ text: 'Edited the file.' }];
  }
  if (/run ls/.test(last)) {
    if (n === 0) return [{ tool: 'bash', input: { command: 'ls -la && echo done' } }];
    return [{ text: 'Ran the command.' }];
  }
  if (/sleepy/.test(last)) {
    if (n === 0) return [{ tool: 'bash', input: { command: 'sleep 30' } }];
    return [{ text: 'woke' }];
  }
  if (/dangerous/.test(last)) {
    if (n === 0) return [{ tool: 'bash', input: { command: 'rm -rf /tmp/zzz-nope' } }, ];
    return [{ text: 'ok' }];
  }
  return [{ text: '# Hello\n\nThis is a **markdown** reply with `code` and a list:\n\n- first item\n- second item\n\n```js\nconsole.log("hi")\n```\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\nSlow stream test.' }];
}

function analyze(messages) {
  const userTexts = []; let results = 0;
  // count tool results since the last real user text
  let lastTextIdx = -1;
  messages.forEach((m, i) => {
    const blocks = Array.isArray(m.content) ? m.content : [{ type: 'text', text: m.content }];
    if (m.role === 'user' && blocks.some((b) => b.type === 'text')) { userTexts.push(blocks.filter((b) => b.type === 'text').map((b) => b.text).join('\n')); lastTextIdx = i; }
  });
  messages.forEach((m, i) => { if (i > lastTextIdx) { const blocks = Array.isArray(m.content) ? m.content : []; results += blocks.filter((b) => b.type === 'tool_result').length; if (m.role === 'tool') results++; } });
  return { userTexts, results };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
http.createServer(async (req, res) => {
  let body = ''; for await (const c of req) body += c;
  const j = body ? JSON.parse(body) : {};
  console.log(req.method, req.url, 'model=' + j.model, 'msgs=' + (j.messages?.length));
  if (req.headers['x-api-key'] !== 'sk-ant-test' && req.headers.authorization !== 'Bearer sk-test') { res.writeHead(401, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ error: { message: 'invalid api key' } })); }
  if (req.url.endsWith('/models')) { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ data: [{ id: 'mock-1' }, { id: 'mock-2' }] })); }
  const anth = req.url.includes('/v1/messages');
  const msgs = j.messages.map((m) => m); 
  const { userTexts, results } = anth ? analyze(j.messages) : analyze(j.messages.filter((m) => m.role !== 'system'));
  const parts = script(userTexts, results);
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  const ev = (e, d) => res.write(`event: ${e}\ndata: ${JSON.stringify(d)}\n\n`);
  if (anth) {
    ev('message_start', { type: 'message_start', message: { usage: { input_tokens: 100, output_tokens: 1 } } });
    let idx = 0;
    for (const p of parts) {
      if (p.text) {
        ev('content_block_start', { index: idx, content_block: { type: 'text', text: '' } });
        for (let i = 0; i < p.text.length; i += 12) { ev('content_block_delta', { index: idx, delta: { type: 'text_delta', text: p.text.slice(i, i + 12) } }); await sleep(15); }
        ev('content_block_stop', { index: idx });
      } else {
        ev('content_block_start', { index: idx, content_block: { type: 'tool_use', id: 'toolu_' + idx + Date.now(), name: p.tool, input: {} } });
        const s = JSON.stringify(p.input);
        for (let i = 0; i < s.length; i += 15) { ev('content_block_delta', { index: idx, delta: { type: 'input_json_delta', partial_json: s.slice(i, i + 15) } }); await sleep(10); }
        ev('content_block_stop', { index: idx });
      }
      idx++;
    }
    ev('message_delta', { delta: { stop_reason: parts.some((p) => p.tool) ? 'tool_use' : 'end_turn' }, usage: { output_tokens: 42 } });
    ev('message_stop', {});
  } else {
    const chunk = (delta, fin) => res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason: fin || null }] })}\n\n`);
    let ti = 0;
    for (const p of parts) {
      if (p.text) for (let i = 0; i < p.text.length; i += 12) { chunk({ content: p.text.slice(i, i + 12) }); await sleep(15); }
      else { const s = JSON.stringify(p.input); chunk({ tool_calls: [{ index: ti, id: 'call_' + ti, type: 'function', function: { name: p.tool, arguments: '' } }] }); for (let i = 0; i < s.length; i += 15) { chunk({ tool_calls: [{ index: ti, function: { arguments: s.slice(i, i + 15) } }] }); await sleep(10); } ti++; }
    }
    chunk({}, parts.some((p) => p.tool) ? 'tool_calls' : 'stop');
    res.write(`data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 100, completion_tokens: 42 } })}\n\n`);
    res.write('data: [DONE]\n\n');
  }
  res.end();
}).listen(port, () => console.log('mock on', port));
