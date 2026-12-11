/**
 * 砚台 · 替笔 (yantai-ghostpen) · 入口与交互层
 *
 * 设计原则（严格对齐 SillyTavern 伴侣与《砚台全系酒馆插件 UI 与交互设计规范》）：
 * - 平时仅在发送键左侧露出一枚 1.5px 细线笔尖图标，零打扰；
 * - 移动端与桌面端均采用 pointer + click 去重轻触识别，免疫软键盘收起位移与误关；
 * - 点开后默认静默待命（不擅自调 API），允许先写一句本轮方向再点「生成」，也可一键按本人语感直接起草；
 * - 浮窗顶栏支持鼠标与单指自由拖动、视口/软键盘边界自校准、一键折叠 peek 正文，不阻挡滚动阅读背后聊天内容；
 * - 遵循 90 / 9 / 1 分层、SmartTheme 六令牌、零彩色 Emoji、中文输入法焦点防打断与 16px 防缩放。
 */

import {
  DEFAULT_SETTINGS,
  EXTENSION_KEY,
  MAX_SELF_FINGERPRINTS,
  SELF_FINGERPRINT_STORAGE_KEY,
  buildGhostpenMessages,
  clampSheetPosition,
  collectUserStyleSamples,
  computeSampleFingerprint,
  computeSheetPosition,
  normalizeSettings,
  parseCandidates,
} from './core.js';

import {
  fetchCustomModels,
  getStMateHandle,
  inspectStMateAux,
  listHostLoadedModels,
  readLocalKey,
  requestGhostpenCompletion,
  writeLocalKey,
} from './api.js';

const TRIGGER_ID = 'yt-gp-trigger';
const SHEET_ID = 'yt-gp-sheet';
const EXT_DRAWER_ID = 'yt-gp-ext-drawer';

const SVG = {
  grip: '<svg viewBox="0 0 16 16" width="13" height="13" fill="currentColor" aria-hidden="true"><circle cx="5.5" cy="4" r="1.15"/><circle cx="10.5" cy="4" r="1.15"/><circle cx="5.5" cy="8" r="1.15"/><circle cx="10.5" cy="8" r="1.15"/><circle cx="5.5" cy="12" r="1.15"/><circle cx="10.5" cy="12" r="1.15"/></svg>',
  quill: '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M19.6 4.4a4.8 4.8 0 0 0-6.8 0L5.2 12l-1.4 6.2 6.2-1.4 7.6-7.6a4.8 4.8 0 0 0 2-4.8z"/><path d="M12.2 6.8l5 5"/><line x1="4" y1="20.2" x2="10.2" y2="14"/></svg>',
  refresh: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>',
  sliders: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="4" y1="21" x2="4" y2="14"/><line x1="4" y1="10" x2="4" y2="3"/><line x1="12" y1="21" x2="12" y2="12"/><line x1="12" y1="8" x2="12" y2="3"/><line x1="20" y1="21" x2="20" y2="16"/><line x1="20" y1="12" x2="20" y2="3"/><line x1="1" y1="14" x2="7" y2="14"/><line x1="9" y1="8" x2="15" y2="8"/><line x1="17" y1="16" x2="23" y2="16"/></svg>',
  close: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>',
  send: '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="22" y1="2" x2="11" y2="13"/><polygon points="22 2 15 22 11 13 2 9 22 2"/></svg>',
  stop: '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="1.5"/></svg>',
  collapse: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="6 9 12 15 18 9"/></svg>',
  expand: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="18 15 12 9 6 15"/></svg>',
  locate: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3.2"/><line x1="12" y1="2" x2="12" y2="5.5"/><line x1="12" y1="18.5" x2="12" y2="22"/><line x1="2" y1="12" x2="5.5" y2="12"/><line x1="18.5" y1="12" x2="22" y2="12"/></svg>',
};

const state = {
  open: false,
  collapsed: false,
  view: 'pick', // 'pick' | 'settings'
  advancedOpen: false,
  customConfigOpen: false,
  loading: false,
  error: '',
  hint: '',
  candidates: [],
  lastGenSignature: '',
  abortController: null,
  customModelsCache: [],
  pos: { x: 0, y: 0, custom: false },
  dragging: false,
  mounted: false,
  retryTimer: null,
  rightSendObserver: null,
  observedRightSend: null,
  lastTouchToggleAt: 0,
  lastHeadTapAt: 0,
  unsubs: [],
};

function getCtx() {
  return globalThis.SillyTavern?.getContext?.() || null;
}

function getSettings() {
  const ctx = getCtx();
  const root = ctx?.extensionSettings;
  if (!root) return normalizeSettings(DEFAULT_SETTINGS);
  const normalized = normalizeSettings(root[EXTENSION_KEY] || DEFAULT_SETTINGS);
  root[EXTENSION_KEY] = normalized;
  return normalized;
}

function updateSettings(patch) {
  const ctx = getCtx();
  const next = normalizeSettings({ ...getSettings(), ...patch });
  if (ctx?.extensionSettings) {
    ctx.extensionSettings[EXTENSION_KEY] = next;
    ctx.saveSettingsDebounced?.();
  }
  syncTriggerVisibility();
  syncSheetTheme();
  syncExtDrawerCheckbox();
  try {
    if (typeof globalThis.dispatchEvent === 'function' && typeof globalThis.CustomEvent === 'function') {
      globalThis.dispatchEvent(new CustomEvent('yantai-ghostpen:settings-changed', { detail: next }));
    }
  } catch {
    // ignore event dispatch errors in headless tests
  }
  return next;
}

function syncSheetTheme() {
  const mode = getSettings().uiTheme || 'follow';
  const sheet = document.getElementById(SHEET_ID);
  if (sheet) {
    sheet.setAttribute('data-gp-theme', mode);
  }
  const trigger = document.getElementById(TRIGGER_ID);
  if (trigger) {
    trigger.setAttribute('data-gp-theme', mode);
  }
}

function notify(msg, type = 'info') {
  if (globalThis.toastr?.[type]) {
    globalThis.toastr[type](String(msg), '砚台 · 替笔', { timeOut: 2600, escapeHtml: true });
  }
}

