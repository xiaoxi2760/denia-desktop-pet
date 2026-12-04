const PET_DEFAULT_FORM = { yaya: 'red', aimisi: 'aimisi', sigrid: 'sigrid', lily: 'lily' };

export const FORM_UI_THEMES = {
  red: {
    roleName: '娅娅',
    accent: '#e89bb8',
    accentBorder: 'rgba(232, 155, 184, 0.55)',
    accentSoft: 'rgba(232, 155, 184, 0.20)',
    accentGlow: 'rgba(232, 155, 184, 0.38)',
    accentBtn: 'rgba(164, 92, 132, 0.92)',
  },
  blue: {
    roleName: '娅娅',
    accent: '#9fb4ff',
    accentBorder: 'rgba(159, 180, 255, 0.55)',
    accentSoft: 'rgba(159, 180, 255, 0.20)',
    accentGlow: 'rgba(159, 180, 255, 0.38)',
    accentBtn: 'rgba(88, 106, 196, 0.92)',
  },
  solar5: {
    roleName: '娅娅',
    accent: '#b99cff',
    accentBorder: 'rgba(185, 156, 255, 0.55)',
    accentSoft: 'rgba(185, 156, 255, 0.20)',
    accentGlow: 'rgba(185, 156, 255, 0.38)',
    accentBtn: 'rgba(124, 86, 204, 0.92)',
  },
  white: {
    roleName: '娅娅',
    accent: '#cbb6f7',
    accentBorder: 'rgba(203, 182, 247, 0.55)',
    accentSoft: 'rgba(203, 182, 247, 0.20)',
    accentGlow: 'rgba(203, 182, 247, 0.38)',
    accentBtn: 'rgba(124, 86, 204, 0.92)',
  },
  aimisi: {
    roleName: '爱弥斯',
    accent: '#f0be7a',
    accentBorder: 'rgba(240, 190, 122, 0.55)',
    accentSoft: 'rgba(240, 190, 122, 0.20)',
    accentGlow: 'rgba(240, 190, 122, 0.38)',
    accentBtn: 'rgba(186, 128, 48, 0.92)',
  },
  sigrid: {
    roleName: '西格莉卡',
    accent: '#7cd4b0',
    accentBorder: 'rgba(124, 212, 176, 0.55)',
    accentSoft: 'rgba(124, 212, 176, 0.20)',
    accentGlow: 'rgba(124, 212, 176, 0.38)',
    accentBtn: 'rgba(48, 140, 108, 0.92)',
  },
  lily: {
    roleName: '莉莉',
    accent: '#d89be8',
    accentBorder: 'rgba(216, 155, 232, 0.55)',
    accentSoft: 'rgba(216, 155, 232, 0.20)',
    accentGlow: 'rgba(216, 155, 232, 0.38)',
    accentBtn: 'rgba(146, 84, 178, 0.92)',
  },
  lily_nurse: {
    roleName: '莉莉',
    accent: '#d89be8',
    accentBorder: 'rgba(216, 155, 232, 0.55)',
    accentSoft: 'rgba(216, 155, 232, 0.20)',
    accentGlow: 'rgba(216, 155, 232, 0.38)',
    accentBtn: 'rgba(146, 84, 178, 0.92)',
  },
  lily_tights: {
    roleName: '莉莉',
    accent: '#d89be8',
    accentBorder: 'rgba(216, 155, 232, 0.55)',
    accentSoft: 'rgba(216, 155, 232, 0.20)',
    accentGlow: 'rgba(216, 155, 232, 0.38)',
    accentBtn: 'rgba(146, 84, 178, 0.92)',
  },
};

export function getRoleUiMeta(formKey, petId = 'yaya') {
  const fallback = PET_DEFAULT_FORM[petId] || 'red';
  return FORM_UI_THEMES[formKey] || FORM_UI_THEMES[fallback] || FORM_UI_THEMES.red;
}

export function classifyComposerKeydown({
  key,
  shiftKey = false,
  isComposing = false,
  keyCode = 0,
  value = '',
  selectionStart = 0,
  selectionEnd = 0,
} = {}) {
  if (isComposing || keyCode === 229 || key === 'Process') return 'ignore';
  if (key === 'Escape') return 'close';
  if (key === 'Enter') return shiftKey ? 'newline' : 'send';
  if (key === 'ArrowUp' && selectionStart === selectionEnd) {
    if (!value || selectionStart === 0) return 'history-prev';
  }
  if (key === 'ArrowDown' && selectionStart === selectionEnd) {
    if (!value || selectionStart === value.length) return 'history-next';
  }
  return 'noop';
}

