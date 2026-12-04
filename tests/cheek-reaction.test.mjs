import test from 'node:test';
import assert from 'node:assert/strict';
import { createCheekReactionEngine } from '../app/lib/cheek/CheekReactionEngine.js';
import {
  LILY_PROFILE,
  DANIYA_PROFILE,
  DANIYA_ALT_PROFILE,
  AIMISI_PROFILE,
  SIGRID_PROFILE,
  getCheekProfile,
  buildCheekMorphWhitelist,
} from '../app/lib/cheek/profiles.js';

/** 按固定步长推进引擎并返回最后一帧输出 */
function advance(engine, startMs, durationMs, stepMs = 20, hook = null) {
  let now = startMs;
  const end = startMs + durationMs;
  let out = null;
  while (now < end) {
    const dtMs = Math.min(stepMs, end - now);
    now += dtMs;
    if (hook) hook(now, dtMs / 1000);
    out = engine.update({ dt: dtMs / 1000, now, naturalBlink: 0 });
  }
  return { now, out };
}

test('莉莉白名单构建：全部语义表情映射为有效 PMX 名且含符号目标', () => {
  const base = ['まばたき', 'あ', '笑い', 'びっくり'];
  const list = buildCheekMorphWhitelist(base, 'lily');
  for (const name of ['困る', '左困る', '右困る', 'じと目', '(○｀ε´○)', '左口横広げ', '右口横広げ', '星目', 'angry', 'annoyed']) {
    assert.ok(list.includes(name), `白名单应包含 ${name}`);
  }
  assert.ok(!list.includes('なごみ'), '莉莉不可用目标 なごみ 不应纳入白名单');
});

test('单次戳脸：左右侧嘴角独立响应、眯眼笑 0/1 瞬切且约 2~3 秒后恢复静止', () => {
  const engine = createCheekReactionEngine({ profile: LILY_PROFILE, rng: () => 0.2 });

  // 戳角色左脸（side = +1，屏右）
  const p = engine.press({ mode: 'poke', side: 1, now: 100 });
  assert.equal(p.pokeCombo, 1);
  let { now, out } = advance(engine, 100, 160);
  assert.equal(out.pmxMorphs['笑い'], 1, '戳脸期间眯眼笑应瞬切为 1');
  assert.ok((out.pmxMorphs['左口角上げ'] || 0) > (out.pmxMorphs['右口角上げ'] || 0), '戳左侧时左嘴角上扬更强');
  assert.equal(out.pmxMorphs['angry'] || 0, 0, '单次戳脸不出怒记');

  // 放开后 1.2s 仍保留笑意余韵
  ({ now, out } = advance(engine, now, 1200));
  assert.ok(out.signals.pokeAfter > 0.2, '戳完约 1~2 秒应保留余韵');
  assert.equal(out.pmxMorphs['笑い'], 1, '余韵阶段仍维持笑意');

  // 继续等待至彻底淡出，确认回到静止（零活跃）
  ({ now, out } = advance(engine, now, 6500));
  assert.equal(out.isActive, false, '余韵结束后应回到完全静止');
  assert.equal(out.pmxMorphs['笑い'] || 0, 0);

  // 再戳角色右脸（side = -1，屏左），验证左右独立
  engine.press({ mode: 'poke', side: -1, now: now + 100 });
  ({ out } = advance(engine, now + 100, 160));
  assert.ok((out.pmxMorphs['右口角上げ'] || 0) > (out.pmxMorphs['左口角上げ'] || 0), '戳右侧时右嘴角上扬更强');
});

