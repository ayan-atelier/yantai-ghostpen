import test from 'node:test';
import assert from 'node:assert/strict';

import {
  DEFAULT_SETTINGS,
  analyzeUserStyle,
  buildGhostpenMessages,
  clampSheetPosition,
  collectRecentStoryContext,
  collectUserStyleSamples,
  computeSampleFingerprint,
  computeSheetPosition,
  normalizeSettings,
  parseCandidates,
  stripHtmlAndStatus,
} from '../core.js';

test('stripHtmlAndStatus extracts <prose> cleanly and strips status/thinking', () => {
  const raw = `<think>内部推理</think><content><wa_sky>天气28度</wa_sky><prose>院门外雨丝斜斜打在青砖上。\n\n他没急着抬头。</prose><szt_card><div>状态栏</div></szt_card><shuyan_recap>提要</shuyan_recap></content>`;
  assert.equal(stripHtmlAndStatus(raw), '院门外雨丝斜斜打在青砖上。\n\n他没急着抬头。');

  const rawNoProse = `<style>.x{color:red}</style><div>窗外起风了。</div><details><summary>账本</summary>隐秘内容</details><p>他把茶推近半寸。</p>`;
  assert.equal(stripHtmlAndStatus(rawNoProse), '窗外起风了。\n他把茶推近半寸。');
});

test('collectUserStyleSamples skips commands/OOC and supplements pinned samples on new chats', () => {
  const chat = [
    { is_user: false, mes: '开场白' },
    { is_user: true, mes: '/echo test' },
    { is_user: true, mes: '$写个番外' },
    { is_user: true, mes: '（OOC：换一下语气）' },
    { is_user: true, mes: '（翻了个白眼，往椅子里一缩）行吧，那你先说清楚，昨晚那碗药到底谁端走的。' },
  ];
  const res = collectUserStyleSamples(chat, {
    userSampleCount: 10,
    pinnedSamples: '（心里暗骂一句老狐狸）嘴上还挺客气，其实早算好了吧。\n---\n我可没答应啊，少顺杆往上爬。',
  });
  assert.equal(res.chatSampleCount, 1);
  assert.equal(res.pinnedUsed, 2);
  assert.equal(res.samples.length, 3);
  assert.ok(res.samples[2].includes('昨晚那碗药'));
});

test('collectUserStyleSamples includes hidden user messages (is_user:true, is_system:true) while skipping true system notices', () => {
  // 模拟开了记忆总结 / 隐藏旧楼层后：前 4 条玩家发言都被酒馆标为 is_system: true，仅最新 1 条未隐藏
  const chat = [
    { is_user: false, is_system: true, mes: '系统欢迎提示' },
    { is_user: true, is_system: true, extra: { isSmallSys: true }, mes: '小型系统注释' },
    { is_user: true, is_system: true, mes: '（靠在门框上挑眉）你今天怎么起得比我还早？' },
    { is_user: false, is_system: true, mes: 'AI旧楼层1' },
    { is_user: true, is_system: true, mes: '行吧行吧，那茶我就先喝了，烫嘴可别怪我。' },
    { is_user: true, is_system: true, mes: '（随手把折扇合上）少拿这套话术糊弄我。' },
    { is_user: true, is_system: true, mes: '真要出门？那把披风带上，外头风硬得很。' },
    { is_user: false, is_system: false, mes: 'AI最新楼层' },
    { is_user: true, is_system: false, mes: '（撇撇嘴）行，算你厉害，我先回去收拾东西。' },
  ];
  const res = collectUserStyleSamples(chat, { userSampleCount: 5, pinnedSamples: '' });
  assert.equal(res.chatSampleCount, 5, '隐藏楼层里的真实玩家发言也应计入语感采样，不再只剩 1 条');
  assert.equal(res.samples.length, 5);
  assert.ok(res.samples[0].includes('靠在门框上挑眉'));
  assert.ok(res.samples[4].includes('算你厉害'));

  // 同时确认剧情上文 collectRecentStoryContext 依然遵守隐藏楼层规则，不把隐藏旧楼塞进上下文
  const storyCtx = collectRecentStoryContext(chat, 6);
  assert.equal(storyCtx.length, 2);
});

