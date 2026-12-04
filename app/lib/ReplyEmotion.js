const ZERO_POSE = { x: 0, y: 0, z: 0 };

export const EMOTION_PRESETS = {
  shy: {
    smile: 0.42,
    eyeSmile: 0.36,
    blush: 0.82,
    surprise: 0,
    extraMorphs: { '困る': 0.25 },
    headPose: { neck: { x: 0.05, y: 0.05, z: 0.06 }, head: { x: 0.04, y: 0.04, z: 0.05 } },
    motion: 'shy',
  },
  laugh: {
    smile: 0.86,
    eyeSmile: 0.82,
    blush: 0.34,
    surprise: 0,
    extraMorphs: { '口角上げ': 0.42 },
    headPose: { neck: { x: -0.02, y: 0, z: 0.04 }, head: { x: -0.02, y: 0, z: 0.04 } },
    motion: 'softLaugh',
  },
  greet: {
    smile: 0.72,
    eyeSmile: 0.62,
    blush: 0.22,
    surprise: 0,
    extraMorphs: {},
    headPose: { neck: { x: 0.03, y: 0, z: 0.04 }, head: { x: 0.02, y: 0, z: 0.03 } },
    motion: 'greeting',
  },
  surprise: {
    smile: 0,
    eyeSmile: 0,
    blush: 0.14,
    surprise: 0.78,
    extraMorphs: {},
    headPose: { neck: { x: -0.05, y: 0, z: 0.03 }, head: { x: -0.04, y: 0, z: 0.02 } },
    motion: 'listen',
  },
  think: {
    smile: 0.12,
    eyeSmile: 0,
    blush: 0,
    surprise: 0,
    extraMorphs: { '困る': 0.18 },
    headPose: { neck: { x: 0.02, y: 0.04, z: 0.07 }, head: { x: 0.02, y: 0.03, z: 0.06 } },
    motion: 'think',
  },
  pout: {
    smile: 0,
    eyeSmile: 0,
    blush: 0.28,
    surprise: 0,
    extraMorphs: { 'じと目': 0.58, '口角下げ': 0.42, '困る': 0.3 },
    headPose: { neck: { x: 0.03, y: -0.06, z: -0.04 }, head: { x: 0.02, y: -0.05, z: -0.04 } },
    motion: 'headshake',
  },
  comfort: {
    smile: 0.46,
    eyeSmile: 0.35,
    blush: 0.18,
    surprise: 0,
    extraMorphs: { '困る': 0.35 },
    headPose: { neck: { x: 0.06, y: 0, z: 0.05 }, head: { x: 0.05, y: 0, z: 0.04 } },
    motion: 'listen',
  },
  warm: {
    smile: 0.58,
    eyeSmile: 0.48,
    blush: 0.32,
    surprise: 0,
    extraMorphs: { '口角上げ': 0.25 },
    headPose: { neck: { x: 0.04, y: 0, z: 0.03 }, head: { x: 0.03, y: 0, z: 0.03 } },
    motion: null,
  },
  neutral: {
    smile: 0.22,
    eyeSmile: 0.12,
    blush: 0.06,
    surprise: 0,
    extraMorphs: {},
    headPose: { neck: { ...ZERO_POSE }, head: { ...ZERO_POSE } },
    motion: null,
  },
};

const STAGE_RE = /（([^）]+)）|\(([^)]+)\)|【([^】]+)】|\*([^*]+)\*/g;

const RULES = [
  {
    emotion: 'shy',
    re: /害羞|脸红|不好意思|讨厌啦|别这样|捂脸|羞耻|😳|🙈/i,
    weight: 4,
  },
  {
    emotion: 'pout',
    re: /才没有|才不是|笨蛋|无语|烦人|不理你|生气|哼[！!~～\s]|^哼$|😠|😤|💢|嘟嘴|撇嘴|鼓嘴|摇头/i,
    weight: 4,
  },
  {
    emotion: 'surprise',
    re: /诶[？?]|咦|什么[？！?!]|真的假的|天哪|震惊|吓一跳|居然|竟然|😮|😲|[！!][？?]|[？?][！!]/i,
    weight: 4,
  },
  {
    emotion: 'laugh',
    re: /哈哈|嘻嘻|嘿嘿|噗[嗤哧]?|轻笑|笑死|开心|好耶|太棒|厉害|恭喜|鼓掌|😄|😆|🎉|✨|弯起眼|笑出声/i,
    weight: 3,
  },
  {
    emotion: 'greet',
    re: /谢谢|感谢|多谢|抱歉|对不起|鞠躬|你好|早安|早上好|晚安|午安|回来了|欢迎|拜拜|再见|哈喽|\b(?:hi|hello)\b|挥手/i,
    weight: 3,
  },
  {
    emotion: 'comfort',
    re: /抱抱|辛苦了|别难过|没关系|心疼|陪着你|摸摸|加油|难过|委屈|叹气|😢|🥺|🫂|叹了口气/i,
    weight: 3,
  },
  {
    emotion: 'think',
    re: /嗯[…\.]{1,}|让我想想|思考|分析|可能|也许|大概|其实|不过|🤔|歪头|歪了歪头|想了想/i,
    weight: 2,
  },
  {
    emotion: 'warm',
    re: /喜欢|贴贴|好的|嗯呢|当然|陪你|温柔|可爱|❤|💕|♡|打了个哈欠|蹭了蹭|[～~]$/i,
    weight: 1,
  },
];

function extractStageDirections(raw) {
  const parts = [];
  let match;
  STAGE_RE.lastIndex = 0;
  while ((match = STAGE_RE.exec(raw)) !== null) {
    const inner = match[1] || match[2] || match[3] || match[4] || '';
    if (inner.trim()) parts.push(inner.trim());
  }
  return parts.join(' ');
}