test('五连戳生气与临界边界：第 2~4 次仍笑且眉头渐为难，第 5 次半眼鼓嘴加怒记，停手消退且可复现', () => {
  const engine = createCheekReactionEngine({ profile: LILY_PROFILE, rng: () => 0.1 });
  let now = 0;

  // 连戳 4 次（每次间隔 350ms < 700ms），记录眉头为难递增且不生气
  const browValues = [];
  for (let i = 1; i <= 4; i++) {
    const r = engine.press({ mode: 'poke', side: 1, now });
    assert.equal(r.pokeCombo, i);
    const step = advance(engine, now, 180);
    now = step.now;
    browValues.push(step.out.pmxMorphs['困る'] || 0);
    assert.equal(step.out.pmxMorphs['笑い'], 1, `第 ${i} 次戳应仍保持笑容`);
    assert.equal(step.out.pmxMorphs['angry'] || 0, 0, `第 ${i} 次戳不应出怒记`);
    now += 170; // 总间隔 350ms < 700ms
  }
  assert.ok(browValues[0] < browValues[1] && browValues[1] < browValues[2] && browValues[2] < browValues[3],
    `第 1~4 次困る应严格递增: ${browValues.join(', ')}`);

  // 第 5 次戳（距第 4 次 350ms < 700ms）→ 生气！
  const r5 = engine.press({ mode: 'poke', side: 1, now });
  assert.equal(r5.pokeCombo, 5);
  let { now: t2, out } = advance(engine, now, 180);
  assert.ok(out.signals.mad > 0.8, '第 5 次应触发 mad');
  assert.ok((out.pmxMorphs['angry'] || 0) > 0.7, '生气应驱动 angry 怒记');
  assert.ok((out.pmxMorphs['じと目'] || 0) > 0.5, '生气应驱动半眼');
  assert.ok((out.pmxMorphs['(○｀ε´○)'] || 0) > 0.6, '生气应驱动鼓嘴');
  assert.ok((out.pmxMorphs['困る'] || 0) > 0.4, '生气应驱动为难眉');
  assert.equal(out.pmxMorphs['笑い'] || 0, 0, '生气时不再笑');
  assert.equal(out.symbol?.key, 'angryMark', '符号状态应指向 angryMark');

  // 停手后自然消退
  ({ now: t2, out } = advance(engine, t2, 7000));
  assert.equal(out.isActive, false, '停手后生气与余韵应完全消退');
  assert.equal(out.symbol, null);

  // 可重复触发第二轮五连戳
  let t3 = t2 + 100;
  for (let i = 1; i <= 5; i++) {
    engine.press({ mode: 'poke', side: -1, now: t3 });
    const step = advance(engine, t3, 150);
    t3 = step.now + 150;
    if (i === 5) assert.ok((step.out.pmxMorphs['angry'] || 0) > 0.6, '第二轮五连戳应可重复触发');
  }
});

test('慢戳重置：间隔 >= 700ms 连续戳 7 次绝不触发怒气', () => {
  const engine = createCheekReactionEngine({ profile: LILY_PROFILE, rng: () => 0.2 });
  let now = 0;
  for (let i = 0; i < 7; i++) {
    const res = engine.press({ mode: 'poke', side: 1, now });
    assert.equal(res.pokeCombo, 1, `第 ${i + 1} 次慢戳 combo 应重置为 1`);
    const step = advance(engine, now, 200);
    assert.equal(step.out.signals.mad, 0);
    assert.equal(step.out.pmxMorphs['angry'] || 0, 0);
    now = step.now + 550; // 总间隔 750ms >= 700ms
  }
});

test('单手拉常态与 30% 变体：固定随机输入、一次手势内锁定变体、左右独立且头向受力侧轻偏', () => {
  // 常态（roll = 0.2 < 0.7）：眯眼笑 + 同侧轻微皱眉 + 同侧嘴角拉开 + 头偏向受力侧
  const normal = createCheekReactionEngine({ profile: LILY_PROFILE, rng: () => 0.2 });
  normal.press({ mode: 'single', side: 1, now: 0 }); // 角色左脸（屏右）
  normal.move({ pullStrength: 0.85, pullNormY: 0.1 });
  let { out } = advance(normal, 0, 350);
  assert.equal(out.pmxMorphs['笑い'], 1, '单手拉常态应眯眼笑');
  assert.ok((out.pmxMorphs['左口横広げ'] || 0) > 0.35, '拉左侧应拉开左嘴角');
  assert.equal(out.pmxMorphs['右口横広げ'] || 0, 0, '单手拉左侧不应动右嘴角');
  assert.ok((out.pmxMorphs['左困る'] || 0) > 0.02, '拉左侧应轻皱左眉');
  assert.equal(out.pmxMorphs['右困る'] || 0, 0);
  assert.equal(out.pmxMorphs['angry'] || 0, 0);
  assert.ok(out.headPose.head.z < -0.02, '拉屏右脸颊（+X）时头应向屏右偏（rot.z < 0）');

  // 变体（roll = 0.85 >= 0.7）：半眼嫌弃 + 鼓嘴 + 怒记，且拖动期间不会重新掷骰
  let callCount = 0;
  const rolls = [0.85, 0.05]; // 若 move 误重新抽签就会变成常态
  const variant = createCheekReactionEngine({
    profile: LILY_PROFILE,
    rng: () => rolls[callCount++] ?? 0.05,
  });
  variant.press({ mode: 'single', side: -1, now: 0 }); // 角色右脸（屏左）
  variant.move({ pullStrength: 0.9 });
  ({ out } = advance(variant, 0, 350));
  assert.equal(callCount, 1, '一次手势内随机源只能调用一次');
  assert.ok((out.pmxMorphs['angry'] || 0) > 0.7, '30% 变体应出现怒记');
  assert.ok((out.pmxMorphs['じと目'] || 0) > 0.6, '30% 变体应半眼嫌弃');
  assert.ok((out.pmxMorphs['(○｀ε´○)'] || 0) > 0.6, '30% 变体应鼓嘴');
  assert.equal(out.pmxMorphs['笑い'] || 0, 0, '嫌弃变体不应眯眼笑');
  assert.ok(out.headPose.head.z > 0.02, '拉屏左脸颊（-X）时头应向屏左偏（rot.z > 0）');
});