test('analyzeUserStyle detects parenthesis habit and quote-less dialogue', () => {
  const samples = [
    '（往后退了半步，心里直犯嘀咕）大姐这话说的，我哪敢啊。',
    '（抬眼瞄了他一眼，假装没听懂）嗯，挺好的，那我就先回屋歇着了？',
    '（撇撇嘴，把茶盏推远一点）少来这套，明知我不想去。',
  ];
  const profile = analyzeUserStyle(samples);
  assert.ok(profile.summary.includes('中文全角括号（）'));
  assert.ok(profile.summary.includes('不套双引号'));

  // 中文方头括号【】必须被精准识别，绝不再误判成「极少用括号」
  const cnSquareSamples = [
    '【清砚下意识缩了缩脖子，把披肩拢紧】谢谢大姐，身上倒是不烧了。',
    '【她把手里那半瓣青橘塞进嘴里，酸得微微眯眼】大概是屋里闷久了。',
    '【清砚还有些不好意思】淮安，明早真的能走吗？',
  ];
  const squareProfile = analyzeUserStyle(cnSquareSamples);
  assert.ok(squareProfile.summary.includes('中文方头括号【】'), '准确识别【】方头括号手癖');
  assert.equal(squareProfile.summary.includes('极少用括号'), false, '绝不反向输出极少用括号的错误指纹');
});

test('collectUserStyleSamples prevents self-cannibalism by prioritizing human-typed messages over ghostpen outputs', () => {
  const gp1 = '【心里微微发怵，只好低头顺从】好吧，都听你的。';
  const gp2 = '【有些不好意思反驳，勉强笑了笑】嗯，那我就先回去了。';
  const gp3 = '【垂下眼帘轻轻点头】知道了，不打扰你。';
  const gp4 = '【缩了缩肩膀小声应道】那行，明早见。';
  const human1 = '【翻了个白眼直接把茶杯推回去】少跟我打哑谜，有话直说。';
  const human2 = '【拎起包就往门口走】这事儿我不管了，爱咋咋地。';
  const human3 = '【挑眉盯着他笑了一声】你猜我信不信你这套说辞？';
  const human4 = '【顺手把门反锁】今天不把账算清楚谁也别想出门。';

  const chat = [
    { is_user: true, mes: human1 },
    { is_user: true, mes: human2 },
    { is_user: true, mes: human3 },
    { is_user: true, mes: human4 },
    { is_user: true, mes: gp1 },
    { is_user: true, mes: gp2 },
    { is_user: true, mes: gp3 },
    { is_user: true, mes: gp4 },
  ];
  const selfFps = new Set([gp1, gp2, gp3, gp4].map(computeSampleFingerprint));
  const res = collectUserStyleSamples(chat, { userSampleCount: 4, selfFingerprints: selfFps });
  assert.equal(res.humanSampleCount, 4, '连用 4 轮替笔后仍优先采满玩家亲手敲过的 4 条楼层');
  assert.equal(res.skippedSelfCount, 4, '跳过 4 条替笔自产楼层防止自噬退化');
  assert.ok(res.samples.every(s => !selfFps.has(computeSampleFingerprint(s))));

  // 若玩家把替笔草稿改写过再发送，指纹变化后会当成玩家手写保留
  const editedGp = '【翻了个白眼】少来这套，明早见！';
  const resEdited = collectUserStyleSamples([...chat, { is_user: true, mes: editedGp }], {
    userSampleCount: 4,
    selfFingerprints: selfFps,
  });
  assert.ok(resEdited.samples.includes(editedGp));
});