export function analyzeReplyEmotion(text) {
  const raw = String(text || '').trim();
  const stage = extractStageDirections(raw);
  const scores = {
    shy: 0,
    pout: 0,
    surprise: 0,
    laugh: 0,
    greet: 0,
    comfort: 0,
    think: 0,
    warm: 0,
  };

  for (const rule of RULES) {
    if (stage && rule.re.test(stage)) scores[rule.emotion] += rule.weight * 2;
    if (rule.re.test(raw)) scores[rule.emotion] += rule.weight;
  }

  const trimmedNoPunct = raw.replace(/[（）()【】*\s]/g, '');
  if (/[？?]$/.test(raw) && scores.surprise === 0 && scores.pout === 0) {
    scores.think += 2;
  }

  let bestEmotion = 'neutral';
  let bestScore = 0;
  for (const key of ['shy', 'pout', 'surprise', 'laugh', 'greet', 'comfort', 'think', 'warm']) {
    if (scores[key] > bestScore) {
      bestScore = scores[key];
      bestEmotion = key;
    }
  }

  const preset = EMOTION_PRESETS[bestEmotion] || EMOTION_PRESETS.neutral;
  let motion = preset.motion;
  const extraMorphs = { ...(preset.extraMorphs || {}) };

  if (bestEmotion === 'laugh' && /太棒|好耶|恭喜|厉害|鼓掌|🎉/.test(raw)) {
    motion = 'clap';
    extraMorphs['星目'] = 0.52;
  } else if (bestEmotion === 'greet') {
    motion = /谢谢|感谢|多谢|抱歉|对不起|鞠躬/.test(raw) ? 'bow' : 'greeting';
  } else if (bestEmotion === 'think' && trimmedNoPunct.length <= 14 && /[？?]$/.test(raw) && !/思考|歪头|让我想想|嗯[…\.]/.test(raw)) {
    motion = 'listen';
  }

  const strength = bestEmotion === 'neutral' ? 0.25 : Math.min(1, 0.72 + bestScore * 0.05);
  return {
    emotion: bestEmotion,
    motion,
    smile: preset.smile,
    eyeSmile: preset.eyeSmile,
    blush: preset.blush,
    surprise: preset.surprise,
    extraMorphs,
    headPose: {
      neck: { ...preset.headPose.neck },
      head: { ...preset.headPose.head },
    },
    strength,
  };
}

function smoothstep(x) {
  const t = Math.max(0, Math.min(1, x));
  return t * t * (3 - 2 * t);
}

export function createReplyEmotionController({ motionCooldownMs = 4500 } = {}) {
  let activeState = null;
  let lastMotionAt = -Infinity;

  return {
    trigger(text, { now = 0, speakingSec = 3, allowMotion = true } = {}) {
      const analysis = analyzeReplyEmotion(text);
      const isNeutral = analysis.emotion === 'neutral';
      const durationSec = isNeutral
        ? 2.8
        : Math.max(3.2, Math.min(8.5, (Number(speakingSec) || 3) + 1.4));
      const canMotion = Boolean(allowMotion) && Boolean(analysis.motion) && (now - lastMotionAt >= motionCooldownMs);
      if (canMotion) lastMotionAt = now;

      activeState = {
        startedAt: now,
        durationMs: durationSec * 1000,
        analysis,
      };
      return {
        emotion: analysis.emotion,
        motion: canMotion ? analysis.motion : null,
        durationSec,
      };
    },
    update(_dt, now = 0) {
      if (!activeState) {
        return {
          active: false,
          emotion: 'neutral',
          intensity: 0,
          smile: 0,
          eyeSmile: 0,
          blush: 0,
          surprise: 0,
          extraMorphs: {},
          headPose: { neck: { ...ZERO_POSE }, head: { ...ZERO_POSE } },
        };
      }

      const elapsed = Math.max(0, now - activeState.startedAt);
      if (elapsed >= activeState.durationMs) {
        activeState = null;
        return {
          active: false,
          emotion: 'neutral',
          intensity: 0,
          smile: 0,
          eyeSmile: 0,
          blush: 0,
          surprise: 0,
          extraMorphs: {},
          headPose: { neck: { ...ZERO_POSE }, head: { ...ZERO_POSE } },
        };
      }

      const remaining = activeState.durationMs - elapsed;
      const attack = smoothstep(elapsed / 280);
      const release = smoothstep(remaining / 1100);
      const intensity = attack * release;
      const { analysis } = activeState;

      const extraMorphs = {};
      for (const [k, v] of Object.entries(analysis.extraMorphs || {})) {
        const scaled = v * intensity;
        if (scaled > 0.01) extraMorphs[k] = scaled;
      }

      return {
        active: true,
        emotion: analysis.emotion,
        intensity,
        smile: analysis.smile * intensity,
        eyeSmile: analysis.eyeSmile * intensity,
        blush: analysis.blush * intensity,
        surprise: analysis.surprise * intensity,
        extraMorphs,
        headPose: {
          neck: {
            x: analysis.headPose.neck.x * intensity,
            y: analysis.headPose.neck.y * intensity,
            z: analysis.headPose.neck.z * intensity,
          },
          head: {
            x: analysis.headPose.head.x * intensity,
            y: analysis.headPose.head.y * intensity,
            z: analysis.headPose.head.z * intensity,
          },
        },
      };
    },
    clear({ resetCooldown = false } = {}) {
      activeState = null;
      if (resetCooldown) lastMotionAt = -Infinity;
    },
    getDebugState() {
      return {
        active: Boolean(activeState),
        emotion: activeState?.analysis?.emotion || 'neutral',
        lastMotionAt,
      };
    },
  };
}