test('双手拉常态与变体：两颊镜像受力，变体叠加双手专属张嘴笑', () => {
  const normal = createCheekReactionEngine({ profile: LILY_PROFILE, rng: () => 0.3 });
  normal.press({ mode: 'double', side: 1, now: 0 });
  normal.move({ pullStrength: 0.9 });
  let { out } = advance(normal, 0, 1200);
  assert.equal(out.pmxMorphs['笑い'], 1);
  assert.ok((out.pmxMorphs['左口横広げ'] || 0) > 0.4 && (out.pmxMorphs['右口横広げ'] || 0) > 0.4, '双手应同时拉开两侧嘴角');
  assert.equal(out.pmxMorphs['あ'] || 0, 0, '双手常态不张嘴');
  assert.ok(out.blush.left > 0.1 && out.blush.right > 0.1, '双手久拉应双侧同步泛红');

  const variant = createCheekReactionEngine({ profile: LILY_PROFILE, rng: () => 0.9 });
  variant.press({ mode: 'double', side: 1, now: 0 });
  variant.move({ pullStrength: 0.9 });
  ({ out } = advance(variant, 0, 350));
  assert.equal(out.pmxMorphs['笑い'], 1);
  assert.ok((out.pmxMorphs['あ'] || 0) > 0.35, '双手变体应触发张嘴笑');
});

test('久捧三阶段（惊讶 → 害羞 → 享受）与星星眼变体，静捧及鼠标微抖绝不揉晕', () => {
  // 常态：惊讶 → 害羞 → 闭眼享受
  const engine = createCheekReactionEngine({ profile: LILY_PROFILE, rng: () => 0.25 });
  engine.press({ mode: 'cup', side: 1, clientX: 100, clientY: 100, now: 0 });

  // 0.2s：刚捧住惊讶
  let { now, out } = advance(engine, 0, 200);
  assert.ok((out.pmxMorphs['びっくり'] || 0) > 0.2, '刚捧住应惊讶');
  assert.equal(out.signals.shy, 0, '0.2s 尚未进入害羞');
  assert.equal(out.signals.enjoy, 0, '0.2s 尚未进入享受');

  // 推进至 1.2s（0.6~1.6s 害羞渐变期），并注入 ±0.9px 鼠标微抖动验证防抖
  ({ now, out } = advance(engine, now, 1000, 20, (t) => {
    const jitter = ((t / 20) % 2 === 0 ? 0.9 : -0.9);
    engine.move({ clientX: 100 + jitter, clientY: 100 - jitter });
  }));
  assert.ok(out.signals.shy > 0.3, '1.2s 应进入害羞阶段');
  assert.ok(out.blush.cup > 1.0, '害羞期颧骨泛红应进一步加深');
  assert.ok(Math.abs(out.headPose.eye.y) > 0.05, '害羞时眼神应向旁躲闪');
  assert.equal(engine.getDebugState().rubEnergy, 0, '微抖动不应累积揉脸能量');

  // 推进至 3.2s（超过 2.0~3.0s 享受渐变期）
  ({ now, out } = advance(engine, now, 2000));
  assert.ok(out.signals.enjoy > 0.85, '3.2s 应充分进入享受阶段');
  assert.equal(out.pmxMorphs['笑い'], 1, '莉莉享受常态应闭眼眯笑');
  assert.equal(out.signals.dizzy, 0, '静捧 3.2s 绝不应揉晕');

  // 变体（roll = 0.88）：享受阶段出现星星眼
  const star = createCheekReactionEngine({ profile: LILY_PROFILE, rng: () => 0.88 });
  star.press({ mode: 'cup', side: 1, clientX: 100, clientY: 100, now: 0 });
  ({ out } = advance(star, 0, 3400));
  assert.ok((out.pmxMorphs['星目'] || 0) > 0.75, '捧脸变体享受期应出现星星眼');
  assert.ok((out.pmxMorphs['あ'] || 0) > 0.15, '捧脸变体享受期伴随微张嘴');
});

