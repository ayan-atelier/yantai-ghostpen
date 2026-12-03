/**
 * 砚台 · 替笔 (yantai-ghostpen) · 三轨零干扰 API 调用层
 *
 * 优先级 / 支持渠道：
 * 1. st_mate_aux：优先复用 SillyTavern 伴侣（st-mate）已配好的「副 API 通道」，零重复填密钥；未安装时自动回退主 API；
 * 2. main：借用酒馆当前聊天补全连接，绕开主预设直发轻量静默请求（支持同站点自选轻模型）；
 * 3. custom：独立 OpenAI 兼容反代接口，走酒馆同源代理无跨域，密钥仅存本机 localStorage。
 */

import { normalizeApiUrl } from './core.js';

export const SECRET_SLOT = 'yantai:ghostpen:custom-api-key:v1';
const CONTROL_KEY = Symbol.for('yantai.control.registry.v1');

const PROTECTED_KEYS = new Set([
  'messages', 'prompt', 'system', 'instructions', 'contents', 'input',
  'model', 'stream', 'stream_options', 'n', 'tools', 'tool_choice', 'functions', 'function_call',
  'enable_web_search', 'request_images', 'stop', 'logit_bias', 'json_schema', 'response_format',
  '__proto__', 'constructor', 'prototype',
]);

export function readLocalKey(storage) {
  try {
    const s = storage ?? globalThis.localStorage;
    return s?.getItem(SECRET_SLOT) || '';
  } catch {
    return '';
  }
}

export function writeLocalKey(key, storage) {
  try {
    const s = storage ?? globalThis.localStorage;
    if (!s) return;
    if (key) s.setItem(SECRET_SLOT, key);
    else s.removeItem(SECRET_SLOT);
  } catch {
    throw new Error('当前浏览器不支持保存密钥，请检查站点存储权限。');
  }
}

export function getStMateHandle(root = globalThis) {
  const reg = root?.[CONTROL_KEY];
  const handle = reg?.modules instanceof Map ? reg.modules.get('st-mate') : null;
  return handle && typeof handle.requestAuxCompletion === 'function' ? handle : null;
}

export function inspectStMateAux(root = globalThis) {
  const handle = getStMateHandle(root);
  if (!handle) return null;
  try {
    return handle.inspectAuxChannel?.() || { available: true, model: '', badgeLabel: '副通道已就绪' };
  } catch {
    return { available: true, model: '', badgeLabel: '副通道已就绪' };
  }
}

function isTemperatureUnsupported(model = '') {
  const m = String(model || '').trim().toLowerCase();
  return /^(?:o1|o3|o4)(?:$|[-_])/.test(m) || /claude-opus-4-7|claude-opus-5/.test(m);
}

export function listHostLoadedModels(ctx, doc = globalThis.document) {
  if (!doc) return [];
  const source = ctx?.chatCompletionSettings?.chat_completion_source || '';
  const selectorMap = {
    custom: '#model_custom_select, #custom_model_id',
    openai: '#model_openai_select',
    claude: '#model_claude_select',
    makersuite: '#model_google_select',
    vertexai: '#model_vertexai_select',
    openrouter: '#model_openrouter_select',
    deepseek: '#model_deepseek_select',
    xai: '#model_xai_select',
    mistralai: '#model_mistralai_select',
    groq: '#model_groq_select',
    siliconflow: '#model_siliconflow_select',
    moonshot: '#model_moonshot_select',
    minimax: '#model_minimax_select',
    zai: '#model_zai_select',
  };
  const sel = selectorMap[source] || 'select[id^="model_"][id$="_select"]';
  const seen = new Set();
  const out = [];
  for (const el of doc.querySelectorAll(sel)) {
    if (el.tagName !== 'SELECT') continue;
    for (const opt of el.options) {
      const val = String(opt.value || '').trim();
      if (!val || seen.has(val) || val === 'custom') continue;
      seen.add(val);
      out.push(val);
    }
  }
  return out;
}

async function stPostJson(ctx, path, body, signal) {
  const target = new URL(path, location.origin);
  if (target.origin !== location.origin) {
    throw new Error('仅允许请求当前酒馆同源接口。');
  }
  const headers = {
    ...(ctx?.getRequestHeaders?.() || { 'Content-Type': 'application/json' }),
  };
  const res = await fetch(target, {
    method: 'POST',
    credentials: 'same-origin',
    cache: 'no-store',
    headers,
    body: JSON.stringify(body),
    signal,
  });
  if (!res.ok) {
    let detail = '';
    try {
      const txt = await res.text();
      if (txt) detail = `：${txt.slice(0, 140)}`;
    } catch { /* ignore */ }
    throw new Error(`接口返回 HTTP ${res.status}${detail}`);
  }
  const text = await res.text();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    throw new Error('酒馆后端返回了非 JSON 内容，请检查接口设置。');
  }
}

