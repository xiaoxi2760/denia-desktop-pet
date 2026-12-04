'use strict';

const STATE_LABELS = {
  off: '未启动',
  running: '桌面陪伴中',
  hidden: '已隐藏（后台）',
  loading: '模型加载中…',
  options: '启动器已打开',
  error: '模型加载失败',
  unknown: '状态待确认',
};

const BACKEND_LABELS = {
  standalone: '独立直连 AI',
  dsh: 'DSH 桥接',
  astrbot: 'AstrBot',
  maibot: 'MaiBot',
  unified: '陪伴设备 v3',
};

const CHEEK_LABELS = {
  off: '日常',
  single: '单手捏脸',
  double: '双手拉脸',
  cup: '捧脸',
  poke: '戳脸',
};

const POSE_OPTIONS = [
  ['stand', '站着'],
  ['sit', '坐着'],
  ['lie', '侧身倚靠'],
  ['drowsy', '困了'],
  ['lean', '靠着'],
];

const MOTION_OPTIONS = [
  ['greeting', '挥手问好'],
  ['shy', '小害羞'],
  ['softLaugh', '轻笑'],
  ['clap', '鼓掌'],
  ['bow', '鞠躬感谢'],
  ['listen', '侧耳倾听'],
  ['think', '托腮思考'],
  ['headshake', '轻轻摇头'],
];

const PHYS_OPTIONS = [
  ['safe', '裙摆+头发（推荐）'],
  ['skirt', '只飘裙摆'],
  ['full', '全部飘动'],
  ['off', '关闭飘动'],
];

const FEED_OPTIONS = [
  ['cake', '🍰 小蛋糕'],
  ['strawberry', '🍓 草莓'],
  ['soup', '🥣 温汤'],
  ['random', '🎲 随机投喂'],
];

let rolesData = [];
let catalogData = null;
let currentTab = 'overview';
let selectedRoleId = 'yaya';
let wardrobeFilter = 'all';
let refreshing = false;
let toastTimer = null;
const pendingRoles = new Set();

const statLiveEl = document.getElementById('statLive');
const liveDotEl = document.getElementById('liveDot');
const statModelsEl = document.getElementById('statModels');
const statFocusEl = document.getElementById('statFocus');
const overviewGridEl = document.getElementById('overviewGrid');
const studioRailEl = document.getElementById('studioRail');
const studioHeroEl = document.getElementById('studioHero');
const studioDecksEl = document.getElementById('studioDecks');
const wardrobeSummaryEl = document.getElementById('wardrobeSummary');
const wardrobeGridEl = document.getElementById('wardrobeGrid');
const extraModelsBoxEl = document.getElementById('extraModelsBox');
const extraModelsListEl = document.getElementById('extraModelsList');
const toastEl = document.getElementById('toast');

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}

function makeButton(label, { cls = 'btn', action, roleId, cmd, batch, openPath, disabled = false, active = false, title = '' } = {}) {
  const b = el('button', `${cls}${active ? ' active' : ''}`, label);
  b.type = 'button';
  b.disabled = Boolean(disabled);
  if (title) b.title = title;
  if (action) b.dataset.action = action;
  if (roleId) b.dataset.roleId = roleId;
  if (cmd) b.dataset.cmd = cmd;
  if (batch) b.dataset.batch = batch;
  if (openPath) b.dataset.openPath = openPath;
  return b;
}

function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n <= 0) return '0 MB';
  if (n >= 1024 * 1024 * 1024) return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  return `${Math.max(0.1, n / (1024 * 1024)).toFixed(1)} MB`;
}

function showToast(text, durationMs = 2400) {
  if (!toastEl || !text) return;
  toastEl.textContent = text;
  toastEl.classList.add('show');
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toastEl.classList.remove('show');
    toastTimer = null;
  }, durationMs);
}

