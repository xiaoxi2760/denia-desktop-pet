export const ROLE_DAILY_LINES = {
  yaya: {
    headpat: [
      '唔…头发都要被你揉乱啦。',
      '算了，给你摸一会儿好了，真是的…',
      '（半眯着眼轻蹭过来）嗯…有点犯困了。',
      '就一会儿哦，别把呆毛压塌了。',
    ],
    tap_crown: [
      '别突然敲我头顶啦，呆毛会翘不起来的。',
      '干嘛摸我头…（轻轻偏了偏头）',
      '唔，头发弄乱了我可不管哦。',
    ],
    tap_face: [
      '戳脸干嘛，想捏的话去菜单里开嘛。',
      '喂，脸颊很软也不是给你随便戳的。',
      '再戳我要装作睡着不理你了哦。',
    ],
    tap_body: [
      '干嘛呀，突然戳我一下。',
      '在的，怎么啦？',
      '手头上的事忙完了没？',
      '别闹，我在这儿看着你呢。',
    ],
  },
  lily: {
    headpat: [
      '（乖巧地稍微低下头）嗯…好舒服。',
      '还要再摸一摸吗？我可以再靠近一点。',
      '（轻轻晃了晃脑袋）很温柔呢。',
      '有你在旁边这样摸着，感觉很安心。',
    ],
    tap_crown: [
      '头花都要被你碰歪啦～',
      '嗯？是在奖励我吗？',
      '轻一点呀，我在乖乖听话呢。',
    ],
    tap_face: [
      '嘿嘿，想摸脸的话可以跟我说呀。',
      '脸颊软软的吧～',
      '别只轻轻点一下嘛，会有点痒。',
    ],
    tap_body: [
      '呀，怎么突然碰我？',
      '有什么事需要我帮忙吗？',
      '我在呢，一直都在看着你。',
      '（轻轻转过身看向你）找我呀？',
    ],
  },
  aimisi: {
    headpat: [
      '唔…这下感觉还真不坏。（悄悄放慢了呼吸）',
      '好啦好啦，难得让你摸这么久。',
      '（微微歪头蹭了过来）别停太快嘛。',
      '手感不错吧？下次记得带点甜品来换。',
    ],
    tap_crown: [
      '喂，突然拍我头顶干嘛呀。',
      '（抬眼看你）有话直说就好，别拿手乱揉。',
      '发型都要被你弄乱啦～',
    ],
    tap_face: [
      '干嘛突然戳脸，有点冰哦。',
      '怎么，在确认我是不是真人吗？',
      '哼，再乱戳我可要躲开啦。',
    ],
    tap_body: [
      '嗯？找我有事吗？',
      '别光戳不说话呀，想聊什么？',
      '（轻晃了一下肩膀）干嘛这么突然。',
      '在听呢，怎么了？',
    ],
  },
  sigrid: {
    headpat: [
      '唔…这样摸着，感觉心都静下来了。',
      '嗯，没关系…可以多摸一会儿。',
      '（轻轻扬起嘴角）谢谢你这样照顾我。',
      '有点温暖呢…不要突然收手哦。',
    ],
    tap_crown: [
      '轻轻的，感觉还挺温柔的。',
      '嗯？怎么突然摸头啦。',
      '头发顺着吗？可别揉太乱了。',
    ],
    tap_face: [
      '唔，脸被戳到了…有什么想说的吗？',
      '突然碰脸会吓一跳的呀。',
      '怎么了，我脸上有沾到什么吗？',
    ],
    tap_body: [
      '嗯？我在呢，怎么啦。',
      '（轻轻看了过来）需要我陪你吗？',
      '别突然吓我一跳呀～',
      '找我说话的话，我一直都在哦。',
    ],
  },
};

export function resolveRoleLineKey(formKey) {
  const k = String(formKey || '').toLowerCase();
  if (k.startsWith('lily')) return 'lily';
  if (k === 'aimisi') return 'aimisi';
  if (k === 'sigrid') return 'sigrid';
  return 'yaya';
}

export function pickRoleReactionLine(formKey, kind, rng = Math.random, lastLine = '') {
  const role = resolveRoleLineKey(formKey);
  const bucket = ROLE_DAILY_LINES[role]?.[kind] || ROLE_DAILY_LINES.yaya.tap_body;
  const filtered = lastLine && bucket.length > 1 ? bucket.filter((l) => l !== lastLine) : bucket;
  const pool = filtered.length ? filtered : bucket;
  const idx = Math.min(pool.length - 1, Math.max(0, Math.floor(rng() * pool.length)));
  return pool[idx];
}