function esc(str) {
  return String(str ?? '').replace(/[&<>"']/g, ch => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[ch]));
}

function readViewport() {
  const vv = globalThis.window?.visualViewport;
  if (vv && Number(vv.width) > 0 && Number(vv.height) > 0) {
    return {
      left: Number(vv.offsetLeft) || 0,
      top: Number(vv.offsetTop) || 0,
      width: Number(vv.width),
      height: Number(vv.height),
    };
  }
  const win = globalThis.window;
  const docEl = globalThis.document?.documentElement;
  return {
    left: 0,
    top: 0,
    width: Number(win?.innerWidth || docEl?.clientWidth) || 1024,
    height: Number(win?.innerHeight || docEl?.clientHeight) || 768,
  };
}

function getChatSignature() {
  const ctx = getCtx();
  if (!ctx) return '';
  const chat = Array.isArray(ctx.chat) ? ctx.chat : [];
  const last = chat.length > 0 ? chat[chat.length - 1] : null;
  const chatId = ctx.chatId ?? ctx.getCurrentChatId?.() ?? '';
  return `${chatId}|${chat.length}|${last?.send_date || ''}|${String(last?.mes || '').length}`;
}

function readSelfFingerprints() {
  try {
    const raw = globalThis.localStorage?.getItem?.(SELF_FINGERPRINT_STORAGE_KEY);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    return new Set(Array.isArray(parsed) ? parsed.filter(v => typeof v === 'string' && v) : []);
  } catch {
    return new Set();
  }
}

function recordSelfFingerprint(text) {
  const fp = computeSampleFingerprint(text);
  if (!fp) return;
  try {
    const raw = globalThis.localStorage?.getItem?.(SELF_FINGERPRINT_STORAGE_KEY);
    const list = raw ? JSON.parse(raw) : [];
    const next = Array.isArray(list) ? list.filter(v => typeof v === 'string' && v && v !== fp) : [];
    next.push(fp);
    if (next.length > MAX_SELF_FINGERPRINTS) {
      next.splice(0, next.length - MAX_SELF_FINGERPRINTS);
    }
    globalThis.localStorage?.setItem?.(SELF_FINGERPRINT_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // 忽略隐私模式或配额受限
  }
}

function getActiveChatPayload() {
  const ctx = getCtx();
  if (!ctx) return null;
  const chat = Array.isArray(ctx.chat) ? ctx.chat : [];
  const userName = String(ctx.name1 || '你').trim() || '你';
  const charId = ctx.characterId;
  const charObj = charId !== undefined && charId !== null ? ctx.characters?.[charId] : null;
  const charName = String(ctx.name2 || charObj?.name || '对方').trim() || '对方';

  // 读取玩家当前人设描述（兼容 SillyTavern 多版本位置；不再截主卡简介防多 AU 串台）
  const userPersona = String(
    ctx.powerUserSettings?.persona_description ||
    globalThis.power_user?.persona_description ||
    document.getElementById('persona_description')?.value ||
    ''
  ).trim();

  return { ctx, chat, userName, charName, userPersona };
}

function resolveChannelStatus(cfg) {
  const ctx = getCtx();
  if (cfg.apiMode === 'st_mate_aux') {
    const aux = inspectStMateAux();
    if (aux?.available) {
      const label = aux.model
        ? `伴侣副通道 · ${aux.model}`
        : (aux.badgeLabel || '伴侣副通道 · 跟随主通道');
      return { dot: 'ok', text: label, hasStMate: true };
    }
    const fallbackModel = ctx?.getChatCompletionModel?.(ctx?.chatCompletionSettings) || '';
    return {
      dot: 'warn',
      text: fallbackModel ? `未检测到伴侣，自动走主 API · ${fallbackModel}` : '未检测到伴侣，自动回退酒馆主 API',
      hasStMate: false,
    };
  }
  if (cfg.apiMode === 'main') {
    const hostModel = ctx?.getChatCompletionModel?.(ctx?.chatCompletionSettings) || '';
    const model = cfg.mainModelOverride || hostModel;
    return model
      ? { dot: 'ok', text: `主 API · ${model}`, hasStMate: Boolean(getStMateHandle()) }
      : { dot: 'warn', text: '主 API 未选择模型', hasStMate: Boolean(getStMateHandle()) };
  }
  const hasUrl = Boolean(cfg.customApiUrl);
  const hasModel = Boolean(cfg.customModel);
  if (hasUrl && hasModel) {
    return { dot: 'ok', text: `独立接口 · ${cfg.customModel}`, hasStMate: Boolean(getStMateHandle()) };
  }
  return { dot: 'warn', text: '独立接口尚未填完地址或模型', hasStMate: Boolean(getStMateHandle()) };
}

function isFocusInsideSheetInput() {
  const sheet = document.getElementById(SHEET_ID);
  const active = document.activeElement;
  if (!sheet || !active || !sheet.contains(active)) return false;
  const tag = String(active.tagName || '').toUpperCase();
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
}

function positionSheet() {
  const sheet = document.getElementById(SHEET_ID);
  if (!sheet) return;

  const viewport = readViewport();
  const isMobile = viewport.width <= 768;
  const sendForm = document.getElementById('send_form') || document.getElementById('form_sheld');
  const sheld = document.getElementById('sheld');

  const anchorRect = sendForm?.getBoundingClientRect?.() || null;
  const sheldRect = sheld?.getBoundingClientRect?.() || null;
  const measuredH = Math.round(sheet.offsetHeight || sheet.getBoundingClientRect?.().height || 0);
  const estimatedH = measuredH > 32 ? measuredH : (state.collapsed ? 44 : 260);

  const pos = computeSheetPosition({
    viewport,
    sheetHeight: estimatedH,
    anchorRect,
    sheldRect,
    savedPos: state.pos,
    isMobile,
    margin: isMobile ? 6 : 10,
    safeTop: 10,
    safeBottom: 8,
  });

  sheet.style.left = `${pos.x}px`;
  sheet.style.top = `${pos.y}px`;
  sheet.style.width = `${pos.width}px`;
  sheet.style.maxHeight = `${pos.maxHeight}px`;

  if (state.pos.custom) {
    state.pos.x = pos.x;
    state.pos.y = pos.y;
  }
}

function schedulePositionCalibrate() {
  if (typeof globalThis.requestAnimationFrame === 'function') {
    globalThis.requestAnimationFrame(() => {
      if (state.open && !state.dragging) positionSheet();
    });
  } else {
    positionSheet();
  }
}

function resetPosition() {
  state.pos = { x: 0, y: 0, custom: false };
  positionSheet();
  if (state.open) renderSheetHead();
}

function syncTriggerVisibility() {
  const cfg = getSettings();
  const existing = document.getElementById(TRIGGER_ID);
  if (!cfg.enabled) {
    // 禁用时彻底从 DOM 移除触发按钮，绝不留 display:none 幽灵节点占着 #rightSendForm 槽位影响 QR 助手等插件
    state.rightSendObserver?.disconnect();
    state.rightSendObserver = null;
    state.observedRightSend = null;
    existing?.remove();
    return;
  }
  if (!existing) {
    mountTriggerButton();
    return;
  }
  const desiredParent = resolveTriggerHost(cfg.triggerPlacement);
  if (desiredParent && existing.parentElement !== desiredParent) {
    mountTriggerButton();
    return;
  }
  applyTriggerPlacementClass(existing, cfg.triggerPlacement);
  existing.setAttribute('data-gp-theme', cfg.uiTheme || 'follow');
  existing.style.display = '';
  existing.classList.toggle('is-open', state.open);
  existing.classList.toggle('is-loading', state.loading);
}

function applyCandidateToInput(text, shouldSend = false) {
  const textarea = document.getElementById('send_textarea');
  if (!textarea) {
    notify('未找到酒馆输入框。', 'warning');
    return;
  }
  recordSelfFingerprint(text);
  textarea.value = text;
  textarea.dispatchEvent(new Event('input', { bubbles: true }));
  textarea.dispatchEvent(new Event('change', { bubbles: true }));

  closeSheet();

  if (shouldSend) {
    const sendBtn = document.getElementById('send_but');
    const isBusy = sendBtn?.classList?.contains('displayNone') || sendBtn?.disabled;
    if (sendBtn && !isBusy) {
      setTimeout(() => sendBtn.click(), 30);
    } else {
      notify('已填入输入框，当前正忙，稍候手动点发送即可。', 'info');
    }
  } else if (readViewport().width > 768) {
    // 桌面端顺手聚焦便于微调；手机端不强弹软键盘，直接一眼看清点发送
    textarea.focus();
    try {
      textarea.setSelectionRange(textarea.value.length, textarea.value.length);
    } catch { /* ignore */ }
  }
}

function cancelGeneration() {
  if (state.abortController) {
    try { state.abortController.abort(); } catch { /* ignore */ }
    state.abortController = null;
  }
  state.loading = false;
  syncTriggerVisibility();
  renderSheet();
}

async function runGeneration(overrideMode = '') {
  const pack = getActiveChatPayload();
  if (!pack || pack.chat.length === 0) {
    state.error = '请先打开一个已有开场白的角色聊天，再让替笔接戏。';
    state.loading = false;
    state.collapsed = false;
    renderSheet();
    schedulePositionCalibrate();
    return;
  }

  const cfg = getSettings();
  const mode = overrideMode || cfg.mode;

  if (state.abortController) {
    try { state.abortController.abort(); } catch { /* ignore */ }
  }
  const controller = new AbortController();
  state.abortController = controller;
  state.loading = true;
  state.error = '';
  state.view = 'pick';
  state.collapsed = false;
  syncTriggerVisibility();
  renderSheet();
  schedulePositionCalibrate();

  try {
    const built = buildGhostpenMessages({
      chat: pack.chat,
      userName: pack.userName,
      charName: pack.charName,
      userPersona: pack.userPersona,
      settings: cfg,
      selfFingerprints: readSelfFingerprints(),
      hint: state.hint,
      mode,
    });

    const raw = await requestGhostpenCompletion({
      ctx: pack.ctx,
      config: cfg,
      messages: built.messages,
      signal: controller.signal,
    });

    if (controller.signal.aborted) return;

    const list = parseCandidates(raw, mode);
    if (!list.length) {
      throw new Error('模型这次没吐出可用正文，点「重新生成」再试一次吧。');
    }

    state.candidates = list;
    state.lastGenSignature = getChatSignature();
    state.loading = false;
    state.abortController = null;
    syncTriggerVisibility();

    if (mode === 'single' && list.length === 1) {
      applyCandidateToInput(list[0].text, cfg.autoSendOnPick);
      if (!cfg.autoSendOnPick) {
        notify('已按你的口吻拟好并填入输入框。', 'success');
      }
      return;
    }

    renderSheet();
    schedulePositionCalibrate();
  } catch (err) {
    if (controller.signal.aborted) return;
    state.loading = false;
    state.abortController = null;
    state.error = String(err?.message || err || '生成失败，请检查接口配置。');
    syncTriggerVisibility();
    renderSheet();
    schedulePositionCalibrate();
  }
}

function openSheet({ autoGenerate } = {}) {
  const cfg = getSettings();
  if (!cfg.enabled) return;
  const shouldAuto = autoGenerate === undefined ? Boolean(cfg.autoGenerateOnOpen) : Boolean(autoGenerate);

  ensureSheetDom();
  state.open = true;
  state.collapsed = false;
  state.view = 'pick';

  const sheet = document.getElementById(SHEET_ID);
  if (sheet) {
    sheet.hidden = false;
    sheet.classList.remove('is-collapsed');
  }

  renderSheet();
  positionSheet();
  sheet?.classList.add('is-open');
  syncTriggerVisibility();
  schedulePositionCalibrate();

  const sig = getChatSignature();
  const hasFreshCache = state.candidates.length > 0 && state.lastGenSignature === sig;
  if (shouldAuto && !state.loading && !hasFreshCache) {
    void runGeneration();
  }
}

function closeSheet() {
  state.open = false;
  state.dragging = false;
  const sheet = document.getElementById(SHEET_ID);
  if (sheet) {
    sheet.classList.remove('is-open', 'is-dragging');
    sheet.hidden = true;
  }
  syncTriggerVisibility();
}

function toggleSheet() {
  if (state.open) closeSheet();
  else openSheet({ autoGenerate: getSettings().autoGenerateOnOpen });
}

function renderPickBody(cfg) {
  if (state.loading) {
    return `
      <div class="yt-gp-state">
        <div class="yt-gp-skeleton-list">
          <div class="yt-gp-skeleton"></div>
          ${cfg.mode === 'multi' ? '<div class="yt-gp-skeleton"></div><div class="yt-gp-skeleton"></div>' : ''}
        </div>
        <div class="yt-gp-row">
          <span>正在照着你的口吻起草…</span>
          <button type="button" class="yt-gp-btn" data-gp-act="cancel">${SVG.stop} 停止</button>
        </div>
      </div>
    `;
  }

  if (state.error) {
    return `
      <div class="yt-gp-state is-error">
        <div>${esc(state.error)}</div>
        <div class="yt-gp-row">
          <button type="button" class="yt-gp-btn is-primary" data-gp-act="regen">${SVG.refresh} 重试</button>
          <button type="button" class="yt-gp-btn" data-gp-act="toggle-settings">${SVG.sliders} 检查接口</button>
        </div>
      </div>
    `;
  }

  if (!state.candidates.length) {
    return `
      <div class="yt-gp-state">
        <div>可先在上方留一句这段想怎么接，再点「生成」</div>
        <div class="yt-gp-state-sub">按住顶栏可自由拖动位置，方便边看剧情正文边选</div>
        <button type="button" class="yt-gp-btn is-primary" data-gp-act="regen">${SVG.quill} 直接按我的口吻生成</button>
      </div>
    `;
  }

  const cardsHtml = state.candidates.map((item, idx) => `
    <div class="yt-gp-card" role="button" tabindex="0" data-gp-pick="${idx}" title="${cfg.autoSendOnPick ? '点击直接发送' : '点击填入输入框'}">
      <div class="yt-gp-card-top">
        <span class="yt-gp-card-tag">${esc(item.label || `方案 ${idx + 1}`)}</span>
        <div class="yt-gp-card-ops">
          <button type="button" class="yt-gp-card-op" data-gp-fill="${idx}" title="只填入输入框，稍作修改再发">填框</button>
          <button type="button" class="yt-gp-card-op is-send" data-gp-send="${idx}" title="填入并立刻发送">${SVG.send} 直发</button>
        </div>
      </div>
      <p class="yt-gp-card-text">${esc(item.text)}</p>
    </div>
  `).join('');

  return `<div class="yt-gp-cards">${cardsHtml}</div>`;
}

function renderSettingsBody(cfg) {
  const ctx = getCtx();
  const stMate = getStMateHandle();
  const aux = inspectStMateAux();
  const hostModels = listHostLoadedModels(ctx);
  const savedKey = readLocalKey();
  const customModels = state.customModelsCache;

  let channelBlock = '';
  if (cfg.apiMode === 'st_mate_aux') {
    const auxText = aux?.available
      ? (aux.model ? `当前副通道：${aux.model}` : (aux.detailLabel || aux.badgeLabel || '跟随 SillyTavern 伴侣主通道'))
      : '未检测到运行中的 SillyTavern 伴侣，将自动回退酒馆主 API';
    channelBlock = `
      <div class="yt-gp-aux-summary">
        <span class="yt-gp-foot-left">
          <span class="yt-gp-dot ${aux?.available ? '' : 'is-warn'}"></span>
          <span>${esc(auxText)}</span>
        </span>
        ${stMate && typeof stMate.open === 'function'
          ? '<button type="button" class="yt-gp-btn" data-gp-act="open-stmate-api">去改副通道</button>'
          : ''}
      </div>
    `;
  } else if (cfg.apiMode === 'main') {
    const opts = hostModels.map(m => `<option value="${esc(m)}" ${cfg.mainModelOverride === m ? 'selected' : ''}>${esc(m)}</option>`).join('');
    channelBlock = `
      <div class="yt-gp-row">
        <div class="yt-gp-field">
          <label for="yt-gp-main-model">指定同站轻模型（留空则跟随当前主模型）</label>
          <input id="yt-gp-main-model" class="yt-gp-input" list="yt-gp-host-models" value="${esc(cfg.mainModelOverride)}" placeholder="例如 gemini-2.5-flash / deepseek-chat" data-gp-cfg="mainModelOverride" />
          <datalist id="yt-gp-host-models">${opts}</datalist>
        </div>
      </div>
    `;
  } else {
    const customReady = Boolean(cfg.customApiUrl && cfg.customModel);
    const showCustomForm = !customReady || state.customConfigOpen;
    const cOpts = customModels.map(m => `<option value="${esc(m)}">${esc(m)}</option>`).join('');
    const summaryRow = customReady
      ? `
        <div class="yt-gp-aux-summary">
          <span class="yt-gp-foot-left">
            <span class="yt-gp-dot"></span>
            <span>${esc(cfg.customModel)}${savedKey ? ' · 已绑密钥' : ''}</span>
          </span>
          <button type="button" class="yt-gp-btn" data-gp-act="toggle-custom-cfg">${showCustomForm ? '收起' : '配置 ▾'}</button>
        </div>
      `
      : '';
    channelBlock = `
      ${summaryRow}
      ${showCustomForm ? `
        <div class="yt-gp-row">
          <div class="yt-gp-field">
            <label for="yt-gp-custom-url">OpenAI 兼容接口地址</label>
            <input id="yt-gp-custom-url" class="yt-gp-input" value="${esc(cfg.customApiUrl)}" placeholder="https://api.example.com/v1" data-gp-cfg="customApiUrl" />
          </div>
          <div class="yt-gp-field">
            <label for="yt-gp-custom-key">API 密钥（仅存本机浏览器）</label>
            <input id="yt-gp-custom-key" class="yt-gp-input" type="password" value="${esc(savedKey)}" placeholder="sk-..." data-gp-key="1" />
          </div>
        </div>
        <div class="yt-gp-row">
          <div class="yt-gp-field">
            <label for="yt-gp-custom-model">模型名称</label>
            <input id="yt-gp-custom-model" class="yt-gp-input" list="yt-gp-custom-models" value="${esc(cfg.customModel)}" placeholder="填或拉取轻量快模型" data-gp-cfg="customModel" />
            <datalist id="yt-gp-custom-models">${cOpts}</datalist>
          </div>
          <div style="align-self:flex-end;">
            <button type="button" class="yt-gp-btn" style="height:33px;" data-gp-act="fetch-custom-models">拉取模型</button>
          </div>
        </div>
      ` : ''}
    `;
  }

  return `
    <div class="yt-gp-settings">
      <div class="yt-gp-sec">
        <div class="yt-gp-sec-title">
          <span>模型通道</span>
          <span class="yt-gp-sec-sub">轻快模型 2–3 秒出候选</span>
        </div>
        <div class="yt-gp-row">
          <button type="button" class="yt-gp-pill ${cfg.apiMode === 'st_mate_aux' ? 'is-active' : ''}" data-gp-apimode="st_mate_aux">SillyTavern 伴侣副通道</button>
          <button type="button" class="yt-gp-pill ${cfg.apiMode === 'main' ? 'is-active' : ''}" data-gp-apimode="main">酒馆主 API</button>
          <button type="button" class="yt-gp-pill ${cfg.apiMode === 'custom' ? 'is-active' : ''}" data-gp-apimode="custom">独立自定义接口</button>
        </div>
        ${channelBlock}
      </div>

      <div class="yt-gp-sec">
        <div class="yt-gp-sec-title">
          <span>语感与交互</span>
          <span class="yt-gp-sec-sub">优先模仿你最近亲手打出的句子</span>
        </div>
        <div class="yt-gp-row">
          <div class="yt-gp-field">
            <label for="yt-gp-samples">采样我的历史输入（条）</label>
            <input id="yt-gp-samples" class="yt-gp-input" type="number" min="3" max="24" value="${cfg.userSampleCount}" data-gp-cfg="userSampleCount" />
          </div>
          <div class="yt-gp-field">
            <label for="yt-gp-turns">参考最近对话（条）</label>
            <input id="yt-gp-turns" class="yt-gp-input" type="number" min="2" max="14" value="${cfg.recentContextTurns}" data-gp-cfg="recentContextTurns" />
          </div>
        </div>
        <div class="yt-gp-row">
          <div class="yt-gp-field">
            <label>面板外观（遇透明/淡色酒馆美化看不清按钮时可切独立深浅色）</label>
            <div class="yt-gp-row" style="margin-top:4px;">
              <button type="button" class="yt-gp-pill ${cfg.uiTheme === 'follow' ? 'is-active' : ''}" data-gp-set-theme="follow">跟随酒馆</button>
              <button type="button" class="yt-gp-pill ${cfg.uiTheme === 'dark' ? 'is-active' : ''}" data-gp-set-theme="dark">墨砚深色</button>
              <button type="button" class="yt-gp-pill ${cfg.uiTheme === 'light' ? 'is-active' : ''}" data-gp-set-theme="light">素纸浅色</button>
            </div>
          </div>
        </div>
        <div class="yt-gp-row">
          <div class="yt-gp-field">
            <label>图标位置（与 QR 助手或特殊底栏美化冲突时可切换）</label>
            <div class="yt-gp-row" style="margin-top:4px;">
              <button type="button" class="yt-gp-pill ${cfg.triggerPlacement === 'right_send' ? 'is-active' : ''}" data-gp-placement="right_send">发送键旁</button>
              <button type="button" class="yt-gp-pill ${cfg.triggerPlacement === 'left_send' ? 'is-active' : ''}" data-gp-placement="left_send">菜单键旁</button>
              <button type="button" class="yt-gp-pill ${cfg.triggerPlacement === 'floating' ? 'is-active' : ''}" data-gp-placement="floating">独立浮标</button>
            </div>
          </div>
        </div>
        <div class="yt-gp-row">
          <label class="yt-gp-check-inline">
            <input type="checkbox" ${cfg.includePersona ? 'checked' : ''} data-gp-bool="includePersona" />
            <span>带入当前玩家人设</span>
          </label>
          <label class="yt-gp-check-inline">
            <input type="checkbox" ${cfg.autoSendOnPick ? 'checked' : ''} data-gp-bool="autoSendOnPick" />
            <span>点卡片直接发送</span>
          </label>
          <label class="yt-gp-check-inline">
            <input type="checkbox" ${cfg.autoGenerateOnOpen ? 'checked' : ''} data-gp-bool="autoGenerateOnOpen" />
            <span>点开图标时自动生成</span>
          </label>
          <label class="yt-gp-check-inline" title="配合 SillyTavern 伴侣：平时单行瘦身，打字时自动展开为上排满宽输入框 ＋ 下排图标行">
            <input type="checkbox" ${cfg.composerAutoExpand !== false ? 'checked' : ''} data-gp-bool="composerAutoExpand" />
            <span>打字时输入框满宽展开</span>
          </label>
        </div>
      </div>

      <div class="yt-gp-sec">
        <div class="yt-gp-sec-title">
          <span>固定语感底样</span>
          <button type="button" class="yt-gp-btn" data-gp-act="capture-pinned">从当前聊天采 5 条</button>
        </div>
        <textarea class="yt-gp-textarea" data-gp-cfg="pinnedSamples" placeholder="新开档前几楼样本少时自动兜底，两条之间空一行或写 --- 分隔">${esc(cfg.pinnedSamples)}</textarea>
      </div>

      <div class="yt-gp-sec">
        <div>
          <button type="button" class="yt-gp-adv-toggle" data-gp-act="toggle-adv">
            <span>${state.advancedOpen ? '▾' : '▸'} 高级选项</span>
            ${cfg.customStyleNote ? '<span class="yt-gp-sec-sub">（已设口癖嘱咐）</span>' : ''}
          </button>
        </div>
        ${state.advancedOpen ? `
          <div class="yt-gp-row">
            <div class="yt-gp-field">
              <label for="yt-gp-temp">随机度（Temperature）</label>
              <input id="yt-gp-temp" class="yt-gp-input" type="number" step="0.05" min="0.1" max="1.5" value="${cfg.temperature}" data-gp-cfg="temperature" />
            </div>
            <div class="yt-gp-field">
              <label for="yt-gp-maxtok">最大输出 Token</label>
              <input id="yt-gp-maxtok" class="yt-gp-input" type="number" step="256" min="256" max="16384" value="${cfg.maxTokens}" data-gp-cfg="maxTokens" />
            </div>
            <div class="yt-gp-field">
              <label for="yt-gp-timeout">超时秒数（0=不限时）</label>
              <input id="yt-gp-timeout" class="yt-gp-input" type="number" step="15" min="0" max="600" value="${cfg.timeoutSeconds}" data-gp-cfg="timeoutSeconds" />
            </div>
          </div>
          <div class="yt-gp-field">
            <label for="yt-gp-note">补充口癖嘱咐（可选）</label>
            <input id="yt-gp-note" class="yt-gp-input" value="${esc(cfg.customStyleNote)}" placeholder="例如：少用感叹号、嘴硬一点、多带括号里的小算盘" data-gp-cfg="customStyleNote" />
          </div>
        ` : ''}
      </div>
    </div>
  `;
}

function renderSheetHead() {
  const sheet = document.getElementById(SHEET_ID);
  const head = sheet?.querySelector('.yt-gp-head');
  if (!head) return;

  const cfg = getSettings();
  const pack = getActiveChatPayload();
  const samplePack = collectUserStyleSamples(pack?.chat || [], {
    ...cfg,
    selfFingerprints: readSelfFingerprints(),
  });

  const sampleText = state.collapsed && state.candidates.length > 0
    ? `${state.candidates.length} 条候选 · 点右侧展开`
    : samplePack.chatSampleCount > 0
      ? `已采 ${samplePack.chatSampleCount} 条${samplePack.pinnedUsed ? `+${samplePack.pinnedUsed}` : ''}`
      : (samplePack.pinnedUsed > 0 ? `${samplePack.pinnedUsed} 条底样` : '待采样');

  head.innerHTML = `
    <div class="yt-gp-title-wrap" title="按住此处拖动移动窗口，双击归位">
      <span class="yt-gp-grip" aria-hidden="true">${SVG.grip}</span>
      <span class="yt-gp-title-icon" aria-hidden="true">${SVG.quill}</span>
      <span class="yt-gp-title">替笔</span>
      <span class="yt-gp-sample-meta">${esc(sampleText)}</span>
    </div>
    <div class="yt-gp-head-actions">
      <button type="button" class="yt-gp-pill ${cfg.mode === 'multi' ? 'is-active' : ''}" data-gp-act="toggle-mode" title="切换三条挑点 / 单条直填">
        ${cfg.mode === 'multi' ? '三选' : '单条'}
      </button>
      ${state.pos.custom ? `<button type="button" class="yt-gp-btn is-icon" data-gp-act="reset-pos" title="回到输入框上方默认位置">${SVG.locate}</button>` : ''}
      ${state.view === 'pick' && state.candidates.length > 0 && !state.collapsed
        ? `<button type="button" class="yt-gp-btn is-icon" data-gp-act="regen" title="换一批" ${state.loading ? 'disabled' : ''}>${SVG.refresh}</button>`
        : ''}
      <button type="button" class="yt-gp-btn is-icon ${state.collapsed ? 'is-active' : ''}" data-gp-act="toggle-collapse" title="${state.collapsed ? '展开面板' : '折叠成细条看正文'}">${state.collapsed ? SVG.expand : SVG.collapse}</button>
      <button type="button" class="yt-gp-btn is-icon ${state.view === 'settings' ? 'is-active' : ''}" data-gp-act="toggle-settings" title="设置">${SVG.sliders}</button>
      <button type="button" class="yt-gp-btn is-icon" data-gp-act="close" title="关闭">${SVG.close}</button>
    </div>
  `;
}

function renderSheet() {
  const sheet = document.getElementById(SHEET_ID);
  if (!sheet) return;
  const cfg = getSettings();
  const chan = resolveChannelStatus(cfg);

  sheet.classList.toggle('is-collapsed', state.collapsed);
  sheet.setAttribute('data-gp-theme', cfg.uiTheme || 'follow');
  renderSheetHead();

  const hintBar = sheet.querySelector('.yt-gp-hint-bar');
  if (hintBar) {
    hintBar.style.display = state.view === 'pick' ? '' : 'none';
    const hintInput = hintBar.querySelector('.yt-gp-hint-input');
    if (hintInput && document.activeElement !== hintInput && hintInput.value !== state.hint) {
      hintInput.value = state.hint;
    }
    const goBtn = hintBar.querySelector('[data-gp-act="regen"]');
    if (goBtn) {
      goBtn.disabled = state.loading;
      goBtn.textContent = state.loading ? '起草中…' : (state.candidates.length > 0 ? '换一批' : '生成');
    }
  }

  const body = sheet.querySelector('.yt-gp-body');
  if (body) {
    if (state.view === 'settings') {
      // 中文输入法防打断：焦点在设置表单内时保留当前 DOM，避免吞拼音
      if (!isFocusInsideSheetInput() || !body.querySelector('.yt-gp-settings')) {
        body.innerHTML = renderSettingsBody(cfg);
      }
    } else {
      body.innerHTML = renderPickBody(cfg);
    }
  }

  const foot = sheet.querySelector('.yt-gp-foot');
  if (foot) {
    foot.innerHTML = `
      <span class="yt-gp-foot-left" title="${esc(chan.text)}">
        <span class="yt-gp-dot ${chan.dot === 'warn' ? 'is-warn' : chan.dot === 'err' ? 'is-err' : ''}"></span>
        <span>${esc(chan.text)}</span>
      </span>
      <label class="yt-gp-check-inline" title="开启后点击候选卡片即直接发送，彻底躺平">
        <input type="checkbox" ${cfg.autoSendOnPick ? 'checked' : ''} data-gp-quick-autosend="1" />
        <span>点卡片直发</span>
      </label>
    `;
  }
}

function bindSheetDrag(sheet, head) {
  let drag = null;

  const isInteractiveHeadTarget = target => Boolean(
    target?.closest?.('.yt-gp-head-actions, button, input, select, textarea, a, label')
  );

  const beginDrag = (clientX, clientY, pointerId = null) => {
    const rect = sheet.getBoundingClientRect();
    drag = {
      pointerId,
      startClientX: clientX,
      startClientY: clientY,
      originX: Number.isFinite(rect.left) ? rect.left : (parseFloat(sheet.style.left) || 12),
      originY: Number.isFinite(rect.top) ? rect.top : (parseFloat(sheet.style.top) || 80),
      moved: false,
    };
  };

  const moveDrag = (clientX, clientY) => {
    if (!drag) return;
    const dx = clientX - drag.startClientX;
    const dy = clientY - drag.startClientY;
    if (!drag.moved && Math.hypot(dx, dy) < 4) return;

    if (!drag.moved) {
      drag.moved = true;
      state.dragging = true;
      sheet.classList.add('is-dragging');
    }

    const viewport = readViewport();
    const isMobile = viewport.width <= 768;
    const rect = sheet.getBoundingClientRect();
    const clamped = clampSheetPosition({
      x: drag.originX + dx,
      y: drag.originY + dy,
      sheetWidth: rect.width || parseFloat(sheet.style.width) || 360,
      sheetHeight: rect.height || sheet.offsetHeight || 240,
      viewport,
      margin: isMobile ? 6 : 10,
      safeTop: 8,
      safeBottom: 8,
    });

    state.pos = { x: clamped.x, y: clamped.y, custom: true };
    sheet.style.left = `${clamped.x}px`;
    sheet.style.top = `${clamped.y}px`;
  };

  const endDrag = (isTapCheck = false) => {
    if (!drag) return;
    const wasMoved = drag.moved;
    drag = null;
    state.dragging = false;
    sheet.classList.remove('is-dragging');
    if (wasMoved) {
      renderSheetHead();
    } else if (isTapCheck) {
      const now = Date.now();
      if (now - state.lastHeadTapAt < 320 && state.pos.custom) {
        state.lastHeadTapAt = 0;
        resetPosition();
      } else {
        state.lastHeadTapAt = now;
      }
    }
  };

  if (typeof globalThis.PointerEvent === 'function') {
    const onPointerMove = e => {
      if (!drag || (drag.pointerId !== null && e.pointerId !== drag.pointerId)) return;
      moveDrag(e.clientX, e.clientY);
    };
    const onPointerUp = e => {
      if (!drag || (drag.pointerId !== null && e.pointerId !== drag.pointerId)) return;
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerUp);
      endDrag(e.type === 'pointerup');
    };

    head.addEventListener('pointerdown', e => {
      if (e.button !== undefined && e.button !== 0) return;
      if (isInteractiveHeadTarget(e.target)) return;
      e.stopPropagation();
      beginDrag(e.clientX, e.clientY, e.pointerId);
      try { head.setPointerCapture?.(e.pointerId); } catch { /* ignore */ }
      window.addEventListener('pointermove', onPointerMove);
      window.addEventListener('pointerup', onPointerUp);
      window.addEventListener('pointercancel', onPointerUp);
    });
  } else {
    // 兼容极少数缺少 PointerEvent 的旧 WebView
    const onTouchMove = e => {
      if (!drag || !e.touches?.length) return;
      e.preventDefault();
      moveDrag(e.touches[0].clientX, e.touches[0].clientY);
    };
    const onTouchEnd = e => {
      if (!drag) return;
      window.removeEventListener('touchmove', onTouchMove);
      window.removeEventListener('touchend', onTouchEnd);
      window.removeEventListener('touchcancel', onTouchEnd);
      endDrag(e.type === 'touchend');
    };
    head.addEventListener('touchstart', e => {
      if (e.touches?.length !== 1 || isInteractiveHeadTarget(e.target)) return;
      e.stopPropagation();
      beginDrag(e.touches[0].clientX, e.touches[0].clientY, null);
      window.addEventListener('touchmove', onTouchMove, { passive: false });
      window.addEventListener('touchend', onTouchEnd);
      window.addEventListener('touchcancel', onTouchEnd);
    }, { passive: true });
  }
}

function ensureSheetDom() {
  if (document.getElementById(SHEET_ID)) return;
  const sheet = document.createElement('div');
  sheet.id = SHEET_ID;
  sheet.className = 'yt-gp-sheet';
  sheet.setAttribute('role', 'dialog');
  sheet.setAttribute('aria-label', '砚台 · 替笔');
  sheet.hidden = true;
  sheet.innerHTML = `
    <div class="yt-gp-head"></div>
    <div class="yt-gp-hint-bar">
      <input type="text" class="yt-gp-hint-input" placeholder="写一句这段想怎么接（留空直接按你口吻猜）" />
      <button type="button" class="yt-gp-btn is-primary" data-gp-act="regen">生成</button>
    </div>
    <div class="yt-gp-body"></div>
    <div class="yt-gp-foot"></div>
  `;

  // 阻止浮窗内触控冒泡到酒馆正文，避免误触发全屏纯享阅读
  const stopBubble = e => e.stopPropagation();
  sheet.addEventListener('pointerdown', stopBubble);
  sheet.addEventListener('mousedown', stopBubble);
  sheet.addEventListener('touchstart', stopBubble, { passive: true });

  const head = sheet.querySelector('.yt-gp-head');
  if (head) bindSheetDrag(sheet, head);

  const hintInput = sheet.querySelector('.yt-gp-hint-input');
  hintInput?.addEventListener('input', e => {
    state.hint = e.target.value;
  });
  hintInput?.addEventListener('keydown', e => {
    if (e.key === 'Enter' && !e.isComposing) {
      e.preventDefault();
      void runGeneration();
    } else if (e.key === 'Escape') {
      closeSheet();
    }
  });

  sheet.addEventListener('click', async e => {
    e.stopPropagation();
    const target = e.target?.closest?.('button, [data-gp-pick], [data-gp-apimode], [data-gp-placement], [data-gp-set-theme]');
    if (!target) return;

    const act = target.dataset.gpAct;
    if (act === 'close') {
      closeSheet();
      return;
    }
    if (act === 'reset-pos') {
      resetPosition();
      return;
    }
    if (act === 'toggle-collapse') {
      state.collapsed = !state.collapsed;
      renderSheet();
      schedulePositionCalibrate();
      return;
    }
    if (act === 'cancel') {
      cancelGeneration();
      return;
    }
    if (act === 'regen') {
      void runGeneration();
      return;
    }
    if (act === 'toggle-mode') {
      const cur = getSettings();
      const nextMode = cur.mode === 'multi' ? 'single' : 'multi';
      updateSettings({ mode: nextMode });
      renderSheet();
      notify(nextMode === 'multi' ? '已切为「三选分支」模式' : '已切为「单条直填」极速模式', 'info');
      return;
    }
    if (act === 'toggle-settings') {
      state.view = state.view === 'settings' ? 'pick' : 'settings';
      if (state.collapsed) state.collapsed = false;
      renderSheet();
      schedulePositionCalibrate();
      return;
    }
    if (act === 'toggle-custom-cfg') {
      state.customConfigOpen = !state.customConfigOpen;
      const body = sheet.querySelector('.yt-gp-body');
      if (body) body.innerHTML = renderSettingsBody(getSettings());
      schedulePositionCalibrate();
      return;
    }
    if (act === 'toggle-adv') {
      state.advancedOpen = !state.advancedOpen;
      const body = sheet.querySelector('.yt-gp-body');
      if (body) body.innerHTML = renderSettingsBody(getSettings());
      schedulePositionCalibrate();
      return;
    }
    if (act === 'open-stmate-api') {
      const stMate = getStMateHandle();
      if (stMate?.open) {
        closeSheet();
        stMate.open('api-dock');
      }
      return;
    }
    if (act === 'capture-pinned') {
      const pack = getActiveChatPayload();
      const samplePack = collectUserStyleSamples(pack?.chat || [], {
        userSampleCount: 5,
        pinnedSamples: '',
        selfFingerprints: readSelfFingerprints(),
      });
      if (!samplePack.chatSampleCount) {
        notify('当前聊天里还没有你的发言可供采集。', 'warning');
        return;
      }
      const picked = samplePack.samples.slice(-5);
      const joined = picked.join('\n---\n');
      updateSettings({ pinnedSamples: joined });
      const ta = sheet.querySelector('textarea[data-gp-cfg="pinnedSamples"]');
      if (ta) ta.value = joined;
      renderSheetHead();
      notify(
        picked.length < 5
          ? `已采集最近 ${picked.length} 条（当前对话中共找到 ${picked.length} 条可用发言；切到发言更多的存档再点即可采满 5 条）。`
          : `已采集最近 ${picked.length} 条你的输入作为固定语感底样。`,
        'success',
      );
      return;
    }
    if (act === 'fetch-custom-models') {
      const cfg = getSettings();
      const key = readLocalKey();
      target.disabled = true;
      target.textContent = '拉取中…';
      try {
        const models = await fetchCustomModels(getCtx(), cfg.customApiUrl, key);
        state.customModelsCache = models;
        const dl = sheet.querySelector('#yt-gp-custom-models');
        if (dl) dl.innerHTML = models.map(m => `<option value="${esc(m)}">${esc(m)}</option>`).join('');
        notify(models.length ? `已拉取 ${models.length} 个模型，点击模型输入框即可选择。` : '接口已连通，但未返回模型列表，可直接手填模型名。', models.length ? 'success' : 'info');
      } catch (err) {
        notify(err?.message || '拉取模型失败', 'error');
      } finally {
        target.disabled = false;
        target.textContent = '拉取模型';
      }
      return;
    }

    if (target.dataset.gpApimode) {
      updateSettings({ apiMode: target.dataset.gpApimode });
      const body = sheet.querySelector('.yt-gp-body');
      if (body) body.innerHTML = renderSettingsBody(getSettings());
      renderSheet();
      schedulePositionCalibrate();
      return;
    }

    if (target.dataset.gpPlacement) {
      updateSettings({ triggerPlacement: target.dataset.gpPlacement });
      if (state.view === 'settings') {
        const body = sheet.querySelector('.yt-gp-body');
        if (body) body.innerHTML = renderSettingsBody(getSettings());
      }
      schedulePositionCalibrate();
      return;
    }

    if (target.dataset.gpSetTheme) {
      updateSettings({ uiTheme: target.dataset.gpSetTheme });
      if (state.view === 'settings') {
        const body = sheet.querySelector('.yt-gp-body');
        if (body) body.innerHTML = renderSettingsBody(getSettings());
      }
      schedulePositionCalibrate();
      return;
    }

    if (target.dataset.gpFill !== undefined) {
      const idx = Number(target.dataset.gpFill);
      const item = state.candidates[idx];
      if (item) applyCandidateToInput(item.text, false);
      return;
    }

    if (target.dataset.gpSend !== undefined) {
      const idx = Number(target.dataset.gpSend);
      const item = state.candidates[idx];
      if (item) applyCandidateToInput(item.text, true);
      return;
    }

    if (target.dataset.gpPick !== undefined) {
      const idx = Number(target.dataset.gpPick);
      const item = state.candidates[idx];
      if (item) applyCandidateToInput(item.text, getSettings().autoSendOnPick);
    }
  });

  sheet.addEventListener('change', e => {
    const el = e.target;
    if (el.dataset.gpQuickAutosend) {
      updateSettings({ autoSendOnPick: el.checked });
      return;
    }
    if (el.dataset.gpBool) {
      updateSettings({ [el.dataset.gpBool]: el.checked });
      return;
    }
    if (el.dataset.gpKey) {
      try {
        writeLocalKey(el.value.trim());
      } catch (err) {
        notify(err?.message || '保存密钥失败', 'error');
      }
      return;
    }
    if (el.dataset.gpCfg) {
      const key = el.dataset.gpCfg;
      updateSettings({ [key]: el.value });
      if (key === 'customModel' || key === 'customApiUrl' || key === 'mainModelOverride') {
        const foot = sheet.querySelector('.yt-gp-foot');
        if (foot) {
          const chan = resolveChannelStatus(getSettings());
          const left = foot.querySelector('.yt-gp-foot-left');
          if (left) {
            left.innerHTML = `<span class="yt-gp-dot ${chan.dot === 'warn' ? 'is-warn' : ''}"></span><span>${esc(chan.text)}</span>`;
          }
        }
      }
    }
  });

  document.body.appendChild(sheet);
}

function bindTriggerTap(btn) {
  let pendingTap = null;

  if (typeof globalThis.PointerEvent === 'function') {
    btn.addEventListener('pointerdown', e => {
      e.stopPropagation();
      if (e.isPrimary === false) return;
      pendingTap = {
        id: e.pointerId,
        type: e.pointerType || 'mouse',
        x: Number(e.clientX) || 0,
        y: Number(e.clientY) || 0,
        time: Date.now(),
      };
      if (pendingTap.type !== 'mouse') {
        try { btn.setPointerCapture?.(e.pointerId); } catch { /* ignore */ }
      }
    });

    btn.addEventListener('pointerup', e => {
      if (!pendingTap || e.pointerId !== pendingTap.id) return;
      const tap = pendingTap;
      pendingTap = null;
      // 移动端触摸/手写笔直接在 pointerup 触发，免疫软键盘收起造成的 click 丢失
      if (tap.type !== 'mouse') {
        const dist = Math.hypot((Number(e.clientX) || 0) - tap.x, (Number(e.clientY) || 0) - tap.y);
        const dt = Date.now() - tap.time;
        if (dist <= 16 && dt <= 650) {
          e.preventDefault();
          e.stopPropagation();
          state.lastTouchToggleAt = Date.now();
          toggleSheet();
        }
      }
    });

    btn.addEventListener('pointercancel', () => {
      pendingTap = null;
    });
  } else {
    btn.addEventListener('touchstart', e => {
      e.stopPropagation();
      const t = e.touches?.[0];
      if (!t) return;
      pendingTap = { x: t.clientX, y: t.clientY, time: Date.now() };
    }, { passive: true });

    btn.addEventListener('touchend', e => {
      if (!pendingTap) return;
      const tap = pendingTap;
      pendingTap = null;
      const t = e.changedTouches?.[0];
      const dist = t ? Math.hypot(t.clientX - tap.x, t.clientY - tap.y) : 0;
      if (dist <= 16 && Date.now() - tap.time <= 650) {
        e.preventDefault();
        e.stopPropagation();
        state.lastTouchToggleAt = Date.now();
        toggleSheet();
      }
    });
  }

  btn.addEventListener('click', e => {
    e.preventDefault();
    e.stopPropagation();
    if (Date.now() - state.lastTouchToggleAt < 450) return;
    toggleSheet();
  });

  btn.addEventListener('keydown', e => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      e.stopPropagation();
      toggleSheet();
    }
  });
}

