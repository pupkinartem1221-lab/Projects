import { config } from './config.js';

export class ApiError extends Error {
  constructor(message, status, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const sleep = (ms, signal) => new Promise((resolve, reject) => {
  const t = setTimeout(resolve, ms);
  signal?.addEventListener('abort', () => { clearTimeout(t); reject(new DOMException('Aborted', 'AbortError')); }, { once: true });
});

async function request(path, { method = 'GET', body, signal, retries = 3 } = {}) {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(config.munitoBase + path, {
      method,
      signal,
      headers: {
        Authorization: `Bearer ${config.munitoKey}`,
        'Content-Type': 'application/json',
        Accept: body?.stream ? 'text/event-stream' : 'application/json',
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (res.ok) return res;
    const text = await res.text().catch(() => '');
    let msg = text.slice(0, 500);
    let code;
    try {
      const e = JSON.parse(text).error;
      if (e?.message) msg = e.message;
      code = e?.code;
    } catch { /* not json */ }
    if ((res.status === 429 || res.status >= 500) && attempt < retries && code !== 'free_daily_limit_exceeded') {
      const ra = Number(res.headers.get('retry-after'));
      await sleep(Math.min(30, Number.isFinite(ra) && ra > 0 ? ra : 2 ** attempt * 2) * 1000, signal);
      continue;
    }
    throw new ApiError(`Munito ${res.status}: ${msg}`, res.status, code);
  }
}

let modelsCache = { at: 0, list: [] };
export async function listModels() {
  if (Date.now() - modelsCache.at < 10 * 60 * 1000 && modelsCache.list.length) return modelsCache.list;
  const res = await request('/models', { retries: 1 });
  const data = await res.json();
  const list = (data.data || []).map((m) => ({ id: m.id, owned_by: m.owned_by }));
  modelsCache = { at: Date.now(), list };
  return list;
}

/**
 * Потоковый вызов chat/completions.
 * onDelta({content?, reasoning?, toolCall?}) вызывается по мере прихода данных.
 * Возвращает собранное сообщение ассистента, finish_reason и usage.
 */
export async function streamChat(body, { signal, onDelta } = {}) {
  const res = await request('/chat/completions', {
    method: 'POST',
    signal,
    body: { ...body, stream: true, stream_options: { include_usage: true } },
  });

  const out = { content: '', reasoning: '', toolCalls: [], finishReason: null, usage: null, model: body.model };
  const decoder = new TextDecoder();
  let buf = '';

  const handle = (json) => {
    if (json.usage) out.usage = json.usage;
    if (json.error) throw new ApiError(`Munito: ${json.error.message || 'ошибка потока'}`, 500, json.error.code);
    const ch = json.choices?.[0];
    if (!ch) return;
    if (ch.finish_reason) out.finishReason = ch.finish_reason;
    const d = ch.delta || {};
    const r = d.reasoning ?? d.reasoning_content;
    if (r) { out.reasoning += r; onDelta?.({ reasoning: r }); }
    if (d.content) { out.content += d.content; onDelta?.({ content: d.content }); }
    if (Array.isArray(d.tool_calls)) {
      for (const tc of d.tool_calls) {
        const i = tc.index ?? out.toolCalls.length;
        const cur = out.toolCalls[i] || (out.toolCalls[i] = { id: '', type: 'function', function: { name: '', arguments: '' } });
        if (tc.id) cur.id = tc.id;
        if (tc.function?.name) cur.function.name += tc.function.name;
        if (tc.function?.arguments) cur.function.arguments += tc.function.arguments;
        onDelta?.({ toolCall: { index: i, name: cur.function.name, arguments: cur.function.arguments } });
      }
    }
  };

  for await (const chunk of res.body) {
    buf += decoder.decode(chunk, { stream: true });
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line.startsWith('data:')) continue;
      const payload = line.slice(5).trim();
      if (!payload || payload === '[DONE]') continue;
      let json;
      try { json = JSON.parse(payload); } catch { continue; }
      handle(json);
    }
  }
  out.toolCalls = out.toolCalls.filter(Boolean).map((tc, i) => ({ ...tc, id: tc.id || `call_${Date.now()}_${i}` }));
  return out;
}

export async function completeOnce(body, { signal } = {}) {
  const res = await request('/chat/completions', { method: 'POST', signal, body: { ...body, stream: false }, retries: 1 });
  const data = await res.json();
  return data.choices?.[0]?.message?.content || '';
}
