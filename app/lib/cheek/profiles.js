// 桌宠原生脸颊互动 · 角色配置表（先打通莉莉原皮，预留三角色与换装扩展结构）
//
// 坐标系约定（与 Three.js MMDLoader 加载后的本地坐标一致）：
//   +X = 角色左侧（画面右侧），对应 PMX 的「左*」表情（左口横広げ / 左口角上げ / 左困る / ウィンク）
//   -X = 角色右侧（画面左侧），对应 PMX 的「右*」表情（右口横広げ / 右口角上げ / 右困る / ウィンク右）
//   +Y = 上；+Z = 朝向相机。

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

/**
 * 莉莉的表情表（语义名 -> 权重）。
 * 规则对齐任务书与参考规格：
 *   - 戳：微笑，2~4 连戳眉头递增为难，第 5 次（<700ms 且非音游）进入生气（半眼 + 鼓嘴 + 为难眉 + 怒记）
 *   - 单手拉：常态眯眼笑 + 同侧轻微皱眉；30% 变体（roll >= 0.7）半眼嫌弃 + 鼓嘴 + 怒记
 *   - 双手拉：常态眯眼笑；30% 变体（roll >= 0.7）眯眼笑 + 张嘴笑
 *   - 捧脸：惊讶 → 害羞(0.6~1.6s) → 享受(2.0~3.0s)，享受变体为星星眼；静捧不晕
 *   - 揉脸：轻揉微笑；揉晕为星星眼 + 乱线 + 为难眉 + 微张嘴
 *   - 松手：捧够 >0.6s 且未晕满足笑；久拉按残留泛红鼓嘴半眼生闷气
 *   - 眯眼笑（笑い）：莉莉半开会露眼珠，通过 0/1 瞬切 + 眨眼过渡衔接
 */
export function evaluateLilyExpressions(p, add) {
  const { h, open } = p;
  const variant = p.roll >= 0.7 && !p.rhythmActive;

  // 物理跟随：眨眼带眉、被拉一侧嘴角拉开、被托住时嘴型收窄前嘟
  add('browDown', p.blink * 0.14);
  add('mouthWideL', p.left * 0.54);
  add('mouthWideR', p.right * 0.54);
  add('mouthNarrow', 0.6 * p.es.mouth * (1 - 0.72 * h));
  add('mouthForward', 0.4 * p.es.mouth * (1 - 0.5 * h));

  // 眼部表情乘 open，避免与眨眼叠在一起导致睫毛穿眼
  const eye = (k, v) => add(k, v * open);
  let smile = 0;
  const wantSmile = (v) => {
    if (v > smile) smile = v;
  };

  // ── 戳脸 / 连戳生气 ──
  const pf = p.pokeFace;
  const [smileR, smileL] = p.pokes.smiles;
  const after = p.rhythmActive ? 0 : p.pokeAfter * (1 - pf);
  if (p.mad > 0) {
    add('angryMark', p.mad);
    eye('eyeHalf', 0.85 * p.mad);
    add('pout', 0.9 * p.mad);
    add('browTrouble', 0.6 * p.mad);
  } else {
    const fret = p.rhythmActive ? 0 : clamp01((p.combo - 1) / 3);
    const pokeSpan = Math.max(pf, after);
    wantSmile(Math.min(1, 0.9 * pf + 1.6 * after));
    add('mouthCornerUpR', 0.8 * smileR + 0.4 * pokeSpan);
    add('mouthCornerUpL', 0.8 * smileL + 0.4 * pokeSpan);
    add('browTrouble', 0.45 * fret * pokeSpan);
  }

  // ── 单手拉脸 ──
  const single = p.pullSides === 1 ? h : 0;
  if (single > 0) {
    if (variant) {
      add('angryMark', single);
      eye('eyeHalf', 0.85 * single);
      add('pout', 0.8 * single);
      add('browTrouble', 0.5 * single);
    } else {
      wantSmile(0.9 * single);
      // 被拉一侧眉头轻微一皱（right > 0 表示角色右脸/屏左）
      add(p.right > 0 ? 'browTroubleR' : 'browTroubleL', 0.045 * single);
    }
  }

  // ── 双手拉脸 ──
  const dbl = p.pullSides === 2 ? h : 0;
  if (dbl > 0) {
    wantSmile(dbl);
    if (variant) add('mouthOpen', 0.5 * dbl);
  }

  // ── 捧脸：惊讶 → 害羞 → 享受 ──
  const calm = 1 - p.dizzy;
  eye('eyeSurprise', 0.5 * p.es.surprise * (1 - h));
  add('browUp', 0.1 * p.es.surprise * (1 - h));
  add('browTrouble', 0.3 * p.shy);
  eye('eyeHalf', 0.2 * p.shy);
  if (variant) {
    add('starEyes', p.enjoy * calm);
    add('mouthOpen', 0.25 * p.enjoy);
    add('mouthCornerUp', 0.4 * p.enjoy);
  } else {
    wantSmile(0.9 * p.enjoy * calm);
    add('mouthCornerUp', 0.35 * p.enjoy);
  }

  // ── 揉脸：轻揉微笑 ──
  const rubbing = Math.min(1, p.rub * 2.5) * calm;
  wantSmile(rubbing);
  add('mouthCornerUp', 0.5 * rubbing);

  // ── 揉晕：星星眼 + 乱线 + 为难眉 + 微张嘴 ──
  if (p.dizzy > 0) {
    add('starEyes', p.dizzy);
    add('dizzyMark', p.dizzy);
    add('browTrouble', 0.6 * p.dizzy);
    add(variant ? 'mouthO' : 'mouthOpen', 0.45 * p.dizzy);
  }

  // ── 捧完松手余韵（>0.6s 且未晕） ──
  if (p.afterglow > 0) {
    wantSmile(0.9 * p.afterglow);
    add('mouthCornerUp', 0.5 * p.afterglow);
  }

  // ── 久拉松手生闷气 ──
  if (p.sulk > 0) {
    add('pout', 0.9 * p.sulk);
    eye('eyeHalf', 0.5 * p.sulk);
  }

  // ── 眯眼笑 0/1 瞬切 + 眨眼衔接（避免「笑い」半开露眼珠） ──
  const smiling = smile >= 0.5;
  add('eyeSmile', smiling ? 1 : 0);
  if (!smiling && smile > 0.36) {
    add('blink', Math.max(0, (smile - 0.36) / 0.14 - p.blink));
  }
}