function resolveTriggerHost(placement) {
  if (placement === 'floating') return document.body || null;
  if (placement === 'left_send') {
    return document.getElementById('leftSendForm') || document.getElementById('rightSendForm') || null;
  }
  return document.getElementById('rightSendForm') || null;
}

function applyTriggerPlacementClass(btn, placement) {
  if (!btn) return;
  btn.classList.toggle('is-right-send', placement === 'right_send');
  btn.classList.toggle('is-left-send', placement === 'left_send');
  btn.classList.toggle('is-floating', placement === 'floating');
}

function observeTriggerHost(host) {
  if (!host || host === document.body || typeof globalThis.MutationObserver !== 'function') {
    state.rightSendObserver?.disconnect();
    state.rightSendObserver = null;
    state.observedRightSend = null;
    return;
  }
  if (state.observedRightSend === host && state.rightSendObserver) return;
  state.rightSendObserver?.disconnect();
  state.observedRightSend = host;
  // 仅浅层监听底栏直接子项变动（绝不对 body 用 subtree:true，遵守移动端防闪退铁律）
  state.rightSendObserver = new globalThis.MutationObserver(() => {
    if (!state.mounted || !getSettings().enabled) return;
    if (!document.getElementById(TRIGGER_ID)) {
      mountTriggerButton();
    }
  });
  state.rightSendObserver.observe(host, { childList: true });
}

