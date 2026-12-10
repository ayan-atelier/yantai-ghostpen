/**
 * 砚台 · 替笔 (yantai-ghostpen) · 纯逻辑核心模块（零 DOM 依赖，便于单测与维护）
 *
 * 职责：
 * 1. 配置规范化与默认值管理；
 * 2. 清洗酒馆消息中的状态栏 / HTML / <prose> 标签，提取纯净剧情上下文；
 * 3. 从当前聊天（及可选的固定底样）中采集玩家本人的历史 User 输入，并计算轻量语感指纹；
 * 4. 构造防 AI 腔、贴合玩家打字手癖的「替笔」提示词；
 * 5. 稳健解析多候选 JSON 或单条纯文本（兼容思考标签、Markdown 围栏与弱模型回退格式）。
 */

export const EXTENSION_KEY = 'yantai_ghostpen';

export const SETTINGS_VERSION = 2;

export const SELF_FINGERPRINT_STORAGE_KEY = 'yt_gp_self_fingerprints_v1';
export const MAX_SELF_FINGERPRINTS = 80;

export const DEFAULT_SETTINGS = Object.freeze({
  settingsVersion: SETTINGS_VERSION,
  enabled: true,
  apiMode: 'st_mate_aux', // 'st_mate_aux' | 'main' | 'custom'
  mainModelOverride: '',
  customApiUrl: '',
  customModel: '',
  mode: 'multi', // 'multi' (3 条候选) | 'single' (单条直填)
  autoGenerateOnOpen: false, // 默认点开先不自动生成，方便先留一句方向再点生成
  autoSendOnPick: false, // 点候选卡片后直接发送（躺平模式）
  composerAutoExpand: true, // 联动 SillyTavern 伴侣：打字时自动切换为上排满宽输入框 + 下排图标行
  triggerPlacement: 'right_send', // 'right_send' (发送键旁) | 'left_send' (菜单键旁) | 'floating' (独立浮标)
  uiTheme: 'follow', // 'follow' (跟随酒馆/伴侣) | 'dark' (独立墨砚深色) | 'light' (独立素纸浅色)
  userSampleCount: 12, // 采样当前聊天最近多少条 User 输入
  recentContextTurns: 6, // 参考最近多少条对话消息（含双方）
  includePersona: true, // 是否带入当前玩家人设
  pinnedSamples: '', // 新档/样本少时的固定语感底样（每条之间空一行或用 --- 分隔）
  customStyleNote: '', // 额外补充口癖说明（可选）
  temperature: 0.85,
  maxTokens: 4096,
  timeoutSeconds: 180, // 默认 180 秒（与伴侣副通道一致）；填 0 表示不限时，仅手动点「停止」取消
});

function clampInt(val, min, max, fallback) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

function clampFloat(val, min, max, fallback) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n * 100) / 100));
}

export function normalizeSettings(raw = {}) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const prevVersion = Number(src.settingsVersion) || 1;
  const apiMode = ['st_mate_aux', 'main', 'custom'].includes(src.apiMode)
    ? src.apiMode
    : DEFAULT_SETTINGS.apiMode;
  const mode = src.mode === 'single' ? 'single' : 'multi';
  const triggerPlacement = ['right_send', 'left_send', 'floating'].includes(src.triggerPlacement)
    ? src.triggerPlacement
    : DEFAULT_SETTINGS.triggerPlacement;
  const uiTheme = ['follow', 'dark', 'light'].includes(src.uiTheme)
    ? src.uiTheme
    : DEFAULT_SETTINGS.uiTheme;

  // 从 v1 旧默认值无感迁移：避免早先存盘过的用户继续被 45s / 1200 token 卡断
  const rawTimeout =
    prevVersion < 2 && Number(src.timeoutSeconds) === 45
      ? DEFAULT_SETTINGS.timeoutSeconds
      : src.timeoutSeconds;
  const rawMaxTokens =
    prevVersion < 2 && Number(src.maxTokens) === 1200
      ? DEFAULT_SETTINGS.maxTokens
      : src.maxTokens;

  const parsedTimeout = Number(rawTimeout);
  const timeoutSeconds =
    rawTimeout === '' || rawTimeout === undefined || rawTimeout === null || !Number.isFinite(parsedTimeout)
      ? DEFAULT_SETTINGS.timeoutSeconds
      : parsedTimeout <= 0
        ? 0
        : clampInt(parsedTimeout, 10, 600, DEFAULT_SETTINGS.timeoutSeconds);

  return {
    settingsVersion: SETTINGS_VERSION,
    enabled: src.enabled !== false,
    apiMode,
    mainModelOverride: typeof src.mainModelOverride === 'string' ? src.mainModelOverride.trim() : '',
    customApiUrl: typeof src.customApiUrl === 'string' ? src.customApiUrl.trim() : '',
    customModel: typeof src.customModel === 'string' ? src.customModel.trim() : '',
    mode,
    autoGenerateOnOpen: Boolean(src.autoGenerateOnOpen),
    autoSendOnPick: Boolean(src.autoSendOnPick),
    composerAutoExpand: src.composerAutoExpand !== false,
    triggerPlacement,
    uiTheme,
    userSampleCount: clampInt(src.userSampleCount, 3, 24, DEFAULT_SETTINGS.userSampleCount),
    recentContextTurns: clampInt(src.recentContextTurns, 2, 14, DEFAULT_SETTINGS.recentContextTurns),
    includePersona: src.includePersona !== false,
    pinnedSamples: typeof src.pinnedSamples === 'string' ? src.pinnedSamples.slice(0, 6000) : '',
    customStyleNote: typeof src.customStyleNote === 'string' ? src.customStyleNote.trim().slice(0, 400) : '',
    temperature: clampFloat(src.temperature, 0.1, 1.5, DEFAULT_SETTINGS.temperature),
    maxTokens: clampInt(rawMaxTokens, 256, 16384, DEFAULT_SETTINGS.maxTokens),
    timeoutSeconds,
  };
}