test('捧着揉：轻揉微笑不晕，快揉往返触发眩晕（星星眼+乱线+转头），松手约 1.1s 清退', () => {
  // 轻揉（~135 px/s，每 20ms 移 2.7px）→ rubLevel ~ 0.225 <= 0.25，不积攒晕值但清晰微笑
  const gentle = createCheekReactionEngine({ profile: LILY_PROFILE, rng: () => 0.2 });
  gentle.press({ mode: 'cup', side: 1, clientX: 100, clientY: 100, now: 0 });
  let gx = 100;
  let gDir = 1;
  let { out: gout } = advance(gentle, 0, 1200, 20, () => {
    gx += gDir * 2.7;
    if (Math.abs(gx - 100) > 13.5) gDir *= -1;
    gentle.move({ clientX: gx, clientY: 100 });
  });
  assert.ok(gout.signals.rub > 0.20 && gout.signals.rub <= 0.25, `轻揉速度应温和: ${gout.signals.rub}`);
  assert.equal(gout.signals.dizzy, 0, '轻揉不应触发眩晕');
  assert.equal(gout.pmxMorphs['笑い'], 1, '轻揉应保持微笑');

  // 快揉（~700 px/s，每 20ms 往返 14px）→ 约 1.4~1.8s 触发眩晕
  const fast = createCheekReactionEngine({ profile: LILY_PROFILE, rng: () => 0.2 });
  fast.press({ mode: 'cup', side: 1, clientX: 100, clientY: 100, now: 0 });
  let fx = 100;
  let fDir = 1;
  let sawDizzySfx = false;
  let { now, out } = advance(fast, 0, 2200, 20, () => {
    fx += fDir * 14;
    if (Math.abs(fx - 100) > 28) fDir *= -1;
    fast.move({ clientX: fx, clientY: 100 });
  });
  // 检查进入眩晕态
  assert.ok(out.signals.dizzy > 0.7, `快揉应进入眩晕: dizzy=${out.signals.dizzy}`);
  assert.ok((out.pmxMorphs['星目'] || 0) > 0.6, '揉晕应出现星星眼');
  assert.ok((out.pmxMorphs['annoyed'] || 0) > 0.6, '揉晕应出现乱线符号');
  assert.equal(out.symbol?.key, 'dizzyMark');
  assert.ok((out.pmxMorphs['あ'] || 0) > 0.25, '揉晕常态微张嘴');

  // 松手：不触发满足笑 afterglow，且眩晕在约 1.1s 后开始清退
  const rel = fast.release({ now });
  assert.equal(rel.triggeredAfterglow, false, '揉晕后松手不应发放满足笑余韵');
  assert.equal(rel.dizzyDecayMs, 1100);

  // 松手后 0.5s 仍晕
  ({ now, out } = advance(fast, now, 500));
  assert.ok(out.signals.dizzy > 0.5, '松手 0.5s 内应仍处于眩晕');

  // 再过 1.8s（总计松手 2.3s，越过 1.1s 清退点 + 阻尼）应清退完毕
  ({ now, out } = advance(fast, now, 1800));
  assert.ok(out.signals.dizzy < 0.05, `松手过 1.1s 清退后 dizzy 应归零: ${out.signals.dizzy}`);
  assert.equal(out.pmxMorphs['annoyed'] || 0, 0);
  void sawDizzySfx;
});