function mountTriggerButton() {
  const cfg = getSettings();
  const existing = document.getElementById(TRIGGER_ID);
  if (!cfg.enabled) {
    state.rightSendObserver?.disconnect();
    state.rightSendObserver = null;
    state.observedRightSend = null;
    existing?.remove();
    return true;
  }

  const placement = cfg.triggerPlacement || 'right_send';
  const host = resolveTriggerHost(placement);
  if (!host) return false;

  if (existing) {
    if (existing.parentElement !== host) {
      host.appendChild(existing);
    }
    applyTriggerPlacementClass(existing, placement);
    existing.style.display = '';
    existing.classList.toggle('is-open', state.open);
    existing.classList.toggle('is-loading', state.loading);
    observeTriggerHost(host);
    return true;
  }

  // 采用 div[role=button] 且不挂 .interactable、追加到容器末尾并通过 CSS order:-1 排到左侧：
  // 100% 保留 QR 助手等扩展原有的 :first-child / :nth-child(1) / button / + #send_but 选择器，零冲突共存！
  const btn = document.createElement('div');
  btn.id = TRIGGER_ID;
  btn.setAttribute('role', 'button');
  btn.setAttribute('tabindex', '0');
  btn.className = 'yt-gp-trigger';
  btn.title = '砚台 · 替笔（模仿你的口吻接下一段）';
  btn.setAttribute('aria-label', '砚台 · 替笔');
  btn.innerHTML = SVG.quill;
  applyTriggerPlacementClass(btn, placement);
  btn.setAttribute('data-gp-theme', cfg.uiTheme || 'follow');
  bindTriggerTap(btn);

  host.appendChild(btn);
  observeTriggerHost(host);
  btn.classList.toggle('is-open', state.open);
  btn.classList.toggle('is-loading', state.loading);
  return true;
}

