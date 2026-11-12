/* Small, read-only renderer for the pet-state-v1 snapshot. All remote text is
 * assigned through textContent; this module never sends chat or speech input. */
(function (global) {
  'use strict';

  const CONNECTION_LABELS = {
    disabled: '未启用',
    disconnected: '未连接',
    connecting: '正在连接',
    connected: '已连接',
    offline: '离线',
    auth_required: '需要重新配对',
    protocol_error: '协议或地址错误',
  };

  const el = (root, id) => root && root.querySelector(`[data-state-sync="${id}"]`);
  const asText = (value, max = 160) => typeof value === 'string' ? value.slice(0, max) : '';

  function formatDateTime(value, timeZone) {
    if (typeof value !== 'string') return '';
    const date = new Date(value);
    if (!Number.isFinite(date.getTime())) return '';
    try {
      return new Intl.DateTimeFormat('zh-CN', {
        timeZone: typeof timeZone === 'string' ? timeZone : undefined,
        month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit',
      }).format(date);
    } catch {
      return new Intl.DateTimeFormat('zh-CN', {
        month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit',
      }).format(date);
    }
  }

  function activityText(item, timeZone) {
    if (!item || typeof item !== 'object') return '';
    const title = asText(item.title, 60).trim();
    if (!title) return '';
    const start = formatDateTime(item.start_at, timeZone);
    const end = formatDateTime(item.end_at, timeZone);
    const range = start && end ? ` · ${start}–${end}` : '';
    const location = typeof item.location === 'string' && item.location.trim()
      ? ` · ${asText(item.location, 60).trim()}` : '';
    return `${title}${range}${location}`;
  }

  function activityLines(snapshot, activityStale) {
    const unknown = ['当前活动：未知（尚未同步）', '下一活动：未知（尚未同步）'];
    if (!snapshot || !snapshot.life || typeof snapshot.life !== 'object') return unknown;
    const life = snapshot.life;
    if (life.status === 'ready') {
      const current = activityText(life.current, snapshot.timezone);
      const next = activityText(life.next, snapshot.timezone);
      return [
        current ? `当前活动：${current}` : '当前没有安排',
        next ? `下一活动：${next}` : '后面没有下一项安排',
      ];
    }
    if (life.status === 'planning') return ['当前活动：正在规划，暂未知', '下一活动：正在规划，暂未知'];
    if (life.status === 'empty') return ['当前活动：尚无日程安排', '下一活动：尚无日程安排'];
    if (life.status === 'disabled') return ['当前活动：日程未启用', '下一活动：日程未启用'];
    if (life.status === 'unavailable') return ['当前活动：暂不可用，内容未知', '下一活动：暂不可用，内容未知'];
    return unknown;
  }

  function moodText(state, snapshot) {
    if (!snapshot || !snapshot.mood || typeof snapshot.mood !== 'object') return '情绪：未知（尚未同步）';
    const mood = snapshot.mood;
    if (mood.status === 'fresh') {
      const word = asText(mood.word, 60).trim();
      if (!word) return '情绪：未知（没有可显示的情绪词）';
      const estimatedTime = typeof state.estimatedServerTime === 'string'
        ? Date.parse(state.estimatedServerTime) : NaN;
      const validUntil = typeof mood.valid_until === 'string' ? Date.parse(mood.valid_until) : NaN;
      if (state.stale || (Number.isFinite(estimatedTime) && Number.isFinite(validUntil) && estimatedTime >= validUntil)) {
        return `情绪上次记录：${word}（已过期）`;
      }
      return `情绪：${word}`;
    }
    if (mood.status === 'stale') return '情绪：已过期';
    if (mood.status === 'empty') return '情绪：尚无记录';
    if (mood.status === 'disabled') return '情绪：未启用';
    if (mood.status === 'unavailable') return '情绪：暂不可用';
    return '情绪：未知';
  }

  function summarizeState(state) {
    const sync = state && typeof state === 'object' ? state : {};
    const connection = CONNECTION_LABELS[sync.connection] || '状态未知';
    const snapshot = sync.snapshot && typeof sync.snapshot === 'object' ? sync.snapshot : null;
    let headline;
    if (sync.connection === 'disabled') headline = '状态同步未启用';
    else if (sync.stale) headline = `状态数据已过期（${connection}）`;
    else if (sync.activityStale) headline = '活动已到切换时间，等待重新同步';
    else if (sync.connection === 'connected' && snapshot && !sync.stale) headline = '状态已同步，聊天仍使用当前后端';
    else if (sync.connection === 'connected' && !snapshot) headline = '已连接，等待首份状态';
    else headline = `状态${connection}`;

    const [current, next] = activityLines(snapshot, !!sync.activityStale);
    const lastSuccess = formatDateTime(sync.lastSuccessAt, undefined);
    const inFlight = Number(sync.stats && sync.stats.inFlight) > 0;
    let freshness = '';
    if (inFlight || sync.connection === 'connecting') freshness = '正在同步…';
    else if (sync.activityStale) freshness = '活动边界已到，待刷新';
    else if (sync.stale) freshness = '状态快照已过期，待刷新';
    else if (sync.pollingStopped) freshness = '自动刷新已停止';

    return {
      connection,
      headline,
      freshness,
      current,
      next,
      mood: moodText(sync, snapshot),
      lastSync: lastSuccess ? `最后同步：${lastSuccess}` : '最后同步：尚未成功',
      error: asText(sync.error, 160),
      hidden: sync.connection === 'disabled',
    };
  }

  function createPetStatePanel(root, api) {
    let currentState = null;
    let expanded = false;
    let busy = false;
    let actionError = '';
    let alive = true;
    let unsubscribe = null;
    let updateVersion = 0;
    const toggle = el(root, 'toggle');
    const card = el(root, 'card');
    const refresh = el(root, 'refresh');

    function setExpanded(value) {
      expanded = !!value;
      if (card) card.hidden = !expanded;
      if (toggle) {
        toggle.setAttribute('aria-expanded', expanded ? 'true' : 'false');
        toggle.textContent = expanded ? '收起手机状态' : '手机状态';
      }
    }

    function render(state) {
      currentState = state && typeof state === 'object' ? state : null;
      const view = summarizeState(currentState);
      if (root) root.hidden = view.hidden;
      if (view.hidden) setExpanded(false);
      const values = {
        connection: view.connection,
        headline: view.headline,
        freshness: view.freshness,
        current: view.current,
        next: view.next,
        mood: view.mood,
        lastSync: view.lastSync,
        error: actionError || view.error,
      };
      for (const [name, value] of Object.entries(values)) {
        const node = el(root, name);
        if (node) node.textContent = value;
      }
      if (refresh) refresh.disabled = busy || !api || typeof api.stateSyncRefresh !== 'function';
    }

    function getHitRect() {
      if (!root || root.hidden) return null;
      const nodes = expanded ? [toggle, card] : [toggle];
      const rects = nodes.filter((node) => node && !node.hidden && typeof node.getBoundingClientRect === 'function')
        .map((node) => node.getBoundingClientRect())
        .filter((rect) => rect && rect.width > 0 && rect.height > 0);
      if (!rects.length) return null;
      const left = Math.min(...rects.map((rect) => rect.left));
      const top = Math.min(...rects.map((rect) => rect.top));
      const right = Math.max(...rects.map((rect) => rect.right));
      const bottom = Math.max(...rects.map((rect) => rect.bottom));
      return { x: left, y: top, w: right - left, h: bottom - top };
    }

    async function refreshState(event) {
      if (event) {
        event.preventDefault();
        event.stopPropagation();
      }
      if (busy || !api || typeof api.stateSyncRefresh !== 'function') return;
      busy = true;
      actionError = '';
      const versionAtStart = updateVersion;
      render(currentState);
      try {
        const result = await api.stateSyncRefresh();
        if (!result || result.ok !== true) {
          actionError = asText(typeof result?.error === 'string' ? result.error : '刷新状态失败', 160);
        } else if (result.state && versionAtStart === updateVersion) {
          render(result.state);
        }
      } catch (error) {
        actionError = asText(error && error.message, 160) || '刷新状态失败';
      } finally {
        busy = false;
        render(currentState);
      }
    }

    function acceptState(state) {
      updateVersion += 1;
      actionError = '';
      render(state);
    }

    if (!root || !api) return { getHitRect: () => null, destroy: () => {} };
    setExpanded(false);
    if (toggle) toggle.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      setExpanded(!expanded);
    });
    if (refresh) refresh.addEventListener('click', refreshState);
    root.addEventListener('pointerdown', (event) => event.stopPropagation());
    root.addEventListener('contextmenu', (event) => {
      event.preventDefault();
      event.stopPropagation();
    });

    if (typeof api.onStateSync === 'function') {
      try {
        const result = api.onStateSync(acceptState);
        if (typeof result === 'function') unsubscribe = result;
      } catch { /* Older or unavailable main process: keep the panel inert. */ }
    }
    if (typeof api.stateSyncState === 'function') {
      const versionAtStart = updateVersion;
      Promise.resolve().then(() => api.stateSyncState()).then((state) => {
        if (alive && versionAtStart === updateVersion) acceptState(state);
      }).catch((error) => {
        if (!alive || versionAtStart !== updateVersion) return;
        actionError = asText(error && error.message, 160) || '读取同步状态失败';
        render({ connection: 'protocol_error', snapshot: null, lastSuccessAt: null, error: actionError });
      });
    }

    return {
      getHitRect,
      destroy() {
        alive = false;
        if (typeof unsubscribe === 'function') unsubscribe();
        unsubscribe = null;
      },
    };
  }

  global.DeniaPetStatePanel = Object.freeze({ createPetStatePanel, summarizeState });
})(window);
