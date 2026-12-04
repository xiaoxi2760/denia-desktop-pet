import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createReplyEmotionController } from '../app/lib/ReplyEmotion.js';
import { buildCheekMorphWhitelist } from '../app/lib/cheek/profiles.js';
import { Parser as MmdParser } from '../app/lib/examples/jsm/libs/mmdparser.module.js';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { PETS } = require('../electron/role-registry.cjs');

test('四角色总表提供互不冲突的独立全局热键', () => {
  const expected = {
    yaya: 'Ctrl+Alt+Y',
    aimisi: 'Ctrl+Alt+A',
    sigrid: 'Ctrl+Alt+S',
    lily: 'Ctrl+Alt+L',
  };
  const hotkeys = new Set();
  for (const [id, hk] of Object.entries(expected)) {
    assert.equal(PETS[id]?.hotkey, hk, `${id} 默认热键应为 ${hk}`);
    assert.ok(PETS[id]?.hotkey && typeof PETS[id].hotkey === 'string');
    assert.equal(hotkeys.has(PETS[id].hotkey), false, `热键不应重复: ${PETS[id].hotkey}`);
    hotkeys.add(PETS[id].hotkey);
  }
});

test('ReplyEmotion 在 allowMotion=false 时不应消耗 4500ms 动作冷却', () => {
  const ctrl = createReplyEmotionController({ motionCooldownMs: 4500 });
  const suppressed = ctrl.trigger('（害羞）嗯…你夸得我都不好意思了', { now: 1000, speakingSec: 3, allowMotion: false });
  assert.equal(suppressed.emotion, 'shy');
  assert.equal(suppressed.motion, null);

  const allowed = ctrl.trigger('（害羞）真的吗？', { now: 1100, speakingSec: 3, allowMotion: true });
  assert.equal(allowed.emotion, 'shy');
  assert.equal(allowed.motion, 'shy', '被外部状态抑制后不应误扣动作冷却');
});

test('Stage 3 主进程、预加载与渲染层修复契约检查', () => {
  const mainCjs = fs.readFileSync(path.join(ROOT, 'electron', 'main.cjs'), 'utf8');
  const preloadCjs = fs.readFileSync(path.join(ROOT, 'electron', 'preload.cjs'), 'utf8');
  const appMainJs = fs.readFileSync(path.join(ROOT, 'app', 'main.js'), 'utf8');

  assert.match(mainCjs, /CHEEK_SUPPORTED_FORMS\s*=\s*new Set\(\[[^\]]*'aimisi'/);
  assert.match(mainCjs, /getDisplayNearestPoint\?\.\(c\)/);
  assert.match(mainCjs, /function\s+loginItemOptions\s*\(\)/);
  assert.match(mainCjs, /--pet=\$\{PET_ID\}/);
  assert.match(mainCjs, /hotkeyRegistered\s*=\s*Boolean\(/);
  assert.equal((mainCjs.match(/ipcMain\.handle\('pet:clear-history'/g) || []).length, 1);
  assert.match(mainCjs, /STANDALONE_HISTORY\.length\s*=\s*0/);

  assert.match(preloadCjs, /clearHistory:\s*\(\)\s*=>\s*ipcRenderer\.invoke\('pet:clear-history'\)/);

  assert.match(appMainJs, /aimisi:\s*buildCheekMorphWhitelist\(DANIA_MORPHS,\s*'aimisi'\)/);
  assert.match(appMainJs, /window\.pet\?\.clearHistory\?\.\(\)/);
  assert.match(appMainJs, /EXTRA_MORPH_ALIASES_BY_FORM/);
  assert.match(appMainJs, /function\s+resolveEmotionMorphTargets\s*\(/);
  assert.match(appMainJs, /async function\s+launchPendingWalk\s*\(/);
  assert.match(appMainJs, /headpatEngine\.getState\(\)\.state\s*===\s*'armed'/);
});

test('爱弥斯真模型 PMX 核验：buildCheekMorphWhitelist 全部名字真实存在', { skip: !fs.existsSync(path.join(ROOT, 'model', '鸣潮_爱弥斯(绑骨修模后)', '鸣潮_爱弥斯1.05', '鸣潮_爱弥斯1.05.pmx')) }, () => {
  const pmxPath = path.join(ROOT, 'model', '鸣潮_爱弥斯(绑骨修模后)', '鸣潮_爱弥斯1.05', '鸣潮_爱弥斯1.05.pmx');
  const buf = fs.readFileSync(pmxPath);
  const pmx = new MmdParser().parsePmx(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
  const actualMorphs = new Set(pmx.morphs.map((m) => m.name));

  const DANIA_MORPHS = ['まばたき', 'left', 'right', 'up', 'down',
    'あ', 'い', 'う', 'え', 'お', '口', 'にこり', '笑い', '照れ', 'びっくり', '笑い目'];
  const aimisiWhitelist = buildCheekMorphWhitelist(DANIA_MORPHS, 'aimisi');
  for (const name of aimisiWhitelist) {
    assert.ok(actualMorphs.has(name), `爱弥斯 PMX 必须包含白名单表情: ${name}`);
  }
});