function applyThemeForRole(roleId) {
  const role = rolesData.find((r) => r.id === roleId) || rolesData[0];
  if (!role?.theme) return;
  const rootStyle = document.documentElement.style;
  rootStyle.setProperty('--accent', role.theme.accent);
  rootStyle.setProperty('--accent2', role.theme.accent2);
  rootStyle.setProperty('--glow', role.theme.glow);
}

function dotClassForState(state) {
  if (state === 'running') return 'dot live';
  if (state === 'hidden') return 'dot hidden';
  if (state === 'loading' || state === 'options') return 'dot busy';
  if (state === 'error') return 'dot err';
  return 'dot';
}

function getFormLabel(formKey) {
  const f = catalogData?.forms?.find((x) => x.key === formKey);
  return f?.label || formKey;
}

function isFormInstalled(formKey) {
  if (!catalogData || !Array.isArray(catalogData.forms)) return true;
  const f = catalogData.forms.find((x) => x.key === formKey);
  return f ? Boolean(f.installed) : false;
}

function updateTopTelemetry() {
  const liveRoles = rolesData.filter((r) => r.state === 'running' || r.state === 'hidden');
  const activeTimers = rolesData.filter((r) => r.timerPhase && r.timerPhase !== 'idle');
  if (statLiveEl) statLiveEl.textContent = `${liveRoles.length} / ${rolesData.length || 4} 只在线`;
  if (liveDotEl) liveDotEl.className = liveRoles.length > 0 ? 'dot live' : 'dot';
  if (statModelsEl && catalogData?.summary) {
    const s = catalogData.summary;
    statModelsEl.textContent = `${s.installedForms}/${s.totalForms} 模型 · ${formatBytes(s.totalBytes)}`;
  }
  if (statFocusEl) {
    if (activeTimers.length > 0) {
      const t = activeTimers[0];
      const icon = t.timerPhase === 'break' ? '☕' : '🍅';
      statFocusEl.textContent = `${t.name} ${icon} ${t.timerRemainingText}${t.timerPaused ? ' (暂停)' : ''}`;
    } else {
      statFocusEl.textContent = '专注：待机';
    }
  }
}