function syncExtDrawerCheckbox() {
  const cfg = getSettings();
  const cb = document.getElementById('yt-gp-ext-enabled');
  if (cb) cb.checked = cfg.enabled;
  const sel = document.getElementById('yt-gp-ext-placement');
  if (sel) sel.value = cfg.triggerPlacement;
  const themeSel = document.getElementById('yt-gp-ext-theme');
  if (themeSel) themeSel.value = cfg.uiTheme;
}

function mountExtensionDrawer() {
  if (document.getElementById(EXT_DRAWER_ID)) return;
  const host = document.getElementById('extensions_settings2') || document.getElementById('extensions_settings');
  if (!host) return;

  const cfg = getSettings();
  const wrap = document.createElement('div');
  wrap.id = EXT_DRAWER_ID;
  wrap.className = 'inline-drawer';
  wrap.innerHTML = `
    <div class="inline-drawer-toggle inline-drawer-header">
      <b>砚台 · 替笔</b>
      <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
    </div>
    <div class="inline-drawer-content">
      <div class="yt-gp-ext-body">
        <label class="checkbox_label" for="yt-gp-ext-enabled">
          <input id="yt-gp-ext-enabled" type="checkbox" ${cfg.enabled ? 'checked' : ''} />
          <span>显示「替笔」触发图标</span>
        </label>
        <div class="yt-gp-row" style="align-items:center;gap:8px;">
          <label for="yt-gp-ext-theme" style="font-size:12px;opacity:.82;white-space:nowrap;">面板外观</label>
          <select id="yt-gp-ext-theme" class="text_pole" style="flex:1;min-width:0;">
            <option value="follow" ${cfg.uiTheme === 'follow' ? 'selected' : ''}>跟随酒馆 / 伴侣（默认）</option>
            <option value="dark" ${cfg.uiTheme === 'dark' ? 'selected' : ''}>墨砚深色（独立高对比）</option>
            <option value="light" ${cfg.uiTheme === 'light' ? 'selected' : ''}>素纸浅色（独立高对比）</option>
          </select>
        </div>
        <div class="yt-gp-row" style="align-items:center;gap:8px;">
          <label for="yt-gp-ext-placement" style="font-size:12px;opacity:.82;white-space:nowrap;">图标位置</label>
          <select id="yt-gp-ext-placement" class="text_pole" style="flex:1;min-width:0;">
            <option value="right_send" ${cfg.triggerPlacement === 'right_send' ? 'selected' : ''}>发送键旁（默认）</option>
            <option value="left_send" ${cfg.triggerPlacement === 'left_send' ? 'selected' : ''}>菜单键旁（避让右侧）</option>
            <option value="floating" ${cfg.triggerPlacement === 'floating' ? 'selected' : ''}>独立浮标（防美化遮挡）</option>
          </select>
        </div>
        <div class="yt-gp-row">
          <button type="button" class="menu_button" id="yt-gp-ext-open">打开替笔与接口设置</button>
        </div>
      </div>
    </div>
  `;

  wrap.querySelector('#yt-gp-ext-enabled')?.addEventListener('change', e => {
    updateSettings({ enabled: e.target.checked });
    if (!e.target.checked) closeSheet();
  });
  wrap.querySelector('#yt-gp-ext-theme')?.addEventListener('change', e => {
    updateSettings({ uiTheme: e.target.value });
  });
  wrap.querySelector('#yt-gp-ext-placement')?.addEventListener('change', e => {
    updateSettings({ triggerPlacement: e.target.value });
  });
  wrap.querySelector('#yt-gp-ext-open')?.addEventListener('click', () => {
    openSheet({ autoGenerate: false });
    state.view = 'settings';
    renderSheet();
    schedulePositionCalibrate();
  });

  host.appendChild(wrap);
}