export function normalizeApiUrl(rawUrl = '') {
  let u = String(rawUrl || '').trim();
  if (!u) return '';
  u = u.replace(/\/+$/, '');
  u = u.replace(/\/chat\/completions$/i, '');
  return u;
}

/**
 * 清洗助手楼层中的状态栏、思考标签、HTML 与样式块，只保留干净小说正文。
 */
export function stripHtmlAndStatus(raw = '') {
  let text = String(raw || '');
  if (!text.trim()) return '';

  // 移除思考过程块与 HTML 注释
  text = text.replace(/<(think|thinking|thought|reasoning)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '');
  text = text.replace(/<!--[\s\S]*?-->/g, '');

  // 若含 <prose>...</prose>（书砚/砚台等预设标准标签），直接提取纯正文
  const proseMatches = [...text.matchAll(/<prose\b[^>]*>([\s\S]*?)<\/prose\s*>/gi)];
  if (proseMatches.length > 0) {
    text = proseMatches.map(m => m[1]).join('\n\n');
  } else {
    // 否则剥离常见附加区块、样式、脚本、状态栏标签与 HTML（用反向引用确保同名配对闭合）
    text = text.replace(/<(style|script|details|shuyan_recap|svg)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '');
    text = text.replace(/<(wa_sky|cen_postal|status_bar|status|panel|hud|szt_[a-z0-9_-]+)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '');
    text = text.replace(/<\/?(?:content|prose|div|span|p|br|section|article|header|footer|table|tr|td|th|ul|ol|li|b|i|em|strong|small|hr|img|a|font|center)\b[^>]*>/gi, m =>
      /^<(?:br|\/p|\/div|\/li|\/tr)/i.test(m) ? '\n' : ''
    );
    text = text.replace(/<[^>]{1,120}>/g, '');
  }

  return text
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * 解析玩家手动保存的「固定语感底样」（按 --- 或双空行拆条）。
 */
export function parsePinnedSamples(raw = '') {
  const text = String(raw || '').trim();
  if (!text) return [];
  const blocks = /\n\s*---+\s*\n/.test(text)
    ? text.split(/\n\s*---+\s*\n/)
    : text.split(/\n{2,}/);
  return blocks
    .map(s => s.trim())
    .filter(s => s.length >= 2)
    .slice(0, 12);
}

/**
 * 判断一条 User 输入是否属于命令/OOC/无意义占位，尽量不污染风格采样。
 */
export function isUsableUserSample(text = '') {
  const s = String(text || '').trim();
  if (!s) return false;
  if (s.startsWith('/') || s.startsWith('$')) return false;
  if (/^[（(]\s*ooc\b/i.test(s)) return false;
  return true;
}

const REAL_SYSTEM_EXTRA_TYPES = new Set([
  'narrator',
  'comment',
  'generic',
  'help',
  'welcome',
  'empty',
  'assistant_note',
]);

/**
 * 判断一条聊天记录是否属于玩家本人发出的 RP 消息：
 * 注意：SillyTavern 的「隐藏楼层 (/hide)」以及各类总结/记忆插件自动隐藏旧楼层时，
 * 都会把旧消息的 `is_system` 设为 `true`（同时保留 `is_user: true`）；
 * 真正的系统提示消息在酒馆里 `is_user` 始终为 `false`（或带有 isSmallSys / 系统 extra.type）。
 * 风格采样应包含玩家被隐藏的旧楼层发言，避免开了自动隐藏后永远只采到最近 1 条！
 */
function isRealUserMessage(m) {
  if (!m || !m.is_user) return false;
  if (m.extra?.isSmallSys) return false;
  const extType = String(m.extra?.type || '').trim().toLowerCase();
  if (extType && REAL_SYSTEM_EXTRA_TYPES.has(extType)) return false;
  return true;
}

/**
 * 计算用户/替笔文本的轻量标准化指纹（仅存长度与双哈希，绝不落盘明文）。
 * 用于识别“替笔原样填入后发出的楼层”，避免连用多轮替笔产生样本自噬循环；
 * 若玩家对替笔草稿做过明显改写再发，指纹不同，自然会保留为玩家本人风格。
 */
export function computeSampleFingerprint(raw = '') {
  const norm = String(raw || '').replace(/\s+/g, ' ').trim();
  if (!norm) return '';
  let h1 = 2166136261;
  let h2 = 5381;
  for (let i = 0; i < norm.length; i += 1) {
    const ch = norm.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 16777619) >>> 0;
    h2 = ((h2 << 5) + h2 + ch) >>> 0;
  }
  return `${norm.length}:${h1.toString(36)}:${h2.toString(36)}`;
}

/**
 * 采集玩家本人在当前聊天中的历史输入样本（主）+ 可选固定底样（辅）。
 * 防样本自噬：传入 `selfFingerprints` 时优先采集玩家亲手敲过的楼层，跳过替笔自产楼层；
 * 仅当玩家手敲样本与固定底样合计仍不足 4 条时，才回退借用少量替笔旧楼兜底。
 */
export function collectUserStyleSamples(chat = [], options = {}) {
  const maxCount = clampInt(options.userSampleCount, 3, 24, DEFAULT_SETTINGS.userSampleCount);
  const pinnedList = parsePinnedSamples(options.pinnedSamples || '');
  const selfSet = options.selfFingerprints instanceof Set
    ? options.selfFingerprints
    : new Set(Array.isArray(options.selfFingerprints) ? options.selfFingerprints : []);

  const humanRawMsgs = [];
  const selfRawMsgs = [];
  if (Array.isArray(chat)) {
    for (let i = 0; i < chat.length; i++) {
      const m = chat[i];
      if (!isRealUserMessage(m)) continue;
      const rawText = m.mes || (Array.isArray(m.swipes) ? m.swipes[m.swipe_id ?? 0] : '');
      const body = String(rawText || '').trim();
      if (!isUsableUserSample(body)) continue;
      const fp = selfSet.size > 0 ? computeSampleFingerprint(body) : '';
      if (fp && selfSet.has(fp)) {
        selfRawMsgs.push(body);
      } else {
        humanRawMsgs.push(body);
      }
    }
  }

  const trimSample = s => (s.length > 420 ? `${s.slice(0, 420)}…` : s);
  // 优先挑字数 >= 4 的实质输入，避免“。”“继续”冲淡样本；若玩家本来就偏极短句则保留全部
  const humanSubstantial = humanRawMsgs.filter(s => s.replace(/\s+/g, '').length >= 4);
  const humanPool = humanSubstantial.length >= 2 ? humanSubstantial : humanRawMsgs;
  const fromHuman = humanPool.slice(-maxCount).map(trimSample);

  // 当当前存档玩家手敲发言不足 4 条时，优先用固定语感底样补足（不被替笔自产样本抢位）
  let samples = [...fromHuman];
  let pinnedUsed = 0;
  if (samples.length < 4 && pinnedList.length > 0) {
    const need = Math.min(pinnedList.length, Math.max(4, maxCount) - samples.length);
    const supplement = pinnedList.slice(0, need);
    samples = [...supplement, ...samples];
    pinnedUsed = supplement.length;
  }

  // 极端兜底：全程几乎都用替笔且未设固定底样时，最多借用少量替笔旧楼凑够 4 条参考
  let selfFallbackUsed = 0;
  if (samples.length < Math.min(4, maxCount) && selfRawMsgs.length > 0) {
    const selfSub = selfRawMsgs.filter(s => s.replace(/\s+/g, '').length >= 4);
    const selfPool = selfSub.length >= 2 ? selfSub : selfRawMsgs;
    const need = Math.min(4, maxCount) - samples.length;
    const fallback = selfPool.slice(-need).map(trimSample);
    samples = [...fallback, ...samples];
    selfFallbackUsed = fallback.length;
  }

  return {
    samples,
    chatSampleCount: fromHuman.length + selfFallbackUsed,
    humanSampleCount: fromHuman.length,
    skippedSelfCount: Math.max(0, selfRawMsgs.length - selfFallbackUsed),
    pinnedUsed,
    totalCount: samples.length,
  };
}

/**
 * 轻量统计玩家的打字手癖，避免模型擅自加双引号、乱飙长散文。
 */
export function analyzeUserStyle(samples = []) {
  if (!Array.isArray(samples) || samples.length === 0) {
    return {
      avgLen: 60,
      minTarget: 25,
      maxTarget: 110,
      summary: '当前暂无玩家历史样本，请用自然克制、贴合日常口语的短段回复（约 25–100 字），不要写成 AI 腔长散文。',
    };
  }

  const lengths = samples.map(s => s.replace(/\s+/g, '').length);
  const avgLen = Math.round(lengths.reduce((a, b) => a + b, 0) / lengths.length);
  const minTarget = Math.max(10, Math.round(avgLen * 0.6));
  const maxTarget = Math.max(minTarget + 25, Math.min(360, Math.round(avgLen * 1.4)));

  const bracketStats = [
    { label: '中文方头括号【】', re: /【[^】\n]+】/ },
    { label: '中文全角括号（）', re: /（[^）\n]+）/ },
    { label: '英文圆括号()', re: /\([^()\n]+\)/ },
    { label: '英文方括号[]', re: /\[[^\[\]\n]+\]/ },
  ].map(item => ({
    ...item,
    count: samples.filter(s => item.re.test(s)).length,
  }));
  const bracketRate = samples.filter(s => bracketStats.some(b => b.re.test(s))).length / samples.length;
  const dominantBracket = bracketStats.reduce(
    (best, cur) => (cur.count > best.count ? cur : best),
    { label: '括号', count: 0 },
  );
  const quoteRate = samples.filter(s => /[“”「」『』"]/.test(s)).length / samples.length;
  const firstPersonRate = samples.filter(s => /我/.test(s)).length / samples.length;
  const multiLineRate = samples.filter(s => /\n/.test(s)).length / samples.length;

  const traits = [];
  traits.push(`字数习惯：平均约 ${avgLen} 字，单条控制在 ${minTarget}–${maxTarget} 字左右最像本人`);

  if (bracketRate >= 0.4) {
    traits.push(`括号习惯：常用${dominantBracket.label}夹带动作、神态或内心戏（请严格保持同款括号符号，绝不擅自换成其他括号）`);
  } else if (bracketRate > 0) {
    traits.push(`括号习惯：偶尔用${dominantBracket.label}补充动作或心里话，不必每句硬塞`);
  } else {
    traits.push('括号习惯：极少用括号，直接平铺叙述或开口说话');
  }

  if (quoteRate < 0.2) {
    traits.push('引号习惯：说话通常不套双引号，直接开口打字（请务必保持，不要擅自全套“”）');
  } else if (quoteRate >= 0.6) {
    traits.push('引号习惯：习惯给台词加引号，与动作叙述区分开');
  }

  if (firstPersonRate >= 0.45) {
    traits.push('人称习惯：自然夹带第一人称“我”');
  }
  if (multiLineRate >= 0.35) {
    traits.push('分段习惯：常拆成两三行短句呼吸');
  } else {
    traits.push('分段习惯：多为一整段连贯打完');
  }

  return {
    avgLen,
    minTarget,
    maxTarget,
    summary: traits.join('；') + '。',
  };
}

/**
 * 提取最近 N 条清洗后的对话上文，保证最新一楼保留足够细节。
 */
export function collectRecentStoryContext(chat = [], maxTurns = 6) {
  if (!Array.isArray(chat) || chat.length === 0) return [];
  const limit = clampInt(maxTurns, 2, 14, DEFAULT_SETTINGS.recentContextTurns);
  const valid = chat.filter(m => m && !m.is_system && String(m.mes || '').trim());
  const slice = valid.slice(-limit);

  return slice.map((m, idx) => {
    const isLatest = idx === slice.length - 1;
    const isUser = Boolean(m.is_user);
    const clean = isUser ? String(m.mes || '').trim() : stripHtmlAndStatus(m.mes || '');
    const budget = isLatest ? 2400 : (isUser ? 500 : 950);
    let body = clean;
    if (body.length > budget) {
      // 最新一楼保留后半段（最紧要的结尾钩子），旧楼层保留首尾
      body = isLatest
        ? `…（前文略）\n${body.slice(-budget)}`
        : `${body.slice(0, Math.round(budget * 0.45))}\n…\n${body.slice(-Math.round(budget * 0.45))}`;
    }
    return {
      role: isUser ? 'user' : 'assistant',
      name: String(m.name || (isUser ? '玩家' : '角色')),
      text: body,
    };
  }).filter(item => item.text);
}

/**
 * 构造发送给轻量模型的「替笔」消息数组。
 */
export function buildGhostpenMessages({
  chat = [],
  userName = '你',
  charName = '对方',
  userPersona = '',
  settings = DEFAULT_SETTINGS,
  selfFingerprints = null,
  hint = '',
  mode = '',
} = {}) {
  const cfg = normalizeSettings(settings);
  const runMode = mode === 'single' || mode === 'multi' ? mode : cfg.mode;
  const cleanHint = String(hint || '').trim().slice(0, 300);

  const samplePack = collectUserStyleSamples(chat, { ...cfg, selfFingerprints });
  const styleProfile = analyzeUserStyle(samplePack.samples);
  const contextTurns = collectRecentStoryContext(chat, cfg.recentContextTurns);

  const systemLines = [
    `你现在是「替笔」助手，唯一任务是模仿玩家本人（${userName}）的真实打字手癖与接戏思路，替玩家拟写下一条要发给 ${charName} 的 RP 回复。`,
    '',
    '核心铁律：',
    '1. 你在演“正在玩文字互动的这位玩家本人”，绝不是在写 AI 小说旁白。务必优先照着 <user_style_samples> 里的句长、标点、括号符号、口语温度、吐槽习惯与软硬分寸去写，做到像玩家亲手敲出来的。',
    '2. 绝不写成工整华丽的 AI 文艺散文，绝不套用“深吸一口气”“目光微闪”“指尖微微发颤”这类机械套话，绝不擅自加上玩家平时不用的双引号或舞台剧本格式；严禁动辄写成“心里发怵、打鼓、不好意思反驳、缩着脖子只好顺从”这类被动受气/窝囊内耗腔，保持玩家原本干脆活泛的精气神。',
    `3. 只写 ${userName} 这一轮自己的言行或内心想法，绝不替 ${charName} 说话、写对方反应或擅自推进对方动作；绝不输出 <content>、<prose> 或任何状态栏标签。`,
    '4. 站在纯玩家视角紧扣 <recent_chat> 眼前的对话与钩子接招，不依赖全知设定，不空泛敷衍，也不原地重复前文已扯过的车轱辘话。',
  ];

  if (cfg.customStyleNote) {
    systemLines.push(`5. 玩家额外嘱咐：${cfg.customStyleNote}`);
  }

  systemLines.push('');
  if (runMode === 'single') {
    systemLines.push('输出要求：直接输出 1 条最贴合玩家本人的可发送原文。不要加任何前缀、引号包裹、编号或解释。');
  } else {
    systemLines.push(
      '输出要求：严格输出一个合法 JSON 数组，包含 3 条「走向明显分叉、真有得挑」且都符合玩家打字口吻的候选，格式如下（不要输出 JSON 之外的任何解释）：',
      '[{"label":"四至六字走向","text":"可直接发出的玩家原文"},{"label":"四至六字走向","text":"可直接发出的玩家原文"},{"label":"四至六字走向","text":"可直接发出的玩家原文"}]',
      '【三分支强差异硬规（绝不可写成同义改写）】',
      '- 严禁把同一个反应/决定换三种措辞重写！三条的「核心立场、具体动作、情绪温度、以及下一秒会把剧情推往的方向」必须两两互斥，让玩家一看就知道选 A / B / C 后面会走出三条完全不同的戏。',
      '- 三条的开头动作与句式必须错开，不可共用相同开头词或重复同一句台词骨架。',
      '- 每条 label 用 4–6 字直白点出具体选了什么走向（例如「顺势靠近」「反手试探」「起身破局」），禁止笼统空泛的标签。',
      cleanHint
        ? [
            '三条都必须忠实落实 <player_hint> 里玩家给出的核心念头，但在「执行方式与事态走向」上硬拉开 3 条截然不同的路数：',
            '① 温和暗渡：顺势、克制、给彼此留台阶或暗戳戳把念头落下去（低对抗、偏升温/试探缓冲）；',
            '② 带刺交锋：带情绪拉扯、反问、嘴硬或把压力抛给对方，借着这个念头把张力顶起来（高拉扯、博弈感）；',
            '③ 干脆破局：在不越权控对方的前提下，直接放大玩家自身动作、打直球摊牌或干脆打断磨蹭把节奏推到下一幕（强转折、出其不意）。',
          ].join('\n')
        : [
            '三条必须分别代表以下 3 种互斥的剧情走向（保持玩家本人的打字手癖，但行为决定彻底不同）：',
            '① 顺势推进（配合 / 靠近 / 接住球）：正面回应或接住对方抛来的话头与动作，把当前互动或关系往前再推一步；',
            '② 反向拉扯（推拉 / 挑刺 / 反客为主）：不顺着对方预设的剧本走——质疑、反将一军、嘴硬试探或故意冷半拍，把主动权抢回来；',
            '③ 跳脱破局（变轨 / 大动作推节奏 / 另起新局）：彻底跳出眼前顺从或顶嘴的二选一，在不替对方说话、不越权控对方的前提下，允许玩家自己做大动作推进节奏、打断车轱辘扯皮或自然跳过眼下枯燥过场（如直接起身走人、拿东西赴约、切入新变量或反常规摊牌），把剧情爽快拐向下一幕。',
          ].join('\n')
    );
  }

  const userParts = [];

  if (cfg.includePersona && String(userPersona || '').trim()) {
    const pText = String(userPersona).trim();
    userParts.push(`<player_persona name="${userName}">\n${pText.length > 750 ? `${pText.slice(0, 750)}…` : pText}\n</player_persona>`);
  }

  userParts.push(`<user_style_fingerprint>\n${styleProfile.summary}\n</user_style_fingerprint>`);

  if (samplePack.samples.length > 0) {
    const formattedSamples = samplePack.samples
      .map((s, i) => `[样本 ${i + 1}]\n${s}`)
      .join('\n\n');
    userParts.push(`<user_style_samples count="${samplePack.samples.length}">\n以下是玩家本人过往亲手打出的真实输入，请重点模仿其字数、语气、括号心理与标点习惯：\n\n${formattedSamples}\n</user_style_samples>`);
  } else {
    userParts.push('<user_style_samples count="0">\n（本局尚未有玩家历史输入，请依据人设与眼前语境写出自然、像真人在手机上打出来的接戏回复。）\n</user_style_samples>');
  }

  if (contextTurns.length > 0) {
    const ctxText = contextTurns
      .map(t => `[${t.role === 'user' ? `玩家·${userName}` : `角色·${t.name}`}]\n${t.text}`)
      .join('\n\n---\n\n');
    userParts.push(`<recent_chat>\n${ctxText}\n</recent_chat>`);
  }

  if (cleanHint) {
    userParts.push(`<player_hint>\n玩家本轮想表达的核心念头/方向：${cleanHint}\n请严格顺着这个念头，用玩家自己的口吻扩写成地道回复。\n</player_hint>`);
  }

  userParts.push(
    runMode === 'single'
      ? `现在请以玩家（${userName}）的口吻，直接给出下一条可发送的回复原文：`
      : `现在请以玩家（${userName}）的口吻，给出 3 条不同走向的候选 JSON 数组：`
  );

  return {
    messages: [
      { role: 'system', content: systemLines.join('\n') },
      { role: 'user', content: userParts.join('\n\n') },
    ],
    meta: {
      mode: runMode,
      samplePack,
      styleProfile,
      contextCount: contextTurns.length,
    },
  };
}

function cleanCandidateText(raw = '') {
  let s = String(raw || '').trim();
  s = s.replace(/<(?:think|thinking|thought|reasoning)\b[^>]*>[\s\S]*?<\/(?:think|thinking|thought|reasoning)\s*>/gi, '').trim();
  s = s.replace(/^<content\b[^>]*>|<\/content\s*>$/gi, '').trim();
  s = s.replace(/^<prose\b[^>]*>|<\/prose\s*>$/gi, '').trim();
  return s.trim();
}

function tryExtractJsonArray(text) {
  const candidates = [];
  const trimmed = String(text || '').trim();
  candidates.push(trimmed);

  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenceMatch) candidates.push(fenceMatch[1].trim());

  const firstBracket = trimmed.indexOf('[');
  const lastBracket = trimmed.lastIndexOf(']');
  if (firstBracket >= 0 && lastBracket > firstBracket) {
    candidates.push(trimmed.slice(firstBracket, lastBracket + 1));
  }

  const firstBrace = trimmed.indexOf('{');
  const lastBrace = trimmed.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    candidates.push(trimmed.slice(firstBrace, lastBrace + 1));
  }

  for (const chunk of candidates) {
    if (!chunk) continue;
    try {
      const parsed = JSON.parse(chunk);
      if (Array.isArray(parsed)) return parsed;
      if (parsed && Array.isArray(parsed.options)) return parsed.options;
      if (parsed && Array.isArray(parsed.candidates)) return parsed.candidates;
      if (parsed && Array.isArray(parsed.replies)) return parsed.replies;
    } catch {
      // try next candidate
    }
  }
  return null;
}

const DEFAULT_LABELS = ['顺势接戏', '拉扯试探', '换个路数'];

/**
 * 稳健解析模型输出为统一的候选数组：[{ label, text }]
 */
export function parseCandidates(rawText = '', mode = 'multi') {
  let cleaned = String(rawText || '')
    .replace(/<(?:think|thinking|thought|reasoning)\b[^>]*>[\s\S]*?<\/(?:think|thinking|thought|reasoning)\s*>/gi, '')
    .trim();

  if (!cleaned) return [];

  if (mode === 'single') {
    // 去掉偶发的代码块围栏
    const fence = cleaned.match(/^```(?:\w+)?\s*([\s\S]*?)```$/);
    if (fence) cleaned = fence[1].trim();
    const text = cleanCandidateText(cleaned);
    return text ? [{ label: '替笔直拟', text }] : [];
  }

  const arr = tryExtractJsonArray(cleaned);
  if (arr && arr.length > 0) {
    const out = [];
    for (let i = 0; i < arr.length; i++) {
      const item = arr[i];
      if (typeof item === 'string') {
        const text = cleanCandidateText(item);
        if (text) out.push({ label: DEFAULT_LABELS[i] || `方案 ${i + 1}`, text });
      } else if (item && typeof item === 'object') {
        const text = cleanCandidateText(item.text || item.content || item.reply || item.message || '');
        const label = String(item.label || item.tag || item.angle || item.title || DEFAULT_LABELS[i] || `方案 ${i + 1}`)
          .trim()
          .slice(0, 12);
        if (text) out.push({ label, text });
      }
    }
    if (out.length > 0) return out.slice(0, 4);
  }

  // 回退解析：兼容弱模型按 "1. 【xxx】..." 或 "---" 分段输出
  const noFence = cleaned.replace(/^```(?:\w+)?\s*|```$/g, '').trim();
  const numberedParts = noFence
    .split(/(?:^|\n)\s*(?:[1-3][.、)）]|[①②③])\s*/)
    .map(s => s.trim())
    .filter(Boolean);

  if (numberedParts.length >= 2) {
    return numberedParts.slice(0, 3).map((part, i) => {
      const tagMatch = part.match(/^[【\[]([^】\]]{1,12})[】\]]\s*[:：]?\s*([\s\S]+)$/);
      if (tagMatch) {
        return {
          label: tagMatch[1].trim(),
          text: cleanCandidateText(tagMatch[2]),
        };
      }
      return {
        label: DEFAULT_LABELS[i] || `方案 ${i + 1}`,
        text: cleanCandidateText(part),
      };
    }).filter(x => x.text);
  }

  const singleFallback = cleanCandidateText(noFence);
  return singleFallback ? [{ label: '顺势接戏', text: singleFallback }] : [];
}