function renderOverview() {
  if (!overviewGridEl) return;
  const cards = [];
  for (const role of rolesData) {
    const card = el('article', 'glass role-card');
    card.dataset.id = role.id;
    card.style.setProperty('--card-accent', role.theme?.accent || '#e89bb8');
    card.style.setProperty('--card-glow', role.theme?.glow || 'rgba(232,155,184,0.34)');

    const hero = el('div', 'card-hero');
    const pWrap = el('div', 'card-portrait-wrap');
    const img = el('img', 'card-portrait');
    img.src = `./portraits/${encodeURIComponent(role.portrait)}.webp`;
    img.alt = role.name;
    pWrap.appendChild(img);

    const meta = el('div', 'card-meta');
    const headRow = el('div', 'card-head-row');
    headRow.appendChild(el('h2', 'card-name', role.name));
    const stBadge = el('span', 'badge');
    stBadge.append(el('i', dotClassForState(role.state)), el('span', '', STATE_LABELS[role.state] || STATE_LABELS.unknown));
    headRow.appendChild(stBadge);
    meta.appendChild(headRow);

    const chips = el('div', 'card-chips');
    chips.appendChild(el('span', 'badge accent', `👗 ${role.formLabel} (${role.formCount}套)`));
    chips.appendChild(el('span', 'badge', `🧠 ${BACKEND_LABELS[role.backend] || role.backend}`));
    const hkText = role.hotkeyOk === false
      ? `⌨️ ${role.hotkey} (被占用)`
      : `⌨️ ${role.hotkey}${role.hotkeyOk ? ' · 就绪' : ''}`;
    chips.appendChild(el('span', role.hotkeyOk === false ? 'badge warn' : 'badge', hkText));
    if (role.timerPhase && role.timerPhase !== 'idle') {
      const icon = role.timerPhase === 'break' ? '☕ 休息' : '🍅 专注';
      chips.appendChild(el('span', 'badge accent', `${icon} ${role.timerRemainingText}${role.timerPaused ? ' 暂停' : ''}`));
    } else if (role.careIntervalMin > 0) {
      chips.appendChild(el('span', 'badge', `💧 提醒 ${role.careIntervalMin}m`));
    }
    meta.appendChild(chips);

    const toggles = el('div', 'card-quick-toggles');
    const isWindowAlive = role.state === 'running' || role.state === 'hidden';
    const isBusy = pendingRoles.has(role.id);
    toggles.appendChild(makeButton(role.alwaysOnTop ? '📌 已置顶' : '📌 置顶', {
      cls: 'btn sm', cmd: 'top:toggle', roleId: role.id, active: role.alwaysOnTop && isWindowAlive, disabled: !isWindowAlive || isBusy,
    }));
    toggles.appendChild(makeButton(role.posLocked ? '🔒 已锁位' : '🔓 可拖拽', {
      cls: 'btn sm', cmd: 'lock:toggle', roleId: role.id, active: role.posLocked && isWindowAlive, disabled: role.state !== 'running' || isBusy,
    }));
    toggles.appendChild(makeButton(role.roleVoice ? '🔊 语音开' : '🔇 语音关', {
      cls: 'btn sm', cmd: 'voice:toggle', roleId: role.id, active: role.roleVoice && isWindowAlive, disabled: !isWindowAlive || isBusy,
    }));
    toggles.appendChild(makeButton(role.freeRoam ? '🐾 自由走' : '🧘 驻守', {
      cls: 'btn sm', cmd: 'free:toggle', roleId: role.id, active: role.freeRoam && isWindowAlive, disabled: role.state !== 'running' || isBusy,
    }));
    meta.appendChild(toggles);

    hero.append(pWrap, meta);

    const actions = el('div', 'card-actions');
    const primaryLabel = role.state === 'running' ? '🙈 隐藏' : role.state === 'hidden' ? '✨ 显示' : '🚀 启动';
    const primaryAction = role.state === 'running' ? 'hide' : role.state === 'hidden' ? 'show' : 'start';
    actions.appendChild(makeButton(primaryLabel, {
      cls: 'btn primary', action: primaryAction, roleId: role.id, disabled: isBusy || role.state === 'loading',
    }));
    actions.appendChild(makeButton('💬 对话', {
      cls: 'btn', cmd: 'chat', roleId: role.id, disabled: !isWindowAlive || isBusy,
    }));
    actions.appendChild(makeButton('🎛️ 遥控', {
      cls: 'btn', openPath: `studio:${role.id}`,
    }));
    actions.appendChild(makeButton('⚙️ 设置', {
      cls: 'btn', action: 'settings', roleId: role.id, disabled: isBusy,
    }));
    actions.appendChild(makeButton('退出', {
      cls: 'btn danger spacer', action: 'quit', roleId: role.id, disabled: isBusy || role.state === 'off',
    }));

    card.append(hero, actions);
    cards.push(card);
  }
  overviewGridEl.replaceChildren(...cards);
}