function bindGlobalListeners() {
  const onViewportChange = () => {
    if (state.open && !state.dragging) {
      positionSheet();
    }
  };
  window.addEventListener('resize', onViewportChange);
  window.visualViewport?.addEventListener?.('resize', onViewportChange);
  window.visualViewport?.addEventListener?.('scroll', onViewportChange);
  state.unsubs.push(() => {
    window.removeEventListener('resize', onViewportChange);
    window.visualViewport?.removeEventListener?.('resize', onViewportChange);
    window.visualViewport?.removeEventListener?.('scroll', onViewportChange);
  });

  const onKeydown = e => {
    if (e.key === 'Escape' && state.open) {
      closeSheet();
    }
  };
  document.addEventListener('keydown', onKeydown);
  state.unsubs.push(() => document.removeEventListener('keydown', onKeydown));

  const ctx = getCtx();
  const types = ctx?.eventTypes || ctx?.event_types;
  const src = ctx?.eventSource;
  if (src?.on && types) {
    const clearHintInput = () => {
      state.hint = '';
      const hintInput = document.querySelector(`#${SHEET_ID} .yt-gp-hint-input`);
      if (hintInput && document.activeElement !== hintInput) hintInput.value = '';
    };
    const resetCache = () => {
      state.candidates = [];
      state.lastGenSignature = '';
      state.error = '';
      clearHintInput();
      if (state.loading) cancelGeneration();
      if (state.open) closeSheet();
      mountTriggerButton();
    };
    const onNewMessage = () => {
      state.candidates = [];
      state.lastGenSignature = '';
      clearHintInput();
      if (state.open && state.view === 'pick' && !state.loading) {
        renderSheet();
      }
    };
    const onReady = () => {
      mountTriggerButton();
      mountExtensionDrawer();
    };

    const bindEv = (name, fn) => {
      const ev = types[name];
      if (!ev) return;
      src.on(ev, fn);
      state.unsubs.push(() => (src.removeListener || src.off)?.call(src, ev, fn));
    };

    bindEv('CHAT_CHANGED', resetCache);
    bindEv('MESSAGE_RECEIVED', onNewMessage);
    bindEv('MESSAGE_SENT', onNewMessage);
    bindEv('APP_READY', onReady);
  }
}