test('松手的三种余韵：捧满满足笑 / 久拉按残留泛红生闷气 / 短拉迅速恢复', () => {
  // 1) 捧满 > 0.6s 松手 → 满足笑；短捧 0.3s 松手 → 无满足笑
  const cupLong = createCheekReactionEngine({ profile: LILY_PROFILE, rng: () => 0.2 });
  cupLong.press({ mode: 'cup', side: 1, now: 0 });
  let { now } = advance(cupLong, 0, 900);
  const relLong = cupLong.release({ now });
  assert.equal(relLong.triggeredAfterglow, true);
  let { out } = advance(cupLong, now, 250);
  assert.ok(out.signals.afterglow > 0.7, '捧满松手应处于满足余韵');
  assert.equal(out.pmxMorphs['笑い'], 1, '捧完满足笑');

  const cupShort = createCheekReactionEngine({ profile: LILY_PROFILE, rng: () => 0.2 });
  cupShort.press({ mode: 'cup', side: 1, now: 0 });
  ({ now } = advance(cupShort, 0, 300));
  const relShort = cupShort.release({ now });
  assert.equal(relShort.triggeredAfterglow, false, '短捧不足 0.6s 不应发放满足笑');

  // 2) 久拉（1.8s 泛红）松手 → 几何迅速回位，残留泛红驱动生闷气（鼓嘴 + 半眼 + puff）
  const pullLong = createCheekReactionEngine({ profile: LILY_PROFILE, rng: () => 0.2 });
  pullLong.press({ mode: 'single', side: 1, now: 0 });
  pullLong.move({ pullStrength: 0.9 });
  ({ now, out } = advance(pullLong, 0, 1850));
  assert.ok(out.blush.left > 0.7, `久拉后被拉侧泛红应充分累积: ${out.blush.left}`);
  assert.equal(out.blush.right, 0, '单手拉左侧时右侧不应泛红');

  pullLong.release({ now });
  let sawPuff = false;
  ({ now, out } = advance(pullLong, now, 450, 20, () => {}));
  // 检查 450ms 后：拉扯量 h 已回落，泛红仍在，生闷气激活
  assert.ok(out.signals.h < 0.05, '松手后拉扯几何强度应很快回落');
  assert.ok(out.blush.left > 0.7, '松手后 1.4s 内残留泛红应保持');
  assert.ok(out.signals.sulk > 0.75, `久拉松手后应进入生闷气: sulk=${out.signals.sulk}`);
  assert.ok((out.pmxMorphs['(○｀ε´○)'] || 0) > 0.6, '生闷气应鼓嘴');
  assert.ok((out.pmxMorphs['じと目'] || 0) > 0.3, '生闷气应半眼');

  // 单独验证 puff 离散音效事件在 sulk 跨过 0.8 时发出
  const pullPuff = createCheekReactionEngine({ profile: LILY_PROFILE, rng: () => 0.2 });
  pullPuff.press({ mode: 'single', side: 1, now: 0 });
  pullPuff.move({ pullStrength: 0.95 });
  let pt = advance(pullPuff, 0, 1900).now;
  pullPuff.release({ now: pt });
  for (let i = 0; i < 30; i++) {
    pt += 20;
    const f = pullPuff.update({ dt: 0.02, now: pt });
    if (f.sfxEvents.some((e) => e.type === 'puff')) sawPuff = true;
  }
  assert.equal(sawPuff, true, '久拉松手进入强生闷气应发出一次 puff 音效事件');

  // 3) 短拉（0.4s，未到 0.75s 泛红起步）松手 → 无泛红、无闷气、快速复原
  const pullShort = createCheekReactionEngine({ profile: LILY_PROFILE, rng: () => 0.2 });
  pullShort.press({ mode: 'single', side: 1, now: 0 });
  pullShort.move({ pullStrength: 0.9 });
  ({ now, out } = advance(pullShort, 0, 400));
  assert.equal(out.blush.left, 0, '短拉 0.4s 不应泛红');
  pullShort.release({ now });
  ({ now, out } = advance(pullShort, now, 650));
  assert.equal(out.signals.sulk, 0, '短拉松手不应生闷气');
  assert.equal(out.isActive, false, '短拉松手后应很快恢复待机静止');
});

test('中断取消（Esc / 失焦 / 换装）：彻底清场且不额外发放松手彩蛋', () => {
  const engine = createCheekReactionEngine({ profile: LILY_PROFILE, rng: () => 0.9 });
  // 先攒到久捧 2.5s（若正常松手会触发满足笑 afterglow）
  engine.press({ mode: 'cup', side: 1, now: 0 });
  let { now } = advance(engine, 0, 2500);
  engine.cancel('escape');
  let out = engine.update({ dt: 0.02, now: now + 20 });
  assert.equal(out.isActive, false, '取消后应立即清静');
  assert.equal(out.signals.afterglow, 0, '取消绝不应发放满足笑彩蛋');
  assert.equal(out.blush.cup, 0, '取消应清空泛红');
  assert.equal(out.sfxEvents.length, 0, '取消不应发出松手音效');

  // 久拉泛红中途取消：也不应触发 sulk 闷气
  engine.press({ mode: 'single', side: 1, now: now + 100 });
  engine.move({ pullStrength: 0.95 });
  ({ now } = advance(engine, now + 100, 1800));
  engine.cancel('blur');
  out = engine.update({ dt: 0.02, now: now + 20 });
  assert.equal(out.signals.sulk, 0, '拉脸中途取消不应进入生闷气');
  assert.equal(out.blush.left, 0);
  assert.equal(out.symbol, null);
});

test('音游隔离模式：快速连戳不生气，随机源高值不出嫌弃变体，且关闭长余韵', () => {
  const engine = createCheekReactionEngine({ profile: LILY_PROFILE, rng: () => 0.95 });
  engine.setRhythmActive(true);
  let now = 0;
  for (let i = 0; i < 6; i++) {
    engine.press({ mode: 'poke', side: 1, now });
    const step = advance(engine, now, 120);
    assert.equal(step.out.signals.mad, 0, '音游连戳不应生气');
    assert.equal(step.out.pmxMorphs['angry'] || 0, 0);
    now = step.now + 100;
  }

  // 音游单手长按即使 rng=0.95 也不出嫌弃变体
  engine.press({ mode: 'single', side: 1, now: now + 50 });
  engine.move({ pullStrength: 0.9 });
  const { out } = advance(engine, now + 50, 300);
  assert.equal(out.pmxMorphs['angry'] || 0, 0, '音游应关闭随机嫌弃');
  assert.equal(out.pmxMorphs['笑い'], 1, '音游单手捏应保持招牌眯眼笑');
});