function renderStudio() {
  if (!studioRailEl || !studioHeroEl || !studioDecksEl) return;
  if (!rolesData.some((r) => r.id === selectedRoleId) && rolesData.length) {
    selectedRoleId = rolesData[0].id;
  }
  applyThemeForRole(selectedRoleId);

  const railNodes = rolesData.map((role) => {
    const item = el('button', `rail-item${role.id === selectedRoleId ? ' active' : ''}`);
    item.type = 'button';
    item.dataset.selectRole = role.id;
    const avatar = el('img', 'rail-avatar');
    avatar.src = `./portraits/${encodeURIComponent(role.portrait)}.webp`;
    avatar.alt = role.name;
    const info = el('div', 'rail-info');
    const title = el('div', 'rail-name');
    title.append(el('i', dotClassForState(role.state)), el('span', '', role.name));
    const sub = el('div', 'rail-sub', `${role.formLabel} · ${STATE_LABELS[role.state] || ''}`);
    info.append(title, sub);
    item.append(avatar, info);
    return item;
  });
  studioRailEl.replaceChildren(...railNodes);

  const role = rolesData.find((r) => r.id === selectedRoleId);
  if (!role) return;
  const isBusy = pendingRoles.has(role.id);
  const isWindowAlive = role.state === 'running' || role.state === 'hidden';
  const isVisible = role.state === 'running';

  // Hero spotlight
  const pImg = el('img', 'studio-portrait');
  pImg.src = `./portraits/${encodeURIComponent(role.portrait)}.webp`;
  pImg.alt = role.name;

  const mainCol = el('div', 'studio-hero-main');
  const topRow = el('div', 'studio-hero-top');
  topRow.appendChild(el('h2', '', `${role.name} · 遥控舱`));
  const stBadge = el('span', 'badge accent');
  stBadge.append(el('i', dotClassForState(role.state)), el('span', '', STATE_LABELS[role.state] || STATE_LABELS.unknown));
  topRow.appendChild(stBadge);
  topRow.appendChild(el('span', 'badge', `热键 ${role.hotkey}${role.hotkeyOk === true ? ' · 就绪' : role.hotkeyOk === false ? ' · 被占用' : ''}`));
  topRow.appendChild(el('span', 'badge', BACKEND_LABELS[role.backend] || role.backend));
  mainCol.appendChild(topRow);

  const costumeStrip = el('div', 'costume-strip');
  costumeStrip.appendChild(el('span', 'costume-label', '角色衣橱换装：'));
  for (const fk of role.forms) {
    const active = role.form === fk;
    const installed = isFormInstalled(fk);
    costumeStrip.appendChild(makeButton(installed ? getFormLabel(fk) : `${getFormLabel(fk)}（未安装）`, {
      cls: 'btn sm',
      cmd: `model:${fk}`,
      roleId: role.id,
      active,
      disabled: isBusy || !installed,
      title: !installed ? '本地未检测到该模型文件' : (isVisible ? '点击立即热切换外观' : '点击穿这套直接启动'),
    }));
  }
  mainCol.appendChild(costumeStrip);

  const heroActions = el('div', 'btn-group');
  heroActions.appendChild(makeButton(isVisible ? '🙈 隐藏窗口' : (role.state === 'hidden' ? '✨ 唤出到桌面' : '🚀 启动桌宠'), {
    cls: 'btn primary', action: isVisible ? 'hide' : (role.state === 'hidden' ? 'show' : 'start'), roleId: role.id, disabled: isBusy,
  }));
  heroActions.appendChild(makeButton('💬 打开聊天', { cls: 'btn', cmd: 'chat', roleId: role.id, disabled: !isWindowAlive || isBusy }));
  heroActions.appendChild(makeButton('👀 看一眼屏幕', { cls: 'btn', cmd: 'screen:look', roleId: role.id, disabled: !isVisible || isBusy }));
  heroActions.appendChild(makeButton('⚙️ 桌宠设置', { cls: 'btn', action: 'settings', roleId: role.id, disabled: isBusy }));
  heroActions.appendChild(makeButton('退出实例', { cls: 'btn danger', action: 'quit', roleId: role.id, disabled: isBusy || role.state === 'off' }));
  mainCol.appendChild(heroActions);
  studioHeroEl.replaceChildren(pImg, mainCol);

  // Decks
  const decks = [];

  // Deck 1: 窗口与物理
  const d1 = el('section', 'glass deck');
  d1.appendChild(el('h3', 'deck-title', '🪟 窗口偏好与物理飘动'));
  const g1 = el('div', 'btn-group');
  g1.appendChild(makeButton(role.alwaysOnTop ? '📌 置顶：开' : '📌 置顶：关', { cls: 'btn sm', cmd: 'top:toggle', roleId: role.id, active: role.alwaysOnTop && isWindowAlive, disabled: !isWindowAlive }));
  g1.appendChild(makeButton(role.posLocked ? '🔒 锁位：锁住' : '🔓 锁位：自由', { cls: 'btn sm', cmd: 'lock:toggle', roleId: role.id, active: role.posLocked && isVisible, disabled: !isVisible }));
  g1.appendChild(makeButton(role.freeRoam ? '🐾 自由活动：开' : '🧘 自由活动：关', { cls: 'btn sm', cmd: 'free:toggle', roleId: role.id, active: role.freeRoam && isVisible, disabled: !isVisible }));
  g1.appendChild(makeButton(role.roleVoice ? '🔊 角色语音：开' : '🔇 角色语音：关', { cls: 'btn sm', cmd: 'voice:toggle', roleId: role.id, active: role.roleVoice && isWindowAlive, disabled: !isWindowAlive }));
  g1.appendChild(makeButton('↘️ 回到右下角', { cls: 'btn sm', cmd: 'corner', roleId: role.id, disabled: !isWindowAlive }));
  d1.appendChild(g1);
  const gPhys = el('div', 'btn-group');
  for (const [k, label] of PHYS_OPTIONS) {
    gPhys.appendChild(makeButton(label, { cls: 'btn sm', cmd: `phys:${k}`, roleId: role.id, disabled: !isVisible }));
  }
  d1.appendChild(gPhys);
  decks.push(d1);

  // Deck 2: 脸颊互动与投喂
  const d2 = el('section', 'glass deck');
  d2.appendChild(el('h3', 'deck-title', '🫧 脸颊互动与投喂'));
  const gCheek = el('div', 'btn-group');
  for (const [mode, label] of Object.entries(CHEEK_LABELS)) {
    gCheek.appendChild(makeButton(label, {
      cls: 'btn sm', cmd: `cheek:${mode}`, roleId: role.id, active: isVisible && role.cheekMode === mode, disabled: !isVisible || !role.cheekSupported,
    }));
  }
  gCheek.appendChild(makeButton(role.cheekMuted ? '🔇 互动音静音' : '🎵 互动音开启', {
    cls: 'btn sm', cmd: 'cheek:mute:toggle', roleId: role.id, active: isVisible && !role.cheekMuted, disabled: !isVisible,
  }));
  d2.appendChild(gCheek);
  const gFeed = el('div', 'btn-group');
  for (const [k, label] of FEED_OPTIONS) {
    gFeed.appendChild(makeButton(label, { cls: 'btn sm', cmd: `feed:${k}`, roleId: role.id, disabled: !isVisible }));
  }
  d2.appendChild(gFeed);
  decks.push(d2);

  // Deck 3: 姿态与动作台
  const d3 = el('section', 'glass deck');
  d3.appendChild(el('h3', 'deck-title', '💃 姿态切换与程序动作'));
  const gPose = el('div', 'btn-group');
  for (const [k, label] of POSE_OPTIONS) {
    gPose.appendChild(makeButton(label, { cls: 'btn sm', cmd: `pose:${k}`, roleId: role.id, disabled: !isVisible }));
  }
  d3.appendChild(gPose);
  const gMot = el('div', 'btn-group');
  for (const [k, label] of MOTION_OPTIONS) {
    gMot.appendChild(makeButton(label, { cls: 'btn sm', cmd: `pmotion:${k}`, roleId: role.id, disabled: !isVisible }));
  }
  d3.appendChild(gMot);
  decks.push(d3);

  // Deck 4: 番茄钟与提醒
  const d4 = el('section', 'glass deck');
  d4.appendChild(el('h3', 'deck-title', '🍅 番茄专注与陪伴提醒'));
  const timerBox = el('div', 'timer-box');
  const clockLabel = role.timerPhase === 'break'
    ? `☕ ${role.timerRemainingText}`
    : role.timerPhase === 'focus'
      ? `🍅 ${role.timerRemainingText}`
      : '🍅 25:00';
  timerBox.appendChild(el('span', 'timer-clock', clockLabel));
  const timerStateText = role.timerPhase === 'idle'
    ? '专注计时待机中'
    : `${role.timerPhase === 'break' ? '休息阶段' : '专注阶段'}${role.timerPaused ? ' · 已暂停' : ' · 进行中'}`;
  timerBox.appendChild(el('span', 'badge accent', timerStateText));
  d4.appendChild(timerBox);

  const gFocus = el('div', 'btn-group');
  for (const min of [15, 25, 45]) {
    gFocus.appendChild(makeButton(`开始 ${min} 分钟专注`, { cls: 'btn sm primary', cmd: `timer:focus:${min}`, roleId: role.id, disabled: !isVisible }));
  }
  if (role.timerPhase !== 'idle') {
    gFocus.appendChild(makeButton(role.timerPaused ? '▶️ 继续' : '⏸️ 暂停', { cls: 'btn sm', cmd: 'timer:toggle-pause', roleId: role.id, disabled: !isVisible }));
    gFocus.appendChild(makeButton('⏹️ 结束', { cls: 'btn sm danger', cmd: 'timer:stop', roleId: role.id, disabled: !isVisible }));
  }
  d4.appendChild(gFocus);

  const gCare = el('div', 'btn-group');
  for (const [min, label] of [[0, '💧 提醒关'], [30, '💧 每 30m'], [45, '💧 每 45m'], [60, '💧 每 60m']]) {
    gCare.appendChild(makeButton(label, {
      cls: 'btn sm', cmd: `timer:care:${min}`, roleId: role.id, active: isVisible && role.careIntervalMin === min, disabled: !isVisible,
    }));
  }
  d4.appendChild(gCare);
  decks.push(d4);

  // Deck 5: 本地配置与资产快捷入口
  const d5 = el('section', 'glass deck wide');
  d5.appendChild(el('h3', 'deck-title', '🗂️ 配置文件与模型路径快捷入口'));
  const gLinks = el('div', 'btn-group');
  gLinks.appendChild(makeButton(`📄 定位 ${role.name} 配置文件`, { cls: 'btn sm', openPath: `config:${role.id}` }));
  gLinks.appendChild(makeButton(`📁 打开当前造型 (${role.formLabel}) 目录`, { cls: 'btn sm', openPath: `model:${role.form}` }));
  gLinks.appendChild(makeButton('📚 前往模型衣橱视图', { cls: 'btn sm', openPath: `wardrobe:${role.id}` }));
  d5.appendChild(gLinks);
  decks.push(d5);

  studioDecksEl.replaceChildren(...decks);
}