export const LILY_PROFILE = {
  id: 'lily',
  label: '莉莉',
  forms: ['lily', 'lily_nurse', 'lily_tights'],
  singleVariantSfx: 'angry',
  actions: {
    poke: { label: '戳脸' },
    single: { label: '单手拉脸', limit: 0.085, inwardLimit: 0.030 },
    double: { label: '双手拉脸', limit: 0.056, inwardLimit: 0.024 },
    cup: { label: '捧脸', push: 0.035 },
  },
  behavior: {
    cup: { shy: [0.6, 1.6], enjoy: [2.0, 3.0] },
    dizzy: { energy: 1.2, decayMs: 1100 },
    afterglow: { minHold: 0.6 },
    sulk: true,
    angry: { combo: 5, windowMs: 700 },
    rub: { jitterPx: 1.5, speedScale: 600, energyThreshold: 0.25, energyDecay: 0.6 },
    blush: { delayMs: 750, rampEndMs: 1650, holdAfterReleaseMs: 1400, decayRate: 0.9 },
  },
  materials: {
    skin: ['face', 'Cheek'],
    hitTest: ['face'],
    blush: ['face'],
    mouth: ['teeth', '舌头'],
    followPoke: ['bai', 'eye', 'eye hi2', 'hi', '眉口', '睫毛', 'bai2'],
    hairOnCheek: ['MI_Bangs1', 'MI_Bangs1+'],
    symbol: null,
    vertexSymbol: 'emo43',
    noOutline: ['face', 'Cheek', 'teeth', '舌头', 'emo1', 'emo43', 'emo目'],
  },
  bones: {
    head: '頭',
    neck: '首',
    eyes: ['右目', '左目'],
  },
  // 语义名 -> 鸣潮_莉莉1.05.pmx 核验过的顶点表情名（全为 type=vertex）
  morphs: {
    blink: 'まばたき',
    browDown: '下',
    browUp: '上',
    browTrouble: '困る',
    browTroubleL: '左困る',
    browTroubleR: '右困る',
    serious: '真面目',
    eyeSurprise: 'びっくり',
    eyeHalf: 'じと目',
    eyeSmile: '笑い',
    wink: 'ウィンク',
    winkR: 'ウィンク右',
    starEyes: '星目',
    mouthNarrow: '口横狭め',
    mouthCornerDown: '口角下げ',
    mouthCornerUp: '口角上げ',
    mouthCornerUpL: '左口角上げ',
    mouthCornerUpR: '右口角上げ',
    mouthWideL: '左口横広げ',
    mouthWideR: '右口横広げ',
    mouthForward: '口前',
    mouthWedge: '∧',
    mouthOpen: 'あ',
    mouthO: 'お',
    grin: 'にやり',
    smileSoft: 'にこり',
    pout: '(○｀ε´○)',
    // 顶点符号（emo43 材质）
    angryMark: 'angry',
    dizzyMark: 'annoyed',
  },
  // 不做线性中间值过渡的表情（仅 0 / 1 瞬切）
  instantMorphs: ['eyeSmile', 'wink', 'winkR'],
  // 顶点漫画符号渲染参数（供阶段 3 消费）
  vertexSymbols: {
    material: 'emo43',
    list: {
      angryMark: { at: [-0.52, 17.98, 0.66], scale: 0.34, tint: [0.92, 0.40, 0.48], line: [0.58, 0.14, 0.24], clip: 0.78 },
      dizzyMark: { at: [0.66, 17.88, 0.62], scale: 0.34, tint: [0.42, 0.38, 0.58], line: [0.16, 0.18, 0.32] },
    },
  },
  hairAvoid: { slack: 0.11, knee: 0.03, follow: 0.8 },
  eggs: { chance: 0, list: [] },
  evaluateExpressions: evaluateLilyExpressions,
};

