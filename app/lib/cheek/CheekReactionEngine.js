// 桌宠原生脸颊互动 · 纯反应状态机（零 DOM / 零 WebGL 依赖，支持 Node 单测与渲染层直连）
//
// 输入拆分为：press / move / release / cancel + 每帧 update({ dt, now, naturalBlink })。
// 随机变体（roll）在每次按下时掷一次并在当次手势内保持固定；支持注入 rng 便于单测复现。
// 情绪完全属于当次脸部互动，不写入聊天人格或长期记忆。

import { LILY_PROFILE } from './profiles.js';

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const clamp01 = (v) => clamp(v, 0, 1);
const smoothstep = (x, edge0, edge1) => {
  if (edge0 === edge1) return x < edge0 ? 0 : 1;
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
};
const damp = (cur, target, lambda, dt) => cur + (target - cur) * (1 - Math.exp(-lambda * dt));
const snapZero = (v, eps = 0.002) => (Math.abs(v) < eps ? 0 : v);

const DEFAULT_BEHAVIOR = {
  cup: { shy: [0.6, 1.6], enjoy: [2.0, 3.0] },
  dizzy: { energy: 1.2, decayMs: 1100 },
  afterglow: { minHold: 0.6 },
  sulk: true,
  angry: { combo: 5, windowMs: 700 },
  rub: { jitterPx: 1.5, speedScale: 600, energyThreshold: 0.25, energyDecay: 0.6 },
  blush: { delayMs: 750, rampEndMs: 1650, holdAfterReleaseMs: 1400, decayRate: 0.9 },
};

function mergeBehavior(b) {
  return {
    cup: b?.cup === false ? false : { ...DEFAULT_BEHAVIOR.cup, ...(b?.cup || {}) },
    dizzy: b?.dizzy === false ? false : { ...DEFAULT_BEHAVIOR.dizzy, ...(b?.dizzy || {}) },
    afterglow: b?.afterglow === false ? false : { ...DEFAULT_BEHAVIOR.afterglow, ...(b?.afterglow || {}) },
    sulk: b?.sulk !== undefined ? !!b.sulk : DEFAULT_BEHAVIOR.sulk,
    angry: b?.angry === false ? false : { ...DEFAULT_BEHAVIOR.angry, ...(b?.angry || {}) },
    rub: { ...DEFAULT_BEHAVIOR.rub, ...(b?.rub || {}) },
    blush: { ...DEFAULT_BEHAVIOR.blush, ...(b?.blush || {}) },
  };
}