function renderWardrobe() {
  if (!wardrobeGridEl || !catalogData) return;
  for (const btn of document.querySelectorAll('#wardrobeFilters [data-filter]')) {
    btn.classList.toggle('active', btn.dataset.filter === wardrobeFilter);
  }
  const s = catalogData.summary;
  if (wardrobeSummaryEl) {
    wardrobeSummaryEl.textContent = `已安装 ${s.installedForms}/${s.totalForms} 套模型 · 总占用 ${formatBytes(s.totalBytes)}`;
  }

  const list = wardrobeFilter === 'all'
    ? catalogData.forms
    : catalogData.forms.filter((f) => f.roleId === wardrobeFilter);

  const cards = list.map((item) => {
    const role = rolesData.find((r) => r.id === item.roleId);
    const roleOnline = role && (role.state === 'running' || role.state === 'hidden');
    const isCurrentForm = role && role.form === item.key;
    const isBusy = role ? pendingRoles.has(role.id) : false;

    const card = el('article', 'glass model-card');
    card.style.setProperty('--card-glow', role?.theme?.glow || 'rgba(232,155,184,0.34)');

    const thumb = el('div', 'model-thumb');
    const topTags = el('div', 'model-tag-top');
    topTags.appendChild(el('span', 'badge accent', role?.name || item.roleId));
    topTags.appendChild(el('span', item.installed ? 'badge' : 'badge warn', item.installed ? '已就绪' : '未安装'));
    const img = el('img');
    img.src = `./portraits/${encodeURIComponent(item.portrait)}.webp`;
    img.alt = item.label;
    thumb.append(topTags, img);

    const body = el('div', 'model-body');
    body.appendChild(el('h3', 'model-title', item.label));
    body.appendChild(el('div', 'model-sub', `${item.subtitle} · ${item.pmxFile}`));

    const specs = el('div', 'model-specs');
    specs.appendChild(el('span', 'badge', `📦 PMX ${formatBytes(item.pmxSizeBytes)}`));
    specs.appendChild(el('span', 'badge', `💾 目录 ${formatBytes(item.folderSizeBytes)}`));
    specs.appendChild(el('span', 'badge', `🖼️ ${item.textureCount} 张贴图`));
    specs.appendChild(el('span', 'badge', `🫧 ${item.symbolType}`));
    body.appendChild(specs);

    const foot = el('div', 'model-foot');
    let ctaText = '🚀 穿这套启动';
    let ctaCls = 'btn sm primary';
    let ctaDisabled = !item.installed || isBusy;
    if (roleOnline && isCurrentForm) {
      ctaText = '✨ 正在穿戴';
      ctaCls = 'btn sm active';
      ctaDisabled = true;
    } else if (roleOnline) {
      ctaText = '👗 立即热切换';
    }
    foot.appendChild(makeButton(ctaText, {
      cls: ctaCls, cmd: `model:${item.key}`, roleId: item.roleId, disabled: ctaDisabled,
    }));
    foot.appendChild(makeButton('📂 目录', {
      cls: 'btn sm', openPath: `model:${item.key}`, disabled: !item.installed,
    }));
    body.appendChild(foot);

    card.append(thumb, body);
    return card;
  });
  wardrobeGridEl.replaceChildren(...cards);

  if (extraModelsBoxEl && extraModelsListEl) {
    const extras = catalogData.extras || [];
    extraModelsBoxEl.hidden = extras.length === 0;
    if (extras.length > 0) {
      extraModelsListEl.replaceChildren(...extras.map((ex) => {
        const row = el('div', 'extra-item');
        const info = el('div');
        info.appendChild(el('div', 'model-title', ex.folderName));
        info.appendChild(el('div', 'model-sub', `${ex.pmxFiles.join(', ')} · ${formatBytes(ex.folderSizeBytes)}`));
        row.append(info, makeButton('📂 打开目录', { cls: 'btn sm', openPath: `extra:${ex.folderName}` }));
        return row;
      }));
    }
  }
}