/**
 * 达妮娅的表情表（覆盖 red / blue / white / solar5 四套装扮）。
 * 彩蛋与生闷气/怒记的 UV 符号（nu / handi / luanma）由 CheekReactionEngine 统一叠加，
 * 不在此重复累加 egg.morphs。
 */
export function evaluateDaniyaExpressions(p, add) {
  const { h, rh, open } = p;

  add('browDown', p.blink * 0.14);

  // 托脸挤压嘴型与惊讶（达妮娅 mouthNarrow 过高易露齿角，控制在 0.8 以内并随拉扯释放）
  add('mouthNarrow', 0.8 * p.es.mouth * (1 - 0.72 * h));
  add('mouthCornerDown', 0.45 * p.es.mouth * (1 - 0.93 * h) * (1 - p.enjoy));
  add('mouthForward', 0.5 * p.es.mouth * (1 - 0.5 * h));
  add('mouthWedge', 0.3 * p.es.surprise * (1 - h));
  add('eyeSurprise', 0.57 * p.es.surprise * (1 - h) * open);
  add('browUp', 0.1 * p.es.surprise * (1 - h));

  // 捧脸三阶段与松手余韵
  add('browTrouble', 0.3 * p.shy);
  add('eyeHalf', 0.2 * p.shy * open);
  add('eyeSmile', 0.9 * p.enjoy * (1 - p.dizzy) * open + p.afterglow * open);
  add('mouthCornerUp', 0.35 * p.enjoy + 0.3 * p.afterglow);
  add('grin', 0.85 * p.afterglow);

  // 拉扯（音游保留 wink + tongue，常规模式眯眼笑并在彩蛋出现时让位）
  add('mouthWideL', p.left * 0.54 * (1 - rh));
  add('mouthWideR', p.right * 0.54 * (1 - rh));
  if (p.rhythmActive) {
    add('wink', rh * 0.95);
    add('tongue', rh * 0.9);
    add('smileSoft', rh * 0.45);
    add('shy', rh * 0.45);
  } else {
    add('eyeSmile', h * (p.pullSides === 2 ? 1 : 0.9) * (1 - p.eggFade) * open);
  }

  // 戳脸 / 连戳为难 / 5 连戳生气收笑
  const [reactR, reactL] = p.pokes.reactions;
  const pf = p.pokeFace;
  const calmPoke = (1 - rh) * (1 - p.mad);
  add('eyeSmile', 0.85 * pf * calmPoke * open);
  add('eyeRelaxR', reactR * 0.28 * open * (1 - pf) * calmPoke);
  add('eyeRelaxL', reactL * 0.28 * open * (1 - pf) * calmPoke);
  const [smileR, smileL] = p.pokes.smiles;
  const smile = Math.max(smileR, smileL);
  add('mouthCornerUpR', (smile * 0.62 + smileR * 0.58 + 0.25 * pf) * calmPoke);
  add('mouthCornerUpL', (smile * 0.62 + smileL * 0.58 + 0.25 * pf) * calmPoke);
  const fret = p.rhythmActive ? 0 : clamp01((p.combo - 1) / 3);
  add('browTrouble', 0.45 * fret * Math.max(pf, p.pokeAfter) * (1 - p.mad));
  const z = Math.min(1, 0.65 * Math.max(reactR, reactL) + 0.85 * smile);
  add('browTroubleL', p.left * h * 0.045 + (0.34 * z + 0.27 * reactL) * 0.35);
  add('browTroubleR', p.right * h * 0.045 + (0.34 * z + 0.27 * reactR) * 0.35);

  // 久拉松手生闷气
  add('mouthForward', 0.65 * p.sulk);
  add('mouthCornerDown', 0.28 * p.sulk);
  add('pout', 0.95 * p.sulk);
  add('serious', 0.56 * p.sulk);
  add('eyeHalf', 0.38 * p.sulk * open);
}