function readExtra(text, parseYaml, expectArray) {
  if (!text?.trim()) return expectArray ? [] : {};
  let val;
  try {
    try {
      val = JSON.parse(text);
    } catch {
      if (typeof parseYaml !== 'function') throw new Error();
      val = parseYaml(text);
    }
  } catch {
    return expectArray ? [] : {};
  }
  if (expectArray) return Array.isArray(val) ? val : [];
  return val && typeof val === 'object' && !Array.isArray(val) ? val : {};
}

async function buildMainApiPayload(ctx, config, messages) {
  if (ctx?.mainApi !== 'openai') {
    throw new Error('跟随主 API 仅支持酒馆「聊天补全」连接，请切换为独立自定义接口或接入 SillyTavern 伴侣副通道。');
  }
  if (
    !ctx.chatCompletionSettings ||
    typeof ctx.getChatCompletionModel !== 'function' ||
    typeof ctx.ChatCompletionService?.presetToGeneratePayload !== 'function'
  ) {
    throw new Error('当前酒馆未提供聊天补全接口，请在设置中改用独立自定义接口。');
  }

  const source = ctx.chatCompletionSettings.chat_completion_source;
  if (!source) throw new Error('请先在酒馆主 API 中选择服务商。');

  const hostModel = ctx.getChatCompletionModel(ctx.chatCompletionSettings);
  const model = (config.mainModelOverride || '').trim() || hostModel;
  if (!model && source !== 'openrouter') {
    throw new Error('请先在酒馆主 API 中选择模型，或在替笔设置中指定一个轻模型。');
  }

  const safeMaxTokens = Math.max(256, Math.min(16384, Number(config.maxTokens) || 4096));
  const payload = await ctx.ChatCompletionService.presetToGeneratePayload(
    {},
    {
      temperature: config.temperature,
      openai_max_tokens: safeMaxTokens,
      enable_web_search: false,
      request_images: false,
    },
    {
      model,
      chat_completion_source: source,
      messages: JSON.parse(JSON.stringify(messages)),
      stream: false,
      n: 1,
    }
  );

  if (source === 'custom') {
    const parseYaml = globalThis.SillyTavern?.libs?.yaml?.parse;
    const include = readExtra(payload.custom_include_body, parseYaml, false);
    const exclude = readExtra(payload.custom_exclude_body, parseYaml, true);
    payload.custom_include_body = JSON.stringify(
      Object.fromEntries(Object.entries(include).filter(([k]) => !PROTECTED_KEYS.has(k)))
    );
    payload.custom_exclude_body = JSON.stringify(
      exclude.filter(k => typeof k === 'string' && !PROTECTED_KEYS.has(k))
    );
  }

  for (const k of ['source', 'tools', 'tool_choice', 'functions', 'function_call', 'json_schema', 'response_format', 'logit_bias']) {
    delete payload[k];
  }

  Object.assign(payload, {
    messages: JSON.parse(JSON.stringify(messages)),
    model,
    chat_completion_source: source,
    stream: false,
    n: 1,
    stop: [],
    max_tokens: safeMaxTokens,
    enable_web_search: false,
    request_images: false,
    type: 'quiet',
  });

  if (isTemperatureUnsupported(model)) {
    delete payload.temperature;
  }

  return payload;
}

function buildCustomApiPayload(config, messages) {
  const url = normalizeApiUrl(config.customApiUrl);
  const model = String(config.customModel || '').trim();
  const key = readLocalKey();
  if (!url) throw new Error('请先填写独立接口的 API 地址（如 https://xxx/v1）。');
  if (!model) throw new Error('请先选择或填写独立接口的模型名称。');

  const safeMaxTokens = Math.max(256, Math.min(16384, Number(config.maxTokens) || 4096));
  const payload = {
    chat_completion_source: 'custom',
    custom_url: url,
    custom_include_headers: JSON.stringify(key ? { Authorization: `Bearer ${key}` } : {}),
    custom_include_body: '{}',
    custom_exclude_body: '[]',
    model,
    messages: JSON.parse(JSON.stringify(messages)),
    max_tokens: safeMaxTokens,
    stream: false,
    n: 1,
    type: 'quiet',
  };
  if (!isTemperatureUnsupported(model)) {
    payload.temperature = Number(config.temperature) || 0.85;
  }
  return payload;
}