function renderAll() {
  updateTopTelemetry();
  if (currentTab === 'overview') renderOverview();
  else if (currentTab === 'studio') renderStudio();
  else if (currentTab === 'wardrobe') renderWardrobe();
}

function switchTab(nextTab) {
  if (!['overview', 'studio', 'wardrobe'].includes(nextTab)) return;
  currentTab = nextTab;
  for (const btn of document.querySelectorAll('.tab-btn')) {
    const active = btn.dataset.tab === nextTab;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', String(active));
  }
  for (const sec of document.querySelectorAll('.view')) {
    sec.hidden = sec.id !== `view-${nextTab}`;
  }
  renderAll();
}

async function refresh() {
  if (refreshing) return;
  refreshing = true;
  try {
    rolesData = await window.manager.list();
    renderAll();
  } finally {
    refreshing = false;
  }
}

async function rescanModels() {
  catalogData = await window.manager.models();
  renderAll();
}

document.querySelector('.tabs')?.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-tab]');
  if (btn) switchTab(btn.dataset.tab);
});

document.getElementById('wardrobeFilters')?.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-filter]');
  if (!btn) return;
  wardrobeFilter = btn.dataset.filter;
  renderWardrobe();
});

document.getElementById('openModelsDirBtn')?.addEventListener('click', () => {
  window.manager.openPath('models').catch(() => {});
});
document.getElementById('rescanModelsBtn')?.addEventListener('click', async () => {
  await rescanModels();
  showToast('已重新扫描本地模型目录');
});

