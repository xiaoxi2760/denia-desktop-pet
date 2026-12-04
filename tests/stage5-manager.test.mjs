import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const {
  ROLE_THEMES,
  FORM_CATALOG,
  FORM_CATALOG_BY_KEY,
  scanModelCatalog,
  validateManagerCommand,
} = require('../electron/model-catalog.cjs');
const {
  PETS,
  announce,
  readStatus,
  sendCommand,
} = require('../electron/role-registry.cjs');

test('model-catalog 注册全部 9 套模型与 4 角色主题色', () => {
  assert.equal(FORM_CATALOG.length, 9);
  for (const id of Object.keys(PETS)) {
    assert.ok(ROLE_THEMES[id]?.accent, `缺少主题配置: ${id}`);
    for (const fk of PETS[id].forms) {
      assert.equal(FORM_CATALOG_BY_KEY[fk]?.roleId, id, `${fk} 应归属 ${id}`);
    }
  }
});

test('validateManagerCommand 放行合法指令并拦截恶意或越权指令', () => {
  const valid = [
    'start', 'show', 'hide', 'toggle-visible', 'settings', 'quit', 'chat',
    'top:toggle', 'corner', 'voice:toggle', 'lock:toggle', 'free:toggle',
    'screen:look', 'timer:toggle-pause', 'timer:stop', 'cheek:mute:toggle',
    'model:blue', 'model:lily_nurse', 'cheek:poke', 'feed:cake',
    'timer:focus:25', 'timer:care:30', 'pose:sit', 'pmotion:clap', 'phys:safe',
  ];
  for (const cmd of valid) {
    assert.equal(validateManagerCommand(cmd), cmd, `应允许指令: ${cmd}`);
  }

  const invalid = [
    '', null, undefined, 123,
    'eval:alert(1)', 'model:../secret', 'model:unknown',
    'cheek:hack', 'timer:focus:999', 'timer:care:5',
    'pose:fly', 'pmotion:evil', 'phys:rmrf', 'x'.repeat(100),
  ];
  for (const cmd of invalid) {
    assert.equal(validateManagerCommand(cmd), null, `应拒绝非法指令: ${String(cmd)}`);
  }
});

test('scanModelCatalog 正确统计已安装模型文件、贴图数与额外模型包', () => {
  const catalog = scanModelCatalog(ROOT);
  assert.equal(catalog.summary.totalForms, 9);
  assert.equal(catalog.forms.length, 9);
  if (fs.existsSync(path.join(ROOT, 'model', '鸣潮_爱弥斯(绑骨修模后)'))) {
    assert.equal(catalog.summary.installedForms >= 1, true);
    assert.ok(catalog.summary.totalBytes > 0);
    const aimisi = catalog.forms.find((f) => f.key === 'aimisi');
    assert.equal(aimisi.installed, true);
    assert.ok(aimisi.pmxSizeBytes > 0);
    assert.ok(aimisi.textureCount > 0);
  }
});

test('role-registry 双向命名管道支持遥测读取、即时遥控与离线判别', async () => {
  const tmpProfile = fs.mkdtempSync(path.join(os.tmpdir(), 'denia-pipe-test-'));
  const received = [];
  let form = 'red';
  const server = announce(
    tmpProfile,
    () => ({
      state: 'running',
      form,
      hotkey: 'Ctrl+Alt+Y',
      hotkeyOk: true,
      alwaysOnTop: true,
      timerPhase: 'focus',
      timerRemainingText: '24:59',
      padding: 'x'.repeat(1200), // 确认 >1KB 遥测包不再被截断
    }),
    async (cmd) => {
      received.push(cmd);
      if (cmd === 'model:blue') form = 'blue';
      return { ok: true };
    },
  );

  try {
    // 给 named pipe 微小就绪余量
    await new Promise((r) => setTimeout(r, 40));
    const st = await readStatus(tmpProfile);
    assert.equal(st.state, 'running');
    assert.equal(st.form, 'red');
    assert.equal(st.padding.length, 1200);

    const res = await sendCommand(tmpProfile, 'model:blue');
    assert.equal(res.ok, true);
    assert.deepEqual(received, ['model:blue']);
    assert.equal(res.status.form, 'blue');
  } finally {
    server.close();
    await new Promise((r) => setTimeout(r, 60));
    try { fs.rmSync(tmpProfile, { recursive: true, force: true }); } catch { /* 忽略 */ }
  }

  const afterClose = await sendCommand(tmpProfile, 'show');
  assert.equal(afterClose.ok, false);
  assert.equal(afterClose.offline, true);
});

test('manager.cjs / manager-preload.cjs / manager.html 安全与接口契约检查', () => {
  const managerCjs = fs.readFileSync(path.join(ROOT, 'electron', 'manager.cjs'), 'utf8');
  const preloadCjs = fs.readFileSync(path.join(ROOT, 'electron', 'manager-preload.cjs'), 'utf8');
  const managerHtml = fs.readFileSync(path.join(ROOT, 'app', 'manager.html'), 'utf8');

  assert.match(managerCjs, /sandbox:\s*true/);
  assert.match(managerCjs, /contextIsolation:\s*true/);
  for (const ch of ['manager:list', 'manager:models', 'manager:action', 'manager:command', 'manager:batch', 'manager:open-path']) {
    assert.ok(managerCjs.includes(ch), `manager.cjs 应注册 ${ch}`);
    assert.ok(preloadCjs.includes(ch), `manager-preload.cjs 应暴露 ${ch}`);
  }
  assert.match(managerHtml, /default-src 'self'/);
  assert.match(managerHtml, /data-tab="overview"/);
  assert.match(managerHtml, /data-tab="studio"/);
  assert.match(managerHtml, /data-tab="wardrobe"/);
});