export function createCheekReactionEngine(options = {}) {
  let profile = options.profile || LILY_PROFILE;
  let behavior = mergeBehavior(profile.behavior);
  let instantSet = new Set(profile.instantMorphs || []);
  const rng = typeof options.rng === 'function' ? options.rng : Math.random;

  // ── 内部状态 ───────────────────────────────────────────────────────
  let rhythmActive = false;

  // 当前手势
  let holding = false;
  let activeMode = 'off';     // 'off' | 'poke' | 'single' | 'double' | 'cup'
  let pullSides = 0;          // 0 = cup / none, 1 = single, 2 = double
  let side = 1;               // +1 = 角色左脸(屏右), -1 = 角色右脸(屏左)
  let grabY = 0;              // 归一化脸颊高度（用于局部泛红纵向定位）
  let roll = 0;               // 单次手势固定的随机数 [0, 1)
  let pulling = false;
  let pullTarget = 0;         // 当前输入拉力目标 0..1
  let pullNormY = 0;          // 拉力纵向分量 -1..1（用于音效音高）
  let pullAmount = 0;         // 平滑后的拉扯强度 h 0..1
  let holdStart = null;       // 超过泛红起步阈值的起始时刻 (ms)

  // 戳脸与连戳
  let pokeCombo = 0;
  let lastPokeAt = -Infinity;
  let pokeUntil = -Infinity;
  let pokeFace = 0;
  let pokeAfter = 0;
  // 0 = 角色右脸 (side < 0, 屏左), 1 = 角色左脸 (side > 0, 屏右)
  const pokeReactions = [0, 0];
  const pokeSmiles = [0, 0];

  // 捧脸与揉脸
  let cupHeld = false;
  let cupAmount = 0;
  let cupTime = 0;
  let shyAmt = 0;
  let enjoyAmt = 0;
  let rubAccumPx = 0;
  let rubLevel = 0;
  let rubEnergy = 0;
  let lastRubPx = { x: 0, y: 0 };
  let dizzyUntil = -Infinity;
  let dizzyAmt = 0;
  let afterglow = 0;

  // 泛红与生闷气
  const pullBlush = { left: 0, right: 0 };
  const blushHold = { left: -Infinity, right: -Infinity };
  const blushY = { left: 0, right: 0 };
  let cupBlush = 0;
  let sulkGate = 0;
  let sulkPuffed = false;

  // 彩蛋 / 符号（达妮娅/西格莉卡 UV 或贴片彩蛋共用）
  let egg = null;
  let shownEgg = null;
  let eggFade = 0;

  // 头颈平滑与待机节拍
  let pullLean = 0;

  // 平滑后的语义表情缓存（支持 instantMorphs 瞬切）
  const smoothedSemantic = Object.create(null);

  // 帧间离散音效队列（由 update() 一次性消费并返回）
  let pendingSfx = [];
  let lastCancelReason = null;

  function clearAll(reason = 'cancel') {
    holding = false;
    activeMode = 'off';
    pullSides = 0;
    pulling = false;
    pullTarget = 0;
    pullNormY = 0;
    pullAmount = 0;
    holdStart = null;

    pokeCombo = 0;
    lastPokeAt = -Infinity;
    pokeUntil = -Infinity;
    pokeFace = 0;
    pokeAfter = 0;
    pokeReactions[0] = 0; pokeReactions[1] = 0;
    pokeSmiles[0] = 0; pokeSmiles[1] = 0;

    cupHeld = false;
    cupAmount = 0;
    cupTime = 0;
    shyAmt = 0;
    enjoyAmt = 0;
    rubAccumPx = 0;
    rubLevel = 0;
    rubEnergy = 0;
    dizzyUntil = -Infinity;
    dizzyAmt = 0;
    afterglow = 0;

    pullBlush.left = 0; pullBlush.right = 0;
    blushHold.left = -Infinity; blushHold.right = -Infinity;
    blushY.left = 0; blushY.right = 0;
    cupBlush = 0;
    sulkGate = 0;
    sulkPuffed = false;

    egg = null;
    shownEgg = null;
    eggFade = 0;
    pullLean = 0;
    pendingSfx = [];
    lastCancelReason = reason;

    for (const k of Object.keys(smoothedSemantic)) delete smoothedSemantic[k];
  }

  function setProfile(nextProfile) {
    if (!nextProfile) return;
    profile = nextProfile;
    behavior = mergeBehavior(profile.behavior);
    instantSet = new Set(profile.instantMorphs || []);
    clearAll('profile-change');
  }

  function setRhythmActive(active) {
    const next = !!active;
    if (next === rhythmActive) return;
    rhythmActive = next;
    // 进出音游都做一次干净收尾，避免连戳计数或旧彩蛋串场
    clearAll(next ? 'rhythm-enter' : 'rhythm-exit');
  }

  function nextRoll() {
    const raw = Number(rng());
    return Number.isFinite(raw) ? clamp(raw, 0, 0.999999) : 0;
  }

  function pickPullEgg(r) {
    if (rhythmActive) return null;
    const cfg = profile.eggs;
    if (!cfg || !cfg.list?.length || !(cfg.chance > 0)) return null;
    const threshold = 1 - cfg.chance;
    if (r < threshold) return null;
    const norm = clamp((r - threshold) / cfg.chance, 0, 0.999999);
    const chosen = cfg.list[Math.floor(norm * cfg.list.length)];
    return chosen ? { ...chosen, kind: 'pull' } : null;
  }

  /**
   * 按下事件：拆分为 poke / single / double / cup。
   * 单次手势内 roll 只掷一次，确保常态/变体在按住期间完全固定。
   */
  function press({ mode, side: hitSide = 1, grabY: y = 0, clientX = 0, clientY = 0, now = 0, strength = 1 } = {}) {
    const s = hitSide < 0 ? -1 : 1;
    if (mode === 'poke') {
      const winMs = behavior.angry ? behavior.angry.windowMs : 700;
      const angryAt = behavior.angry ? behavior.angry.combo : 0;
      if (now - lastPokeAt < winMs) pokeCombo += 1;
      else pokeCombo = 1;
      lastPokeAt = now;
      roll = nextRoll();
      pokeUntil = now + 550;
      const slot = s < 0 ? 0 : 1;
      const amp = clamp(strength, 0.25, 1.5);
      pokeReactions[slot] = Math.min(1, Math.max(pokeReactions[slot], amp));
      pokeSmiles[slot] = Math.min(1, Math.max(pokeSmiles[slot], amp));
      activeMode = 'poke';
      side = s;
      grabY = y;
      const isAngry = angryAt > 0 && !rhythmActive && pokeCombo >= angryAt;
      if (isAngry) pendingSfx.push({ type: 'angry', side: s, source: 'poke', combo: pokeCombo });
      else pendingSfx.push({ type: 'poke', side: s, combo: pokeCombo });
      return { accepted: true, mode: 'poke', side: s, roll, variant: roll >= 0.7 && !rhythmActive, pokeCombo, angry: isAngry };
    }

    if (mode !== 'single' && mode !== 'double' && mode !== 'cup') {
      return { accepted: false, mode };
    }

    holding = true;
    activeMode = mode;
    side = s;
    grabY = y;
    roll = nextRoll();
    pullSides = mode === 'cup' ? 0 : mode === 'single' ? 1 : 2;
    cupHeld = mode === 'cup';
    pulling = false;
    pullTarget = 0;
    pullNormY = 0;
    holdStart = null;
    egg = null;
    lastRubPx = { x: clientX, y: clientY };
    rubAccumPx = 0;

    if (cupHeld) {
      cupTime = 0;
      rubEnergy = 0;
      rubLevel = 0;
      pendingSfx.push({ type: 'cupPress' });
    }

    return {
      accepted: true,
      mode,
      side: s,
      roll,
      variant: roll >= 0.7 && !rhythmActive,
      pokeCombo,
    };
  }

  /**
   * 持续移动事件：
   *   - cup 模式下累计有效移动并过滤鼠标微抖动；
   *   - single / double 模式下更新连续拉力强度并首次触发拉脸彩蛋（如有）。
   */
  function move({ clientX, clientY, pullStrength, pullNormY: ny, grabY: y } = {}) {
    if (!holding) return;
    if (Number.isFinite(y)) grabY = y;

    if (cupHeld) {
      if (Number.isFinite(clientX) && Number.isFinite(clientY)) {
        const dist = Math.hypot(clientX - lastRubPx.x, clientY - lastRubPx.y);
        const jitter = behavior.rub.jitterPx ?? 1.5;
        if (dist >= jitter) {
          rubAccumPx += dist;
          lastRubPx = { x: clientX, y: clientY };
        }
      }
      return;
    }

    if (pullSides > 0) {
      if (Number.isFinite(pullStrength)) pullTarget = clamp01(pullStrength);
      if (Number.isFinite(ny)) pullNormY = clamp(ny, -1, 1);
      if (pullTarget > 0.02 && !pulling) {
        pulling = true;
        egg = pickPullEgg(roll);
        if (egg) pendingSfx.push({ type: 'drip', volume: 0.16 });
        else if (pullSides === 1 && roll >= 0.7 && !rhythmActive) {
          if (profile.singleVariantSfx === 'angry') {
            pendingSfx.push({ type: 'angry', side, source: 'single-variant' });
          } else if (profile.singleVariantSfx === 'drip') {
            pendingSfx.push({ type: 'drip', volume: 0.16 });
          }
        }
      }
    }
  }

  /**
   * 正常松手释放：按本次动作触发对应余韵（捧满满足笑 / 久拉生闷气 / 眩晕 1.1s 清退 / 短拉快回位）。
   */
  function release({ now = 0, releaseStrength } = {}) {
    if (!holding) return { released: false, reason: 'idle' };

    const wasMode = activeMode;
    const wasCup = cupHeld;
    const wasPullSides = pullSides;
    const wasPulling = pulling;
    const strength = Number.isFinite(releaseStrength) ? clamp01(releaseStrength) : pullAmount;

    holding = false;
    cupHeld = false;
    pulling = false;
    holdStart = null;
    pullTarget = 0;
    pullNormY = 0;
    egg = null;

    let triggeredAfterglow = false;
    let dizzyDecayMs = 0;

    if (wasCup) {
      if (behavior.afterglow && cupTime > behavior.afterglow.minHold && dizzyUntil <= now) {
        afterglow = 1;
        triggeredAfterglow = true;
      }
      if (dizzyUntil > now) {
        dizzyDecayMs = behavior.dizzy ? behavior.dizzy.decayMs : 1100;
        dizzyUntil = now + dizzyDecayMs;
      }
      pendingSfx.push({ type: 'cupRelease', satisfied: triggeredAfterglow });
    }

    if (wasPullSides > 0) {
      pendingSfx.push({ type: 'pullRelease', ok: true, strength, wasPulling });
    }

    return {
      released: true,
      reason: 'release',
      mode: wasMode,
      side,
      pullSides: wasPullSides,
      strength,
      triggeredAfterglow,
      dizzyDecayMs,
    };
  }

  /** 中断取消（Esc / 失焦 / 指针取消 / 切换形态或角色）：彻底清场且不额外发放松手彩蛋 */
  function cancel(reason = 'cancel') {
    clearAll(reason);
    return { cancelled: true, reason };
  }

  /**
   * 推进一帧状态与表情计算。
   * @param {{ dt: number, now: number, naturalBlink?: number }} frame
   */
  function update({ dt: rawDt = 1 / 60, now = 0, naturalBlink = 0 } = {}) {
    const dt = clamp(Number.isFinite(rawDt) ? rawDt : 0, 0, 0.1);

    // ── 1. 拉扯平滑与按侧泛红 ──
    const r = holding && pullSides > 0 ? pullTarget : 0;
    pullAmount = snapZero(damp(pullAmount, r, holding ? (rhythmActive ? 28 : 22) : 14, dt), 0.001);
    const h = pullAmount;

    const blushCfg = behavior.blush;
    const blushActive = holding && pullSides > 0 && r > 0.035;
    if (blushActive) {
      if (holdStart === null) holdStart = now;
    } else {
      holdStart = null;
    }
    const warm = holdStart === null
      ? 0
      : smoothstep(now - holdStart, blushCfg.delayMs, blushCfg.rampEndMs) * smoothstep(r, 0.035, 0.55);

    const pulledKey = side < 0 ? 'right' : 'left';
    for (const key of ['left', 'right']) {
      const on = blushActive && (pullSides === 2 || key === pulledKey);
      const cur = pullBlush[key];
      if (on && warm > 0) blushHold[key] = now + blushCfg.holdAfterReleaseMs;
      if (on && warm > cur) {
        blushY[key] = grabY;
        pullBlush[key] = damp(cur, warm, 9, dt);
      } else if (now >= blushHold[key]) {
        pullBlush[key] = snapZero(damp(cur, 0, blushCfg.decayRate, dt), 0.003);
      }
    }

    // ── 2. 戳脸与余韵（放开后 2~3 秒淡完） ──
    const poked = now < pokeUntil;
    pokeFace = clamp01(pokeFace + ((poked ? 1 : -1) * dt) / (poked ? 0.09 : 0.3));
    pokeAfter = poked ? 1 : snapZero(pokeAfter * Math.exp(-dt / 1.1), 0.005);
    for (let i = 0; i < 2; i++) {
      pokeReactions[i] = snapZero(pokeReactions[i] * Math.exp(-dt / 0.35), 0.003);
      pokeSmiles[i] = snapZero(pokeSmiles[i] * Math.exp(-dt / 0.9), 0.003);
    }

    // 停手且彻底消退后复位连戳显示计数，避免很久以后读取残留 combo
    const angryWin = behavior.angry ? behavior.angry.windowMs : 700;
    if (!poked && pokeFace === 0 && pokeAfter === 0 && now - lastPokeAt >= angryWin) {
      pokeCombo = 0;
    }

    // ── 3. 捧脸三阶段（惊讶 → 害羞 → 享受）与揉速防抖/眩晕 ──
    cupAmount = snapZero(damp(cupAmount, cupHeld ? 1 : 0, cupHeld ? 12 : 10, dt), 0.001);
    if (cupHeld) cupTime += dt;

    const rubCfg = behavior.rub;
    const rubSpeed = dt > 1e-4 ? rubAccumPx / dt : 0;
    rubAccumPx = 0;
    const rubTarget = cupHeld ? clamp01(rubSpeed / rubCfg.speedScale) : 0;
    rubLevel = snapZero(damp(rubLevel, rubTarget, rubSpeed > 0 ? 10 : 5, dt), 0.002);

    if (cupHeld) {
      const deltaEnergy = (rubLevel > rubCfg.energyThreshold ? rubLevel : -rubCfg.energyDecay) * dt;
      rubEnergy = Math.max(0, rubEnergy + deltaEnergy);
      const dizzyAt = behavior.dizzy ? behavior.dizzy.energy : 0;
      if (dizzyAt > 0 && rubEnergy >= dizzyAt && dizzyUntil <= now) {
        dizzyUntil = Infinity;
        pendingSfx.push({ type: 'dizzy' });
      }
    }

    afterglow = Math.max(0, afterglow - dt / 1.2);
    if (afterglow < 0.002) afterglow = 0;

    const shyRange = behavior.cup ? behavior.cup.shy : [Infinity, Infinity];
    const enjoyRange = behavior.cup ? behavior.cup.enjoy : [Infinity, Infinity];
    shyAmt = snapZero(damp(shyAmt, cupHeld ? smoothstep(cupTime, shyRange[0], shyRange[1]) : 0, 6, dt), 0.002);
    enjoyAmt = snapZero(damp(enjoyAmt, cupHeld ? smoothstep(cupTime, enjoyRange[0], enjoyRange[1]) : 0, cupHeld ? 3 : 8, dt), 0.002);
    dizzyAmt = snapZero(damp(dizzyAmt, dizzyUntil > now ? 1 : 0, 6, dt), 0.002);
    const calm = (1 - enjoyAmt) * (1 - dizzyAmt);

    // ── 4. 生闷气（久拉松手后按残留泛红驱动） ──
    let sulk = 0;
    if (behavior.sulk) {
      sulkGate = damp(sulkGate, holding || poked ? 0 : 1, 15, dt);
      const blushLevel = Math.max(pullBlush.left, pullBlush.right);
      sulk = sulkGate * smoothstep(blushLevel, 0.015, 0.7) * (1 - h) * (1 - pokeFace);
      if (sulk < 0.002) sulk = 0;
      if (sulk > 0.8 && !sulkPuffed) {
        sulkPuffed = true;
        pendingSfx.push({ type: 'puff' });
      } else if (sulk < 0.08) {
        sulkPuffed = false;
      }
    }

    // ── 5. 连戳生气信号 ──
    const angryAt = behavior.angry ? behavior.angry.combo : 0;
    const mad = angryAt > 0 && !rhythmActive && pokeCombo >= angryAt ? Math.max(pokeFace, pokeAfter) : 0;

    // ── 6. 彩蛋 / 外部符号优先级：揉晕 > 生气 > 拉脸彩蛋 ──
    const dizzyEgg = profile.eggs?.dizzy ? { ...profile.eggs.dizzy, kind: 'dizzy' } : null;
    const angryEgg = profile.eggs?.angry ? { ...profile.eggs.angry, kind: 'angry' } : null;
    let activeEgg = egg;
    if (dizzyEgg && dizzyUntil > now) {
      activeEgg = dizzyEgg;
    } else if (angryEgg && mad > 0.01 && !(egg && h > 0.015)) {
      activeEgg = angryEgg;
    }
    if (activeEgg) shownEgg = activeEgg;
    const eggTarget = activeEgg
      ? (activeEgg.kind === 'angry' ? mad : (h > 0.015 || activeEgg.kind === 'dizzy' ? 1 : 0))
      : 0;
    eggFade = snapZero(damp(eggFade, eggTarget, activeEgg ? 12 : 7, dt), 0.004);
    if (!activeEgg && eggFade === 0) shownEgg = null;

    // ── 7. 托脸/拉脸共用颧骨泛红 ──
    cupBlush = snapZero(Math.max(cupAmount, h) * (1 + 0.6 * shyAmt), 0.002);

    // ── 8. 眨眼协调（压制自然眨眼的时机） ──
    const suppressBlink = pulling
      || (pullSides > 0 && h > 0.05)
      || pokeFace > 0.02
      || enjoyAmt > 0.3
      || afterglow > 0.05
      || mad > 0.05;
    const effBlink = suppressBlink ? 0 : clamp01(naturalBlink);

    // ── 9. 组装情绪信号 p 并调用角色表情表 ──
    const leftStrength = pullSides === 2 || (pullSides === 1 && side > 0) ? h : 0;
    const rightStrength = pullSides === 2 || (pullSides === 1 && side < 0) ? h : 0;
    const rh = rhythmActive ? h : 0;

    const signals = {
      h,
      rh,
      rhythmActive,
      pullSides,
      side,
      left: leftStrength,
      right: rightStrength,
      es: {
        surprise: Math.max(cupAmount * (1 - 0.75 * shyAmt) * calm, h * (1 - rh)),
        mouth: Math.max(cupAmount * (1 - 0.45 * enjoyAmt), h * (1 - rh)),
      },
      shy: shyAmt * calm,
      enjoy: enjoyAmt,
      dizzy: dizzyAmt,
      rub: cupHeld ? rubLevel : 0,
      afterglow: smoothstep(afterglow, 0, 0.45),
      sulk,
      pokeFace: smoothstep(pokeFace, 0, 1),
      pokeRaw: pokeFace,
      pokeAfter,
      combo: pokeCombo,
      mad,
      roll,
      variant: roll >= 0.7 && !rhythmActive,
      blink: effBlink,
      open: 1 - effBlink,
      pokes: {
        reactions: [pokeReactions[0], pokeReactions[1]],
        smiles: [pokeSmiles[0], pokeSmiles[1]],
      },
      egg: shownEgg,
      eggFade,
    };

    const rawTargets = Object.create(null);
    const add = (key, val) => {
      if (!val || !Number.isFinite(val)) return;
      rawTargets[key] = (rawTargets[key] || 0) + val;
    };

    if (typeof profile.evaluateExpressions === 'function') {
      profile.evaluateExpressions(signals, add);
    }
    if (shownEgg?.morphs && eggFade > 0) {
      for (const [k, v] of Object.entries(shownEgg.morphs)) {
        add(k, v * eggFade);
      }
    }

    // ── 10. 语义表情平滑 + instantMorphs 0/1 瞬切 ──
    const allKeys = new Set([...Object.keys(smoothedSemantic), ...Object.keys(rawTargets)]);
    const semanticTargets = Object.create(null);
    for (const k of allKeys) {
      const target = clamp01(rawTargets[k] || 0);
      let nextVal;
      if (instantSet.has(k)) {
        nextVal = target >= 0.5 ? 1 : 0;
      } else {
        const prev = smoothedSemantic[k] || 0;
        nextVal = snapZero(damp(prev, target, 18, dt), 0.0015);
      }
      if (nextVal > 0) {
        smoothedSemantic[k] = nextVal;
        semanticTargets[k] = nextVal;
      } else {
        delete smoothedSemantic[k];
      }
    }

    // 映射到实际 PMX 顶点表情名（同一 PMX 名被多个语义键命中时取最大值）
    const pmxMorphs = Object.create(null);
    const morphMap = profile.morphs || {};
    for (const [semKey, val] of Object.entries(semanticTargets)) {
      const pmxName = morphMap[semKey];
      if (!pmxName) continue;
      if ((pmxMorphs[pmxName] || 0) < val) pmxMorphs[pmxName] = val;
    }

    // ── 11. 头颈与眼骨增量偏移（完全相对值，待机时全 0，叠加到主工程 applyIdle） ──
    const pullLeanTarget = pullSides === 1 ? -side * r : 0;
    pullLean = snapZero(damp(pullLean, pullLeanTarget, 9, dt), 0.001);
    const tSec = now / 1000;
    const headPose = {
      head: {
        // 捧脸时轻抬下巴迎合镜头，拉扯/生闷气仅极轻点头，避免半身尺寸被前发遮眼
        x: snapZero(-0.025 * cupAmount + 0.03 * h + 0.02 * sulk + 0.035 * dizzyAmt * Math.sin(tSec * 5.2), 0.0005),
        y: snapZero(0.12 * sulk + 0.04 * enjoyAmt * Math.sin(tSec * 1.1), 0.0005),
        z: snapZero(0.08 * pullLean + enjoyAmt * (0.065 + 0.04 * Math.sin(tSec * 2.0)) + 0.045 * dizzyAmt * Math.cos(tSec * 5.2), 0.0005),
      },
      neck: {
        x: snapZero(-0.012 * cupAmount + 0.015 * h, 0.0005),
        y: 0,
        z: snapZero(0.035 * pullLean, 0.0005),
      },
      eye: {
        // 害羞时眼神微向旁下躲闪
        x: snapZero(0.08 * signals.shy, 0.0005),
        y: snapZero(-0.18 * signals.shy, 0.0005),
      },
    };

    // ── 12. 漫画符号状态汇总（支持莉莉顶点符号与达妮娅/西格莉卡贴片符号） ──
    let symbol = null;
    if (profile.vertexSymbols?.list) {
      let bestKey = null;
      let bestWeight = 0;
      for (const symKey of Object.keys(profile.vertexSymbols.list)) {
        const w = semanticTargets[symKey] || 0;
        if (w > bestWeight) {
          bestWeight = w;
          bestKey = symKey;
        }
      }
      if (bestKey && bestWeight > 0.01) {
        symbol = {
          kind: 'vertex',
          key: bestKey,
          pmxMorph: morphMap[bestKey] || null,
          weight: bestWeight,
          opacity: smoothstep(bestWeight, 0.02, 0.6),
          config: profile.vertexSymbols.list[bestKey],
        };
      }
    } else if (shownEgg?.symbol && eggFade > 0.01) {
      symbol = {
        kind: 'uv',
        key: shownEgg.symbol,
        spot: shownEgg.spot,
        weight: eggFade,
        opacity: eggFade,
        config: shownEgg,
      };
    }

    // ── 13. 音效事件与连续量 ──
    const sfxEvents = pendingSfx;
    pendingSfx = [];
    const sfxContinuous = {
      pullMove: holding && pullSides > 0 && !rhythmActive ? { strength: r, normY: pullNormY } : null,
      cupRub: cupHeld ? rubLevel : 0,
    };

    const isActive = holding
      || h > 0
      || cupAmount > 0
      || pokeFace > 0
      || pokeAfter > 0
      || afterglow > 0
      || sulk > 0
      || dizzyAmt > 0
      || pullBlush.left > 0
      || pullBlush.right > 0
      || cupBlush > 0
      || eggFade > 0
      || Object.keys(semanticTargets).length > 0;

    // ── 14. 清理已归零后的残留 pullSides ──
    if (!holding && h === 0 && pullLean === 0) {
      pullSides = 0;
      if (!isActive) activeMode = 'off';
    }

    return {
      isActive,
      holding,
      activeMode,
      signals,
      suppressBlink,
      blinkExtra: semanticTargets.blink || 0,
      semanticTargets,
      pmxMorphs,
      symbol,
      blush: {
        left: pullBlush.left,
        right: pullBlush.right,
        cup: cupBlush,
        leftY: blushY.left,
        rightY: blushY.right,
      },
      headPose,
      sfxEvents,
      sfxContinuous,
    };
  }

  function hasPendingState() {
    return holding
      || activeMode !== 'off'
      || pokeCombo > 0
      || pokeFace > 0
      || pokeAfter > 0
      || pokeReactions[0] > 0
      || pokeReactions[1] > 0
      || pokeSmiles[0] > 0
      || pokeSmiles[1] > 0
      || pullAmount > 0
      || cupAmount > 0
      || afterglow > 0
      || sulkGate > 0
      || dizzyAmt > 0
      || dizzyUntil > -Infinity
      || pullBlush.left > 0
      || pullBlush.right > 0
      || cupBlush > 0
      || eggFade > 0
      || pullLean !== 0
      || Object.keys(smoothedSemantic).length > 0;
  }

  function getDebugState() {
    return {
      profileId: profile.id,
      rhythmActive,
      holding,
      activeMode,
      pullSides,
      side,
      roll,
      pokeCombo,
      cupHeld,
      cupTime,
      rubLevel,
      rubEnergy,
      dizzyUntil,
      afterglow,
      pullBlush: { ...pullBlush },
      cupBlush,
      lastCancelReason,
    };
  }

  return {
    press,
    move,
    release,
    cancel,
    update,
    setProfile,
    setRhythmActive,
    hasPendingState,
    getDebugState,
  };
}