document.body.addEventListener('click', async (e) => {
  const btn = e.target.closest('button');
  if (!btn || btn.disabled) return;

  if (btn.dataset.selectRole) {
    selectedRoleId = btn.dataset.selectRole;
    renderStudio();
    return;
  }

  if (btn.dataset.openPath) {
    const target = btn.dataset.openPath;
    if (target.startsWith('studio:')) {
      selectedRoleId = target.slice(7);
      switchTab('studio');
      return;
    }
    if (target.startsWith('wardrobe:')) {
      wardrobeFilter = target.slice(9);
      switchTab('wardrobe');
      return;
    }
    await window.manager.openPath(target).catch(() => {});
    return;
  }

  if (btn.dataset.batch) {
    const kind = btn.dataset.batch;
    btn.disabled = true;
    showToast('正在执行全员批量操作…', 3000);
    try {
      const res = await window.manager.batch(kind);
      await refresh();
      showToast(res?.ok ? '全员指令已执行' : '部分角色未响应，请检查启动状态');
    } catch {
      showToast('批量操作失败');
    } finally {
      btn.disabled = false;
    }
    return;
  }

  const roleId = btn.dataset.roleId;
  if (!roleId) return;

  if (btn.dataset.action) {
    const action = btn.dataset.action;
    pendingRoles.add(roleId);
    renderAll();
    try {
      const ok = await window.manager.action(roleId, action);
      await refresh();
      if (!ok) {
        if (action === 'quit') {
          showToast('已发送退出指令，但等待超时尚未确认角色退出，请检查该角色窗口或托盘状态', 3600);
        } else {
          showToast('操作未得到角色窗口确认，可先检查该角色状态');
        }
      }
    } catch {
      showToast('操作失败，请检查角色启动器');
    } finally {
      pendingRoles.delete(roleId);
      renderAll();
    }
    return;
  }

  if (btn.dataset.cmd) {
    const cmd = btn.dataset.cmd;
    if (cmd.startsWith('model:')) {
      pendingRoles.add(roleId);
      showToast('正在切换模型，等待加载确认…', 4000);
    }
    renderAll();
    try {
      const res = await window.manager.command(roleId, cmd);
      await refresh();
      if (!res?.ok) {
        showToast(res?.error || '指令未送达');
      } else if (res.launched) {
        showToast(`已穿戴 ${getFormLabel(cmd.slice(6))} 启动`);
      } else if (cmd.startsWith('model:')) {
        showToast(`已切换为 ${getFormLabel(cmd.slice(6))}`);
      } else if (cmd.startsWith('feed:')) {
        showToast('已投喂小点心～');
      } else if (cmd.startsWith('timer:focus:')) {
        showToast('番茄专注已开始！');
      }
    } catch {
      showToast('指令发送异常');
    } finally {
      pendingRoles.delete(roleId);
      renderAll();
    }
  }
});

async function poll() {
  try { await refresh(); } catch { showToast('暂时无法读取桌宠状态'); }
  setTimeout(poll, 1200);
}

window.__managerDebug = {
  getState: () => ({
    tab: currentTab,
    selectedRoleId,
    wardrobeFilter,
    roles: rolesData,
    summary: catalogData?.summary || null,
  }),
  switchTab,
  selectRole: (id) => { selectedRoleId = id; renderAll(); },
  refresh,
  rescanModels,
};

rescanModels().catch(() => {});
poll();