function sanitizeStoredItems(rawList, maxItems) {
  if (!Array.isArray(rawList)) return [];
  const out = [];
  for (const item of rawList) {
    if (!item || typeof item !== 'object') continue;
    const role = item.role === 'user' || item.role === 'pet' || item.role === 'error' ? item.role : null;
    const text = typeof item.text === 'string' ? item.text.trim() : '';
    if (!role || !text) continue;
    out.push({
      id: typeof item.id === 'string' && item.id ? item.id : `${item.ts || 0}-${out.length}`,
      role,
      text,
      raw: typeof item.raw === 'string' ? item.raw : '',
      retryText: typeof item.retryText === 'string' ? item.retryText : '',
      ts: Number.isFinite(item.ts) ? item.ts : Date.now(),
    });
  }
  return out.slice(-maxItems);
}

function sanitizeSentList(rawSent, maxSent) {
  if (!Array.isArray(rawSent)) return [];
  return rawSent
    .filter((s) => typeof s === 'string' && s.trim())
    .map((s) => s.trim())
    .slice(-maxSent);
}

export function createChatStore({
  storage = null,
  storageKey = 'denia.chatHistory.yaya',
  maxItems = 30,
  maxSent = 20,
  onEvict = null,
} = {}) {
  let items = [];
  let sent = [];
  let recallIndex = -1;
  let draftBackup = '';
  let nextSeq = 1;

  if (storage && typeof storage.getItem === 'function') {
    try {
      const parsed = JSON.parse(storage.getItem(storageKey) || 'null');
      if (parsed && typeof parsed === 'object') {
        items = sanitizeStoredItems(parsed.items, maxItems);
        sent = sanitizeSentList(parsed.sent, maxSent);
      }
    } catch { /* ignore corrupted storage */ }
  }

  function persist() {
    if (!storage || typeof storage.setItem !== 'function') return;
    try {
      storage.setItem(storageKey, JSON.stringify({ items, sent }));
    } catch { /* ignore quota or private storage error */ }
  }

  return {
    getItems() {
      return items.map((item) => ({ ...item }));
    },
    append({ role, text, raw = '', retryText = '', ts = Date.now() } = {}) {
      const cleanRole = role === 'user' || role === 'pet' || role === 'error' ? role : 'pet';
      const cleanText = String(text || '').trim();
      if (!cleanText) return null;
      const entry = {
        id: `${ts}-${nextSeq++}`,
        role: cleanRole,
        text: cleanText,
        raw: typeof raw === 'string' ? raw : '',
        retryText: typeof retryText === 'string' ? retryText : '',
        ts: Number.isFinite(ts) ? ts : Date.now(),
      };
      items.push(entry);
      if (items.length > maxItems) {
        const evicted = items.splice(0, items.length - maxItems);
        if (typeof onEvict === 'function' && evicted.length) {
          try { onEvict(evicted); } catch { /* ignore */ }
        }
      }
      persist();
      return { ...entry };
    },
    clear() {
      const evicted = items;
      items = [];
      persist();
      if (typeof onEvict === 'function' && evicted.length) {
        try { onEvict(evicted); } catch { /* ignore */ }
      }
    },
    recordSent(raw) {
      const clean = String(raw || '').trim();
      if (!clean) return;
      if (sent[sent.length - 1] !== clean) {
        sent.push(clean);
        if (sent.length > maxSent) sent.splice(0, sent.length - maxSent);
      }
      recallIndex = -1;
      draftBackup = '';
      persist();
    },
    recallPrev(currentDraft = '') {
      if (!sent.length) return null;
      if (recallIndex === -1) {
        draftBackup = String(currentDraft ?? '');
        recallIndex = sent.length - 1;
      } else if (recallIndex > 0) {
        recallIndex -= 1;
      }
      return sent[recallIndex];
    },
    recallNext() {
      if (recallIndex === -1) return null;
      recallIndex += 1;
      if (recallIndex >= sent.length) {
        recallIndex = -1;
        return draftBackup;
      }
      return sent[recallIndex];
    },
    resetRecall() {
      recallIndex = -1;
      draftBackup = '';
    },
  };
}