test('达妮娅（red/blue/white/solar5）白名单与 UV 符号状态机（nu / handi / luanma）及爱弥斯接入', () => {
  const redList = buildCheekMorphWhitelist(['まばたき'], 'red');
  for (const name of ['emo3左', 'emo3右', 'emo3上', 'hehe', '▲', '(○｀ε´○)', '真面目']) {
    assert.ok(redList.includes(name), `达妮娅红装白名单应包含 ${name}`);
  }
  assert.equal(getCheekProfile('red'), DANIYA_PROFILE);
  assert.equal(getCheekProfile('solar5'), DANIYA_PROFILE);
  assert.equal(getCheekProfile('blue'), DANIYA_ALT_PROFILE);
  assert.equal(getCheekProfile('white'), DANIYA_ALT_PROFILE);
  assert.equal(getCheekProfile('aimisi'), AIMISI_PROFILE, '爱弥斯应启用 AIMISI_PROFILE');

  // 1) 连戳 5 次生气 -> UV nu 符号 + 鼓嘴 + 半眼 + 下压眉
  const angryEng = createCheekReactionEngine({ profile: DANIYA_PROFILE, rng: () => 0.2 });
  let now = 0;
  for (let i = 0; i < 5; i++) {
    angryEng.press({ mode: 'poke', side: 1, now });
    now += 150;
    angryEng.update({ dt: 0.05, now });
  }
  let { out } = advance(angryEng, now, 250);
  assert.equal(out.symbol?.kind, 'uv');
  assert.equal(out.symbol?.key, 'nu');
  assert.equal(out.symbol?.spot, 'emo3上');
  assert.ok((out.pmxMorphs['(○｀ε´○)'] || 0) > 0.7, `5连戳应鼓嘴: ${out.pmxMorphs['(○｀ε´○)']}`);
  assert.ok((out.pmxMorphs['じと目'] || 0) > 0.35, `5连戳应半眼: ${out.pmxMorphs['じと目']}`);

  // 2) 单手拉 30% 彩蛋 -> handi + emo3右 + drip 音效
  const eggEng = createCheekReactionEngine({ profile: DANIYA_PROFILE, rng: () => 0.85 });
  eggEng.press({ mode: 'single', side: 1, now: 0 });
  eggEng.move({ pullStrength: 0.9 });
  let seenDrip = false;
  let t = 0;
  for (let i = 0; i < 12; i++) {
    t += 20;
    const f = eggEng.update({ dt: 0.02, now: t });
    if (f.sfxEvents.some((e) => e.type === 'drip')) seenDrip = true;
    out = f;
  }
  assert.equal(seenDrip, true, '达妮娅拉出汗滴彩蛋应发 drip 音效');
  assert.equal(out.symbol?.kind, 'uv');
  assert.equal(out.symbol?.key, 'handi');
  assert.equal(out.symbol?.spot, 'emo3右');

  // 3) 蓝/白变体缺「▲」时揉晕回退到「お」，并触发 luanma UV 符号
  const dizzyAlt = createCheekReactionEngine({ profile: DANIYA_ALT_PROFILE, rng: () => 0.2 });
  dizzyAlt.press({ mode: 'cup', side: 1, clientX: 100, clientY: 100, now: 0 });
  let x = 100;
  let dir = 1;
  ({ out } = advance(dizzyAlt, 0, 2200, 20, () => {
    x += dir * 15;
    if (Math.abs(x - 100) > 30) dir *= -1;
    dizzyAlt.move({ clientX: x, clientY: 100 });
  }));
  assert.equal(out.symbol?.kind, 'uv');
  assert.equal(out.symbol?.key, 'luanma');
  assert.ok((out.pmxMorphs['お'] || 0) > 0.35, 'blue/white 缺少 ▲ 时揉晕应回退到 お');
});