function extractReplyText(data, ctx) {
  if (data?.error) {
    const detail = typeof data.error === 'string' ? data.error : (data.error?.message || '');
    throw new Error(`模型接口报错${detail ? `：${String(detail).slice(0, 140)}` : ''}`);
  }
  const choice = data?.choices?.[0];
  if (choice?.message?.refusal) {
    throw new Error('当前模型拒绝生成该段内容，可换轻模型或微调念头再试。');
  }
  const content = choice?.message?.content;
  if (typeof content === 'string' && content.trim()) return content;
  if (Array.isArray(content)) {
    const text = content.filter(x => x?.type === 'text').map(x => x.text || '').join('');
    if (text.trim()) return text;
  }
  const native = ctx?.extractMessageFromData?.(data, 'openai');
  if (typeof native === 'string' && native.trim()) return native;
  throw new Error('接口未返回有效文本，请检查模型配置或额度。');
}

export async function requestGhostpenCompletion({ ctx, config, messages, signal }) {
  const rawTimeout = Number(config.timeoutSeconds);
  const timeoutSec = !Number.isFinite(rawTimeout)
    ? 180
    : rawTimeout <= 0
      ? 0
      : Math.max(10, Math.min(600, Math.round(rawTimeout)));
  const safeMaxTokens = Math.max(256, Math.min(16384, Number(config.maxTokens) || 4096));

  // 轨 1：SillyTavern 伴侣副 API 通道
  if (config.apiMode === 'st_mate_aux') {
    const stMate = getStMateHandle();
    if (stMate) {
      const res = await stMate.requestAuxCompletion({
        messages: JSON.parse(JSON.stringify(messages)),
        temperature: Number(config.temperature) || 0.85,
        maxTokens: safeMaxTokens,
        signal,
        timeoutMs: timeoutSec > 0 ? timeoutSec * 1000 : 0,
      });
      if (!res?.ok) {
        if (res?.aborted && signal?.aborted) {
          throw new Error('已取消本次替笔。');
        }
        throw new Error(res?.message || 'SillyTavern 伴侣副通道请求失败，请检查副通道模型或切换连接方式。');
      }
      return res.cleanText || res.rawText || '';
    }
    // 未安装或未开启 SillyTavern 伴侣时，平滑回退主 API
  }

  const payload = config.apiMode === 'custom'
    ? buildCustomApiPayload(config, messages)
    : await buildMainApiPayload(ctx, config, messages);

  const controller = new AbortController();
  let timedOut = false;
  const onExternalAbort = () => controller.abort();
  signal?.addEventListener?.('abort', onExternalAbort, { once: true });
  const timer = timeoutSec > 0
    ? setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, timeoutSec * 1000)
    : 0;

  try {
    if (signal?.aborted) throw new Error('已取消本次替笔。');
    const data = await stPostJson(ctx, '/api/backends/chat-completions/generate', payload, controller.signal);
    return extractReplyText(data, ctx);
  } catch (err) {
    if (controller.signal.aborted) {
      throw new Error(
        signal?.aborted || !timedOut
          ? '已取消本次替笔。'
          : `请求超时（>${timeoutSec}s），可在设置→高级选项中调大超时或填 0 不限时。`,
      );
    }
    const key = readLocalKey();
    const msg = String(err?.message || err || '请求失败');
    throw new Error(key ? msg.split(key).join('[密钥已隐藏]') : msg);
  } finally {
    if (timer) clearTimeout(timer);
    signal?.removeEventListener?.('abort', onExternalAbort);
  }
}

export async function fetchCustomModels(ctx, apiUrl, apiKey) {
  const url = normalizeApiUrl(apiUrl);
  if (!url) throw new Error('请先填写独立接口地址。');
  const data = await stPostJson(ctx, '/api/backends/chat-completions/status', {
    chat_completion_source: 'custom',
    custom_url: url,
    custom_include_headers: JSON.stringify(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
  });
  const rawList = Array.isArray(data?.data)
    ? data.data
    : Array.isArray(data?.data?.data)
      ? data.data.data
      : [];
  const seen = new Set();
  const models = [];
  for (const item of rawList) {
    const id = typeof item === 'string' ? item.trim() : typeof item?.id === 'string' ? item.id.trim() : '';
    if (!id || seen.has(id)) continue;
    seen.add(id);
    models.push(id);
  }
  return models;
}