export const DANIYA_PROFILE = {
  id: 'daniya',
  label: '达妮娅',
  forms: ['red', 'blue', 'white', 'solar5'],
  singleVariantSfx: 'drip',
  actions: {
    poke: { label: '戳脸' },
    single: { label: '单手拉脸', limit: 0.085, inwardLimit: 0.030 },
    double: { label: '双手拉脸', limit: 0.054, inwardLimit: 0.024 },
    cup: { label: '捧脸', push: 0.038 },
  },
  behavior: {
    cup: { shy: [0.5, 1.6], enjoy: [2.0, 3.2] },
    dizzy: { energy: 1.2, decayMs: 1100 },
    afterglow: { minHold: 0.6 },
    sulk: true,
    angry: { combo: 5, windowMs: 700 },
    rub: { jitterPx: 1.5, speedScale: 600, energyThreshold: 0.25, energyDecay: 0.6 },
    blush: { delayMs: 750, rampEndMs: 1650, holdAfterReleaseMs: 1400, decayRate: 0.9 },
  },
  materials: {
    skin: ['face1', 'face2', 'Cheek'],
    hitTest: ['face1', 'face2'],
    blush: ['face1', 'face2'],
    mouth: ['kou1', 'she1', 'kou2', 'she2'],
    hairOnCheek: ['前发', '前发+', '侧发'],
    symbol: 'emo3',
    vertexSymbol: null,
    noOutline: ['face1', 'face2', 'Cheek', 'kou1', 'she1', 'kou2', 'she2', 'emo1', 'emo3'],
  },
  bones: {
    head: '頭',
    neck: '首',
    eyes: ['右目', '左目'],
  },
  morphs: {
    blink: 'まばたき',
    browDown: '下',
    browUp: '上',
    browTrouble: '困る',
    browTroubleL: '左困る',
    browTroubleR: '右困る',
    eyeSurprise: 'びっくり',
    eyeHalf: 'じと目',
    eyeSmile: '笑い',
    eyeRelaxL: 'なごみL',
    eyeRelaxR: 'なごみR',
    wink: 'ウィンク',
    mouthNarrow: '口横狭め',
    mouthCornerDown: '口角下げ',
    mouthCornerUp: '口角上げ',
    mouthCornerUpL: '左口角上げ',
    mouthCornerUpR: '右口角上げ',
    mouthWideL: '左口横広げ',
    mouthWideR: '右口横広げ',
    mouthForward: '口前',
    mouthWedge: '∧',
    mouthTriangle: '▲',
    tongue: 'ぺろっ',
    grin: 'hehe',
    smileSoft: 'にこり',
    shy: '照れ',
    pout: '(○｀ε´○)',
    serious: '真面目',
  },
  symbolSpots: ['emo3右', 'emo3左', 'emo3上'],
  uvSymbol: {
    material: 'emo3',
    spots: ['emo3右', 'emo3左', 'emo3上'],
  },
  instantMorphs: [],
  hairAvoid: { slack: 0.105, knee: 0.029, follow: 0.8 },
  eggs: {
    chance: 0.3,
    tint: [0.24, 0.50, 0.84],
    list: [
      {
        symbol: 'handi',
        spot: 'emo3右',
        atOffset: [0.78, 0.24, 0.52],
        scale: 0.50,
        morphs: { browTrouble: 0.75, eyeHalf: 0.45, mouthCornerDown: 0.15 },
      },
    ],
    angry: {
      symbol: 'nu',
      spot: 'emo3上',
      atOffset: [-0.62, 0.82, 0.46],
      scale: 0.48,
      tint: [0.95, 0.55, 0.60],
      line: [0.62, 0.14, 0.25],
      morphs: { browDown: 0.7, eyeHalf: 0.5, pout: 0.9, serious: 0.35 },
    },
    dizzy: {
      symbol: 'luanma',
      spot: 'emo3右',
      atOffset: [0.80, 0.28, 0.52],
      scale: 0.48,
      tint: [0.42, 0.38, 0.55],
      morphs: { browTrouble: 0.8, eyeSmile: 0.55, mouthTriangle: 0.6 },
    },
  },
  evaluateExpressions: evaluateDaniyaExpressions,
};