function init() {
  if (state.mounted) return;
  state.mounted = true;
  ensureSheetDom();
  mountTriggerButton();
  mountExtensionDrawer();
  bindGlobalListeners();

  // 兜底重试挂载（防止部分主题或延迟 DOM 渲染）
  let tries = 0;
  state.retryTimer = setInterval(() => {
    tries += 1;
    const ok1 = mountTriggerButton();
    mountExtensionDrawer();
    if ((ok1 && document.getElementById(EXT_DRAWER_ID)) || tries >= 15) {
      clearInterval(state.retryTimer);
      state.retryTimer = null;
    }
  }, 600);
}

function destroy() {
  if (!state.mounted) return;
  state.mounted = false;
  if (state.loading) cancelGeneration();
  if (state.retryTimer) {
    clearInterval(state.retryTimer);
    state.retryTimer = null;
  }
  state.rightSendObserver?.disconnect();
  state.rightSendObserver = null;
  state.observedRightSend = null;
  while (state.unsubs.length) {
    const fn = state.unsubs.pop();
    try { fn(); } catch { /* ignore */ }
  }
  closeSheet();
  document.getElementById(TRIGGER_ID)?.remove();
  document.getElementById(SHEET_ID)?.remove();
  document.getElementById(EXT_DRAWER_ID)?.remove();
}

export function onEnable() {
  init();
}

export function onDisable() {
  destroy();
}

if (typeof globalThis.document !== 'undefined') {
  if (typeof globalThis.jQuery === 'function') {
    globalThis.jQuery(() => init());
  } else if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  } else {
    init();
  }
}

globalThis.__yantaiGhostpen = {
  open: openSheet,
  close: closeSheet,
  toggle: toggleSheet,
  generate: runGeneration,
  resetPosition,
  getSettings,
  destroy,
};