test('buildGhostpenMessages embeds samples, recent context, and optional hint', () => {
  const chat = [
    { is_user: false, name: '沈清嘉', mes: '<content><prose>她微微偏过头，看着你手里凉透的茶。</prose></content>' },
    { is_user: true, name: '清砚', mes: '（懒得跟她绕弯子）茶凉了，再换一盏吧。' },
    { is_user: false, name: '沈清嘉', mes: '<content><prose>廊下骤然响起一阵急促的敲门声，门外传来淮安的声音。</prose></content>' },
  ];
  const built = buildGhostpenMessages({
    chat,
    userName: '清砚',
    charName: '沈清嘉',
    userPersona: '清醒爱吐槽的客人',
    settings: DEFAULT_SETTINGS,
    hint: '装晕赖着不开门',
    mode: 'multi',
  });
  assert.equal(built.messages.length, 2);
  assert.ok(built.messages[0].content.includes('三分支强差异硬规'));
  assert.ok(built.messages[0].content.includes('被动受气/窝囊内耗腔'));
  assert.ok(built.messages[0].content.includes('温和暗渡'));
  assert.ok(built.messages[0].content.includes('带刺交锋'));
  assert.ok(built.messages[0].content.includes('干脆破局'));
  assert.equal(built.messages[1].content.includes('<scene_partner'), false, '不再截主卡简介防多 AU 串台');
  assert.ok(built.messages[1].content.includes('<user_style_samples count="1">'));
  assert.ok(built.messages[1].content.includes('装晕赖着不开门'));
  assert.ok(built.messages[1].content.includes('急促的敲门声'));
  assert.equal(built.meta.contextCount, 3);

  const builtNoHint = buildGhostpenMessages({
    chat,
    userName: '清砚',
    charName: '沈清嘉',
    settings: DEFAULT_SETTINGS,
    mode: 'multi',
  });
  assert.ok(builtNoHint.messages[0].content.includes('顺势推进'));
  assert.ok(builtNoHint.messages[0].content.includes('反向拉扯'));
  assert.ok(builtNoHint.messages[0].content.includes('跳脱破局'));
  assert.ok(builtNoHint.messages[0].content.includes('大动作推进节奏'));
});

test('parseCandidates handles clean JSON, fenced JSON with think tag, fallback numbered list, and single mode', () => {
  const jsonReply = `<think>先想三条</think>\n\`\`\`json\n[{"label":"顺势接戏","text":"（顺手把茶杯放回桌上）行啊，那你去开。"},{"label":"拉扯试探","text":"外头谁呀，这么急？"},{"label":"换个路数","text":"（往椅背一靠）突然有点头晕，大姐替我挡一下呗。"}]\n\`\`\``;
  const parsed = parseCandidates(jsonReply, 'multi');
  assert.equal(parsed.length, 3);
  assert.equal(parsed[0].label, '顺势接戏');
  assert.ok(parsed[2].text.includes('突然有点头晕'));

  const numberedFallback = `1. 【顺势接戏】那行，我先回屋了。\n2. 【嘴硬反呛】你管我去哪儿呢。`;
  const parsedFallback = parseCandidates(numberedFallback, 'multi');
  assert.equal(parsedFallback.length, 2);
  assert.equal(parsedFallback[1].label, '嘴硬反呛');

  const single = parseCandidates('<think>ok</think><prose>（皱眉看他一眼）少拿这套糊弄我。</prose>', 'single');
  assert.equal(single.length, 1);
  assert.equal(single[0].text, '（皱眉看他一眼）少拿这套糊弄我。');
});