// blue / white 两套缺少「▲」口型，自动回退为「お」避免揉晕闭嘴
export const DANIYA_ALT_PROFILE = {
  ...DANIYA_PROFILE,
  morphs: {
    ...DANIYA_PROFILE.morphs,
    mouthTriangle: 'お',
  },
};

// 爱弥斯（鸣潮_爱弥斯1.05.pmx）：沿用达妮娅表情表与 UV 符号管线，按实测盘点替换 5 个差异表情名与材质分区
export const AIMISI_PROFILE = {
  ...DANIYA_PROFILE,
  id: 'aimisi',
  label: '爱弥斯',
  forms: ['aimisi'],
  materials: {
    skin: ['face', 'Cheek'],
    hitTest: ['face'],
    blush: ['face'],
    mouth: ['kou', 'she'],
    followPoke: ['bai', 'MI_Eye', 'MI_Eyehi2', 'MI_Eye hi', 'MI_Eye hi+', 'bai2', 'jie', 'mei'],
    hairOnCheek: ['前发', '前发+'],
    symbol: 'emo3',
    vertexSymbol: null,
    noOutline: ['face', 'face+', 'Cheek', 'kou', 'she', 'emo1', 'emo3'],
  },
  morphs: {
    ...DANIYA_PROFILE.morphs,
    browTroubleL: '困るL',
    browTroubleR: '困るR',
    mouthForward: '口横狭め',
    mouthTriangle: 'お',
    grin: 'にやり',
    starEyes: '星目',
  },
};

/**
 * 西格莉卡的表情表（共享 Facial 材质上的 # / 汗 / はちゅ 顶点符号）。
 */