/**
 * 将悬浮面板像素坐标安全钳制在当前可视视口（含 visualViewport 软键盘收缩区）内，
 * 确保标题拖动手柄永远不会飞出屏幕外。
 */
export function clampSheetPosition({
  x = 0,
  y = 0,
  sheetWidth = 360,
  sheetHeight = 320,
  viewport = {},
  margin = 8,
  safeTop = 8,
  safeBottom = 8,
} = {}) {
  const vpLeft = Number.isFinite(Number(viewport.left)) ? Number(viewport.left) : 0;
  const vpTop = Number.isFinite(Number(viewport.top)) ? Number(viewport.top) : 0;
  const vpW = Math.max(240, Number(viewport.width) || 1024);
  const vpH = Math.max(200, Number(viewport.height) || 768);

  const w = Math.max(220, Math.min(Number(sheetWidth) || 360, vpW - margin * 2));
  const h = Math.max(40, Number(sheetHeight) || 240);

  const minX = vpLeft + margin;
  const maxX = Math.max(minX, vpLeft + vpW - w - margin);
  const minY = vpTop + Math.max(margin, safeTop);
  const visibleBottomGuard = Math.min(h, Math.max(56, vpH - safeTop - safeBottom - margin));
  const maxY = Math.max(minY, vpTop + vpH - visibleBottomGuard - safeBottom);

  const clampedX = Math.round(Math.max(minX, Math.min(maxX, Number.isFinite(Number(x)) ? Number(x) : minX)));
  const clampedY = Math.round(Math.max(minY, Math.min(maxY, Number.isFinite(Number(y)) ? Number(y) : minY)));

  return { x: clampedX, y: clampedY, width: Math.round(w) };
}