test('normalizeSettings clamps bounds safely, supports 0s unlimited timeout, and migrates v1 45s/1200 defaults', () => {
  assert.equal(DEFAULT_SETTINGS.autoGenerateOnOpen, false);
  assert.equal(DEFAULT_SETTINGS.triggerPlacement, 'right_send');
  assert.equal(DEFAULT_SETTINGS.uiTheme, 'follow');
  assert.equal(DEFAULT_SETTINGS.timeoutSeconds, 180);
  assert.equal(DEFAULT_SETTINGS.maxTokens, 4096);

  const s = normalizeSettings({ userSampleCount: 999, recentContextTurns: 0, temperature: 5, apiMode: 'bad', triggerPlacement: 'bad', uiTheme: 'bad' });
  assert.equal(s.userSampleCount, 24);
  assert.equal(s.recentContextTurns, 2);
  assert.equal(s.temperature, 1.5);
  assert.equal(s.apiMode, 'st_mate_aux');
  assert.equal(s.triggerPlacement, 'right_send');
  assert.equal(s.uiTheme, 'follow');
  assert.equal(normalizeSettings({ triggerPlacement: 'left_send' }).triggerPlacement, 'left_send');
  assert.equal(normalizeSettings({ triggerPlacement: 'floating' }).triggerPlacement, 'floating');
  assert.equal(normalizeSettings({ uiTheme: 'dark' }).uiTheme, 'dark');
  assert.equal(normalizeSettings({ uiTheme: 'light' }).uiTheme, 'light');
  assert.equal(s.autoGenerateOnOpen, false);
  assert.equal(s.timeoutSeconds, 180);
  assert.equal(s.maxTokens, 4096);
  assert.equal(normalizeSettings({ autoGenerateOnOpen: true }).autoGenerateOnOpen, true);

  // 0 表示不限时（不强制断开）
  assert.equal(normalizeSettings({ settingsVersion: 2, timeoutSeconds: 0 }).timeoutSeconds, 0);
  assert.equal(normalizeSettings({ settingsVersion: 2, timeoutSeconds: 999 }).timeoutSeconds, 600);

  // v1 老用户存盘过的 45s / 1200 自动迁移到新默认值；用户特意手改过的 90s / 2048 保留不动
  const migrated = normalizeSettings({ timeoutSeconds: 45, maxTokens: 1200 });
  assert.equal(migrated.timeoutSeconds, 180);
  assert.equal(migrated.maxTokens, 4096);

  const customOld = normalizeSettings({ timeoutSeconds: 90, maxTokens: 2048 });
  assert.equal(customOld.timeoutSeconds, 90);
  assert.equal(customOld.maxTokens, 2048);
});

test('collectRecentStoryContext trims oversized older messages while preserving latest hook', () => {
  const longOld = '甲'.repeat(1800);
  const longLatest = `${'乙'.repeat(2600)}结尾关键钩子句`;
  const ctx = collectRecentStoryContext([
    { is_user: false, name: '角色', mes: longOld },
    { is_user: false, name: '角色', mes: longLatest },
  ], 4);
  assert.equal(ctx.length, 2);
  assert.ok(ctx[0].text.length < 1000);
  assert.ok(ctx[1].text.endsWith('结尾关键钩子句'));
});

test('clampSheetPosition keeps sheet inside mobile visualViewport even under keyboard shrink', () => {
  const res = clampSheetPosition({
    x: 420,
    y: 760,
    sheetWidth: 380,
    sheetHeight: 300,
    viewport: { left: 0, top: 0, width: 390, height: 420 },
    margin: 6,
    safeTop: 8,
    safeBottom: 8,
  });
  assert.equal(res.width, 378);
  assert.equal(res.x, 6);
  assert.ok(res.y >= 8 && res.y <= 112);
});

test('computeSheetPosition anchors above composer by default and preserves clamped custom drag position', () => {
  const anchored = computeSheetPosition({
    viewport: { left: 0, top: 0, width: 1280, height: 800 },
    sheetHeight: 300,
    anchorRect: { top: 730, height: 52 },
    sheldRect: { left: 260, width: 760 },
    savedPos: { x: 0, y: 0, custom: false },
    isMobile: false,
  });
  assert.equal(anchored.width, 640);
  assert.equal(anchored.x, 320); // centered in #sheld (260 + 760/2 - 640/2)
  assert.equal(anchored.y, 420); // 730 - 300 - 10

  const dragged = computeSheetPosition({
    viewport: { left: 0, top: 0, width: 390, height: 844 },
    sheetHeight: 320,
    anchorRect: { top: 770, height: 52 },
    savedPos: { x: 10, y: 24, custom: true },
    isMobile: true,
    margin: 6,
  });
  assert.equal(dragged.x, 6);
  assert.equal(dragged.y, 24);
  assert.equal(dragged.width, 378);
});