export function classifyBodyRegion(point, landmarks) {
  if (!point || !landmarks || !Number.isFinite(landmarks.headY) || !Number.isFinite(landmarks.neckY)) {
    return 'body';
  }
  const crownY = Number.isFinite(landmarks.crownY) ? landmarks.crownY : landmarks.headY - 24;
  const span = Math.max(24, Math.abs(landmarks.neckY - crownY));
  const dx = Math.abs(point.x - landmarks.centerX);

  const crownTop = crownY - span * 0.30;
  const crownBottom = landmarks.headY - span * 0.08;
  if (point.y >= crownTop && point.y <= crownBottom && dx <= span * 0.72) {
    return 'crown';
  }

  const faceBottom = landmarks.neckY + span * 0.06;
  if (point.y > crownBottom && point.y <= faceBottom && dx <= span * 0.58) {
    return 'face';
  }

  return 'body';
}

export function createHeadpatEngine({ bubbleCooldownMs = 4200, sparkleIntervalMs = 460 } = {}) {
  let state = 'idle'; // 'idle' | 'armed' | 'petting' | 'afterglow' | 'drag'
  let down = null;
  let lastX = 0;
  let lastDir = 0;
  let reversals = 0;
  let petStartedAt = 0;
  let comfort = 0;
  let rubDir = 0;
  let rubEnergy = 0;
  let phase = 0;
  let afterglowRemaining = 0;
  let tapPulse = 0;
  let lastSparkleAt = -Infinity;
  let lastBubbleAt = -Infinity;

  function buildFrame() {
    const active = state === 'petting' || state === 'afterglow' || tapPulse > 0.01 || comfort > 0.01;
    if (!active) {
      return {
        active: false,
        petting: false,
        comfort: 0,
        intensity: 0,
        smile: 0,
        eyeSmile: 0,
        blush: 0,
        blink: 0,
        surprise: 0,
        extraMorphs: {},
        headPose: {
          neck: { x: 0, y: 0, z: 0 },
          head: { x: 0, y: 0, z: 0 },
          upperBody: { x: 0, y: 0, z: 0 },
        },
        softGaze: false,
      };
    }

    const intensity = Math.min(1, Math.max(comfort, tapPulse * 0.6));
    const smile = Math.min(0.88, comfort * 0.85 + tapPulse * 0.55);
    const eyeSmile = Math.min(0.85, Math.max(0, (comfort - 0.15) * 1.05) + tapPulse * 0.45);
    const blush = Math.min(0.68, Math.max(0, (comfort - 0.18) * 0.82) + tapPulse * 0.2);
    const blink = comfort > 0.42 ? Math.min(0.72, (comfort - 0.42) * 1.25) : 0;
    const surprise = state === 'petting' && comfort < 0.16 ? (0.16 - comfort) * 2.0 : 0;
    const extraMorphs = comfort > 0.65
      ? { '口角上げ': Math.min(0.45, (comfort - 0.65) * 1.2) }
      : {};

    const sway = Math.sin(phase) * 0.035 * comfort;
    return {
      active: true,
      petting: state === 'petting',
      comfort,
      intensity,
      smile,
      eyeSmile,
      blush,
      blink,
      surprise,
      extraMorphs,
      headPose: {
        neck: {
          x: tapPulse * 0.08 - comfort * 0.045,
          y: rubDir * 0.045 * (0.4 + comfort * 0.6),
          z: rubDir * 0.09 + sway,
        },
        head: {
          x: tapPulse * 0.07 - comfort * 0.055,
          y: rubDir * 0.035,
          z: rubDir * 0.07 + sway * 0.85,
        },
        upperBody: {
          x: -comfort * 0.018,
          y: 0,
          z: rubDir * 0.02,
        },
      },
      softGaze: comfort > 0.35,
    };
  }

  return {
    press({ x, y, region, posLocked = false, now = 0 } = {}) {
      if (region !== 'crown') {
        state = 'idle';
        down = null;
        return { armed: false };
      }
      state = 'armed';
      down = { x, y, now, posLocked: Boolean(posLocked) };
      lastX = x;
      lastDir = 0;
      reversals = 0;
      return { armed: true };
    },
    move({ x, y, now = 0 } = {}) {
      if (state !== 'armed' && state !== 'petting') return { mode: 'none' };
      const dxFromDown = x - down.x;
      const dyFromDown = y - down.y;
      const dist = Math.hypot(dxFromDown, dyFromDown);
      const stepX = x - lastX;
      if (Math.abs(stepX) >= 2.5) {
        const dir = Math.sign(stepX);
        if (lastDir && dir !== lastDir) reversals += 1;
        lastDir = dir;
      }

      if (state === 'armed') {
        if (down.posLocked) {
          if (dist >= 5) {
            state = 'petting';
            petStartedAt = now;
            comfort = Math.max(comfort, 0.14);
            lastX = x;
            rubDir = Math.sign(stepX) || Math.sign(dxFromDown) || 1;
            rubEnergy = 0.6;
            return { mode: 'petting', justStarted: true, emitSparkle: false };
          }
          lastX = x;
          return { mode: 'armed' };
        }

        const isOscillating = reversals >= 1 && Math.abs(dxFromDown) <= 34 && Math.abs(dyFromDown) < 22;
        const isHeldGentleHorizontal = (now - down.now >= 150) && Math.abs(dxFromDown) >= 6 && Math.abs(dyFromDown) < 18;
        if (isOscillating || isHeldGentleHorizontal) {
          state = 'petting';
          petStartedAt = now;
          comfort = Math.max(comfort, 0.14);
          lastX = x;
          rubDir = Math.sign(stepX) || Math.sign(dxFromDown) || 1;
          rubEnergy = 0.65;
          return { mode: 'petting', justStarted: true, emitSparkle: false };
        }
        if (Math.abs(dyFromDown) >= 18 || dist >= 26) {
          state = 'drag';
          down = null;
          return { mode: 'drag' };
        }
        lastX = x;
        return { mode: 'armed' };
      }

      const stroke = Math.min(28, Math.abs(stepX));
      if (stroke > 0.5) {
        rubDir = rubDir * 0.55 + Math.sign(stepX) * Math.min(1, stroke / 10) * 0.45;
        rubEnergy = Math.min(1, rubEnergy * 0.65 + Math.min(1, stroke / 12) * 0.45);
      }
      lastX = x;

      let emitSparkle = false;
      if (comfort >= 0.30 && now - lastSparkleAt >= sparkleIntervalMs) {
        lastSparkleAt = now;
        emitSparkle = true;
      }
      return { mode: 'petting', justStarted: false, emitSparkle };
    },
    release({ now = 0 } = {}) {
      if (state === 'petting') {
        const durationMs = now - petStartedAt;
        const satisfied = comfort >= 0.42 || durationMs >= 750;
        state = 'afterglow';
        afterglowRemaining = satisfied ? 1.8 : 0.7;
        down = null;
        let shouldSpeak = false;
        if (satisfied && now - lastBubbleAt >= bubbleCooldownMs) {
          lastBubbleAt = now;
          shouldSpeak = true;
        }
        return { wasPetting: true, satisfied, shouldSpeak };
      }
      if (state === 'armed' || state === 'drag') {
        state = comfort > 0.01 ? 'afterglow' : 'idle';
        down = null;
      }
      return { wasPetting: false, satisfied: false, shouldSpeak: false };
    },
    tapCrown({ now = 0 } = {}) {
      tapPulse = 1.0;
      comfort = Math.max(comfort, 0.38);
      if (state !== 'petting') {
        state = 'afterglow';
        afterglowRemaining = Math.max(afterglowRemaining, 1.15);
      }
      let shouldSpeak = false;
      if (now - lastBubbleAt >= 2600) {
        lastBubbleAt = now;
        shouldSpeak = true;
      }
      return { emitSparkle: true, shouldSpeak };
    },
    cancel({ resetCooldowns = false } = {}) {
      state = 'idle';
      down = null;
      lastDir = 0;
      reversals = 0;
      comfort = 0;
      rubDir = 0;
      rubEnergy = 0;
      phase = 0;
      afterglowRemaining = 0;
      tapPulse = 0;
      if (resetCooldowns) {
        lastSparkleAt = -Infinity;
        lastBubbleAt = -Infinity;
      }
    },
    update({ dt = 0.016 } = {}) {
      const safeDt = Math.max(0, Math.min(0.1, Number(dt) || 0));
      if (state === 'petting') {
        comfort = Math.min(1, comfort + safeDt * (0.28 + rubEnergy * 0.55));
        rubEnergy *= Math.exp(-safeDt * 4.5);
        rubDir *= Math.exp(-safeDt * 6);
        phase += safeDt * (2.6 + rubEnergy * 2.4);
      } else if (state === 'afterglow') {
        afterglowRemaining -= safeDt;
        comfort *= Math.exp(-safeDt * (afterglowRemaining > 0 ? 0.55 : 2.6));
        rubEnergy *= Math.exp(-safeDt * 6);
        rubDir *= Math.exp(-safeDt * 6);
        if (afterglowRemaining <= 0 && comfort < 0.01) {
          comfort = 0;
          state = 'idle';
        }
      } else if (comfort > 0) {
        comfort = Math.max(0, comfort - safeDt * 2.4);
      }
      tapPulse = Math.max(0, tapPulse - safeDt * 2.8);
      return buildFrame();
    },
    getDebugState() {
      return {
        state,
        comfort: Number(comfort.toFixed(3)),
        tapPulse: Number(tapPulse.toFixed(3)),
        reversals,
        rubEnergy: Number(rubEnergy.toFixed(3)),
      };
    },
  };
}