/**
 * 计算替笔浮窗的目标尺寸与像素坐标：
 * - 若用户手动拖动过（savedPos.custom === true），保留其偏好位置并仅做视口边界自校准；
 * - 否则默认温柔锚定在 #send_form 正上方，桌面端与 #sheld 主栏居中对齐，移动端贴合可视区且免疫软键盘裁切。
 */
export function computeSheetPosition({
  viewport = {},
  sheetHeight = 320,
  anchorRect = null,
  sheldRect = null,
  savedPos = null,
  isMobile = false,
  margin = 8,
  safeTop = 10,
  safeBottom = 8,
} = {}) {
  const vpLeft = Number.isFinite(Number(viewport.left)) ? Number(viewport.left) : 0;
  const vpTop = Number.isFinite(Number(viewport.top)) ? Number(viewport.top) : 0;
  const vpW = Math.max(240, Number(viewport.width) || 1024);
  const vpH = Math.max(200, Number(viewport.height) || 768);

  const mobile = Boolean(isMobile || vpW <= 768);
  const maxAllowedW = Math.max(240, vpW - margin * 2);

  let width;
  if (mobile) {
    width = Math.min(560, maxAllowedW);
  } else if (sheldRect && Number(sheldRect.width) > 280) {
    width = Math.min(640, Math.max(360, Math.round(Number(sheldRect.width) - 24)), maxAllowedW);
  } else {
    width = Math.min(640, maxAllowedW);
  }

  const maxHeight = Math.max(
    180,
    Math.min(mobile ? Math.round(vpH * 0.72) : 540, vpH - safeTop - safeBottom - margin * 2),
  );
  const effectiveHeight = Math.max(40, Math.min(Number(sheetHeight) || Math.min(340, maxHeight), maxHeight));

  if (savedPos?.custom && Number.isFinite(Number(savedPos.x)) && Number.isFinite(Number(savedPos.y))) {
    const clamped = clampSheetPosition({
      x: savedPos.x,
      y: savedPos.y,
      sheetWidth: width,
      sheetHeight: effectiveHeight,
      viewport: { left: vpLeft, top: vpTop, width: vpW, height: vpH },
      margin,
      safeTop,
      safeBottom,
    });
    return { ...clamped, maxHeight };
  }

  let defaultX = vpLeft + (vpW - width) / 2;
  if (!mobile && sheldRect && Number(sheldRect.width) > 280) {
    const center = Number(sheldRect.left || 0) + Number(sheldRect.width) / 2;
    defaultX = center - width / 2;
  }

  let defaultY = vpTop + vpH - effectiveHeight - 72;
  if (
    anchorRect &&
    Number(anchorRect.height) > 0 &&
    Number(anchorRect.top) > vpTop + 48 &&
    Number(anchorRect.top) <= vpTop + vpH + 16
  ) {
    defaultY = Number(anchorRect.top) - effectiveHeight - 10;
  }

  const clamped = clampSheetPosition({
    x: defaultX,
    y: defaultY,
    sheetWidth: width,
    sheetHeight: effectiveHeight,
    viewport: { left: vpLeft, top: vpTop, width: vpW, height: vpH },
    margin,
    safeTop,
    safeBottom,
  });

  return { ...clamped, maxHeight };
}