export function evaluateSigridExpressions(p, add) {
  const { h, open } = p;
  const variant = p.roll >= 0.7 && !p.rhythmActive;

  add('browDown', p.blink * 0.14);
  add('mouthWideL', p.left * 0.52);
  add('mouthWideR', p.right * 0.52);
  add('mouthNarrow', 0.65 * p.es.mouth * (1 - 0.72 * h));
  add('mouthForward', 0.45 * p.es.mouth * (1 - 0.5 * h));

  const eye = (k, v) => add(k, v * open);

  // ── 戳脸 / 2~4 连戳微为难 / 5 连戳生气 ──
  const [reactR, reactL] = p.pokes.reactions;
  const [smileR, smileL] = p.pokes.smiles;
  const pf = p.pokeFace;
  const after = p.rhythmActive ? 0 : p.pokeAfter * (1 - pf);
  if (p.mad > 0) {
    add('angryMark', p.mad);
    add('browAngry', 0.75 * p.mad);
    eye('eyeHalf', 0.70 * p.mad);
    add('pout', 0.95 * p.mad);
    add('serious', 0.35 * p.mad);
  } else {
    const pokeSpan = Math.max(pf, after);
    const fret = p.rhythmActive ? 0 : clamp01((p.combo - 1) / 3);
    eye('eyeSmile', Math.min(1, 0.85 * pf + 0.55 * after));
    add('mouthCornerUpR', 0.65 * smileR + 0.35 * pokeSpan);
    add('mouthCornerUpL', 0.65 * smileL + 0.35 * pokeSpan);
    add('browTrouble', 0.45 * fret * pokeSpan);
    add('browTroubleR', 0.25 * reactR);
    add('browTroubleL', 0.25 * reactL);
  }

  // ── 单手拉脸（30% 变体出汗滴 + 为难半眼）──
  const single = p.pullSides === 1 ? h : 0;
  if (single > 0) {
    if (variant) {
      add('sweatMark', single);
      add('browTrouble', 0.72 * single);
      eye('eyeHalf', 0.48 * single);
      add('mouthCornerDownL', 0.22 * single);
      add('mouthCornerDownR', 0.22 * single);
    } else {
      eye('eyeSmile', 0.85 * single);
      add(p.right > 0 ? 'browTroubleR' : 'browTroubleL', 0.12 * single);
    }
  }

  // ── 双手拉脸（30% 变体张嘴笑）──
  const dbl = p.pullSides === 2 ? h : 0;
  if (dbl > 0) {
    eye('eyeSmile', 0.95 * dbl);
    if (variant) add('mouthOpen', 0.48 * dbl);
  }

  // ── 捧脸：惊讶 → 害羞 → 享受（变体星星眼）──
  const calm = 1 - p.dizzy;
  eye('eyeSurprise', 0.52 * p.es.surprise * (1 - h));
  add('browUp', 0.12 * p.es.surprise * (1 - h));
  add('mouthWedge', 0.28 * p.es.surprise * (1 - h));
  add('browTrouble', 0.32 * p.shy);
  eye('eyeHalf', 0.22 * p.shy);
  if (variant) {
    add('starEyes', p.enjoy * calm);
    add('mouthOpen', 0.25 * p.enjoy);
  } else {
    eye('eyeSmile', 0.9 * p.enjoy * calm);
  }
  add('mouthCornerUpL', 0.35 * p.enjoy);
  add('mouthCornerUpR', 0.35 * p.enjoy);

  // ── 揉脸：轻揉微笑；揉晕：星星眼 + はちゅ + 为难眉 + 张圆嘴 ──
  const rubbing = Math.min(1, p.rub * 2.5) * calm;
  eye('eyeSmile', 0.85 * rubbing);
  add('mouthCornerUpL', 0.45 * rubbing);
  add('mouthCornerUpR', 0.45 * rubbing);

  if (p.dizzy > 0) {
    add('starEyes', p.dizzy);
    add('dizzyMark', p.dizzy);
    add('browTrouble', 0.78 * p.dizzy);
    add('mouthO', 0.55 * p.dizzy);
  }

  // ── 捧满松手满足笑 ──
  if (p.afterglow > 0) {
    eye('eyeSmile', 0.9 * p.afterglow);
    add('mouthCornerUpL', 0.5 * p.afterglow);
    add('mouthCornerUpR', 0.5 * p.afterglow);
  }

  // ── 久拉松手生闷气 ──
  if (p.sulk > 0) {
    add('pout', 0.95 * p.sulk);
    add('serious', 0.55 * p.sulk);
    eye('eyeHalf', 0.45 * p.sulk);
    add('mouthCornerDownL', 0.25 * p.sulk);
    add('mouthCornerDownR', 0.25 * p.sulk);
  }
}