test('西格莉卡（sigrid）白名单、Facial 共享顶点符号（#/汗/はちゅ）及切换角色清场', () => {
  const sigList = buildCheekMorphWhitelist(['まばたき'], 'sigrid');
  for (const name of ['#', '汗', 'はちゅ', '頬を膨', '困る左', '困る右', '口横広げ左', '星目']) {
    assert.ok(sigList.includes(name), `西格莉卡白名单应包含 ${name}`);
  }

  // 1) 连戳 5 生气 -> # + 頬を膨
  const eng = createCheekReactionEngine({ profile: SIGRID_PROFILE, rng: () => 0.2 });
  let now = 0;
  for (let i = 0; i < 5; i++) {
    eng.press({ mode: 'poke', side: -1, now });
    now += 140;
    eng.update({ dt: 0.05, now });
  }
  let { out } = advance(eng, now, 120);
  assert.equal(out.symbol?.kind, 'vertex');
  assert.equal(out.symbol?.key, 'angryMark');
  assert.equal(out.symbol?.pmxMorph, '#');
  assert.ok((out.pmxMorphs['頬を膨'] || 0) > 0.7);

  // 2) 单手拉 30% 变体 -> 汗 + drip 音效
  const sweatEng = createCheekReactionEngine({ profile: SIGRID_PROFILE, rng: () => 0.85 });
  sweatEng.press({ mode: 'single', side: 1, now: 0 });
  sweatEng.move({ pullStrength: 0.9 });
  let sawDrip = false;
  for (let i = 1; i <= 15; i++) {
    out = sweatEng.update({ dt: 0.02, now: i * 20 });
    if (out.sfxEvents.some((e) => e.type === 'drip')) sawDrip = true;
  }
  assert.equal(sawDrip, true);
  assert.equal(out.symbol?.key, 'sweatMark');
  assert.equal(out.symbol?.pmxMorph, '汗');

  // 3) 揉晕 -> 星目 + はちゅ + 切换角色彻底清场
  const dizzyEng = createCheekReactionEngine({ profile: SIGRID_PROFILE, rng: () => 0.9 });
  dizzyEng.press({ mode: 'cup', side: 1, clientX: 100, clientY: 100, now: 0 });
  let dx = 100;
  let ddir = 1;
  ({ out } = advance(dizzyEng, 0, 2200, 20, () => {
    dx += ddir * 15;
    if (Math.abs(dx - 100) > 30) ddir *= -1;
    dizzyEng.move({ clientX: dx, clientY: 100 });
  }));
  assert.equal(out.symbol?.key, 'dizzyMark');
  assert.equal(out.symbol?.pmxMorph, 'はちゅ');
  assert.ok((out.pmxMorphs['星目'] || 0) > 0.6);

  dizzyEng.setProfile(DANIYA_PROFILE);
  const resetOut = dizzyEng.update({ dt: 0.02, now: 2300 });
  assert.equal(resetOut.isActive, false, '切换角色后状态机应彻底清场');
  assert.equal(resetOut.symbol, null);

  // 4) 达妮娅白名单包含 emo3 位置形态但不包含 UV morph 名（防止分配整身零变形位置缓冲区）
  const wl = new Set(buildCheekMorphWhitelist(['まばたき', 'あ'], 'red'));
  assert.equal(wl.has('emo3右'), true);
  assert.equal(wl.has('emo3左'), true);
  assert.equal(wl.has('emo3上'), true);
  assert.equal(wl.has('nu'), false);
  assert.equal(wl.has('handi'), false);
  assert.equal(wl.has('luanma'), false);
});

test('已松手且仍有连戳计数或余韵时失焦取消应彻底清零', () => {
  // 1) 连戳 4 次后已松手（holding=false），触发 blur 后 combo 清零，第 5 戳不触发怒气
  const pokeEng = createCheekReactionEngine({ profile: LILY_PROFILE, rng: () => 0.2 });
  let now = 0;
  for (let i = 0; i < 4; i++) {
    pokeEng.press({ mode: 'poke', side: 1, now });
    now += 150;
    pokeEng.update({ dt: 0.05, now });
  }
  assert.equal(pokeEng.getDebugState().holding, false);
  assert.equal(pokeEng.getDebugState().pokeCombo, 4);
  assert.equal(pokeEng.hasPendingState(), true, '仍有连戳计数/余韵时 hasPendingState 应为 true');

  pokeEng.cancel('blur');
  assert.equal(pokeEng.getDebugState().pokeCombo, 0, '失焦取消后 pokeCombo 必须清零');
  assert.equal(pokeEng.hasPendingState(), false, '清场后不应仍有残留待清理状态');
  const nextPoke = pokeEng.press({ mode: 'poke', side: 1, now: now + 100 });
  assert.equal(nextPoke.pokeCombo, 1, '清零后 200ms 内再戳应从 1 重新计数');
  assert.equal(nextPoke.angry, false, '不应误触第 5 次生气');

  // 2) 久捧松手处于 afterglow（holding=false）时触发 blur → 余韵立即清除
  const afterEng = createCheekReactionEngine({ profile: LILY_PROFILE, rng: () => 0.2 });
  afterEng.press({ mode: 'cup', side: 1, now: 0 });
  ({ now } = advance(afterEng, 0, 2200));
  afterEng.release({ now });
  let out = afterEng.update({ dt: 0.02, now: now + 20 });
  assert.equal(afterEng.getDebugState().holding, false);
  assert.ok(out.signals.afterglow > 0.5);
  assert.equal(afterEng.hasPendingState(), true);
  afterEng.cancel('blur');
  out = afterEng.update({ dt: 0.02, now: now + 40 });
  assert.equal(out.signals.afterglow, 0);
  assert.equal(out.isActive, false);

  // 3) 久拉松手处于 sulk + 泛红余韵（holding=false）时触发 blur → 立即清零
  const sulkEng = createCheekReactionEngine({ profile: LILY_PROFILE, rng: () => 0.2 });
  sulkEng.press({ mode: 'single', side: 1, now: 0 });
  sulkEng.move({ pullStrength: 0.95 });
  ({ now } = advance(sulkEng, 0, 1900));
  sulkEng.release({ now });
  out = sulkEng.update({ dt: 0.02, now: now + 160 });
  assert.equal(sulkEng.getDebugState().holding, false);
  assert.ok(out.signals.sulk > 0.1 || out.blush.left > 0.5);
  assert.equal(sulkEng.hasPendingState(), true);
  sulkEng.cancel('blur');
  out = sulkEng.update({ dt: 0.02, now: now + 180 });
  assert.equal(out.signals.sulk, 0);
  assert.equal(out.blush.left, 0);
  assert.equal(out.isActive, false);
});

