'use strict';
/* 配对面板（app/companion-panel.js）回归：凭据只交给主进程一次、界面不缓存、
 * 失败信息不回显凭据、恢复/清除都是显式动作。合成数据，不联网。 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

const IDS = {
  state: 'companionState',
  base: 'companionBaseURL',
  credential: 'companionCredential',
  save: 'companionSave',
  resume: 'companionResume',
  revoke: 'companionRevoke',
  disconnect: 'companionDisconnect',
  message: 'companionMessage',
};

async function fixture({ stateResult } = {}) {
  const fields = new Map();
  const calls = [];
  const field = (id) => {
    if (!fields.has(id)) {
      fields.set(id, {
        id, value: '', textContent: '', disabled: false, listeners: new Map(),
        addEventListener(name, action) {
          const list = this.listeners.get(name) || [];
          list.push(action);
          this.listeners.set(name, list);
        },
        async click() {
          for (const action of this.listeners.get('click') || []) await action({ preventDefault() {} });
        },
      });
    }
    return fields.get(id);
  };
  const root = {
    querySelector(selector) {
      const match = /^\[data-companion="([^"]+)"\]$/.exec(selector);
      if (!match) return null;
      const id = IDS[match[1]];
      return id ? field(id) : null;
    },
  };
  const document = {
    readyState: 'complete',
    addEventListener() {},
    getElementById(id) { return id === 'companionBox' ? root : field(id); },
  };
  const api = {
    companionState: async () => {
      calls.push(['state']);
      return stateResult ?? { ok: true, enabled: false, baseURL: null, hasCredential: false, pendingRequestId: null };
    },
    companionSave: async (patch) => { calls.push(['save', patch]); return { ok: true, enabled: true, baseURL: patch.baseURL, hasCredential: true }; },
    companionResume: async () => { calls.push(['resume']); return { ok: false, kind: 'idle', message: '没有待恢复的聊天回合' }; },
    companionDisconnect: async () => { calls.push(['disconnect']); return { ok: true }; },
  };
  const window = { pet: api };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../app/companion-panel.js'), 'utf8'), { window, document, console });
  await new Promise((resolve) => setImmediate(resolve));
  return { field, window, calls, root };
}

test('pairing hands the address and the one-time credential to the main process exactly once', async () => {
  const f = await fixture();
  f.field('companionBaseURL').value = 'http://127.0.0.1:6196';
  f.field('companionCredential').value = 'denia3.synthetic-one-time-credential';
  await f.field('companionSave').click();
  const saves = f.calls.filter((call) => call[0] === 'save');
  assert.equal(saves.length, 1);
  assert.equal(saves[0][1].baseURL, 'http://127.0.0.1:6196');
  assert.equal(saves[0][1].credential, 'denia3.synthetic-one-time-credential');
  assert.equal(saves[0][1].enabled, true);
  assert.equal(f.field('companionCredential').value, '', '一次性凭据输入框立刻清空');
  assert.ok(!f.field('companionMessage').textContent.includes('synthetic-one-time'), '界面不回显凭据');
});

test('a failed pairing shows the main-process message and never echoes the credential', async () => {
  const f = await fixture();
  f.window.pet.companionSave = async () => { throw new Error('denia3.synthetic-one-time-credential / 内部路径'); };
  f.field('companionBaseURL').value = 'http://127.0.0.1:6196';
  f.field('companionCredential').value = 'denia3.synthetic-one-time-credential';
  await f.field('companionSave').click();
  const message = f.field('companionMessage').textContent;
  assert.ok(message.length > 0);
  assert.ok(!message.includes('synthetic-one-time'), '错误信息里没有凭据');
});

test('resume and clear are explicit actions', async () => {
  const f = await fixture();
  await f.field('companionResume').click();
  assert.ok(f.calls.some((call) => call[0] === 'resume'));
  await f.field('companionRevoke').click();
  const saves = f.calls.filter((call) => call[0] === 'save');
  assert.equal(saves.length, 1);
  assert.equal(saves[0][1].clearCredential, true);
  assert.equal(saves[0][1].enabled, false);
  assert.equal(saves[0][1].credential, undefined);
});

test('the panel only shows public binding information', async () => {
  const f = await fixture({ stateResult: { ok: true, enabled: true, baseURL: 'http://127.0.0.1:6196', hasCredential: true } });
  await new Promise((resolve) => setImmediate(resolve));
  const text = f.field('companionState').textContent;
  assert.match(text, /已配对/);
  assert.match(text, /http:\/\/127\.0\.0\.1:6196/);
  assert.ok(!text.includes('denia3.'), '状态里没有凭据');
});