export const SIGRID_PROFILE = {
  id: 'sigrid',
  label: '西格莉卡',
  forms: ['sigrid'],
  singleVariantSfx: 'drip',
  actions: {
    poke: { label: '戳脸' },
    single: { label: '单手拉脸', limit: 0.082, inwardLimit: 0.028 },
    double: { label: '双手拉脸', limit: 0.054, inwardLimit: 0.022 },
    cup: { label: '捧脸', push: 0.035 },
  },
  behavior: {
    cup: { shy: [0.55, 1.6], enjoy: [2.0, 3.1] },
    dizzy: { energy: 1.2, decayMs: 1100 },
    afterglow: { minHold: 0.6 },
    sulk: true,
    angry: { combo: 5, windowMs: 700 },
    rub: { jitterPx: 1.5, speedScale: 600, energyThreshold: 0.25, energyDecay: 0.6 },
    blush: { delayMs: 750, rampEndMs: 1650, holdAfterReleaseMs: 1400, decayRate: 0.9 },
  },
  materials: {
    skin: ['Face_', 'Face+'],
    hitTest: ['Face_'],
    blush: ['Face_'],
    mouth: ['Face_Mouthin', 'Face_Mouthtooth'],
    followPoke: ['Face_Eyewhite', 'Eye_', 'Eye_+', 'Eye_Hi', 'Face_Eyebrow', 'Face_Eyelash', 'Face_Noseline'],
    hairOnCheek: ['Hair_Bangs', 'Hair_Bangs+'],
    symbol: null,
    vertexSymbol: 'Facial',
    noOutline: ['Face_', 'Face+', 'Face_Mouthin', 'Face_Mouthtooth', 'Facial'],
  },
  bones: {
    head: '頭',
    neck: '首',
    eyes: ['右目', '左目'],
  },
  morphs: {
    blink: 'まばたき',
    browDown: '下',
    browUp: '上',
    browTrouble: '困る',
    browTroubleL: '困る左',
    browTroubleR: '困る右',
    browAngry: '怒り',
    serious: '真面目',
    eyeSurprise: 'びっくり',
    eyeHalf: 'じと目',
    eyeSmile: '笑い',
    eyeSmileSoft: '笑い目+',
    wink: 'ウィンク',
    winkR: 'ウィンク右',
    starEyes: '星目',
    mouthNarrow: '口横縮小',
    mouthForward: '口角前',
    mouthWedge: '∧',
    mouthOpen: 'あ',
    mouthO: 'お',
    mouthCornerDownL: '口角下げ左',
    mouthCornerDownR: '口角下げ右',
    mouthCornerUpL: '口角上げ左',
    mouthCornerUpR: '口角上げ右',
    mouthWideL: '口横広げ左',
    mouthWideR: '口横広げ右',
    pout: '頬を膨',
    smileSoft: 'にこり',
    // Facial 材质上的顶点漫画符号
    angryMark: '#',
    sweatMark: '汗',
    dizzyMark: 'はちゅ',
  },
  instantMorphs: [],
  vertexSymbols: {
    material: 'Facial',
    sharedMaterial: true,
    list: {
      angryMark: { atOffset: [-0.62, 0.92, 0.44], scale: 0.42, tint: [0.95, 0.48, 0.54], line: [0.60, 0.14, 0.24] },
      sweatMark: { atOffset: [0.80, 0.36, 0.42], scale: 0.40, tint: [0.24, 0.52, 0.86], line: [0.10, 0.18, 0.34] },
      dizzyMark: { atOffset: [0.82, 0.52, 0.44], scale: 0.42, tint: [0.44, 0.38, 0.58], line: [0.16, 0.18, 0.32] },
    },
  },
  hairAvoid: { slack: 0.11, knee: 0.03, follow: 0.8 },
  eggs: { chance: 0, list: [] },
  evaluateExpressions: evaluateSigridExpressions,
};

const PROFILE_BY_FORM = {
  red: DANIYA_PROFILE,
  solar5: DANIYA_PROFILE,
  blue: DANIYA_ALT_PROFILE,
  white: DANIYA_ALT_PROFILE,
  aimisi: AIMISI_PROFILE,
  sigrid: SIGRID_PROFILE,
  lily: LILY_PROFILE,
  lily_nurse: LILY_PROFILE,
  lily_tights: LILY_PROFILE,
};

export function getCheekProfile(formKey) {
  return PROFILE_BY_FORM[formKey] || null;
}

/** 合并基础白名单与角色脸颊互动所需的全部 PMX 顶点表情名（含符号定位槽） */
export function buildCheekMorphWhitelist(baseMorphs, formKey) {
  const set = new Set(baseMorphs || []);
  const profile = getCheekProfile(formKey);
  if (profile?.morphs) {
    for (const pmxName of Object.values(profile.morphs)) {
      if (pmxName) set.add(pmxName);
    }
  }
  if (Array.isArray(profile?.symbolSpots)) {
    for (const spot of profile.symbolSpots) {
      if (spot) set.add(spot);
    }
  }
  return [...set];
}