test('爱弥斯白名单、5连戳生气、单手彩蛋、捧脸余韵与揉晕', () => {
  const aimisiWl = new Set(buildCheekMorphWhitelist(['まばたき'], 'aimisi'));
  for (const name of ['困るL', '困るR', 'にやり', 'お', '口横狭め', '星目', 'emo3左', 'emo3右', 'emo3上']) {
    assert.ok(aimisiWl.has(name), `爱弥斯白名单应包含 ${name}`);
  }
  for (const missingName of ['左困る', '右困る', 'hehe', '▲', '口前']) {
    assert.equal(aimisiWl.has(missingName), false, `爱弥斯白名单不应包含缺失表情 ${missingName}`);
  }

  // 1) 连戳 5 次生气 -> nu + emo3上 + 鼓嘴 + 半眼
  const angryEng = createCheekReactionEngine({ profile: AIMISI_PROFILE, rng: () => 0.2 });
  let now = 0;
  for (let i = 0; i < 5; i++) {
    angryEng.press({ mode: 'poke', side: 1, now });
    now += 150;
    angryEng.update({ dt: 0.05, now });
  }
  let { out } = advance(angryEng, now, 250);
  assert.equal(out.symbol?.kind, 'uv');
  assert.equal(out.symbol?.key, 'nu');
  assert.equal(out.symbol?.spot, 'emo3上');
  assert.ok((out.pmxMorphs['(○｀ε´○)'] || 0) > 0.7);
  assert.ok((out.pmxMorphs['じと目'] || 0) > 0.35);

  // 2) 单手拉 30% 彩蛋 -> handi + emo3右 + drip 音效
  const eggEng = createCheekReactionEngine({ profile: AIMISI_PROFILE, rng: () => 0.85 });
  eggEng.press({ mode: 'single', side: 1, now: 0 });
  eggEng.move({ pullStrength: 0.9 });
  let seenDrip = false;
  let t = 0;
  for (let i = 0; i < 12; i++) {
    t += 20;
    const f = eggEng.update({ dt: 0.02, now: t });
    if (f.sfxEvents.some((e) => e.type === 'drip')) seenDrip = true;
    out = f;
  }
  assert.equal(seenDrip, true);
  assert.equal(out.symbol?.kind, 'uv');
  assert.equal(out.symbol?.key, 'handi');
  assert.equal(out.symbol?.spot, 'emo3右');

  // 3) 久捧松手余韵使用 にやり
  const cupEng = createCheekReactionEngine({ profile: AIMISI_PROFILE, rng: () => 0.2 });
  cupEng.press({ mode: 'cup', side: 1, now: 0 });
  ({ now } = advance(cupEng, 0, 2200));
  cupEng.release({ now });
  ({ out } = advance(cupEng, now, 120));
  assert.ok((out.pmxMorphs['にやり'] || 0) > 0.4, `爱弥斯余韵应触发 にやり: ${out.pmxMorphs['にやり']}`);

  // 4) 揉晕 -> luanma + お
  const dizzyEng = createCheekReactionEngine({ profile: AIMISI_PROFILE, rng: () => 0.2 });
  dizzyEng.press({ mode: 'cup', side: 1, clientX: 100, clientY: 100, now: 0 });
  let x = 100;
  let dir = 1;
  ({ out } = advance(dizzyEng, 0, 2200, 20, () => {
    x += dir * 15;
    if (Math.abs(x - 100) > 30) dir *= -1;
    dizzyEng.move({ clientX: x, clientY: 100 });
  }));
  assert.equal(out.symbol?.kind, 'uv');
  assert.equal(out.symbol?.key, 'luanma');
  assert.ok((out.pmxMorphs['お'] || 0) > 0.3, `爱弥斯揉晕应回退到 お: ${out.pmxMorphs['お']}`);
});