test('mobile tap opens sheet once without auto-generating, drag moves sheet, and outside chat clicks keep sheet open', async () => {
  const byId = new Map();
  const docListeners = new Map();
  const winListeners = new Map();

  function addL(map, type, fn) {
    if (!map.has(type)) map.set(type, new Set());
    map.get(type).add(fn);
  }
  function remL(map, type, fn) {
    map.get(type)?.delete(fn);
  }
  function emit(map, type, evt) {
    for (const fn of [...(map.get(type) || [])]) fn(evt);
  }

  function makeEl(tag, id = '') {
    const listeners = new Map();
    const classSet = new Set();
    const el = {
      tagName: tag.toUpperCase(),
      id,
      type: '',
      value: '',
      title: '',
      hidden: false,
      disabled: false,
      style: {},
      dataset: {},
      attributes: {},
      children: [],
      parentElement: null,
      offsetHeight: 280,
      get className() { return [...classSet].join(' '); },
      set className(v) {
        classSet.clear();
        String(v || '').split(/\s+/).filter(Boolean).forEach(c => classSet.add(c));
      },
      classList: {
        add: (...a) => a.forEach(c => classSet.add(c)),
        remove: (...a) => a.forEach(c => classSet.delete(c)),
        toggle: (c, f) => (f === undefined ? (classSet.has(c) ? classSet.delete(c) : classSet.add(c)) : (f ? classSet.add(c) : classSet.delete(c))),
        contains: c => classSet.has(c),
      },
      _innerHTML: '',
      get innerHTML() { return this._innerHTML; },
      set innerHTML(v) {
        this._innerHTML = String(v);
        if (this.id === 'yt-gp-sheet' && !this._partsBuilt) {
          this._partsBuilt = true;
          const head = makeEl('div'); head.className = 'yt-gp-head';
          const hintBar = makeEl('div'); hintBar.className = 'yt-gp-hint-bar';
          const hintInput = makeEl('input'); hintInput.className = 'yt-gp-hint-input';
          const goBtn = makeEl('button'); goBtn.dataset.gpAct = 'regen';
          hintBar.appendChild(hintInput);
          hintBar.appendChild(goBtn);
          const body = makeEl('div'); body.className = 'yt-gp-body';
          const foot = makeEl('div'); foot.className = 'yt-gp-foot';
          this.appendChild(head);
          this.appendChild(hintBar);
          this.appendChild(body);
          this.appendChild(foot);
        }
      },
      setAttribute(k, v) { this.attributes[k] = String(v); },
      getAttribute(k) { return this.attributes[k] ?? null; },
      addEventListener(type, fn) { addL(listeners, type, fn); },
      removeEventListener(type, fn) { remL(listeners, type, fn); },
      dispatchEvent(evt) {
        evt.target ??= this;
        emit(listeners, evt.type, evt);
      },
      closest(sel) {
        if (sel.includes('.yt-gp-head-actions') && classSet.has('yt-gp-head-actions')) return this;
        if (sel.includes('button') && this.tagName === 'BUTTON') return this;
        if (sel.includes('[data-gp-set-theme]') && this.dataset.gpSetTheme) return this;
        if (sel.includes('[data-gp-theme]') && (this.dataset.gpTheme || this.attributes['data-gp-theme'])) return this;
        return this.parentElement?.closest?.(sel) || null;
      },
      contains(node) {
        if (node === this) return true;
        return this.children.some(c => c.contains(node));
      },
      querySelector(sel) {
        const cls = sel.startsWith('.') ? sel.slice(1) : null;
        for (const c of this.children) {
          if (cls && c.classList.contains(cls)) return c;
          if (sel === '[data-gp-act="regen"]' && c.dataset.gpAct === 'regen') return c;
          const deep = c.querySelector(sel);
          if (deep) return deep;
        }
        return null;
      },
      querySelectorAll() { return []; },
      getBoundingClientRect() {
        return {
          left: parseFloat(this.style.left) || 12,
          top: parseFloat(this.style.top) || 400,
          width: parseFloat(this.style.width) || 378,
          height: this.offsetHeight || 280,
        };
      },
      setPointerCapture() {},
      appendChild(c) {
        if (c.parentElement) {
          const idx = c.parentElement.children.indexOf(c);
          if (idx >= 0) c.parentElement.children.splice(idx, 1);
        }
        c.parentElement = this;
        this.children.push(c);
        if (c.id) byId.set(c.id, c);
        return c;
      },
      insertBefore(c, ref) {
        c.parentElement = this;
        const i = this.children.indexOf(ref);
        if (i >= 0) this.children.splice(i, 0, c); else this.children.push(c);
        if (c.id) byId.set(c.id, c);
        return c;
      },
      prepend(c) { c.parentElement = this; this.children.unshift(c); if (c.id) byId.set(c.id, c); },
      remove() {
        if (this.parentElement) {
          const i = this.parentElement.children.indexOf(this);
          if (i >= 0) this.parentElement.children.splice(i, 1);
          this.parentElement = null;
        }
        if (this.id) byId.delete(this.id);
      },
    };
    if (id) byId.set(id, el);
    return el;
  }

  const body = makeEl('body');
  const sendForm = makeEl('div', 'send_form');
  sendForm.getBoundingClientRect = () => ({ left: 0, top: 770, width: 390, height: 54 });
  const leftSend = makeEl('div', 'leftSendForm');
  const rightSend = makeEl('div', 'rightSendForm');
  const qrBtn = makeEl('button', 'qra-trigger-btn');
  const sendBut = makeEl('div', 'send_but');
  const ext2 = makeEl('div', 'extensions_settings2');
  rightSend.appendChild(qrBtn);
  rightSend.appendChild(sendBut);
  sendForm.appendChild(leftSend);
  sendForm.appendChild(rightSend);
  body.appendChild(sendForm);
  body.appendChild(ext2);

  let auxCallCount = 0;
  const controlKey = Symbol.for('yantai.control.registry.v1');
  globalThis[controlKey] = {
    version: 1,
    modules: new Map([['st-mate', {
      inspectAuxChannel: () => ({ available: true, model: 'flash-lite' }),
      requestAuxCompletion: async () => {
        auxCallCount += 1;
        return { ok: true, cleanText: '[{"label":"顺势接戏","text":"行吧，那先这样。"}]' };
      },
    }]]),
  };

  globalThis.PointerEvent = class PointerEvent {};
  globalThis.window = {
    innerWidth: 390,
    innerHeight: 844,
    visualViewport: { offsetLeft: 0, offsetTop: 0, width: 390, height: 844, addEventListener() {}, removeEventListener() {} },
    addEventListener: (t, fn) => addL(winListeners, t, fn),
    removeEventListener: (t, fn) => remL(winListeners, t, fn),
  };
  globalThis.document = {
    readyState: 'complete',
    body,
    documentElement: { clientWidth: 390, clientHeight: 844 },
    activeElement: null,
    getElementById: id => byId.get(id) || null,
    createElement: tag => makeEl(tag),
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener: (t, fn) => addL(docListeners, t, fn),
    removeEventListener: (t, fn) => remL(docListeners, t, fn),
  };
  globalThis.jQuery = fn => fn();
  const extSettingsStore = {};
  globalThis.SillyTavern = {
    getContext: () => ({
      extensionSettings: extSettingsStore,
      saveSettingsDebounced() {},
      chat: [{ is_user: false, name: '对方', mes: '今晚风很大。' }],
      name1: '清砚',
      name2: '对方',
      eventSource: { on() {}, removeListener() {} },
      eventTypes: { CHAT_CHANGED: 'c', MESSAGE_RECEIVED: 'r', MESSAGE_SENT: 's', APP_READY: 'a' },
    }),
  };

  const mod = await import(`../index.js?t=${Date.now()}`);
  const trigger = byId.get('yt-gp-trigger');
  const sheet = byId.get('yt-gp-sheet');
  assert.ok(trigger, 'trigger mounted');
  assert.ok(sheet, 'sheet mounted');
  assert.equal(sheet.hidden, true);

  // 0. QR 助手零冲突校验：替笔采用 div[role=button] 且追加于 #rightSendForm 末尾，绝不抢占 QR 助手 :first-child / + #send_but 槽位
  assert.equal(trigger.tagName, 'DIV');
  assert.equal(trigger.getAttribute('role'), 'button');
  assert.equal(trigger.classList.contains('interactable'), false, '不挂 .interactable 防被美化主题当成 QR/发送键重绘');
  assert.equal(trigger.classList.contains('is-right-send'), true);
  assert.equal(rightSend.children[0], qrBtn, 'QR 助手保持为 #rightSendForm 首子节点 (:first-child)');
  assert.equal(rightSend.children[1], sendBut, 'QR 助手保持紧贴 #send_but 之前 (+ #send_but)');
  assert.equal(rightSend.children[2], trigger, '替笔追加于末尾并通过 CSS order:-1 视觉左移');

  // 1. Mobile touch tap (pointerdown + pointerup + delayed synthetic click) opens ONCE without auto-generating
  const noop = () => {};
  trigger.dispatchEvent({ type: 'pointerdown', pointerId: 1, pointerType: 'touch', isPrimary: true, clientX: 330, clientY: 790, stopPropagation: noop, preventDefault: noop });
  trigger.dispatchEvent({ type: 'pointerup', pointerId: 1, pointerType: 'touch', clientX: 331, clientY: 792, stopPropagation: noop, preventDefault: noop });
  trigger.dispatchEvent({ type: 'click', stopPropagation: noop, preventDefault: noop });

  assert.equal(sheet.hidden, false, 'sheet stays open after mobile touch + synthetic click');
  assert.equal(sheet.classList.contains('is-open'), true);
  assert.equal(auxCallCount, 0, 'opening does NOT auto-generate by default');

  // 2. Clicking outside (e.g. reading/scrolling chat) does NOT close sheet
  emit(docListeners, 'click', { target: body });
  assert.equal(sheet.hidden, false, 'outside click keeps floating sheet open for reading chat');

  // 3. Dragging header moves sheet to custom position
  const head = sheet.querySelector('.yt-gp-head');
  const beforeTop = parseFloat(sheet.style.top);
  head.dispatchEvent({ type: 'pointerdown', button: 0, pointerId: 2, clientX: 120, clientY: beforeTop + 12, target: head, stopPropagation: noop });
  emit(winListeners, 'pointermove', { pointerId: 2, clientX: 120, clientY: 60 });
  emit(winListeners, 'pointerup', { type: 'pointerup', pointerId: 2, clientX: 120, clientY: 60 });
  assert.notEqual(parseFloat(sheet.style.top), beforeTop, 'dragging header updates sheet top');
  assert.ok(parseFloat(sheet.style.top) < beforeTop, 'sheet moved upward cleanly');

  // 4. Explicit click on 生成 triggers generation
  const goBtn = sheet.querySelector('[data-gp-act="regen"]');
  sheet.dispatchEvent({ type: 'click', target: goBtn, stopPropagation: noop });
  await new Promise(r => setTimeout(r, 20));
  assert.equal(auxCallCount, 1, 'explicit Generate click calls API once');

  // 4.5. 切换图标位置（菜单键旁 / 独立浮标）与禁用时彻底从 DOM 移除（绝不留幽灵节点阻挡 QR 助手）
  const placementLeftBtn = makeEl('button');
  placementLeftBtn.dataset.gpPlacement = 'left_send';
  sheet.dispatchEvent({ type: 'click', target: placementLeftBtn, stopPropagation: noop });
  assert.equal(byId.get('yt-gp-trigger')?.parentElement, leftSend, '切至菜单键旁后移入 #leftSendForm');
  assert.equal(rightSend.children.length, 2, '#rightSendForm 仅剩原版 QR 助手与发送键');

  const placementFloatBtn = makeEl('button');
  placementFloatBtn.dataset.gpPlacement = 'floating';
  sheet.dispatchEvent({ type: 'click', target: placementFloatBtn, stopPropagation: noop });
  assert.equal(byId.get('yt-gp-trigger')?.parentElement, body, '切至独立浮标后挂载至 body');
  assert.equal(byId.get('yt-gp-trigger')?.classList.contains('is-floating'), true);

  const placementBackBtn = makeEl('button');
  placementBackBtn.dataset.gpPlacement = 'right_send';
  sheet.dispatchEvent({ type: 'click', target: placementBackBtn, stopPropagation: noop });
  assert.equal(byId.get('yt-gp-trigger')?.parentElement, rightSend);

  // 模拟取消勾选「显示替笔图标」：必须直接从 DOM 移除而非留 display:none 占坑
  const disableCb = makeEl('input');
  disableCb.type = 'checkbox';
  disableCb.checked = false;
  disableCb.dataset.gpBool = 'enabled';
  sheet.dispatchEvent({ type: 'change', target: disableCb });
  assert.equal(byId.get('yt-gp-trigger'), undefined, '禁用替笔图标后必须彻底移除 DOM 节点');
  assert.deepEqual(rightSend.children, [qrBtn, sendBut], '#rightSendForm 100% 复原，QR 助手立刻回来');

  // 重新开启后自动重新挂载回末尾
  disableCb.checked = true;
  sheet.dispatchEvent({ type: 'change', target: disableCb });
  assert.ok(byId.get('yt-gp-trigger'), '重新开启后自动复原挂载');
  assert.equal(rightSend.children[0], qrBtn);
  assert.equal(rightSend.children[1], sendBut);

  // 4.6. 点击方向输入框绝不能误触 #yt-gp-sheet[data-gp-theme] 把设置页渲染出来
  const hintInput = sheet.querySelector('.yt-gp-hint-input');
  const bodyEl = sheet.querySelector('.yt-gp-body');
  assert.ok(hintInput && bodyEl);
  sheet.dispatchEvent({ type: 'click', target: hintInput, stopPropagation: noop });
  assert.equal(
    String(bodyEl.innerHTML || '').includes('yt-gp-settings'),
    false,
    '点击方向输入框时绝不能误把设置页渲染到正文区',
  );

  // 4.7. 切换面板外观（墨砚深色 / 素纸浅色 / 跟随酒馆）同步 data-gp-theme 属性
  const themeLightBtn = makeEl('button');
  themeLightBtn.dataset.gpSetTheme = 'light';
  sheet.dispatchEvent({ type: 'click', target: themeLightBtn, stopPropagation: noop });
  assert.equal(sheet.getAttribute('data-gp-theme'), 'light', '切换素纸浅色后浮窗立即应用浅色令牌');
  assert.equal(byId.get('yt-gp-trigger')?.getAttribute('data-gp-theme'), 'light');

  const themeDarkBtn = makeEl('button');
  themeDarkBtn.dataset.gpSetTheme = 'dark';
  sheet.dispatchEvent({ type: 'click', target: themeDarkBtn, stopPropagation: noop });
  assert.equal(sheet.getAttribute('data-gp-theme'), 'dark', '切换墨砚深色后浮窗立即应用深色令牌');

  const themeFollowBtn = makeEl('button');
  themeFollowBtn.dataset.gpSetTheme = 'follow';
  sheet.dispatchEvent({ type: 'click', target: themeFollowBtn, stopPropagation: noop });
  assert.equal(sheet.getAttribute('data-gp-theme'), 'follow');

  // 5. Clean teardown via onDisable
  mod.onDisable();
  assert.equal(byId.get('yt-gp-trigger'), undefined);
  assert.equal(byId.get('yt-gp-sheet'), undefined);
});
