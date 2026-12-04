import { bustMotions } from './lib/BustMotions.js';
// 娅娅桌面版 · 渲染层
// 负责：加载 PMX、待机呼吸/眨眼/视线、被点有反应、把"她的矩形"报给主进程做鼠标穿透
import * as THREE from 'three';
import { MMDLoader } from './lib/examples/jsm/loaders/MMDLoader.js';
import { MMDPhysics } from './lib/examples/jsm/animation/MMDPhysics.js';
import { OutlineEffect } from './lib/examples/jsm/effects/OutlineEffect.js';
import { createCheekGesture } from './lib/CheekGesture.js';
import { createSparseMorphController } from './lib/SparseMorphController.js';
import { getCheekProfile, buildCheekMorphWhitelist } from './lib/cheek/profiles.js';
import { createCheekReactionEngine } from './lib/cheek/CheekReactionEngine.js';
import { createCheekSfx } from './lib/cheek/CheekSfx.js';
import {
  cssToFramebufferSampleBox,
  maxAlphaInBuffer,
  evaluateHitTest,
  createHoverControlController,
} from './lib/HitTest.js';
import {
  getRoleUiMeta,
  classifyComposerKeydown,
  createChatStore,
} from './lib/ComposerState.js';
import {
  analyzeReplyEmotion,
  createReplyEmotionController,
} from './lib/ReplyEmotion.js';
import {
  classifyBodyRegion,
  pickRoleReactionLine,
  createHeadpatEngine,
} from './lib/HeadpatInteraction.js';
import {
  createAttachmentQueue,
  isAcceptedImageFile,
  compressImageFile,
  computeFitDimensions,
  JPEG_QUALITY,
  MAX_IMAGE_EDGE,
} from './lib/ImageAttach.js';
import {
  createCompanionTimer,
  POMODORO_PRESETS,
  CARE_INTERVAL_OPTIONS,
} from './lib/CompanionTimer.js';

const params = new URLSearchParams(location.search);
const upperBodyView = params.get('view') !== 'full';
const standingFrameHeight = upperBodyView ? 0.57 : 1.02;
if (params.get('hud') === '1') document.body.classList.add('dev');

const FORMS = {
  red: [
    '鸣潮_达妮娅（红色一形态-修模绑骨后',
    '鸣潮_达妮娅（红色毛茸袖形态）',
    '鸣潮_达妮娅1.4(red ver).pmx',
  ],
  blue: [
    '鸣潮_达妮娅（蓝色二形态-修模绑骨后',
    '鸣潮_达妮娅（蓝色形态）',
    '鸣潮_达妮娅1.2（blue ver）.pmx',
  ],
  // 2026-10-25 新增两套（体检报告见 research/model-adapt-2026-10-25/）：
  // 两套的 16 个白名单表情与全部需求骨骼都逐个核对过，MORPH_ALLOW 无需改。
  solar5: [
    '达妮娅_Solar5打歌服（领带uv修正）',
    '达妮娅_Solar5打歌服1.12',
    '达妮娅_Solar5打歌服1.12.pmx',
  ],
  white: [
    '鸣潮_达妮娅_白裙绷带(修模绑骨后）_by_鸣潮_556e8ac6dabdfeb7db46131a387ec923',
    '白裙绷带1.02',
    '鸣潮_达妮娅_白裙绷带1.02（额头前碎发修复）.pmx',
  ],
  // 2026-10-26 两个新角色：各自是独立桌宠实例（主进程 --pet=aimisi / --pet=sigrid）
  aimisi: [
    '鸣潮_爱弥斯(绑骨修模后)',
    '鸣潮_爱弥斯1.05',
    '鸣潮_爱弥斯1.05.pmx',
  ],
  sigrid: [
    '西格莉卡(修模绑骨后）',
    '西格莉卡',
    '西格莉卡.pmx',
  ],
  // 独立桌宠：莉莉（主进程 --pet=lily，含原皮/护士服/黑丝裤袜三套装扮）
  lily: [
    '鸣潮_莉莉(修模绑骨后)',
    '鸣潮_莉莉1.05',
    '鸣潮_莉莉1.05.pmx',
  ],
  lily_nurse: [
    '鸣潮_莉莉_护士服(修模绑骨后)',
    '鸣潮_莉莉_护士服1.1',
    '鸣潮_莉莉_护士服1.1.pmx',
  ],
  lily_tights: [
    '鸣潮_莉莉_透明黑丝裤袜',
    '莉莉_透明黑丝裤袜',
    '【鸣潮】莉莉-透明黑丝裤袜_by_绿豆qwq.pmx',
  ],
};
// 当前是哪个角色实例（主进程在页面 URL 带 ?pet=）：决定兜底默认形态与表情白名单。
const PET_ID = params.get('pet') || 'yaya';
const PET_DEFAULT_FORM = { yaya: 'red', aimisi: 'aimisi', sigrid: 'sigrid', lily: 'lily' };
const formFallback = PET_DEFAULT_FORM[PET_ID] || 'red';
// 形态选择：URL ?form= 优先（托盘换装/调试用），否则用上次记住的选择，最后落回本角色默认。
// 成功切换后保存外观，供下次启动恢复。
const qForm = params.get('form');
const savedForm = (() => { try { return localStorage.getItem('deniaForm'); } catch { return null; } })();
let formKey = (qForm && FORMS[qForm]) ? qForm : ((savedForm && FORMS[savedForm]) ? savedForm : formFallback);
if (qForm && FORMS[qForm]) { try { localStorage.setItem('deniaForm', qForm); } catch { /* 忽略 */ } }


// 浏览器调试走本地静态服务，Electron 里走 denia:// 协议
const viaProtocol = location.protocol === 'denia:';
// 模型走 denia://model/（主进程会带上 CORS 头，跨 host 也能取）
const modelRoot = viaProtocol ? 'denia://model/' : '/model/';
const hud = document.getElementById('hud');
const bubbleEl = document.getElementById('bubble');
const status = (t) => { hud.textContent = t; window.__status = t; };
let currentRoleName = getRoleUiMeta(formKey, PET_ID).roleName;
function applyRoleCssVars(key = formKey) {
  const meta = getRoleUiMeta(key, PET_ID);
  currentRoleName = meta.roleName;
  const rootStyle = document.documentElement.style;
  rootStyle.setProperty('--accent', meta.accent);
  rootStyle.setProperty('--accent-border', meta.accentBorder);
  rootStyle.setProperty('--accent-soft', meta.accentSoft);
  rootStyle.setProperty('--accent-glow', meta.accentGlow);
  rootStyle.setProperty('--accent-btn', meta.accentBtn);
  document.title = `${meta.roleName} · 桌宠`;
  return meta;
}
applyRoleCssVars(formKey);
const stateSyncPanel = window.DeniaPetStatePanel?.createPetStatePanel(
  document.getElementById('petStatePanel'), window.pet,
) || { getHitRect: () => null, destroy: () => {} };
window.addEventListener('beforeunload', () => stateSyncPanel.destroy?.(), { once: true });

// ── 渲染器：整窗透明 ────────────────────────────────────────────────
const canvas = document.getElementById('stage');
// preserveDrawingBuffer 改成 false（2026-10-15）：全文没有任何 toDataURL/toBlob/getImageData
//   （截屏走主进程 desktopCapturer，截的是屏幕不是这个 canvas），开着它只是让 Chromium
//   多留一份完整绘图缓冲。实测这项省的不多，但白白开着没有任何意义。
//   ⚠️ 另外两项试过但**无效，已回退**，别再重复试：
//     · 像素比 2→1.5：工作集 2118.9→2125.1 MB（噪声级别），画质白亏
//     · 加载后把 2048×2048 贴图降采样到 1024：私有内存 2948→3642→3759 MB，**反而更差**
//   这些是旧实验记录；运行时缩图会临时保留多份位图，不能据此排除贴图成本。
//   当前版采用离线贴图、加载前 morph 白名单与稀疏表情，见 docs/第二轮内存优化.md。
// 画质（2026-10-25）：?dpr= 设置渲染像素比上限（启动器「画质」选项），默认 2。
// 流畅=1.25（最省显存）/ 标准=2 / 高清=3（高分屏更锐更占显存）。夹在 [1,3]。
const DPR_CAP = Math.min(3, Math.max(1, Number(params.get('dpr')) || 2));
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, preserveDrawingBuffer: false });
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, DPR_CAP));
renderer.setClearAlpha(0);
renderer.outputColorSpace = THREE.SRGBColorSpace;
// 画质（2026-11-15 调研落地，见 research/模型精细度-2026-11-15.md）：toneMapping。
// 原来是默认 NoToneMapping 直出（容易"灰/生"）；Neutral 是最克制的过曝压制。
// 对 MMDToonMaterial（ShaderMaterial）生效。?tm= neutral|agx|aces|none 切换；曝光 ?tme=。
const TM_MAP = {
  neutral: THREE.NeutralToneMapping, agx: THREE.AgXToneMapping,
  aces: THREE.ACESFilmicToneMapping, none: THREE.NoToneMapping,
};
renderer.toneMapping = TM_MAP[params.get('tm')] ?? THREE.NeutralToneMapping;
renderer.toneMappingExposure = Number(params.get('tme')) || 1.0;

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(30, 1, 0.1, 4000);
window.__threeCamera = camera;      // 调试/自检用（把骨骼投影到屏幕坐标）
// 灯光配方（2026-11-15）：原 1.2/1.2/0.45 偏"白开水"，官方 MMD 示例是 ambient 3 + dir 3。
// 改成 ambient 主导 + 中低强度主光（抬高角度减脸影）+ 冷 rim 保留。?amb/?key/?rimlight 可覆盖。
// 白娅娅的浅色绒袖和粉发需要较低的填充光，保留主光与阴影的层次。
let furSleeveForm, lilyForm;
const ambientLight = new THREE.AmbientLight();
const keyLight = new THREE.DirectionalLight();
const rimLight = new THREE.DirectionalLight(0xcfe0ff);
rimLight.position.set(-0.8, 0.6, -1.2);
scene.add(ambientLight, keyLight, rimLight);
function updateModelLighting(key) {
  furSleeveForm = key === 'red';
  lilyForm = key.startsWith('lily');
  ambientLight.intensity = params.has('amb') ? Number(params.get('amb')) : lilyForm ? 1.12 : furSleeveForm ? 1.2 : 1.9;
  keyLight.intensity = params.has('key') ? Number(params.get('key')) : lilyForm ? 1.15 : furSleeveForm ? 1 : .85;
  keyLight.color.setHex(lilyForm ? 0xfff8f0 : 0xffffff);
  keyLight.position.set(lilyForm ? .65 : .35, lilyForm ? 1.5 : 1.6, lilyForm ? 1.35 : 1.4);
  rimLight.intensity = params.has('rimlight') ? Number(params.get('rimlight')) : lilyForm ? .42 : furSleeveForm ? .35 : .5;
}

// 描边（2026-11-15）：模型每个材质都带 edgeSize/edgeFlag（MMDLoader 写进
// userData.outlineParameters，厚度 = edgeSize/300），此前 app 里没有 OutlineEffect，
// 等于 MMD 观感最关键的一整层描边从来没画过。?outline=0 关；?outscale= 整体调粗细（默认 1）。
const OUTLINE_ON = params.get('outline') !== '0';
const OUT_SCALE = Number(params.get('outscale')) || 1;
const outlineEffect = new OutlineEffect(renderer, {
  defaultThickness: 0.003,
  defaultColor: [0, 0, 0],
  defaultAlpha: 1.0,
  defaultKeepAlive: false,
});

let mesh = null;
let physics = null;          // 头发/裙摆/袖口的物理
let bones = {};
let bindPos = {};
let bindRot = {};
let morphs = { dict: {}, inf: [] };
let sparseMorphController = null;
let basePose = {};
let bodyHeight = 18;

let stanceWeight = 0;

// ── 站姿预设（照官方立绘 + 她的性子挑的几套）──────────────────────
// 注意：她这身袖子权重主要挂在**上臂那一支**（腕捩）上，光弯手肘几乎带不动袖子，
// 得抬整条上臂才读得出来（试摆时实测）；另外手放腰上会被袖子完全盖住，所以不放腰。
// 走路/做动作时站姿会平滑让开（见 applyIdle 里的 stanceWeight）。
// 每套就是一串"相对基础姿态"的骨骼偏移；她每隔一会儿自己换一套，
// 换的时候按帧插值（不会跳）。新增姿势只要往这里加一条。
const STANCES = {
  // ⚠️ 2026-10-10 用户决定：**「招牌」（左手叉腰 + 右手放背后）整套不要了**，已删除。
  //    原因：这模型的手指和拇指相对夹角是固定的（拇指只是手骨上的一个小分支），
  //    做不出参考图里"四指朝前下 + 拇指朝后上"那种接近 90° 的叉腰手型，试了几版都"完全不行"。
  //    要恢复：从交付包的 diff 里把这一条拣回来即可（或照 自检证据\10 那组角度重摆）。
  // 两只手都搭在身后，悠闲站着
  双手身后: {
    // 2026-10-10 重做：原来两只手只是"往后放一点"，长袖子会兜到身前、手藏在裙子两侧，
    // 看着就是"半背不背"。现在上臂再往后转 23°、前臂往身后收拢，手在身后交叠，
    // 袖子整条落到背后（实拍对照过，见交付包 图\11）。
    左腕: { x: 0.40 }, 右腕: { x: 0.40 },
    左ひじ: { z: -1.10, y: 0.45 }, 右ひじ: { z: 1.10, y: -0.45 },
    左手首: { y: 0.15 }, 右手首: { y: -0.15 },
    下半身: { y: 0.05 }, 上半身: { y: 0.04 },
    首: { z: -0.03, y: 0.06 },
  },
  // 手自然垂着，最放松（微微含胸）
  垂手: {
    左腕: { x: 0.06 }, 左ひじ: { z: -0.18 },
    右腕: { x: 0.06 }, 右ひじ: { z: 0.18 },
    上半身: { x: 0.02 }, 首: { x: -0.03 },
  },
  // 右手抬起来卷**胸前那缕**发梢（"右发5~8"那一条，挂在右肩前、胸口位置，
  // 实测它在 (−0.80, +4.05, +0.53)~( −0.70, +3.25, +1.05)），左手背在身后。
  // 手指的 z 左右是镜像的：右手**正 z** 才是"屈"（见 HAND_RELAX 注释）。
  卷发: {
    // 手臂改成"前臂竖起来"：肘在下面外侧，手抬到发梢那儿（用户点单：右手要竖着）
    右腕: { x: -0.50, y: 0.60, z: 0 }, 右ひじ: { x: -1.90, y: -0.60, z: 1.80 },
    // 只让**食指**卷（用户点单：一根手指卷头发），其余三指自然放松
    右人指１: { z: 0.55 }, 右人指２: { z: 0.90 }, 右人指３: { z: 0.80 },
    左腕: { x: 0.40 }, 左ひじ: { z: -1.10, y: 0.45 }, 左手首: { y: 0.15 },
    首: { z: -0.10, y: 0.08 }, 上半身: { x: 0.02 },
  },
  // 歪头看你（把重心放一边，头歪得明显一点）
  歪头: {
    // 2026-10-10 按用户点单：两只手完全背在身后 + 身体前倾一点
    左腕: { x: 0.42 }, 右腕: { x: 0.42 },
    左ひじ: { z: -1.15, y: 0.50 }, 右ひじ: { z: 1.15, y: -0.50 },
    左手首: { y: 0.18 }, 右手首: { y: -0.18 },
    下半身: { y: 0.06, z: 0.02 }, 上半身: { x: 0.18, z: 0.02, y: -0.04 }, 上半身2: { x: 0.10 },
    首: { z: 0.14, y: 0.06, x: -0.08 }, 頭: { z: 0.08, y: 0.05 },
  },
};
// 莉莉实机正面与侧面：肩臂贴近躯干，双手停在裙摆外，手肘与膝盖微屈。
const LILY_REST = {
  下半身: { y: .045, z: -.025 }, 上半身: { y: -.075, z: .028 }, 首: { y: .045, z: -.025 },
  左肩: { z: -.025 }, 右肩: { z: .035 },
  左腕: { x: .09, y: .04, z: -.06 }, 右腕: { x: .12, y: -.035, z: .085 },
  左ひじ: { x: -.19, y: -.21, z: -.12 }, 右ひじ: { x: -.16, y: .18, z: .105 },
  左手首: { x: -.06, y: .16, z: .09 }, 右手首: { x: -.04, y: -.13, z: -.07 },
  左足: { x: -.035, z: .025 }, 左ひざ: { x: .065 }, 右足: { z: -.015 },
};
// 指尖朝掌心依次收拢，食指留松一点，避免四指并排垂直。
for (const [side, sign] of [['左', -1], ['右', 1]]) {
  for (const [finger, bend] of Object.entries({ 人指: .06, 中指: .14, 薬指: .22, 小指: .27 })) {
    LILY_REST[side + finger + '１'] = { z: sign * bend };
    LILY_REST[side + finger + '２'] = { z: sign * bend * 1.3 };
  }
}
let lilySleeves = [];
function bindLilySleeves() {
  lilySleeves = [];
  if (!lilyForm) return;
  for (const side of ['左', '右']) {
    const arm = bones[side + '腕'];
    if (!arm) continue;
    const panels = [];
    for (const bone of Object.values(bones)) {
      const match = /^([左右])袖AA_(\d+)_\d+$/.exec(bone.name);
      if (match && match[1] === side) panels.push({ bone, row: Number(match[2]) });
    }
    if (panels.length) lilySleeves.push({ arm, panels, sign: side === '左' ? -1 : 1, follow: arm.rotation.z });
  }
}

// 同一截面上的七根骨用相同弯角，以免环状布面裂开；沿长度逐节垂落。
function updateLilySleeves(dt, t) {
  if (physics && physicsMode === 'full') return;
  for (const sleeve of lilySleeves) {
    const angle = sleeve.arm.rotation.z;
    sleeve.follow += (angle - sleeve.follow) * (1 - Math.exp(-dt * 4));
    const lag = THREE.MathUtils.clamp(sleeve.follow - angle, -.45, .45);
    for (const { bone, row } of sleeve.panels) {
      const depth = row / 15;
      const flutter = Math.sin(t * 1.15 - depth * 1.8 + sleeve.sign * .4);
      bone.rotation.z += sleeve.sign * (.017 + .011 * (1 - depth)) + lag * .075;
      bone.rotation.x += depth * (.007 + flutter * .009);
    }
  }
}
const STANCE_NAMES = Object.keys(STANCES);
let stanceName = params.get('stance') || 'auto';        // auto = 自己轮换；也可以指定某一套
let stanceCurrent = {};                                 // 当前插值出来的姿势（逐骨骼）
let stanceNextAt = 0;                                   // 下一次换姿势的时间

/** 指定/轮换站姿。name = 'auto' 表示按时间自己换。 */
function setStance(name, holdMs) {
  if (name && name !== 'auto' && !STANCES[name]) return false;
  stanceName = name || 'auto';
  if (stanceName === 'auto') {
    pickStance();
  } else {
    // 指定某一套：要把目标也换过去（之前只改了名字，姿势一直是旧的 —— bug）
    stanceCurrent.name = stanceName;
    stanceCurrent.target = STANCES[stanceName];
    window.__stance = stanceName;
  }
  if (holdMs) stanceNextAt = performance.now() + holdMs;
  return true;
}
function pickStance() {
  if (lilyForm) {
    stanceCurrent.name = '莉莉垂手';
    stanceCurrent.target = LILY_REST;
    stanceNextAt = Infinity;
    window.__stance = stanceCurrent.name;
    return;
  }
  const pool = STANCE_NAMES.filter((n) => n !== stanceCurrent.name);
  const next = pool[Math.floor(Math.random() * pool.length)] || STANCE_NAMES[0];
  stanceCurrent.name = next;
  stanceCurrent.target = STANCES[next];
  stanceNextAt = performance.now() + 45000 + Math.random() * 60000;   // 45~105 秒换一次
  window.__stance = next;
}
/** 每帧：把当前姿势朝目标姿势插值（约 1.2 秒过渡完），并到点换下一套。 */
function updateStance(dt) {
  if (!stanceCurrent.target) pickStance();
  if (stanceName === 'auto' && performance.now() > stanceNextAt && behavior.mode !== 'walking' && !motionPlaying) pickStance();
  const k = Math.min(1, dt * 1.8);
  const target = stanceCurrent.target || {};
  const names = new Set([...Object.keys(stanceCurrent.values || {}), ...Object.keys(target)]);
  const values = stanceCurrent.values || (stanceCurrent.values = {});
  for (const bone of names) {
    const t = target[bone] || { x: 0, y: 0, z: 0 };
    const c = values[bone] || (values[bone] = { x: 0, y: 0, z: 0 });
    c.x += ((t.x || 0) - c.x) * k;
    c.y += ((t.y || 0) - c.y) * k;
    c.z += ((t.z || 0) - c.z) * k;
  }
}

// ── 放松的手型 ──────────────────────────────────────────────────
// 手指骨的弯曲轴是 **z**（实测：弯 1.0 rad 时指尖到手腕距离 1.218→0.898，
// x/y 轴只缩 0.13）。模型原始是半张开的"僵硬手"，这里给它一点自然的屈度；
// 待机、走路、动作、手势都吃这套（动作文件本来也不含手指轨道）。
const HAND_RELAX = (() => {
  const out = {};
  for (const side of ['左', '右']) {
    // 屈度别太大：太紧会像"爪子"（实拍对比过，半屈最像自然放松的手）
    const curls = { 人指: [0.16, 0.28, 0.21], 中指: [0.17, 0.29, 0.23], 薬指: [0.18, 0.31, 0.25], 小指: [0.17, 0.30, 0.24] };
    // ⚠️ 这模型左右手是**镜像绑骨**：同一个 z 值，右手是"屈"，左手就变成"往反方向伸"
    //    （实测指尖位移：右手 +x 收、往上；左手 +x 往外、往下 = 伸直）。所以左手取负号。
    //    左右手肘在程序化姿势表里也是这个规律（左 z:-16 / 右 z:+16）。
    const sgn = side === '左' ? -1 : 1;
    for (const [finger, [a, b, c]] of Object.entries(curls)) {
      out[`${side}${finger}１`] = { z: sgn * a };
      out[`${side}${finger}２`] = { z: sgn * b };
      out[`${side}${finger}３`] = { z: sgn * c };
    }
    out[`${side}親指１`] = { z: sgn * 0.09 };
    out[`${side}親指２`] = { z: sgn * 0.11 };
  }
  return out;
})();

// ── 程序化姿态（C 方案）：用标准 MMD 骨骼直接摆姿势，素材到位后可以替换 ──
// 单位：角度（deg）。键是骨骼名，值为相对"默认站姿"的偏移。
const POSTURES = {
  stand: { label: '站着', bones: {}, root: { y: 0, rotX: 0 }, cam: { dy: 0, dist: 1, yaw: 0, pitch: 0 } },
  sit: {
    // 2026-10-10 用户点单改版（五）：**坐在椅子上**（"坐着的时候，给个椅子"）——
    // 她坐在三.js 里现搭的一把椅子（金腿 + 白框 + 软粉坐垫 + 正常高度的金框靠背，见
    // 「椅子」一节），腿自然垂下、脚踩到"地板"（≈她站立时脚底；root.y 是负数，
    // 整个人跟着坐下去）、双手搭在膝上；视线在 applyIdle 里整体偏上、只轻轻游移。
    // 取景（用户点单）：**正面 + 半身以上 + 正视**——画面到腰/上裙一带就够，
    // 椅子收成正常高度（腿/脚在画面外，但一直在、随她一起起坐）；
    // 视线在 applyIdle 的 sit 分支里锁向镜头（带一点校准偏置）。
    label: '坐着',
    bones: {
      上半身: { x: -2 }, 上半身2: { x: -1 },              // 腰背放松
      首: { x: 3 }, 頭: { x: 0 },                          // 正视（把后仰抵掉：头摆平、正对镜头）
      左足: { x: -74, z: 2 }, 左ひざ: { x: 100 }, 左足首: { x: 6, z: -2 },   // 大腿放平、小腿垂下、脚踩地
      右足: { x: -70, z: -2 }, 右ひざ: { x: 104 }, 右足首: { x: 4, z: 2 },
      左腕: { x: 14, z: 2 }, 左ひじ: { z: -30 },           // 双手搭在膝上
      右腕: { x: 12, z: -2 }, 右ひじ: { z: 32 },
    },
    root: { y: -4.4, rotX: 0 },
    // 正面"半身以上"取景（用户点单）：她**贴着屏幕底部坐**——坐垫落到画面底边、
    // 下面只留一点裙边/坐垫，画面上缘到头发上方一点（"大概这么高、贴近屏幕下方"）
    // 2026-10-11 用户点单：透明框加高（+200px）后重校取景——头顶留空、不再顶到窗口上沿
    // 2026-11-15：dist 0.58→0.75。原来坐姿怼得特别近（是待机的 1.7 倍大），各状态大小
    // 一致化（用户反馈"不同动作一会儿大一会儿小"）。留白按窗口比例自动适配（baseWidth）。
    cam: { dy: -0.16, dist: 0.75, yaw: 0, pitch: 0 },
    windowDy: 0,
  },
  // 2026-10-10 用户点单改版（三）：**"趴着"改成「困」**——她站着快睡着：人发软、
  // 头一点一点、身体一晃一晃。鼠标/键盘长时间没动静时自动进（见 tickDrowsy），
  // 人一回来就"突然惊醒"。晃/点头/惊醒的动态在 applyIdle 的「困」层里；
  // 这里只是站着发软的静态底子。
  drowsy: {
    label: '困',
    bones: {
      上半身: { x: 5 }, 上半身2: { x: 3 },                 // 人发软、微微含着
      首: { x: 9 }, 頭: { x: 5 },                          // 头撑不太住
      左足: { x: -3 }, 左ひざ: { x: 5 },                   // 膝盖很轻的一点点弯
      右足: { x: -3 }, 右ひざ: { x: 5 },
      左腕: { x: 8, z: 2 }, 左ひじ: { z: -13 },
      右腕: { x: 8, z: -2 }, 右ひじ: { z: 13 },
    },
    root: { y: -0.4, rotX: 0 },
    cam: { dy: -0.01, dist: 1.03, yaw: 8, pitch: 2 },
    windowDy: 0,
    morphs: { まばたき: 0.42 },          // 眼皮快睁不开了（留一条缝，别真的睡死）
  },
  lie: {
    // 2026-10-10 用户点单：趴 → "侧身倚靠"（侧身站、背轻靠虚拟平面、一条腿微屈一条腿承重、
    // 手臂交叉轻放腹前、脸保持侧脸）。⚠️ 整体侧身必须转 **センター**：
    // 下半身只管腿（它挂在"腰"底下，上半身是另一支），只转下半身会"腿侧了身子还正着"。
    // 这套只在**靠近屏幕边缘**时用（用户要求）——不在边上会先走到最近的边缘（见 setPosture）。
    label: '侧身倚靠',
    bones: {
      センター: { y: -90 },              // 整体侧身（面向屏幕左，背靠右边那条"虚拟平面"）
      上半身: { x: -12, y: 4 }, 上半身2: { x: -5 },   // 上身微微后仰，靠上平面
      // 头慢慢转向镜头（用户要求）：身子侧着、脸朝观众。
      // 角度是实测解出来的——首 y +49°、頭 y +43° 时"头的正面"正好指回镜头。
      首: { y: 49, x: 3 }, 頭: { y: 43, x: 1 },
      下半身: { z: 3 },                  // 重心挪一点
      左足: { x: -6, z: 4 }, 左ひざ: { x: 20 }, 左足首: { x: -6 },   // 前腿微屈
      右足: { x: 4 }, 右ひざ: { x: 6 },                              // 后腿直立承重
      左腕: { x: -31, z: 6 }, 右腕: { x: -31, z: -6 },               // 上臂轻轻往前
      左ひじ: { z: -77 }, 右ひじ: { z: 77 },                         // 前臂在腹前交叠
    },
    root: { y: 0, rotX: 0 },
    cam: { dy: -0.02, dist: 1.03, yaw: 16, pitch: 6 },
    windowDy: 0,
  },
  // （「蹲着」2026-10-10 用户决定删除，已移除。）
  lean: {
    label: '靠着',
    bones: {
      下半身: { z: -6 }, 上半身: { z: 8, x: -3 }, 上半身2: { z: 4 },
      首: { z: -5, x: 4 }, 頭: { z: -4 },
      左足: { x: 8, z: 4 }, 右足: { x: -6, z: -6 },
      左ひざ: { x: 14 }, 右ひざ: { x: 10 },
      左腕: { x: 10 }, 右腕: { x: 12 },
      左ひじ: { z: -20 }, 右ひじ: { z: 26 },
    },
    root: { y: -0.6, rotX: 0 },
    cam: { dy: -0.04, dist: 1.05, yaw: 12, pitch: 4 },
  },
};

// 2026-10-10 用户点单："靠左边屏幕的边缘就往左，靠右边就往右" ——
// 上面那套 lean 是往左斜的（实测头朝屏幕左偏 0.67 单位），
// 这里镜像出一套往右斜的；setPosture 里按她窗口在屏幕哪半边自动挑。
POSTURES.leanR = {
  ...POSTURES.lean,
  label: '靠着（贴右边）',
  bones: mirrorPose(POSTURES.lean.bones),
  cam: { ...POSTURES.lean.cam, yaw: -(POSTURES.lean.cam?.yaw || 0) },
};
POSTURES.lean.label = '靠着（贴左边）';

// "侧身倚靠"也有左右两版：默认那套背靠屏幕右边，镜像一套背靠左边。
POSTURES.lieL = {
  ...POSTURES.lie,
  bones: mirrorPose(POSTURES.lie.bones),
  cam: { ...POSTURES.lie.cam, yaw: -(POSTURES.lie.cam?.yaw || 0) },
};

let posture = 'stand';
let postureTarget = 'stand';
let poseRemainder = 0;         // 姿态过渡还剩多远（弧度）：>0 说明身体正在换姿势
let poseOffset = {};        // 骨骼名 -> {x,y,z}（平滑后的偏移，单位 rad）
let poseRootOffset = { y: 0, rotX: 0 };
let camPose = { dy: 0, dist: 1, yaw: 0, pitch: 0 };
let camBase = null;         // 相机基准（站姿取景）
let baseRot = {};           // 骨骼名 -> 默认旋转
let basePos = {};           // 骨骼名 -> 默认位置（向量）
const ZERO_POS = new THREE.Vector3(0, 0, 0);
const deg = (d) => (d * Math.PI) / 180;
const ZERO3 = { x: 0, y: 0, z: 0 };
const POSTURE_MORPH = {};      // 姿势自带的"神态"（如困时眼皮半垂）平滑值

// ──「困」（站着打瞌睡）的运行时状态 ────────────────────────────────
// on：现在困不困；mode：'auto'（没动静自动触发，回来就惊醒）/ 'manual'（右键菜单点的）
// blend：动态层权重（平滑进出）；startle：惊醒余波计时（秒）；t0：本次开始时刻（排点头节奏用）
const drowsy = { on: false, mode: 'auto', blend: 0, startle: 0, t0: 0, holdStance: 0 };
let idleSeconds = 0;           // 鼠标/键盘"没动静"的秒数（主进程 powerMonitor 每秒来一发）
// ──「投喂」状态（2026-10-11 用户点单）：咀嚼动态 + 今天喂了几次 ──────
// ── 2026-10-11 用户点单：说话动作（手势层）默认关、坐姿椅子默认关 ──
// 想恢复：网址参数加 ?gestures=1 / ?chair=1
const GESTURES_ON = params.get('gestures') === '1';
const CHAIR_ON = params.get('chair') === '1';
// 眼骨微转开关/幅度（2026-11-15，见 applyIdle 里 両目 的注释）
const EYEBONE = params.has('eyebone') ? Number(params.get('eyebone')) : 1;
const feed = { active: false, flying: false, t: 0, dur: 1.55 };
const FOODS = {
  cake: { emoji: '🍰', name: '一块小蛋糕' },
  strawberry: { emoji: '🍓', name: '一颗草莓' },
  soup: { emoji: '🥣', name: '一碗温汤' },
};
let feedCountToday = 0;
try {
  const today = new Date().toISOString().slice(0, 10);
  if (localStorage.getItem('feedDay') === today) feedCountToday = Number(localStorage.getItem('feedCount') || 0) || 0;
  else { localStorage.setItem('feedDay', today); localStorage.setItem('feedCount', '0'); }
} catch { /* 没有 localStorage 就只当次计数 */ }

/** 把一组姿势偏移左右镜像：左右骨名对调、y/z 取反、x 不动。
 *  （这模型左右骨是镜像绑的：同一个 z 在右骨就是"另一边"，所以镜像要连 z 一起翻。） */
function mirrorPose(bones) {
  const flipName = (n) => (n.startsWith('左') ? '右' + n.slice(1) : (n.startsWith('右') ? '左' + n.slice(1) : n));
  const out = {};
  for (const [n, v] of Object.entries(bones)) {
    const o = {};
    if (v.x !== undefined) o.x = v.x;
    if (v.y !== undefined) o.y = -v.y;
    if (v.z !== undefined) o.z = -v.z;
    out[flipName(n)] = o;
  }
  return out;
}

function setPosture(name, atSitCorner = false) {
  let want = POSTURES[name] ? name : 'stand';
  // 选「困」= 手动进困；选了别的姿势 = 安静地醒过来（不惊醒；被戳 / 人回来才"一激灵"）
  if (want === 'drowsy') { enterDrowsy('manual'); return; }
  if (drowsy.on) exitDrowsy(false);
  // "靠着"分左右两版（用户点单）：贴左边缘就往左靠，贴右边缘就往右靠。
  // 判断用的是"她窗口中心在屏幕哪半边"（window.screenX 是同步可读的）。
  if (want === 'lean') {
    const center = (window.screenX || 0) + window.innerWidth / 2;
    const availW = window.screen?.availWidth || window.innerWidth;
    want = center > availW / 2 ? 'leanR' : 'lean';
  }
  // "侧身倚靠"只在靠近屏幕边缘时出现（用户要求）：背朝最近的那条边。
  // 不在边上就先生起来走到最近的边缘，到了再倚上去（走的时候保持站姿，不会滑着走）。
  if (want === 'lie') {
    const availW = window.screen?.availWidth || window.innerWidth;
    const w = window.innerWidth;
    const center = (window.screenX || 0) + w / 2;
    const band = availW * 0.22;                       // 边上 22% 以内算"靠近边缘"
    const onLeft = center < availW / 2;
    if (center > band && center < availW - band) {
      const x = onLeft ? 4 : Math.max(4, availW - w - 4);
      postureTarget = 'stand';
      window.__posture = 'stand';
      physics?.reset?.();
      resetPhysicsSmooth();
      window.pet?.setWindowOffset?.(0);
      window.pet?.walkTo?.(x, window.screenY, 900);
      setTimeout(() => { if (postureTarget === 'stand') setPosture('lie'); }, 1000);
      return;
    }
    want = onLeft ? 'lieL' : 'lie';                  // 左边 → 背朝左；右边 → 背朝右
  }
  // 「坐着」的专属落点：屏幕右下角（用户点单：坐姿直接放右下角，别被别的窗口挡）。
  // 手动点菜单、她自己决定坐，都从 setPosture('sit') 这条路进来，所以放这里最稳。
  if (want === 'sit' && !atSitCorner && postureTarget !== 'sit' && params.get('sitcorner') !== '0') {
    goSitCorner(700);
  }
  postureTarget = want;
  window.__posture = postureTarget;
  physics?.reset?.();          // 换姿势时把物理状态归位，避免残留动量把她甩穿
  resetPhysicsSmooth();
  // 有些姿势可以靠"窗口下移"来表现（windowDy；现在这几套都是 0，不再往下沉）
  if (window.pet?.setWindowOffset) {
    const dy = (POSTURES[postureTarget].windowDy || 0) * window.innerHeight;
    window.pet.setWindowOffset(Math.round(dy));
  }
}

/** 她"坐"的专属位置：屏幕右下角（窗口右下角留 20px、底边照旧贴着任务栏，
 *  和启动时她站的位置同一套算法）。拿着屏信息滑过去，700ms 起步。
 *  手动点「坐着」和她自己决定坐，都从这里走；行为那一路还会直接把"要走的目标"
 *  改成这个落点（见 walkToSpot），所以她其实是"走到角落再坐下"。 */
async function goSitCorner(ms = 700) {
  if (posLocked) return;                  // 锁定位置：不往角落挪
  try {
    const s = (window.pet?.getScreen ? await window.pet.getScreen() : behavior.screen) || null;
    const wa = s?.workArea;
    if (!wa) return;
    const x = Math.round(wa.x + wa.width - window.innerWidth - 20);
    const y = Math.round(wa.y + wa.height - window.innerHeight + 10);
    window.pet?.walkTo?.(x, y, ms);
  } catch { /* 拿不到屏幕信息就原地坐 */ }
}

// ──「困」的进出（2026-10-10 用户点单改版三：趴着 → 困）────────────────
// 站着打瞌睡：tickDrowsy 里看"没动静秒数"自动进出；被戳或人回来时"突然惊醒"（一激灵）。
/** 进困：mode='auto' 是没动静自动触发，'manual' 是右键菜单点的。 */
function enterDrowsy(mode = 'auto') {
  if (drowsy.on) { drowsy.mode = mode; return; }
  drowsy.on = true;
  drowsy.mode = mode;
  drowsy.t0 = clock.elapsedTime;
  drowsy.startle = 0;
  behavior.pendingDecision = null;          // 取消"正准备去哪儿"
  behavior.timer = Math.max(behavior.timer, 6);
  window.pet?.walkStop?.();
  behavior.mode = 'idle';                   // 万一在走路，就地停下（别卡在"半走"状态）
  behavior.walkEndsAt = 0;
  postureTarget = 'drowsy';
  window.__posture = 'drowsy';
  physics?.reset?.();
  resetPhysicsSmooth();
  window.pet?.setWindowOffset?.(0);
}

/** 从困里出来。withStartle=true = 被弄醒的（突然惊醒）；false = 安静退出（比如她换别的姿势）。 */
function exitDrowsy(withStartle = true) {
  if (!drowsy.on) return;
  drowsy.on = false;
  if (withStartle) {
    drowsy.startle = 0.75;                  // 惊醒余波（applyIdle 里按这个值猛地抬头）
    state.surprise = 0.9;                   // 复用"びっくり"表情 + 弹一下
    state.jump = bodyHeight * 0.05;
    state.lookTargetX = 0;                  // 醒过来先直直看你一会儿，再恢复正常游移
    state.lookTargetY = 0;
    state.lookNext = clock.elapsedTime + 1.4;
    drowsy.holdStance = 1.1;                // 先别急着摆招牌站姿，让"一激灵"读干净
  }
  postureTarget = 'stand';
  window.__posture = 'stand';
  behavior.timer = Math.max(behavior.timer, 4);
}

/** 困的自动进出（每帧看一眼，很便宜）：没动静 ≥ 阈值就困；人回来（有动静）就惊醒。 */
function tickDrowsy() {
  if (params.get('drowsy') === '0') return;                    // ?drowsy=0 整个关掉
  const after = Number(window.__drowsyAfter ?? params.get('drowsyAfter') ?? 60);
  const idle = Number(window.__idleOverride ?? idleSeconds);
  if (!drowsy.on) {
    const busy = behavior.mode === 'walking' || motionPlaying || pmot.name || state.composerOpen
      || voicePlaying || performance.now() / 1000 < state.speakingUntil
      || cheekMode !== 'off' || !!lastCheekFrame?.isActive;
    if (idle >= after && !busy) enterDrowsy('auto');
  } else if (drowsy.mode === 'auto' && idle < 2) {
    exitDrowsy(true);                                          // 人回来了 → 一激灵
  }
}

// "没动静"秒数：主进程 powerMonitor.getSystemIdleTime()（整个系统，鼠标或键盘都算）
if (window.pet?.idleTime) {
  setInterval(async () => {
    try {
      const s = await window.pet.idleTime();
      if (typeof s === 'number') idleSeconds = s;
    } catch { /* 拿不到就维持上一次的值 */ }
  }, 1000);
}

/** 调试用：?dbg=左腕:x=-70,右腕:x=-70 —— 直接给某几根骨骼加角度，方便试姿势 */
const DEBUG_BONES = (() => {
  const raw = params.get('dbg');
  if (!raw) return null;
  const out = {};
  for (const part of raw.split(',')) {
    const [name, kv] = part.split(':');
    if (!name || !kv) continue;
    out[name.trim()] = out[name.trim()] || {};
    for (const pair of kv.split('|')) {
      const [axis, val] = pair.split('=');
      if (!axis || val === undefined) continue;
      out[name.trim()][axis.trim()] = Number(val);
    }
  }
  return out;
})();

function applyPosture(dt) {
  const cfg = POSTURES[postureTarget] || POSTURES.stand;
  const k = Math.min(1, dt * 2.6);          // 换姿势的平滑速度
  // ⚠️ MMD 的"付与"关系：腿真正的形变骨头是 `足D / ひざD / 足首D`，
  //    它们靠 grant 从 足/ひざ/足首 继承旋转；three.js 只在用 MMDAnimationHelper 时才应用 grant，
  //    所以这里直接把同样的旋转写给 D 骨骼。
  const want = {};
  for (const [name, v] of Object.entries(cfg.bones || {})) {
    want[name] = v;
    if (bones[`${name}D`]) want[`${name}D`] = v;
  }
  if (DEBUG_BONES) {
    for (const [name, v] of Object.entries(DEBUG_BONES)) {
      want[name] = { ...(want[name] || ZERO3), ...v };
      if (bones[`${name}D`]) want[`${name}D`] = want[name];
    }
  }
  const names = new Set([...Object.keys(poseOffset), ...Object.keys(want)]);
  let remain = Math.abs((cfg.root?.y || 0) - poseRootOffset.y);   // 身体还在换姿势时 >0
  for (const name of names) {
    const w = want[name] || ZERO3;
    const cur = poseOffset[name] || ZERO3;
    remain = Math.max(remain, Math.abs(deg(w.x || 0) - cur.x), Math.abs(deg(w.y || 0) - cur.y), Math.abs(deg(w.z || 0) - cur.z));
    poseOffset[name] = {
      x: cur.x + (deg(w.x || 0) - cur.x) * k,
      y: cur.y + (deg(w.y || 0) - cur.y) * k,
      z: cur.z + (deg(w.z || 0) - cur.z) * k,
    };
  }
  poseRemainder = remain;
  poseRootOffset.y += ((cfg.root?.y || 0) - poseRootOffset.y) * k;
  poseRootOffset.rotX += ((cfg.root?.rotX || 0) - poseRootOffset.rotX) * k;
  // VMD 大动作沿用原来的全身活动范围；坐下时跟随身体下降，半身镜头无需再次推近。
  const motionDist = Number(params.get('motiondist')) || (upperBodyView ? 1.18 / standingFrameHeight : 1.55);
  const camWant = motionPlaying
    ? { dy: -0.24, dist: motionDist, yaw: 0, pitch: 0 }
    : (cfg.cam || {});
  const poseDistance = upperBodyView && !motionPlaying && postureTarget === 'sit' ? 1 : (camWant.dist ?? 1);
  const k2 = motionPlaying ? Math.min(1, dt * 2.2) : k;
  camPose.dy += ((camWant.dy || 0) - camPose.dy) * k2;
  camPose.dist += (poseDistance - camPose.dist) * k2;
  camPose.yaw += ((camWant.yaw || 0) - camPose.yaw) * k2;
  camPose.pitch += ((camWant.pitch || 0) - camPose.pitch) * k2;
  posture = postureTarget;
}

function applyCameraPose(dt) {
  if (!camBase) return;
  const k = Math.min(1, dt * 3);
  const targetY = camBase.ty + bodyHeight * camPose.dy;
  let dir = new THREE.Vector3(camBase.x - camBase.tx, camBase.y - camBase.ty, camBase.z - camBase.tz).normalize();
  // 换姿势时转一点机位角度，让"坐/趴"这种姿势读得出来（正对镜头看不出弧度）
  if (camPose.yaw) dir.applyAxisAngle(new THREE.Vector3(0, 1, 0), deg(camPose.yaw));
  if (camPose.pitch) {
    const side = new THREE.Vector3().crossVectors(dir, new THREE.Vector3(0, 1, 0)).normalize();
    dir.applyAxisAngle(side, deg(camPose.pitch));
  }
  const dist = camBase.dist * camPose.dist;
  const want = new THREE.Vector3(camBase.tx, targetY, camBase.tz).add(dir.multiplyScalar(dist));
  camera.position.lerp(want, k);
  camera.lookAt(camBase.tx, targetY, camBase.tz);
}

const clock = new THREE.Clock();
const state = {
  blink: 0, blinkNext: 0, blinkStart: -1, blinkChain: 0,
  lookX: 0, lookY: 0, lookTargetX: 0, lookTargetY: 0, lookNext: 0,
  surprise: 0, jump: 0, smile: 0.25, wave: 0, bubbleUntil: 0,
  speakingUntil: 0, speakNext: 0, speakVowel: '', speakValue: 0, composerOpen: false,
};

// ── 眼神（2026-11-15）：全局鼠标跟随 ─────────────────────────────────
// 眼神只读取光标位置，前台窗口信息留给自由活动做决定时读取。
const gaze = { sx: 0, sy: 0, ts: 0, pollTimer: null };
// "直视镜头"的校准偏置（原来硬编码在坐姿分支里；打字/被悬停时也用它）。
const CAM_LOOK = { x: -0.09, y: 0.10 };
const clampSym = (v, m) => Math.max(-m, Math.min(m, v));
function startGazePoll() {
  if (!window.pet?.cursorPoint || gaze.pollTimer) return;
  gaze.pollTimer = setInterval(() => {
    window.pet.cursorPoint().then((point) => {
      if (point) { gaze.sx = point.x; gaze.sy = point.y; gaze.ts = performance.now(); }
    }).catch(() => { /* 拿不到就沿用上一次的 */ });
  }, 200);
}
/** 全局鼠标 → 窗口坐标，再相对她头部换算成 lookX/lookY（沿用原 morph 约定的方向符号）。
 *  无新鲜数据返回 null。除数是"光标偏多远视线打满"的像素半径：水平 420px、垂直 300px。 */
function cursorGaze() {
  if (!gaze.ts || performance.now() - gaze.ts > 1500) return null;
  const hp = headScreenPos();
  const cx = gaze.sx - (window.screenX || 0);
  const cy = gaze.sy - (window.screenY || 0);
  return {
    x: clampSym((hp.x - cx) / 420, 0.8),    // 光标在她左(屏左) → lookX>0 → 'right' morph（往她右=屏左）
    y: clampSym((cy - hp.y) / 300, 0.55),   // 光标在头下 → lookY>0 → 'down' morph
  };
}

// ── 取景 ───────────────────────────────────────────────────────────
function frameCamera() {
  mesh.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(mesh);
  const size = box.getSize(new THREE.Vector3());
  const center = box.getCenter(new THREE.Vector3());
  bodyHeight = size.y;
  const want = size.y * standingFrameHeight;
  const dist = want / (2 * Math.tan((camera.fov * Math.PI / 180) / 2));
  const targetY = upperBodyView ? center.y + size.y * 0.26 : center.y;
  camera.position.set(center.x, targetY + size.y * 0.015, center.z + dist);
  camera.lookAt(center.x, targetY, center.z);
  camera.updateProjectionMatrix();
  camBase = {
    x: camera.position.x, y: camera.position.y, z: camera.position.z,
    tx: center.x, ty: targetY, tz: center.z, dist,
  };
  window.__bbox = { h: size.y, w: size.x, cy: center.y };
  // 屏幕上"1 个模型单位 = 多少像素"（窗口高度正好覆盖 want 个单位）
  pxPerUnit = (window.innerHeight || 780) / Math.max(1, want);
  updateWalkSpeed();
}

// ── 走路：步频 ↔ 移动速度 ──────────────────────────────────────────
// 步幅（像素/步）= 2·sin(摆幅)·腿长(单位)·每单位像素数；一个步周期 = 两步。
// 于是"窗口移动速度"要和"步频"一致，才不会溜冰。改摆幅/窗口大小都会自动跟上。
let pxPerUnit = 58;
const LEG_LEN_UNITS = 9.5;           // 髋→踝（实测：大腿 4.72 + 小腿 4.81）
const LEG_SWING = 0.24;              // 与走路动画里的 legSwing 保持一致
// 走路预设：步频（rad/s）与摆臂幅度（度）配套；速度按 stridePx 反推，三者永远自洽
const WALK_STYLES = [
  { name: '悠闲', cadence: 4.2, armSwingDeg: 18 },
  { name: '轻快', cadence: 5.4, armSwingDeg: 24 },
  { name: '慢晃', cadence: 3.2, armSwingDeg: 12 },
];
function stridePx() { return 2 * Math.sin(LEG_SWING) * LEG_LEN_UNITS * pxPerUnit; }
function updateWalkSpeed() {
  behavior.speed = Math.round((behavior.cadence / Math.PI) * stridePx());   // 像素/秒
  window.__walkSpeed = { speed: behavior.speed, cadence: behavior.cadence, stridePx: Math.round(stridePx()), pxPerUnit: Math.round(pxPerUnit) };
}

function resize() {
  const w = window.innerWidth || 460;
  const h = window.innerHeight || 820;
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  // 窗口被缩放（托盘"放大/缩小"、拖边框）之后重新取景，保证她还完整在框里
  if (mesh) frameCamera();
}
window.addEventListener('resize', resize);

// ── 表情 / 骨骼工具 ────────────────────────────────────────────────
function setMorph(name, v) {
  const i = morphs.dict[name];
  if (i === undefined) return false;
  morphs.inf[i] = Math.max(0, Math.min(1, v));
  return true;
}

const SPEAKING_LIP_MORPHS = new Set(['あ', 'い', 'う', 'え', 'お', '口', 'ああ']);
const managedSymMorphs = new Set();
function rebuildManagedSymMorphs(profile) {
  managedSymMorphs.clear();
  if (profile?.vertexSymbols?.list && profile?.morphs) {
    for (const semKey of Object.keys(profile.vertexSymbols.list)) {
      const pmxName = profile.morphs[semKey];
      if (pmxName) managedSymMorphs.add(pmxName);
    }
  }
  if (Array.isArray(profile?.symbolSpots)) {
    for (const spot of profile.symbolSpots) {
      if (spot) managedSymMorphs.add(spot);
    }
  }
}
let queuedCheekRoll = null;
const cheekEngine = createCheekReactionEngine({
  rng: () => {
    if (queuedCheekRoll !== null) {
      const v = queuedCheekRoll;
      queuedCheekRoll = null;
      return v;
    }
    return Math.random();
  },
});
const cheekSfx = createCheekSfx({
  audioContextFactory: ensureAudio,
  outputNode: () => playbackGain,
  baseUrl: viaProtocol ? 'denia://audio/cheek' : '/audio/cheek',
  characterId: getCheekProfile(formKey)?.id || 'default',
});
let cheekProfile = getCheekProfile(formKey);
rebuildManagedSymMorphs(cheekProfile);
let lastCheekFrame = null;
const cheekOwnedMorphs = new Set();
const replyEmotion = createReplyEmotionController({ motionCooldownMs: 4500 });
const headpatEngine = createHeadpatEngine({ bubbleCooldownMs: 4200, sparkleIntervalMs: 460 });
let lastHeadpatFrame = null;
let lastReplyEmotionFrame = null;
let headpatPointer = null;
const emotionOwnedMorphs = new Set();
let activeSparkleCount = 0;
let lastDailyLine = '';

function applyIdle(dt, t) {
  const breathe = Math.sin(t * 1.15);
  const sway = Math.sin(t * 0.42);
  const swaySlow = Math.sin(t * 0.27);

  // 眨眼计时提前到脸颊反应引擎前更新，使自然眨眼能受揉捏/生气协调压制
  if (t > state.blinkNext && state.blinkStart < 0) {
    state.blinkStart = t;
    state.blinkNext = t + 2.4 + Math.random() * 3.6;
  }
  if (state.blinkStart >= 0) {
    const p = (t - state.blinkStart) / 0.14;
    state.blink = p < 0.5 ? p * 2 : Math.max(0, 2 - p * 2);
    if (p >= 1) {
      state.blink = 0;
      state.blinkStart = -1;
      // 2026-11-15：偶尔连眨两下（22%），更像真人
      if (state.blinkChain < 1 && Math.random() < 0.22) {
        state.blinkChain = 1;
        state.blinkNext = t + 0.28;
      } else {
        state.blinkChain = 0;
      }
    }
  }

  const cheekFrame = cheekProfile
    ? cheekEngine.update({ dt, now: performance.now(), naturalBlink: state.blink })
    : null;
  lastCheekFrame = cheekFrame;
  const nowMs = performance.now();
  if (cheekFrame?.isActive && (headpatPointer !== null || lastHeadpatFrame?.active)) {
    headpatEngine.cancel();
    headpatPointer = null;
  }
  const headpatFrame = cheekFrame?.isActive ? null : headpatEngine.update({ dt, now: nowMs });
  lastHeadpatFrame = headpatFrame;
  const emotionFrame = replyEmotion.update(dt, nowMs);
  lastReplyEmotionFrame = emotionFrame;

  applyPosture(dt);

  // 最终旋转 = 模型默认姿态 + 姿态偏移（坐/趴/蹲/靠） + 待机微动
  const waveLift = state.wave * 0.9;
  const ZERO = { x: 0, y: 0, z: 0 };
  const emotionWeight = cheekFrame?.isActive ? 0 : Math.max(0, 1 - (headpatFrame?.intensity || 0));
  const patNeck = headpatFrame?.headPose?.neck || ZERO;
  const patHead = headpatFrame?.headPose?.head || ZERO;
  const patUpper = headpatFrame?.headPose?.upperBody || ZERO;
  const emoNeck = emotionFrame?.headPose?.neck || ZERO;
  const emoHead = emotionFrame?.headPose?.head || ZERO;
  const idle = {
    上半身: {
      x: breathe * 0.012 + patUpper.x,
      y: patUpper.y,
      z: sway * 0.018 + patUpper.z,
    },
    上半身2: { x: 0, y: 0, z: sway * 0.012 },
    首: {
      x: state.lookY * 0.08 + (cheekFrame?.headPose?.neck?.x || 0) + patNeck.x + emoNeck.x * emotionWeight,
      y: swaySlow * 0.07 + state.lookX * 0.12 + (cheekFrame?.headPose?.neck?.y || 0) + patNeck.y + emoNeck.y * emotionWeight,
      z: (cheekFrame?.headPose?.neck?.z || 0) + patNeck.z + emoNeck.z * emotionWeight,
    },
    頭: {
      x: (cheekFrame?.headPose?.head?.x || 0) + patHead.x + emoHead.x * emotionWeight,
      y: swaySlow * 0.05 + (cheekFrame?.headPose?.head?.y || 0) + patHead.y + emoHead.y * emotionWeight,
      z: (cheekFrame?.headPose?.head?.z || 0) + patHead.z + emoHead.z * emotionWeight,
    },
    // 眼骨微转（2026-11-15）：视线原来只走 morph（贴图层面），加上両目的小幅真实转动，
    // 眼神更"活"。符号是按"lookX>0=往她右(屏左)"推的：屏左 = 绕 Y 负角；lookY>0=往下=绕 X 正角。
    // 幅度 0.22rad（≈12.6° 打满）；?eyebone=0 可关（万一哪个模型的目骨轴向不对）。
    両目: {
      x: (state.lookY * 0.22 + (cheekFrame?.headPose?.eye?.x || 0)) * EYEBONE,
      y: (-state.lookX * 0.22 + (cheekFrame?.headPose?.eye?.y || 0)) * EYEBONE,
    },
    左腕: { x: 0, y: 0, z: waveLift },      // z 只用于"挥手"（VMD 动作里的招手），其余时候保持 0
    右腕: { x: 0, y: 0, z: -sway * 0.012 },
    左ひじ: { x: 0, y: 0, z: -waveLift * 0.8 },
  };
  // 说话时的肢体语言（叠加在待机/姿态之上）
  const gest = tickGesture(dt);
  if (gest) {
    for (const [name, v] of Object.entries(gest)) {
      const cur = idle[name] || ZERO;
      idle[name] = {
        x: cur.x + (v.x || 0),
        y: cur.y + (v.y || 0),
        z: cur.z + (v.z || 0),
      };
    }
  }
  // 待机自发小动作（2026-11-15）：叠加方式同手势层
  const act = tickIdleAction(dt, t);
  if (act) {
    for (const [name, v] of Object.entries(act)) {
      const cur = idle[name] || ZERO;
      idle[name] = {
        x: cur.x + (v.x || 0),
        y: cur.y + (v.y || 0),
        z: cur.z + (v.z || 0),
      };
    }
  }
  // 程序化动作（2026-11-15）：打招呼/鞠躬/拍手/害羞/思考/摇头，叠加方式同上
  const pmo = tickProcedural(dt);
  if (pmo) {
    for (const [name, v] of Object.entries(pmo)) {
      const cur = idle[name] || ZERO;
      idle[name] = {
        x: cur.x + (v.x || 0),
        y: cur.y + (v.y || 0),
        z: cur.z + (v.z || 0),
      };
    }
  }
  // ──「困」的动态层（2026-10-10 用户点单）：一晃一晃 + 一点一点点头 ──────
  // 静态底子在 POSTURES.drowsy；这里叠动态：身体慢悠悠左右/前后晃，
  // 头按"慢慢垂下（约 6 秒）→ 一下惊醒般抬回来（0.7 秒）"的节奏打盹；
  // 被弄醒时 startle 余波：猛地抬头、身子往回一挺。
  drowsy.blend += ((drowsy.on ? 1 : 0) - drowsy.blend) * Math.min(1, dt * (drowsy.on ? 1.7 : 3.4));
  if (drowsy.blend > 0.001 || drowsy.startle > 0) {
    const td = t - drowsy.t0;
    const swz = Math.sin(t * 1.05) * 0.040;                       // 左右晃（≈2.3°）
    const swx = Math.sin(t * 0.62 + 1.3) * 0.018;                 // 前后晃
    const CYC = 8.6, RISE = 6.2, FALL = 0.7;                      // 打盹节奏
    const p = ((td % CYC) + CYC) % CYC;
    const nod = p < RISE ? (0.5 - 0.5 * Math.cos((p / RISE) * Math.PI))
      : (p < RISE + FALL ? 1 - (p - RISE) / FALL : 0);
    const b = drowsy.blend;
    const add = {
      下半身: { x: 0, y: 0, z: -swz * 0.55 * b },
      上半身: { x: (swx + 0.10 * nod) * b, y: 0, z: swz * b },
      上半身2: { x: 0.05 * nod * b, y: 0, z: swz * 0.5 * b },
      首: { x: 0.30 * nod * b, y: 0, z: swz * 0.8 * b },
    };
    if (drowsy.startle > 0) {
      drowsy.startle = Math.max(0, drowsy.startle - dt);
      const k = Math.min(1, drowsy.startle / 0.75);
      add.首.x -= 0.24 * k; add.首.z += 0.06 * k;
      add.上半身.x -= 0.11 * k; add.上半身.z -= 0.05 * k;
      add.下半身.z += 0.03 * k;
    }
    for (const [n, v] of Object.entries(add)) {
      const cur = idle[n] || (idle[n] = { x: 0, y: 0, z: 0 });
      cur.x += v.x; cur.y += v.y; cur.z += v.z;
    }
  }
  // ──「投喂」咀嚼层（2026-10-11）：头一点一点地嚼，配一个缓慢的前倾 ──
  if (feed.active) {
    feed.t += dt;
    if (feed.t >= feed.dur) {
      feed.active = false;
      state.smile = Math.min(state.smile, 0.35);
    } else {
      const ft = feed.t;
      const chew = Math.sin(ft * Math.PI * 2 * 3.2) * (1 - Math.min(1, ft / feed.dur) * 0.8) * 0.085;
      const lean = Math.sin(Math.min(1, (ft / feed.dur) * 2.6) * Math.PI) * 0.055;
      const add = {
        首: { x: chew + lean * 0.35, y: 0, z: 0 },
        頭: { x: chew * 0.6, y: 0, z: 0 },
        上半身: { x: lean * 0.7, y: 0, z: 0 },
      };
      for (const [n, v] of Object.entries(add)) {
        const cur = idle[n] || (idle[n] = { x: 0, y: 0, z: 0 });
        cur.x += v.x; cur.y += v.y; cur.z += v.z;
      }
      state.smile = Math.max(state.smile, ft < 0.3 ? 0.7 - ft * 0.4 : 0.58);
    }
  }
  let walkBob = 0;
  // 待机"招牌姿势"的权重：站着不动时是 1，走路/做动作时让开（平滑过渡）
  const stanceTarget = (posture === 'stand' && behavior.mode !== 'walking' && !motionPlaying && !(upperBodyView && pmot.name)) ? 1 : 0;
  stanceWeight += (stanceTarget - stanceWeight) * Math.min(1, dt * 2.5);
  if (window.__stanceW !== undefined) stanceWeight = Number(window.__stanceW);   // 调姿势用：0 = 关掉招牌姿势
  // 惊醒后的 ~1 秒里先按住招牌站姿：不然手会立刻抬起来卷头发，把"一激灵"冲淡
  if (drowsy.holdStance > 0) {
    drowsy.holdStance = Math.max(0, drowsy.holdStance - dt);
    stanceWeight = Math.min(stanceWeight, 0.1);
  }
  updateStance(dt);
  if (lilyForm) {
    const shift = Math.sin(t * .43) * stanceWeight;
    idle['左腕'].x += shift * .024;
    idle['右腕'].x -= shift * .019;
    idle['上半身'].y += shift * .016;
  }
  if (behavior.mode === 'walking') {
    // 程序化走路：大腿/膝盖交替摆动 + 手臂反向摆 + 身体上下起伏
    // 步频按"能走到的速度"来定：一个完整步周期 = 两步，步幅由腿长×摆幅换算成像素。
    // 这样窗口移动和脚步才对得上（原来写死 6.4 rad/s，配 155px/s = 步子只有需求的六成，
    // 看着就像原地倒腾 / 溜冰）。
    behavior.phase += dt * behavior.cadence;
    const p = behavior.phase;
    const s1 = Math.sin(p);
    const s2 = Math.sin(p + Math.PI);
    // 摆幅收小：超出作者调物理时的姿势范围就会穿模
    const legSwing = 0.24;
    const kneeLift = (v) => Math.max(0, -v) * 0.45 + 0.08;
    idle['左足'] = { x: legSwing * s1, y: 0, z: 0 };
    idle['右足'] = { x: legSwing * s2, y: 0, z: 0 };
    idle['左ひざ'] = { x: kneeLift(s1), y: 0, z: 0 };
    idle['右ひざ'] = { x: kneeLift(s2), y: 0, z: 0 };
    idle['左足首'] = { x: -0.18 * s1, y: 0, z: 0 };
    idle['右足首'] = { x: -0.18 * s2, y: 0, z: 0 };
    // 走路摆手：上臂（MMD 的「腕」就是上臂）沿 x 轴前后摆，**和同侧腿反相**（人走路就这样），
    // 肘（ひじ）再跟一点，读起来才自然。
    // 摆幅默认 ±18°：Blender 里量过——手臂转到 24° 时裙摆材质 12218 个顶点位移为 0，
    // 跟着动的只有袖子/手套/毛袖（正确绑定），所以这个幅度不会让裙子穿模。
    // 想调可以用 ?armswing=<度>；实测 24° 以内裙摆都不动，再大袖子就开始盖裙子了。
    idle['左腕'] = { x: -behavior.armSwing * s1, y: 0, z: 0 };
    idle['右腕'] = { x: -behavior.armSwing * s2, y: 0, z: 0 };
    idle['左ひじ'] = { x: 0, y: 0, z: -behavior.armSwing * 0.35 * Math.max(0, s1) };
    idle['右ひじ'] = { x: 0, y: 0, z: behavior.armSwing * 0.35 * Math.max(0, s2) };
    idle['上半身'] = { x: 0.02, y: 0.05 * s1, z: 0.03 * s1 };
    idle['下半身'] = { x: 0, y: -0.04 * s1, z: 0 };
    walkBob = Math.abs(Math.sin(p)) * 0.22 - 0.11;
    for (const [name, v] of Object.entries(idle)) {
      if (bones[`${name}D`]) idle[`${name}D`] = v;      // 腿部形变骨头同样要写
    }
  }
  if (motionPlaying && mixer) {
    mixer.update(dt);                 // 有 VMD 动作时，骨骼交给动作驱动
  } else {
    for (const name of Object.keys(bones)) {
      const b = bones[name];
      const base = baseRot[name] || ZERO;
      const p = poseOffset[name] || ZERO;
      const i = idle[name] || ZERO;
      const d = (window.__dbgBones && window.__dbgBones[name]) || null;   // 实时调姿势用
      const s = (stanceWeight > 0.001 && stanceCurrent.values && stanceCurrent.values[name]) || null;   // 待机站姿（自动轮换）
      const h = HAND_RELAX[name] || null;                                 // 放松的手型（常开）
      b.rotation.set(
        base.x + p.x + i.x + (d?.x || 0) + (s?.x || 0) * stanceWeight + (h?.x || 0),
        base.y + p.y + i.y + (d?.y || 0) + (s?.y || 0) * stanceWeight + (h?.y || 0),
        base.z + p.z + i.z + (d?.z || 0) + (s?.z || 0) * stanceWeight + (h?.z || 0),
      );
      // ⚠️ 位置也要重置成静止值：物理（或别的环节）一旦把骨骼位置写飞，
      //    只重置旋转是救不回来的 —— 顶点会被拉成"糊满屏幕的巨大平面"。
      if (name !== 'センター') {
        const bp = basePos[name];
        if (bp) b.position.copy(bp);
      }
    }
    updateLilySleeves(dt, t);
    if (bones['センター']) {
      const bpC = basePos['センター'] || ZERO_POS;
      bones['センター'].position.set(
        bpC.x,
        bpC.y + poseRootOffset.y + breathe * bodyHeight * 0.004 + state.jump + walkBob,
        bpC.z,
      );
    }
  }
  applyMotionFade(dt);            // 动作播放的进出过渡（放在物理之前）
  applySecondaryMotion(dt);       // 扭腕骨 + 裙摆的次级运动（同样放在物理之前）
  // 转身：走路时侧身对着"要去的方向"，站住/做别的时转回正面。
  // 走得快一点转、停下慢慢转，都是平滑的（原来是一步跳到 0 或 π，所以看着像螃蟹走）。
  if (mesh) {
    const wantYaw = behavior.mode === 'walking' ? (behavior.dir < 0 ? -Math.PI / 2 : Math.PI / 2) : 0;
    let diff = ((wantYaw - mesh.rotation.y + Math.PI * 3) % (Math.PI * 2)) - Math.PI;
    const turnRate = behavior.mode === 'walking' ? 6 : 3.2;
    mesh.rotation.y += diff * Math.min(1, dt * turnRate);
    if (Math.abs(diff) < 0.02) mesh.rotation.y = wantYaw;
  }
  // 物理放在最后：头发、裙摆、袖口跟着刚才的姿态/动作甩起来
  maybeRetryPhysics();          // 之前如果因为写飞被收起来了，到点自己再试一次
  if (physics) {
    try {
      // 走动/做动作/换姿势时先让物理停一下：位移一大，布料就被甩进身体里穿模；
      // 停下来（或动作结束）之后 reset 一次再继续，布会自然落回去。
      // ⚠️ 换姿势也算"大位移"：身体在往新姿势转的过程中会把裙子拖着穿过身体，
      //    实测趴下那一下最容易把布料带炸（连炸 7 帧、最后自己回落 off）。
      const posing = poseRemainder > 0.02;                     // 约 1.1° 以内算"姿势稳了"
      // ⚠️ 实测：做动作时**不能**让布料继续模拟——这个模型的刚体是按站姿调的，
      //    快舞里（袖子/裙子一起）会连炸到自动回落 off（试过 safe/full、physblend 0.3/0.4 都一样）。
      //    所以动作期间照旧暂停物理；袖子和裙子的"活"由动作文件里额外烘焙的
      //    腕捩/手捩（扭腕）和裙摆次级运动来体现。
      const movingNow = behavior.mode === 'walking' || motionPlaying || posing;
      mesh.updateMatrixWorld(true);
      if (movingNow) {
        physics.reset?.();
        resetPhysicsSmooth();
        physicsWasPaused = true;
      } else {
        if (physicsWasPaused) { physics.reset?.(); resetPhysicsSmooth(); physicsWasPaused = false; }
      // 先记下动画姿态（位置 + 旋转）：物理算完后用旋转按 physicsBlend 掺回去，
      // 同时"位置"这份快照也是判断"这一帧物理有没有把骨头写飞"的判据
      snapshotPhysicsBones();
      physics.update(Math.min(dt, 1 / 30));   // 掉帧时别让物理一步跳太大（会炸开穿模）
      // ⚠️ 写飞救援：Ammo 一旦被炸开的约束带飞，会把骨骼 pose 写到十万八千里
      //   （实测裙摆骨骼位置 = (422, -25, -786)、旋转偏 176°，模型才 18 单位高 →
      //    顶点被拉成"糊满屏幕的巨大平面"）。检测到就整批归位，再按阶梯走
      //    "就地复位 → 重建 → 回落 off"（见 recoverPhysics）。
      const blown = detectBlownPhysicsBones();
      if (blown) {
        recoverPhysics(blown);            // 骨骼已归位、刚体已重种，这一帧不再往里掺旋转
      } else if (physicsBones.length) {
        if (physicsBlend < 1) {
          const k = 1 - Math.max(0.05, Math.min(1, physicsBlend));
          for (let i = 0; i < physicsBones.length; i++) {
            physicsBones[i].quaternion.slerp(physicsBeforeQ[i], k);
            physicsBones[i].position.lerp(physicsBeforeP[i], k);
          }
        }
        // 轻量本地低通平滑：彻底压平残余高频微颤，同时保留呼吸/转头时的顺滑飘动
        const smoothAlpha = 1 - Math.exp(-Math.min(dt, 1 / 30) / PHYS_SMOOTH_TAU);
        physicsSmoothP.length = physicsBones.length;
        physicsSmoothQ.length = physicsBones.length;
        if (!physicsSmoothReady) {
          for (let i = 0; i < physicsBones.length; i++) {
            const b = physicsBones[i];
            (physicsSmoothP[i] || (physicsSmoothP[i] = new THREE.Vector3())).copy(b.position);
            (physicsSmoothQ[i] || (physicsSmoothQ[i] = new THREE.Quaternion())).copy(b.quaternion);
          }
          physicsSmoothReady = true;
        } else {
          for (let i = 0; i < physicsBones.length; i++) {
            const b = physicsBones[i];
            const sp = physicsSmoothP[i] || (physicsSmoothP[i] = b.position.clone());
            const sq = physicsSmoothQ[i] || (physicsSmoothQ[i] = b.quaternion.clone());
            sp.lerp(b.position, smoothAlpha);
            sq.slerp(b.quaternion, smoothAlpha);
            b.position.copy(sp);
            b.quaternion.copy(sq);
          }
        }
      }
      }
    } catch (e) {
      window.__physicsError = String(e?.message || e);
    }
  }
  applyCameraPose(dt);

  // 眨眼与表情写入：若处于脸颊互动压制期，仅保留互动桥接眨眼值；摸头享受时轻闭眼
  const patBlink = cheekFrame?.isActive ? 0 : (headpatFrame?.blink || 0);
  const blinkVal = cheekFrame?.suppressBlink
    ? (cheekFrame.blinkExtra || 0)
    : Math.max(state.blink, cheekFrame?.blinkExtra || 0, patBlink);
  setMorph(M('まばたき'), blinkVal);

  // 姿势自带的"神态"（趴着：眼皮半垂）：平滑混入；眨眼时取两者里更大的那个
  const wantMorphs = (POSTURES[postureTarget] || POSTURES.stand).morphs || null;
  const morphKeys = new Set([...Object.keys(POSTURE_MORPH), ...Object.keys(wantMorphs || {})]);
  for (const k of morphKeys) {
    const target = Number(wantMorphs?.[k] || 0);
    POSTURE_MORPH[k] = (POSTURE_MORPH[k] || 0) + (target - (POSTURE_MORPH[k] || 0)) * Math.min(1, dt * 2);
    if (POSTURE_MORPH[k] < 0.002) { delete POSTURE_MORPH[k]; continue; }
    if (k === 'まばたき') setMorph(k, Math.max(POSTURE_MORPH[k], blinkVal));
    else setMorph(k, POSTURE_MORPH[k]);
  }

  // 视线（2026-11-15 重写）：优先级
  //   侧身倚靠按住 > 困（下沉） > 坐姿（镜头偏置 + 一半跟随鼠标） > 摸头（温柔垂眸） > 打字/悬停（看镜头）
  //   > 跟随全局鼠标 > 随机游移。
  // ⚠️ 侧身倚靠时按住视线（要纯侧脸，一东张西望就会"转头看镜头"——用户要求）。
  const quietNow = postureTarget === 'lie' || postureTarget === 'lieL';
  const g = cursorGaze();                      // null = 没有新鲜的鼠标数据
  if (quietNow) {
    state.lookTargetX = 0;
    state.lookTargetY = 0;
    state.lookNext = t + 1;
  } else if (drowsy.on) {
    // 困：眼神慢慢往下沉，跟着身体微微飘
    state.lookTargetX = Math.sin(t * 0.31) * 0.12;
    state.lookTargetY = 0.32 + Math.sin(t * 0.47) * 0.06;
    state.lookNext = t + 1.2;
  } else if (postureTarget === 'sit') {
    // 直视镜头的校准偏置保留（"零位视线"偏她自己的右，镜头在她胸口高度——见下），
    // 鼠标在动时用一半幅度跟着：坐着陪你，眼神仍跟着你手边的内容。
    state.lookTargetX = CAM_LOOK.x + (g ? g.x * 0.5 : 0);
    state.lookTargetY = CAM_LOOK.y + (g ? g.y * 0.5 : 0);
    state.lookNext = t + 1;
  } else if (headpatFrame?.softGaze) {
    state.lookTargetX = CAM_LOOK.x;
    state.lookTargetY = CAM_LOOK.y + 0.14;
    state.lookNext = t + 0.6;
  } else if (state.composerOpen || lastInteractive) {
    // 打字 / 光标悬停在她身上：看着你（镜头方向）
    state.lookTargetX = CAM_LOOK.x;
    state.lookTargetY = CAM_LOOK.y;
    state.lookNext = t + 1;
  } else if (g) {
    // 跟随全局鼠标（主线路）
    state.lookTargetX = g.x;
    state.lookTargetY = g.y;
    if (t > state.lookNext) state.lookNext = t + 0.5;   // 数据断了半秒后自然滑回游移
  } else if (t > state.lookNext) {
    // 游移：几秒换一个目标，带一点微眼跳（换目标时带一点随机小抖动，更像真人扫视）
    state.lookTargetX = (Math.random() * 2 - 1) * 0.65 + (Math.random() - 0.5) * 0.12;
    state.lookTargetY = (Math.random() * 2 - 1) * 0.45 + (Math.random() - 0.5) * 0.08;
    state.lookNext = t + 1.8 + Math.random() * 3.4;
  }
  state.lookX += (state.lookTargetX - state.lookX) * Math.min(1, dt * 2.2);
  state.lookY += (state.lookTargetY - state.lookY) * Math.min(1, dt * 2.2);
  setMorph(M('left'), Math.max(0, -state.lookX) * 0.7);
  setMorph(M('right'), Math.max(0, state.lookX) * 0.7);
  setMorph(M('up'), Math.max(0, -state.lookY) * 0.7);
  setMorph(M('down'), Math.max(0, state.lookY) * 0.7);

  // 嘴型：有声音时按音频驱动；没声音（纯文字）时用元音轮转兜底
  const speaking = performance.now() / 1000 < state.speakingUntil;
  for (const v of ['あ', 'い', 'う', 'え', 'お']) setMorph(v, 0);
  setMorph(M('口'), 0);
  if (voicePlaying) {
    mouthTarget = sampleMouth();
    mouthValue += (mouthTarget - mouthValue) * Math.min(1, dt * 20);
    setMorph(M('口'), mouthValue);
    setMorph(M('あ'), mouthValue * 0.55);
    setMorph(M('い'), mouthValue * 0.18);
  } else if (speaking) {
    mouthValue = 0;
    const nowMs = performance.now();
    if (nowMs > state.speakNext) {
      state.speakNext = nowMs + 80 + Math.random() * 90;
      state.speakVowel = ['あ', 'い', 'う', 'え', 'お'][Math.floor(Math.random() * 5)];
      state.speakValue = 0.35 + Math.random() * 0.5;
    }
    if (state.speakVowel) setMorph(state.speakVowel, state.speakValue);
    setMorph(M('口'), state.speakValue * 0.4);
  } else {
    mouthValue = 0;
  }

  // 情绪表情（综合回复情绪、摸头互动与基础笑意）
  const laughPhase = pmot.name === 'softLaugh' ? pmot.t / PMOTIONS.softLaugh.dur : 0;
  const handSmile = 0.68 * smoothstep(Math.min(1, laughPhase / 0.32))
    * smoothstep(Math.min(1, (1 - laughPhase) / 0.32));
  const combinedSurprise = cheekFrame?.isActive
    ? 0
    : Math.max(state.surprise, (emotionFrame?.surprise || 0) * emotionWeight, headpatFrame?.surprise || 0);
  const mood = combinedSurprise > 0.35
    ? 0
    : Math.max(state.smile, handSmile, (emotionFrame?.smile || 0) * emotionWeight, headpatFrame?.smile || 0);
  const combinedEyeSmile = combinedSurprise > 0.35
    ? 0
    : Math.max(mood * 0.75, (emotionFrame?.eyeSmile || 0) * emotionWeight, headpatFrame?.eyeSmile || 0);
  const combinedBlush = Math.max(mood * 0.35, (emotionFrame?.blush || 0) * emotionWeight, headpatFrame?.blush || 0);
  const eyeSmileInstant = !!cheekProfile?.instantMorphs?.includes('eyeSmile');
  const activeMouthSpeaking = voicePlaying || speaking;
  setMorph(M('にこり'), cheekFrame?.isActive ? 0 : mood);
  setMorph(M('笑い'), cheekFrame?.isActive ? 0 : (eyeSmileInstant ? (combinedEyeSmile >= 0.75 ? 1 : 0) : combinedEyeSmile));
  setMorph(M('照れ'), cheekFrame?.isActive ? 0 : combinedBlush);
  setMorph(M('びっくり'), combinedSurprise);
  setMorph(M('笑い目'), cheekFrame?.isActive ? 0 : Math.max(mood * 0.5, combinedEyeSmile * 0.65));

  if (!cheekFrame?.isActive) {
    const desiredExtras = {};
    if (emotionWeight > 0.001) {
      for (const [k, v] of Object.entries(emotionFrame?.extraMorphs || {})) {
        const scaled = v * emotionWeight;
        if (scaled <= 0.001) continue;
        for (const target of resolveEmotionMorphTargets(k)) {
          desiredExtras[target] = Math.max(desiredExtras[target] || 0, scaled);
        }
      }
    }
    for (const [k, v] of Object.entries(headpatFrame?.extraMorphs || {})) {
      if (v <= 0.001) continue;
      for (const target of resolveEmotionMorphTargets(k)) {
        desiredExtras[target] = Math.max(desiredExtras[target] || 0, v);
      }
    }
    for (const oldName of emotionOwnedMorphs) {
      if (!(oldName in desiredExtras)) {
        if ((!activeMouthSpeaking || !SPEAKING_LIP_MORPHS.has(oldName)) && !cheekOwnedMorphs.has(oldName)) {
          setMorph(oldName, 0);
        }
        emotionOwnedMorphs.delete(oldName);
      }
    }
    for (const [pmxName, val] of Object.entries(desiredExtras)) {
      if (managedSymMorphs.has(pmxName)) continue;
      if (activeMouthSpeaking && SPEAKING_LIP_MORPHS.has(pmxName)) continue;
      setMorph(pmxName, val);
      emotionOwnedMorphs.add(pmxName);
    }
  } else if (emotionOwnedMorphs.size > 0) {
    for (const oldName of emotionOwnedMorphs) {
      if ((!activeMouthSpeaking || !SPEAKING_LIP_MORPHS.has(oldName)) && !cheekOwnedMorphs.has(oldName)) {
        setMorph(oldName, 0);
      }
    }
    emotionOwnedMorphs.clear();
  }

  if (cheekFrame?.isActive) {
    const nextMorphs = cheekFrame.pmxMorphs || {};
    for (const oldName of cheekOwnedMorphs) {
      if (!(oldName in nextMorphs)) {
        if (!activeMouthSpeaking || !SPEAKING_LIP_MORPHS.has(oldName)) setMorph(oldName, 0);
        cheekOwnedMorphs.delete(oldName);
      }
    }
    for (const [pmxName, val] of Object.entries(nextMorphs)) {
      if (managedSymMorphs.has(pmxName)) continue;
      if (activeMouthSpeaking && SPEAKING_LIP_MORPHS.has(pmxName)) continue;
      setMorph(pmxName, val);
      cheekOwnedMorphs.add(pmxName);
    }
  } else if (cheekOwnedMorphs.size > 0) {
    for (const oldName of cheekOwnedMorphs) {
      if (!activeMouthSpeaking || !SPEAKING_LIP_MORPHS.has(oldName)) setMorph(oldName, 0);
    }
    cheekOwnedMorphs.clear();
  }

  const symRes = cheekGesture?.setSymbol?.(cheekFrame?.symbol || null);
  for (const name of managedSymMorphs) {
    setMorph(name, name === symRes?.activeMorphName || name === symRes?.activeSpotMorph ? 1 : 0);
  }
  cheekGesture?.setBlush?.(cheekFrame?.blush || null);
  if (cheekFrame) {
    if (cheekFrame.sfxEvents?.length) cheekSfx.handleEvents(cheekFrame.sfxEvents);
    cheekSfx.updateContinuous(cheekFrame.sfxContinuous, dt);
  }

  state.surprise = Math.max(0, state.surprise - dt * 1.6);
  state.jump = Math.max(0, state.jump - dt * bodyHeight * 0.06);
  state.wave = Math.max(0, state.wave - dt * 1.2);
}

function say(text, seconds = 5) {
  bubbleEl.textContent = text;
  bubbleEl.classList.add('show');
  state.bubbleUntil = performance.now() / 1000 + seconds;
}

// ── 投喂（2026-10-11）：食物从鼠标处飞到她嘴边 → 她嚼一嚼 → 顺手告诉她 ──
// 计数只记在桌宠这台机（localStorage 按天重置），当"玩"的彩头。
function headScreenPos() {
  const b = bones['頭'] || bones['首'];
  if (!b) return { x: window.innerWidth / 2, y: window.innerHeight * 0.22 };
  const V = new THREE.Vector3();
  b.getWorldPosition(V);
  V.project(camera);
  const w = window.innerWidth;
  const h = window.innerHeight;
  return { x: (V.x * 0.5 + 0.5) * w, y: (-V.y * 0.5 + 0.5) * h + h * 0.035 };
}

function flyFood(emoji, from, dur = 0.65) {
  return new Promise((resolve) => {
    const el = document.createElement('div');
    el.textContent = emoji;
    el.style.cssText = 'position:fixed;left:0;top:0;font-size:36px;line-height:1;'
      + 'pointer-events:none;z-index:9999;filter:drop-shadow(0 4px 8px rgba(0,0,0,.35));';
    document.body.appendChild(el);
    const to = headScreenPos();
    const x0 = from?.x ?? window.innerWidth * 0.62;
    const y0 = from?.y ?? window.innerHeight * 0.82;
    const cx = (x0 + to.x) / 2 + 40;                 // 一点弧线，别直愣愣飞
    const cy = Math.min(y0, to.y) - 90;
    const t0 = performance.now();
    const step = () => {
      const p = Math.min(1, (performance.now() - t0) / (dur * 1000));
      const e = p * p * (3 - 2 * p);
      const x = (1 - e) * (1 - e) * x0 + 2 * (1 - e) * e * cx + e * e * to.x;
      const y = (1 - e) * (1 - e) * y0 + 2 * (1 - e) * e * cy + e * e * to.y;
      el.style.transform = `translate(${(x - 18).toFixed(1)}px, ${(y - 18).toFixed(1)}px) scale(${(1 - 0.25 * e).toFixed(3)})`;
      if (p < 1) requestAnimationFrame(step);
      else { el.remove(); resolve(); }
    };
    requestAnimationFrame(step);
  });
}

async function feedHer(kind, fromX, fromY) {
  if (feed.active || feed.flying) return;
  const keys = Object.keys(FOODS);
  const key = (kind === 'random' || !FOODS[kind]) ? keys[Math.floor(Math.random() * keys.length)] : kind;
  const food = FOODS[key];
  feed.flying = true;
  feedCountToday += 1;
  try { localStorage.setItem('feedCount', String(feedCountToday)); } catch { /* 忽略 */ }
  const suffix = feedCountToday >= 2 ? `（今天第 ${feedCountToday} 次）` : '';
  await flyFood(food.emoji, {
    x: Number.isFinite(fromX) ? fromX : undefined,
    y: Number.isFinite(fromY) ? fromY : undefined,
  });
  feed.flying = false;
  feed.active = true;
  feed.t = 0;
  state.jump = Math.max(state.jump, bodyHeight * 0.015);
  say(`你：（投喂）${food.name}${suffix}`, 2.5);
  sendText(`（投喂）主人喂你吃了${food.name}`, `你：（投喂）${food.name}${suffix}`);
}

function projectBodyLandmarks() {
  if (!mesh || !bones['頭'] || !bones['首']) return null;
  const headPos = new THREE.Vector3();
  const neckPos = new THREE.Vector3();
  bones['頭'].getWorldPosition(headPos);
  bones['首'].getWorldPosition(neckPos);
  const headSpan = Math.max(0.7, headPos.y - neckPos.y);
  const crownPos = headPos.clone().add(new THREE.Vector3(0, headSpan * 1.95, 0));

  const toScreen = (v) => {
    const p = v.clone().project(camera);
    return {
      x: (p.x * 0.5 + 0.5) * window.innerWidth,
      y: (-p.y * 0.5 + 0.5) * window.innerHeight,
    };
  };
  const crownScr = toScreen(crownPos);
  const headScr = toScreen(headPos);
  const neckScr = toScreen(neckPos);
  return {
    crownY: crownScr.y,
    headY: headScr.y,
    neckY: neckScr.y,
    centerX: headScr.x,
  };
}

function spawnHeadpatSparkle(x, y) {
  if (activeSparkleCount >= 6 || !Number.isFinite(x) || !Number.isFinite(y)) return;
  const glyphs = ['♡', '✦', '♪'];
  const el = document.createElement('span');
  el.className = 'pet-sparkle';
  el.textContent = glyphs[Math.floor(Math.random() * glyphs.length)];
  const jx = (Math.random() - 0.5) * 26;
  const jy = (Math.random() - 0.5) * 14;
  el.style.left = `${Math.round(x + jx)}px`;
  el.style.top = `${Math.round(y + jy)}px`;
  el.style.setProperty('--dx', `${Math.round((Math.random() - 0.5) * 28)}px`);
  activeSparkleCount += 1;
  document.body.appendChild(el);
  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    activeSparkleCount = Math.max(0, activeSparkleCount - 1);
    el.remove();
  };
  el.addEventListener('animationend', cleanup, { once: true });
  setTimeout(cleanup, 1300);
}

function playHeadpatSoftSound(kind = 'pat') {
  if (cheekSfx.isMuted()) return;
  try {
    const ctx = ensureAudio();
    if (ctx.state === 'suspended') void ctx.resume().catch(() => {});
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    if (kind === 'satisfied') {
      osc.frequency.setValueAtTime(587, now);
      osc.frequency.exponentialRampToValueAtTime(784, now + 0.15);
      gain.gain.setValueAtTime(0.001, now);
      gain.gain.linearRampToValueAtTime(0.026, now + 0.03);
      gain.gain.exponentialRampToValueAtTime(0.0005, now + 0.18);
      osc.connect(gain).connect(playbackGain);
      osc.start(now);
      osc.stop(now + 0.19);
    } else {
      osc.frequency.setValueAtTime(520, now);
      osc.frequency.exponentialRampToValueAtTime(660, now + 0.08);
      gain.gain.setValueAtTime(0.001, now);
      gain.gain.linearRampToValueAtTime(0.02, now + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0005, now + 0.10);
      osc.connect(gain).connect(playbackGain);
      osc.start(now);
      osc.stop(now + 0.11);
    }
  } catch { /* 音频未就绪则静默跳过 */ }
}

function triggerReplyEmotion(text, speakingSec = 3) {
  const canPlayMotion =
    cheekMode === 'off' &&
    !lastCheekFrame?.isActive &&
    !lastHeadpatFrame?.petting &&
    !motionPlaying &&
    behavior.mode !== 'walking' &&
    !feed.active;
  const res = replyEmotion.trigger(text, { now: performance.now(), speakingSec, allowMotion: canPlayMotion });
  if (res.motion && canPlayMotion) {
    playProcedural(res.motion, false);
  }
  return res;
}

function speakDailyLine(kind, durationSec = 3.6) {
  const line = pickRoleReactionLine(formKey, kind, Math.random, lastDailyLine);
  lastDailyLine = line;
  say(line, durationSec);
  return line;
}

function onPoke(region = 'body', pt = null) {
  if (region === 'crown') {
    const tap = headpatEngine.tapCrown({ now: performance.now() });
    const lm = projectBodyLandmarks();
    const sx = pt?.x ?? lm?.centerX ?? window.innerWidth * 0.5;
    const sy = pt?.y ?? (lm ? (lm.crownY + lm.headY) * 0.5 : window.innerHeight * 0.22);
    if (tap.emitSparkle) spawnHeadpatSparkle(sx, sy - 10);
    playHeadpatSoftSound('pat');
    if (tap.shouldSpeak) speakDailyLine('tap_crown', 3.4);
    return;
  }
  if (region === 'face') {
    state.surprise = 0.45;
    if (Math.random() < 0.65) speakDailyLine('tap_face', 3.6);
    return;
  }
  state.surprise = 0.75;
  if (Math.random() < 0.55) speakDailyLine('tap_body', 3.8);
}

// ── 接入她的大脑 ───────────────────────────────────────────────────
const composer = document.getElementById('composer');
const input = document.getElementById('input');
const sendBtn = document.getElementById('sendBtn');
const micBtn = document.getElementById('micBtn');
const closeComposerBtn = document.getElementById('closeComposerBtn');
const chatDrawer = document.getElementById('chatDrawer');
const chatList = document.getElementById('chatList');
const chatHistoryBtn = document.getElementById('chatHistoryBtn');
const chatHistoryBadge = document.getElementById('chatHistoryBadge');
const chatClearBtn = document.getElementById('chatClearBtn');
const chatDrawerCloseBtn = document.getElementById('chatDrawerCloseBtn');
const attachBar = document.getElementById('attachBar');
const imgBtn = document.getElementById('imgBtn');
const imgInput = document.getElementById('imgInput');
const dropOverlay = document.getElementById('dropOverlay');
const dropOverlayText = document.getElementById('dropOverlayText');
const timerPill = document.getElementById('timerPill');
const timerText = document.getElementById('timerText');
const timerStopBtn = document.getElementById('timerStopBtn');
const attachQueue = createAttachmentQueue();
const retryPayloads = new Map();
const companionTimer = createCompanionTimer({
  storage: (() => { try { return window.localStorage; } catch { return null; } })(),
  storageKey: `denia.companionTimer.${PET_ID}`,
});
let currentBackendMode = 'standalone';
let activeStreamId = null;
let streamingReplyText = '';
let streamEarlyEmotionFired = false;
let lastStreamUiAt = 0;
let lastReportedTimerSig = '';
let dragDepth = 0;
const chatStore = createChatStore({
  storage: (() => { try { return window.localStorage; } catch { return null; } })(),
  storageKey: `denia.chatHistory.${PET_ID}`,
  onEvict(evicted) {
    for (const item of evicted) retryPayloads.delete(item.id);
  },
});
function pruneRetryPayloads() {
  if (!retryPayloads.size) return;
  const activeIds = new Set(chatStore.getItems().map((x) => x.id));
  for (const id of retryPayloads.keys()) {
    if (!activeIds.has(id)) retryPayloads.delete(id);
  }
}
let lastSeenTs = 0;
let polling = false;

function renderAttachBar() {
  if (!attachBar) return;
  const items = attachQueue.list();
  attachBar.replaceChildren();
  attachBar.hidden = items.length === 0;
  for (const item of items) {
    const box = document.createElement('div');
    box.className = 'attach-thumb';
    const img = document.createElement('img');
    img.src = item.dataUrl;
    img.alt = item.name || '待发送图片';
    const rm = document.createElement('button');
    rm.className = 'attach-remove';
    rm.type = 'button';
    rm.title = '移除图片';
    rm.textContent = '×';
    rm.addEventListener('click', () => {
      attachQueue.remove(item.id);
      renderAttachBar();
      invalidateHitTest?.();
    });
    box.append(img, rm);
    attachBar.appendChild(box);
  }
  invalidateHitTest?.();
}

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(reader.error || new Error('读取图片失败'));
    reader.readAsDataURL(file);
  });
}

async function compressImageFileToDataUrl(file) {
  return compressImageFile(file, { readFileAsDataUrl });
}

async function attachImageFiles(fileList) {
  const files = Array.from(fileList || []).filter((f) => isAcceptedImageFile(f));
  if (!files.length) {
    say('只支持 PNG / JPG / WebP / GIF 图片哦。', 3);
    return 0;
  }
  let added = 0;
  for (const file of files) {
    if (attachQueue.count() >= 3) {
      say('一次最多附带 3 张图片哦～', 3);
      break;
    }
    try {
      const dataUrl = await compressImageFileToDataUrl(file);
      const res = attachQueue.add({ dataUrl, name: file.name || 'image.jpg' });
      if (res.ok) added += 1;
      else if (res.reason === 'full') {
        say('一次最多附带 3 张图片哦～', 3);
        break;
      }
    } catch {
      say('有张图片没读出来，换一张试试吧。', 3);
    }
  }
  renderAttachBar();
  return added;
}

function autoResizeInput() {
  if (!input) return;
  input.style.height = 'auto';
  input.style.height = `${Math.min(84, Math.max(22, input.scrollHeight))}px`;
}

function updateHistoryBadge(count) {
  if (!chatHistoryBadge) return;
  chatHistoryBadge.textContent = String(count);
  chatHistoryBadge.hidden = count <= 0;
}

function renderChatDrawer() {
  const items = chatStore.getItems();
  updateHistoryBadge(items.length);
  if (!chatList) return;
  chatList.replaceChildren();
  if (!items.length && !sending) {
    const empty = document.createElement('div');
    empty.className = 'chat-empty';
    empty.textContent = `还没有对话记录，和${currentRoleName}聊两句吧～`;
    chatList.appendChild(empty);
    return;
  }
  for (const item of items) {
    const row = document.createElement('div');
    row.className = `chat-msg ${item.role}`;
    row.textContent = item.text;
    const hasRetryPayload = retryPayloads.has(item.id);
    if (item.role === 'error' && (item.retryText || hasRetryPayload)) {
      row.classList.add('retryable');
      row.title = '点击重发这条消息';
      const tip = document.createElement('span');
      tip.className = 'chat-retry-tip';
      tip.textContent = '点击重发';
      row.appendChild(tip);
      row.addEventListener('click', () => {
        if (!sending) {
          const payload = retryPayloads.get(item.id);
          if (payload) sendText(payload.text, undefined, payload.images);
          else sendText(item.retryText);
        }
      });
    }
    chatList.appendChild(row);
  }
  if (sending) {
    if (streamingReplyText) {
      const live = document.createElement('div');
      live.className = 'chat-msg pet streaming';
      live.textContent = streamingReplyText;
      chatList.appendChild(live);
    } else {
      const thinking = document.createElement('div');
      thinking.className = 'chat-thinking';
      thinking.setAttribute('aria-label', `${currentRoleName}正在想`);
      thinking.append(document.createElement('i'), document.createElement('i'), document.createElement('i'));
      chatList.appendChild(thinking);
    }
  }
  if (chatDrawer && !chatDrawer.hidden) {
    chatList.scrollTop = chatList.scrollHeight;
  }
}

function toggleChatDrawer(force) {
  if (!chatDrawer) return false;
  const open = typeof force === 'boolean' ? force : chatDrawer.hidden;
  chatDrawer.hidden = !open;
  chatHistoryBtn?.classList.toggle('active', open);
  chatHistoryBtn?.setAttribute('aria-expanded', String(open));
  if (open) renderChatDrawer();
  if (typeof invalidateHitTest === 'function') invalidateHitTest();
  return open;
}

function applyRoleUiTheme(key = formKey) {
  const meta = applyRoleCssVars(key);
  updateSendButton();
  renderChatDrawer();
  return meta;
}

function openComposer() {
  cancelFreeActivity();
  state.composerOpen = true;
  document.body.classList.add('chat');
  hoverCtl?.force(false);
  sizeCtlShow?.(false);
  autoResizeInput();
  renderChatDrawer();
  invalidateHitTest?.();
  input.focus();
}

function closeComposer() {
  state.composerOpen = false;
  document.body.classList.remove('chat');
  if (chatDrawer) {
    chatDrawer.hidden = true;
    chatHistoryBtn?.classList.remove('active');
    chatHistoryBtn?.setAttribute('aria-expanded', 'false');
  }
  input.blur();
  lastInteractive = null;          // 让像素判定重新接管
  invalidateHitTest?.();
  if (rec.active) stopListening();  // 收起输入条时别把录音丢在半路
}

function speakFor(text, msPerChar = 130) {
  const ms = Math.min(12000, Math.max(900, text.length * msPerChar));
  state.speakingUntil = performance.now() / 1000 + ms / 1000;
}

// ── 她的声音 + 口型 ────────────────────────────────────────────────
let audioCtx = null;
let playbackGain = null;
let playbackVolume = 100;
try {
  const saved = localStorage.getItem('denia.playbackVolume');
  if (saved !== null && Number.isFinite(Number(saved))) playbackVolume = Math.max(0, Math.min(100, Number(saved)));
} catch { /* 使用默认音量 */ }
let analyser = null;
let analyserBuf = null;
let voicePlaying = false;
let mouthTarget = 0;
let mouthValue = 0;
let audioLevel = 0;              // 当前语音能量（0~1），手势幅度跟着它走
let currentAudio = null;          // 正在播的那一条
let audioPlayingCount = 0;        // 同时播放的条数（必须恒 ≤ 1）
window.__overlapPeak = 0;

function ensureAudio() {
  if (audioCtx) return audioCtx;
  const Ctx = window.AudioContext || window.webkitAudioContext;
  audioCtx = new Ctx();
  analyser = audioCtx.createAnalyser();
  analyser.fftSize = 512;
  analyser.smoothingTimeConstant = 0.6;
  analyserBuf = new Uint8Array(analyser.fftSize);
  playbackGain = audioCtx.createGain();
  playbackGain.gain.value = playbackVolume / 100;
  analyser.connect(playbackGain);
  playbackGain.connect(audioCtx.destination);
  return audioCtx;
}

/** 台词里那些（动作）【旁白】不该念出来 */
function cleanForSpeech(text) {
  return String(text || '')
    .replace(/（[^）]*）/g, ' ')
    .replace(/\([^)]*\)/g, ' ')
    .replace(/【[^】]*】/g, ' ')
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/[*_`#>]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const lilyLines = {
  opening: ['023-入队·一.wav', '025-入队·三.wav', '029-突破·四.wav', '021-自我介绍.wav'],
  activity: [],
};
let roleVoiceEnabled = true;
let roleVoiceEpoch = 0;
function stopRoleVoice() {
  roleVoiceEpoch++;
  if (currentAudio?.roleLine) currentAudio.__retire(true);
}
window.pet?.onRoleVoice?.(({ enabled, form }) => {
  if (form !== formKey) return;
  roleVoiceEnabled = enabled;
  if (!enabled) stopRoleVoice();
});
function playLilyLine(kind) {
  const pool = lilyLines[kind];
  if (!roleVoiceEnabled || !lilyForm || !pool.length || voicePlaying || speech.pumping || speech.queue.length) return;
  const label = pool[Math.floor(Math.random() * pool.length)];
  const root = viaProtocol ? 'denia://audio/' : '/audio/';
  return playHerVoice('', { url: root + 'voice/lily/' + encodeURIComponent(label), label });
}

async function playHerVoice(text, roleLine = null) {
  const line = cleanForSpeech(text);
  if (!line && !roleLine) return false;
  const epoch = roleVoiceEpoch;
  try {
    const r = roleLine || await window.pet.voice(line);
    if ((!roleLine && !r?.ok) || !r.url) { window.__voiceError = r?.error || '合成失败'; return false; }
    ensureAudio();
    if (audioCtx.state === 'suspended') await audioCtx.resume();
    const buf = await (await fetch(r.url)).arrayBuffer();
    if (roleLine && (epoch !== roleVoiceEpoch || !roleVoiceEnabled || !lilyForm || currentAudio || speech.pumping)) return false;
    const blobUrl = URL.createObjectURL(new Blob([buf], { type: roleLine ? 'audio/wav' : 'audio/mpeg' }));

    const audio = new Audio();
    audio.roleLine = !!roleLine;
    audio.src = blobUrl;
    const src = audioCtx.createMediaElementSource(audio);
    src.connect(analyser);
    let counted = false;
    let retired = false;

    // 收尾一个音频实例。**必须幂等**，因为有三条路都会走到这里：
    //   1) 正常播完 ended
    //   2) 被下一条顶掉（下面那个 pause 兜底）
    //   3) play() 被拒 / 解码失败 error
    //
    // 2026-10-15 修：以前**只有 ended 一条路**做收尾。于是——
    //   - 被顶掉的旧音频永远不触发 ended → audioPlayingCount 只加不减、blobUrl 不回收；
    //   - 更糟的是：若旧音频被顶掉、而新音频 play() 又失败，voicePlaying 就永久停在 true，
    //     pumpSpeech 的 `if (voicePlaying || …) return;` 会把整个说话队列彻底卡死 —— 她再也不出声。
    // advanceQueue：是否推进队列（被顶掉/失败时也要推进，否则队列停摆）。
    const retire = (advanceQueue) => {
      if (retired) return;
      retired = true;
      audio.pause();
      if (counted) { counted = false; audioPlayingCount = Math.max(0, audioPlayingCount - 1); window.__activeAudio = audioPlayingCount; }
      if (currentAudio === audio) currentAudio = null;
      voicePlaying = false;
      mouthTarget = 0;
      try { src.disconnect(); } catch { /* ignore */ }
      try { URL.revokeObjectURL(blobUrl); } catch { /* ignore */ }
      if (advanceQueue && onSpeechDone) onSpeechDone();
    };
    audio.__retire = retire;   // 供"顶掉旧音频"那条路调用

    // 兜底：万一还有漏网的旧音频，**完整收尾**掉，保证同一时刻只有一条在响
    if (currentAudio) {
      if (typeof currentAudio.__retire === 'function') currentAudio.__retire(true);
      else { try { currentAudio.pause(); } catch { /* ignore */ } }
    }
    currentAudio = audio;
    audio.addEventListener('play', () => {
      if (counted) return;
      counted = true;
      audioPlayingCount++;
      window.__activeAudio = audioPlayingCount;
      window.__overlapPeak = Math.max(window.__overlapPeak, audioPlayingCount);
    });
    audio.addEventListener('ended', () => retire(true));
    audio.addEventListener('error', () => { window.__voiceError = '音频解码失败'; retire(true); });
    try {
      await audio.play();
    } catch (e) {
      retire(true);          // ← 关键补：播不了也必须收尾，否则 voicePlaying 永久卡在 true
      throw e;
    }
    if (retired) return false;
    voicePlaying = true;
    window.__voicePlaying = true;
    window.__lastVoice = { url: r.url, ms: r.ms, label: r.label };
    return true;
  } catch (err) {
    window.__voiceError = String(err?.message || err);
    return false;
  }
}

// ── 说话队列：一次只播一句，重复的不播第二遍 ───────────────────────
const speech = { queue: [], spokenTs: 0, playingKey: '', started: 0, skipped: 0, pumping: false };
window.__speech = speech;
let onSpeechDone = null;
const recentlySpoken = new Map();   // 文本 -> 说完的时间（防同句复读）
const speechLog = [];               // 诊断：每一次入队/被跳过都留痕
speech.log = speechLog;
function noteSpeak(kind, text, extra = '') {
  speechLog.push(`${kind}|${String(text || '').slice(0, 18)}|${extra}`);
  if (speechLog.length > 60) speechLog.shift();
}

const normKey = (t) => String(t || '').replace(/[\s，。、！？~…,.!?]/g, '');

function enqueueSpeech(text, ts = 0) {
  const line = String(text || '').trim();
  if (!line) return;
  const key = normKey(line);
  if (!key) return;
  // 有消息时间戳就以它为准（同一句在她那边只算一条）；
  // 没有时间戳时才用 60 秒文本去重兜底 —— 否则"轮询先念了、发送路径后到"会把话吃掉。
  const lastAt = recentlySpoken.get(key) || 0;
  if (ts) {
    if (ts <= speech.spokenTs) { speech.skipped++; noteSpeak('skip-ts', line, `ts=${ts} spokenTs=${speech.spokenTs}`); return; }   // 这条消息已经说过了
    speech.spokenTs = ts;
  } else if (performance.now() - lastAt < 20000) {
    speech.skipped++;
    noteSpeak('skip-ttl', line, `lastAt=${Math.round(lastAt)}`);
    return;
  }
  if (speech.playingKey === key) { speech.skipped++; noteSpeak('skip-playing', line); return; }  // 正在说的就是这句
  if (speech.queue.some((q) => q.key === key)) { speech.skipped++; noteSpeak('skip-queued', line); return; }
  noteSpeak('enqueue', line, `ts=${ts}`);
  window.__speech = speech;
  speech.queue.push({ key, line });
  while (speech.queue.length > 3) speech.queue.shift();   // 别积压太多
  pumpSpeech();
}

async function pumpSpeech() {
  if (speech.pumping) return;                     // ⚠️ 同步锁：必须在上任何 await 之前就占住
  if (voicePlaying || !speech.queue.length) return;
  speech.pumping = true;
  const item = speech.queue.shift();
  try {
  speech.playingKey = item.key;
  speech.started++;
  noteSpeak('start', item.line);
    recentlySpoken.set(item.key, performance.now());
    say(item.line, Math.min(20, 4 + item.line.length / 18));   // 气泡和声音同时起
    speakFor(item.line);
    triggerReplyEmotion(item.line, Math.min(12, Math.max(2.5, item.line.length * 0.13)));
    const ok = await playHerVoice(item.line);
    if (!ok) speech.playingKey = '';
  } finally {
    speech.pumping = false;
  }
  if (!voicePlaying && speech.queue.length) pumpSpeech();
}

onSpeechDone = () => {
  if (speech.playingKey) recentlySpoken.set(speech.playingKey, performance.now());
  speech.playingKey = '';
  setTimeout(pumpSpeech, 150);
};

function sampleMouth() {
  if (!analyser) return 0;
  analyser.getByteTimeDomainData(analyserBuf);
  let sum = 0;
  for (let i = 0; i < analyserBuf.length; i++) {
    const x = (analyserBuf[i] - 128) / 128;
    sum += x * x;
  }
  const rms = Math.sqrt(sum / analyserBuf.length);
  return Math.max(0, Math.min(1, rms * 4.6));
}

// ── 说话时的肢体语言（手势层）─────────────────────────────────────
// 思路：不播固定动作，而是"每 1~2.5 秒挑一个小手势"，
//      幅度跟着当前语音能量走，进出用缓动包络 —— 所以每句话都不一样、还跟声音同步。
//   ⚠️ 只用安全的旋转轴：手臂的 z 会把裙子拽变形，手势一律走 x / 头颈走 x·z。
const smoothstep = (t) => t * t * (3 - 2 * t);
const GESTURES = [
  // 点头
  (p, env, k) => ({ 首: { x: Math.sin(p * Math.PI * 2) * 0.20 * k * env }, 頭: { x: Math.sin(p * Math.PI * 2) * 0.13 * k * env } }),
  // 歪头听你说
  (p, env, k) => ({ 首: { z: Math.sin(p * Math.PI) * 0.26 * k * env }, 頭: { z: Math.sin(p * Math.PI) * 0.16 * k * env } }),
  // 抬起一只手比划（用"肩 + 肘"的小幅 z，正面看得见又不会拽裙子）
  (p, env, k) => {
    const w = Math.sin(p * Math.PI);
    return {
      右肩: { z: -0.30 * w * env * k },
      右腕: { z: -0.20 * w * env * k, x: -0.26 * w * env * k },
      右ひじ: { z: 0.78 * w * env * k, x: 0.16 * w * env * k },
      上半身: { z: -0.04 * w * env * k, y: -0.04 * w * env * k },
      首: { y: 0.05 * w * env * k },
    };
  },
  // 两只手一起（摊手/比划）
  (p, env, k) => {
    const w = Math.sin(p * Math.PI);
    return {
      左肩: { z: 0.28 * w * env * k }, 右肩: { z: -0.28 * w * env * k },
      左腕: { z: 0.18 * w * env * k, x: -0.10 * w * env * k },
      右腕: { z: -0.18 * w * env * k, x: -0.10 * w * env * k },
      左ひじ: { z: -0.70 * w * env * k }, 右ひじ: { z: 0.70 * w * env * k },
      上半身: { x: 0.03 * w * env * k },
    };
  },
  // 身体前倾，认真讲
  (p, env, k) => ({
    上半身: { x: 0.13 * env * k },
    上半身2: { x: 0.08 * env * k },
    首: { x: -0.09 * env * k },
  }),
  // 轻轻耸肩 + 摇头
  (p, env, k) => ({
    左肩: { z: 0.14 * env * k },
    右肩: { z: -0.14 * env * k },
    首: { y: Math.sin(p * Math.PI * 2) * 0.13 * env * k },
  }),
];

const gesture = { idx: -1, t: 0, dur: 1.2, next: 0, weight: 0, target: 0 };

function tickGesture(dt) {
  if (!GESTURES_ON) return null;   // 2026-10-11 用户点单：说话动作整套停用（?gestures=1 可恢复）
  // 说话（有声音）或有台词气泡时都算"在讲话"，这时候才比划
  const now = performance.now() / 1000;
  const speaking = voicePlaying || now < state.speakingUntil || now < state.bubbleUntil;
  gesture.target = speaking ? 1 : 0;
  gesture.weight += (gesture.target - gesture.weight) * Math.min(1, dt * 3.2);   // 平滑进出
  if (gesture.weight < 0.01) { gesture.idx = -1; return null; }
  if (gesture.locked) {                      // 调试用：锁住某个手势
    gesture.t += dt;
    const pl = Math.min(1, gesture.t / 1.6);
    const envL = Math.min(1, pl * 4);
    return GESTURES[gesture.idx](pl * 0.35, envL, 1);
  }
  if (gesture.idx < 0 || gesture.t > gesture.dur) {
    // 换一个手势（不连着用同一个）
    let pick = Math.floor(Math.random() * GESTURES.length);
    if (pick === gesture.idx) pick = (pick + 1 + Math.floor(Math.random() * (GESTURES.length - 1))) % GESTURES.length;
    gesture.idx = pick;
    gesture.t = 0;
    gesture.dur = 0.9 + Math.random() * 1.5;
  }
  gesture.t += dt;
  const p = Math.min(1, gesture.t / gesture.dur);
  const env = smoothstep(Math.min(1, p * 3)) * smoothstep(Math.min(1, (1 - p) * 3));  // 两头都缓
  const energy = 0.95 + audioLevel * 1.1;      // 说话大声 -> 手势明显（原来 0.65 起，几乎看不出来）
  if (voicePlaying) audioLevel = sampleMouth();
  return GESTURES[gesture.idx](p, env, energy * gesture.weight);
}

// ── 待机时的自发小动作（2026-11-15）：站着干等太久就自己动一动 ──────
// 与说话手势（GESTURES，?gestures=1 才开）互不相干。只在「站着 + 完全闲着」时触发，
// 每 100~230 秒来一次；幅度刻意保守——这模型袖子重、刚体按站姿调的，
// 大动作会把布料炸飞（见物理节的实测注释），所以只动上身/头/小幅张臂。
// ?idleact=0 整个关掉。
const IDLE_ACT_ON = params.get('idleact') !== '0';
const IDLE_ACTIONS = {
  // 扭一扭（胯+上身小幅摆，三个往复）
  wiggle: (p, env) => {
    const w = Math.sin(p * Math.PI * 3) * env;
    return { 下半身: { z: 0.045 * w }, 上半身: { z: 0.085 * w }, 首: { z: 0.05 * w } };
  },
  // 轻轻点头打拍子
  bob: (p, env) => {
    const w = Math.sin(p * Math.PI * 4) * env;
    return { 首: { x: 0.09 * w }, 頭: { x: 0.13 * w }, 上半身: { x: 0.03 * w } };
  },
  // 一小下"伸懒腰"：手臂只开到不碰裙子的幅度（对照 STANCES 里 z±0.4 都安全）
  open: (p, env) => {
    const rise = Math.sin(Math.min(1, p * 1.7) * Math.PI * 0.5);
    const fall = p < 0.62 ? 1 : Math.max(0, 1 - (p - 0.62) / 0.38);
    const w = rise * fall * env;
    return { 左腕: { z: 0.26 * w }, 右腕: { z: -0.26 * w }, 上半身: { x: -0.055 * w }, 首: { x: -0.05 * w } };
  },
};
const IDLE_ACTION_DUR = { wiggle: 2.6, bob: 2.2, open: 2.8 };
const idleAct = { kind: null, t: 0, nextAt: 55 + Math.random() * 55 };   // 首次 55~110s 后
function tickIdleAction(dt, t) {
  if (!IDLE_ACT_ON) return null;
  const busy = behavior.mode === 'walking' || motionPlaying || drowsy.on
    || postureTarget !== 'stand' || state.composerOpen || voicePlaying
    || performance.now() / 1000 < state.speakingUntil || feed.active
    || gesture.weight > 0.05 || pmot.name;
  if (idleAct.kind) {
    if (busy) { idleAct.kind = null; return null; }      // 被别的事打断就安静让开
    idleAct.t += dt;
    const dur = IDLE_ACTION_DUR[idleAct.kind];
    if (idleAct.t >= dur) {
      idleAct.kind = null;
      idleAct.nextAt = t + 100 + Math.random() * 130;
      return null;
    }
    const p = idleAct.t / dur;
    const env = smoothstep(Math.min(1, p * 3)) * smoothstep(Math.min(1, (1 - p) * 2.5));
    return IDLE_ACTIONS[idleAct.kind](p, env);
  }
  if (busy) {
    if (idleAct.nextAt < t + 20) idleAct.nextAt = t + 20;   // 忙完至少等 20s 再加戏
    return null;
  }
  if (t >= idleAct.nextAt) {
    const pool = upperBodyView
      ? ['bob', 'pm-listen', 'pm-softLaugh', 'pm-greeting', 'pm-think', 'pm-shy']
      : ['wiggle', 'bob', 'open', 'pm-greeting', 'pm-bow', 'pm-clap', 'pm-shy', 'pm-think', 'pm-headshake', 'wave-motion'];
    const pick = pool[Math.floor(Math.random() * pool.length)];
    idleAct.nextAt = t + 100 + Math.random() * 130;
    if (pick === 'wave-motion') { playMotion('wave.vmd'); return null; }   // 挥挥手（现成 VMD）
    if (pick.startsWith('pm-')) { playProcedural(pick.slice(3)); return null; }
    idleAct.kind = pick;
    idleAct.t = 0;
  }
  return null;
}

// ── 程序化动作库（2026-11-15，用户点单：仿 KK 日常动作重写，不走 VMD 文件）────────
// ① 骨骼约定（与现有姿势/手势一致，单位弧度）：上半身/首/頭 x 正=前倾点头；
//    腕 z 左+/右− 抬臂；ひじ z 左−/右+ 弯肘；x 全员正=向前。
// ② 每个动作 = { dur, label, tracks }，tracks[骨骼名] = [[t, x, y, z], ...]（t 归一化），
//    播放时按 t 平滑插值，叠加在待机层上（与手势层同一条合并路径）。
// ③ 幅度全部对照过现有安全包线（STANCES/GESTURES 已验证不会把裙子/刚体弄炸）。
// ④ 触发：托盘「程序动作」子菜单（procedural-motions.json）→ pmotion:<name>；
//    待机小动作调度也会低频随机挑一个；被戳 30% 打招呼；连线成功打招呼。
const PMOTIONS = upperBodyView ? bustMotions : {
  // 2026-11-15 v2：全部按 motion-analysis-20261115 的实测数据重写。
  // ① 真实 MMD 动作的关键帧是"线性 + 密集（3-4 帧一格）"，缓出布局负责自然感——
  //    所以插值改回线性（evalPmTrack），键位密集。
  // ② wave.vmd 实测：肩单次抬臂 0→−65.9°（41f 缓出）后 hold；**肘是挥动引擎**，
  //    以 1.0Hz 在 11.5°↔51.6° 摆动；首 y +5.7° 看手、上半身反向倾 2.9°，零滞后同步。
  // ③ idle-sway 实测振幅比：首2.86°:頭1.72°(0.6×):腕±1.72°镜像:上半身1.26°:上半身2 0.8°。
  // ④ 弧度换算：11.5°=0.20，51.6°=0.90，65.9°=1.15，5.7°=0.10，2.9°=0.05，2.86°=0.05。
  // 半身挥手：上臂靠近躯干，前臂先抬到肩旁，手腕再左右摆两下。
  greeting: {
    label: '打招呼', dur: 3.0,
    // 抬臂（缓出密集键，角度在 z 槽）→ hold 期间肘 1Hz 摆动（真实 wave 引擎）→ 收臂缓出
    tracks: {
      右腕: [[0, 0, 0, 0], [0.02, 0, 0, -0.174], [0.05, 0, 0, -0.436], [0.09, 0, 0, -0.698], [0.14, 0, 0, -0.908], [0.20, 0, 0, -1.047], [0.28, 0, 0, -1.151], [0.78, 0, 0, -1.151], [0.82, 0, 0, -0.960], [0.86, 0, 0, -0.698], [0.92, 0, 0, -0.349], [1, 0, 0, 0]],
      右ひじ: [[0, 0, 0, 0], [0.14, 0, 0, 0.20], [0.28, 0, 0, 0.20], [0.37, 0, 0, 0.90], [0.46, 0, 0, 0.20], [0.55, 0, 0, 0.90], [0.64, 0, 0, 0.20], [0.73, 0, 0, 0.90], [0.78, 0, 0, 0.45], [0.84, 0, 0, 0.20], [1, 0, 0, 0]],
      首: [[0, 0, 0, 0], [0.02, 0.06, 0.10, 0], [0.14, 0.10, 0.10, 0], [0.80, 0.10, 0.10, 0], [0.90, 0.03, 0.03, 0], [1, 0, 0, 0]],
      上半身: [[0, 0, 0, 0], [0.14, 0, 0, -0.051], [0.80, 0, 0, -0.051], [0.90, 0, 0, -0.02], [1, 0, 0, 0]],
    },
  },
  bow: {
    label: '鞠躬', dur: 2.4,
    // 缓出进 → hold → 缓出收；首/頭/双臂与上半身零滞后同步（wave.vmd 的同步原则）
    tracks: {
      上半身: [[0, 0, 0, 0], [0.08, 0.30, 0, 0], [0.14, 0.38, 0, 0], [0.22, 0.42, 0, 0], [0.55, 0.42, 0, 0], [0.62, 0.36, 0, 0], [0.70, 0.24, 0, 0], [0.80, 0.10, 0, 0], [1, 0, 0, 0]],
      首: [[0, 0, 0, 0], [0.08, 0.14, 0, 0], [0.14, 0.18, 0, 0], [0.22, 0.20, 0, 0], [0.55, 0.20, 0, 0], [0.62, 0.17, 0, 0], [0.70, 0.11, 0, 0], [0.80, 0.05, 0, 0], [1, 0, 0, 0]],
      頭: [[0, 0, 0, 0], [0.14, 0.09, 0, 0], [0.22, 0.12, 0, 0], [0.55, 0.12, 0, 0], [0.70, 0.06, 0, 0], [1, 0, 0, 0]],
      左腕: [[0, 0, 0, 0], [0.14, 0.22, 0, 0], [0.55, 0.22, 0, 0], [0.80, 0.05, 0, 0], [1, 0, 0, 0]],
      右腕: [[0, 0, 0, 0], [0.14, 0.22, 0, 0], [0.55, 0.22, 0, 0], [0.80, 0.05, 0, 0], [1, 0, 0, 0]],
      左ひじ: [[0, 0, 0, 0], [0.14, 0, 0, -0.22], [0.55, 0, 0, -0.22], [0.80, 0, 0, -0.05], [1, 0, 0, 0]],
      右ひじ: [[0, 0, 0, 0], [0.14, 0, 0, 0.22], [0.55, 0, 0, 0.22], [0.80, 0, 0, 0.05], [1, 0, 0, 0]],
    },
  },
  clap: {
    label: '拍拍手', dur: 2.4,
    // 拍手的视觉签名是"前臂竖起来"：肘强弯（z ±0.8~1.05）做拍打节奏，上臂只微前摆
    tracks: {
      左腕: [[0, 0, 0, 0], [0.10, 0.25, 0, 0], [0.16, 0.45, 0, 0], [0.88, 0.45, 0, 0], [0.94, 0.20, 0, 0], [1, 0, 0, 0]],
      右腕: [[0, 0, 0, 0], [0.10, 0.25, 0, 0], [0.16, 0.45, 0, 0], [0.88, 0.45, 0, 0], [0.94, 0.20, 0, 0], [1, 0, 0, 0]],
      左ひじ: [[0, 0, 0, 0], [0.16, 0, 0, -0.80], [0.24, 0, 0, -1.05], [0.32, 0, 0, -0.80], [0.40, 0, 0, -1.05], [0.48, 0, 0, -0.80], [0.56, 0, 0, -1.05], [0.64, 0, 0, -0.80], [0.72, 0, 0, -1.05], [0.80, 0, 0, -0.85], [0.90, 0, 0, -0.40], [1, 0, 0, 0]],
      右ひじ: [[0, 0, 0, 0], [0.16, 0, 0, 0.80], [0.24, 0, 0, 1.05], [0.32, 0, 0, 0.80], [0.40, 0, 0, 1.05], [0.48, 0, 0, 0.80], [0.56, 0, 0, 1.05], [0.64, 0, 0, 0.80], [0.72, 0, 0, 1.05], [0.80, 0, 0, 0.85], [0.90, 0, 0, 0.40], [1, 0, 0, 0]],
      上半身: [[0, 0, 0, 0], [0.16, 0.10, 0, 0], [0.88, 0.10, 0, 0], [0.94, 0.02, 0, 0], [1, 0, 0, 0]],
    },
  },
  shy: {
    label: '害羞', dur: 2.6,
    tracks: {
      左腕: [[0, 0, 0, 0], [0.10, 0.18, 0, 0], [0.16, 0.55, 0, 0], [0.88, 0.55, 0, 0], [0.95, 0.18, 0, 0], [1, 0, 0, 0]],
      右腕: [[0, 0, 0, 0], [0.10, 0.18, 0, 0], [0.16, 0.55, 0, 0], [0.88, 0.55, 0, 0], [0.95, 0.18, 0, 0], [1, 0, 0, 0]],
      左ひじ: [[0, 0, 0, 0], [0.16, 0, 0, -0.85], [0.88, 0, 0, -0.85], [0.95, 0, 0, -0.30], [1, 0, 0, 0]],
      右ひじ: [[0, 0, 0, 0], [0.16, 0, 0, 0.85], [0.88, 0, 0, 0.85], [0.95, 0, 0, 0.30], [1, 0, 0, 0]],
      首: [[0, 0, 0, 0], [0.16, 0, 0.12, 0.10], [0.36, 0, -0.08, -0.08], [0.56, 0, 0.10, 0.10], [0.76, 0, -0.06, -0.06], [0.90, 0, 0.04, 0.04], [1, 0, 0, 0]],
      頭: [[0, 0, 0, 0], [0.16, 0.06, 0.06, 0.05], [0.36, 0.04, -0.05, -0.04], [0.56, 0.06, 0.05, 0.05], [0.76, 0.04, -0.03, -0.03], [1, 0, 0, 0]],
      上半身: [[0, 0, 0, 0], [0.16, 0.12, 0, 0], [0.88, 0.12, 0, 0], [0.95, 0.04, 0, 0], [1, 0, 0, 0]],
      上半身2: [[0, 0, 0, 0], [0.16, 0.06, 0, 0], [0.88, 0.06, 0, 0], [1, 0, 0, 0]],
    },
  },
  think: {
    label: '思考', dur: 3.2,
    // e13 实测（手抚胸口 + 歪头）观感自然，保留形态；进出场改缓出密集键
    tracks: {
      右腕: [[0, 0, 0, 0], [0.05, -0.50, 0, 0], [0.10, -0.85, 0, 0], [0.15, -1.00, 0, 0], [0.88, -1.00, 0, 0], [0.93, -0.60, 0, 0], [1, 0, 0, 0]],
      右ひじ: [[0, 0, 0, 0], [0.05, 0.40, 0, 0.70], [0.10, 0.95, 0, 1.10], [0.15, -0.35, 0, 1.30], [0.88, -0.35, 0, 1.30], [0.93, -0.20, 0, 0.80], [1, 0, 0, 0]],
      右手首: [[0, 0, 0, 0], [0.15, -0.65, 0, 0], [0.88, -0.65, 0, 0], [1, 0, 0, 0]],
      首: [[0, 0, 0, 0], [0.10, 0, 0, 0.06], [0.15, 0, 0, 0.15], [0.88, 0, 0, 0.15], [0.94, 0, 0, 0.05], [1, 0, 0, 0]],
      頭: [[0, 0, 0, 0], [0.15, 0, 0.02, 0.08], [0.45, 0, 0.06, 0.08], [0.70, 0, -0.05, 0.06], [0.90, 0, 0.02, 0.08], [1, 0, 0, 0]],
      上半身: [[0, 0, 0, 0], [0.15, 0, 0, -0.05], [0.90, 0, 0, -0.05], [1, 0, 0, 0]],
      左腕: [[0, 0, 0, 0], [0.15, 0.12, 0, 0], [0.90, 0.12, 0, 0], [1, 0, 0, 0]],
    },
  },
  listen: {
    label: '侧耳听', dur: 3.4,
    tracks: {
      上半身: [[0,0,0,0], [.21,.07,-.035,-.045], [.64,.08,-.035,-.045], [.88,.025,0,-.015], [1,0,0,0]],
      首: [[0,0,0,0], [.14,-.025,.09,-.06], [.30,-.04,.16,-.19], [.55,-.04,.16,-.19], [.69,.09,.12,-.15], [.80,-.015,.06,-.07], [1,0,0,0]],
      頭: [[0,0,0,0], [.30,0,.06,-.085], [.55,0,.06,-.085], [.71,.055,.03,-.06], [1,0,0,0]],
    },
  },
  softLaugh: {
    label: '掩唇轻笑', dur: 3.5,
    tracks: {
      右腕: [[0,0,0,0], [.14,-.22,.25,0], [.31,-.50,.60,0], [.55,-.50,.60,0], [.77,-.38,.47,.025], [1,0,0,0]],
      右ひじ: [[0,0,0,0], [.14,-.7,-.25,.66], [.32,-1.9,-.60,1.80], [.53,-1.85,-.60,1.74], [.76,-1.26,-.46,1.29], [.90,-.54,-.19,.5], [1,0,0,0]],
      上半身2: [[0,0,0,0], [.32,.015,0,0], [.43,.05,0,0], [.51,.012,0,0], [.61,.039,0,0], [.73,.008,0,0], [1,0,0,0]],
      右人指２: [[0,0,0,0], [.32,0,0,.1], [.43,0,0,.69], [.65,0,0,.52], [.80,0,0,.06], [1,0,0,0]],
      右手首: [[0,0,0,0], [.32,.04,.12,0], [.49,.12,.27,.12], [.76,-.04,.04,-.04], [1,0,0,0]],
      首: [[0,0,0,0], [.30,.04,.10,-.07], [.68,.06,.10,-.06], [1,0,0,0]],
    },
  },
  headshake: {
    label: '摇头', dur: 1.8,
    tracks: {
      首: [[0, 0, 0, 0], [0.10, 0, 0.26, 0], [0.24, 0, -0.26, 0], [0.38, 0, 0.26, 0], [0.52, 0, -0.24, 0], [0.64, 0, 0.18, 0], [0.76, 0, -0.12, 0], [0.88, 0, 0.06, 0], [1, 0, 0, 0]],
      頭: [[0, 0, 0, 0], [0.12, 0, 0.14, 0], [0.26, 0, -0.14, 0], [0.40, 0, 0.14, 0], [0.54, 0, -0.12, 0], [0.66, 0, 0.09, 0], [0.78, 0, -0.05, 0], [1, 0, 0, 0]],
      上半身: [[0, 0, 0, 0], [0.24, 0, 0.04, 0], [0.52, 0, -0.04, 0], [1, 0, 0, 0]],
    },
  },
};

/** 取 p 时刻某条轨道的 [x,y,z]。真实 MMD 关键帧是"线性+密集"（插值字节全 20，
 *  自然感来自缓出布局），所以这里线性插值、键位密集——不要改回 smoothstep。 */
function evalPmTrack(track, p) {
  if (p <= track[0][0]) return track[0].slice(1);
  const last = track[track.length - 1];
  if (p >= last[0]) return last.slice(1);
  for (let i = 0; i < track.length - 1; i++) {
    const a = track[i], b = track[i + 1];
    if (p >= a[0] && p <= b[0]) {
      const span = b[0] - a[0];
      const u = span > 0 ? (p - a[0]) / span : 1;
      return [a[1] + (b[1] - a[1]) * u, a[2] + (b[2] - a[2]) * u, a[3] + (b[3] - a[3]) * u];
    }
  }
  return last.slice(1);
}

const pmot = { name: null, t: 0 };
/** 播一个程序化动作（与 VMD 互斥：VMD 优先）。busy 时返回 false 静默放弃。 */
function playProcedural(name, announce = true) {
  const def = PMOTIONS[name];
  if (!def || !window.__ready) return false;
  if (motionPlaying || behavior.mode === 'walking') return false;
  if (drowsy.on) exitDrowsy(false);
  idleAct.kind = null;                        // 顶掉待机小动作
  pmot.name = name;
  pmot.t = 0;
  if (announce) say('（' + def.label + '）', 2);
  return true;
}
function tickProcedural(dt) {
  if (!pmot.name) return null;
  const def = PMOTIONS[pmot.name];
  pmot.t += dt;
  const p = pmot.t / def.dur;
  if (p >= 1) { pmot.name = null; return null; }
  if (def.pose) return def.pose(p);
  const out = {};
  for (const [bone, track] of Object.entries(def.tracks)) {
    const v = evalPmTrack(track, p);
    out[bone] = { x: v[0], y: v[1], z: v[2] };
  }
  return out;
}

/** 把一句话/图片交给她（与输入框发送同一条队列；displayText 可自定义气泡文案） */
function sendText(text, displayText, images = []) {
  const msg = String(text || '').trim();
  const imgs = Array.isArray(images) ? images : [];
  if (!msg && !imgs.length) return;
  if (unifiedPending) {
    if (msg) {
      input.value = msg;
      autoResizeInput();
    }
    say('请先查回上一回合，再发送新消息。', 5);
    return;
  }
  const userLabel = displayText || (imgs.length ? (msg ? `${msg} [附图片×${imgs.length}]` : `[发了${imgs.length}张图片]`) : msg);
  pendingSends.push({ text: msg, images: imgs });
  chatStore.append({ role: 'user', text: userLabel, raw: msg });
  if (msg) chatStore.recordSent(msg);
  renderChatDrawer();
  say(displayText || ('你：' + userLabel), 2);
  updateSendButton();
  runSendQueue();
}

async function sendToHer() {
  const text = input.value.trim();
  const imgs = attachQueue.list();
  if (!text && !imgs.length) return;
  if (imgs.length > 0 && currentBackendMode && currentBackendMode !== 'standalone') {
    const modeName = currentBackendMode === 'unified' ? '陪伴设备模式' : '当前桥接模式';
    say(`${modeName}暂不支持附带图片，请移除图片后再发文字或切换到独立 AI 模式。`, 5);
    return;
  }
  input.value = '';
  autoResizeInput();
  attachQueue.clear();
  renderAttachBar();
  chatStore.resetRecall();
  sendText(text, undefined, imgs);
}

// 发送串行化：同一时刻只允许一个请求在路上（否则两条回复会交错、还可能被超时中断）
const pendingSends = [];
let sending = false;
// 统一聊天（陪伴设备 v3）：查回上一回合走 companion:resume，不重新发起对话
let unifiedPending = false;
const unifiedResumeBtn = document.getElementById('unifiedResumeBtn');
const unifiedSeen = new Set();
// v3 的结果 → 气泡的 unified 形状（主进程 pet:say 已在 unifiedShapeForV3 做同样映射）
function v3ResultToUnified(result) {
  if (result?.ok && typeof result.text === 'string' && result.text.trim()) {
    return { mode: 'unified', ok: true, reply: result.text, turn_id: result.turnId };
  }
  const kind = typeof result?.kind === 'string' ? result.kind : 'unavailable';
  return {
    mode: 'unified', ok: false, kind,
    error: result?.message || result?.error || '当前没有可查回的回合。',
    pending: kind === 'pending' || kind === 'uncertain',
  };
}
function presentUnifiedReply(data) {
  if (unifiedResumeBtn) unifiedResumeBtn.hidden = false;
  if (data?.ok && data.reply && !data.duplicate && !unifiedSeen.has(data.turn_id)) {
    unifiedSeen.add(data.turn_id);
    while (unifiedSeen.size > 128) unifiedSeen.delete(unifiedSeen.values().next().value);
    unifiedPending = false;
    chatStore.append({ role: 'pet', text: data.reply });
    renderChatDrawer();
    say(data.reply, Math.max(6, Math.min(30, data.reply.length / 5)));
    speakFor(data.reply);
    triggerReplyEmotion(data.reply, Math.min(12, Math.max(2.5, data.reply.length * 0.13)));
  } else if (data?.duplicate) {
    unifiedPending = false;
    say('这一回合已经显示过了。', 3);
  } else {
    unifiedPending = data?.pending === true;
    const errText = data?.error || '当前没有可查回的回合。';
    chatStore.append({ role: 'error', text: errText });
    renderChatDrawer();
    say(errText, 6);
  }
  updateSendButton();
}
unifiedResumeBtn?.addEventListener('click', async () => {
  if (sending) return;
  sending = true;
  updateSendButton();
  try { presentUnifiedReply(v3ResultToUnified(await window.pet.companionResume())); }
  catch { say('原回合暂时查不到，请稍后再试。', 5); }
  finally { sending = false; updateSendButton(); }
});
// 只有选了「陪伴设备（达妮娅核心）」才亮出查回按钮；有待查回回合时提醒
Promise.all([window.pet?.backendState?.(), window.pet?.companionState?.()]).then(([bs, cs]) => {
  if (bs?.backend) currentBackendMode = bs.backend;
  if (bs?.backend === 'unified' && unifiedResumeBtn) {
    unifiedResumeBtn.hidden = false;
    unifiedPending = !!cs?.pendingRequestId;
    updateSendButton();
  }
}).catch(() => {});

function handleStreamEvent(ev) {
  if (!ev || ev.streamId !== activeStreamId) return;
  if (ev.type === 'delta') {
    streamingReplyText = typeof ev.text === 'string' ? ev.text : (streamingReplyText + (ev.delta || ''));
    state.speakingUntil = Math.max(state.speakingUntil, performance.now() / 1000 + 1.1);
    const now = performance.now();
    if (now - lastStreamUiAt >= 45) {
      lastStreamUiAt = now;
      say(streamingReplyText, 12);
      if (chatDrawer && !chatDrawer.hidden) renderChatDrawer();
    }
    if (!streamEarlyEmotionFired && (streamingReplyText.length >= 16 || /[，。！？~～\n]/.test(streamingReplyText))) {
      streamEarlyEmotionFired = true;
      triggerReplyEmotion(streamingReplyText, 4.5);
    }
  }
}
window.pet?.onSayStream?.(handleStreamEvent);

function updateSendButton() {
  const canAbort = Boolean(sending && activeStreamId);
  sendBtn.disabled = sending && !canAbort;
  sendBtn.textContent = canAbort ? '停止' : '发送';
  sendBtn.classList.toggle('stop', canAbort);
  if (unifiedResumeBtn) {
    unifiedResumeBtn.disabled = sending;
    unifiedResumeBtn.classList.toggle('pending', unifiedPending);
  }
  input.placeholder = sending ? `${currentRoleName}正在想…` : `和${currentRoleName}说点什么…`;
  if (chatDrawer && !chatDrawer.hidden) renderChatDrawer();
}

async function runSendQueue() {
  if (sending || !pendingSends.length) return;
  const item = pendingSends.shift();
  const payloadText = typeof item === 'string' ? item : String(item?.text || '');
  const payloadImages = typeof item === 'string' || !Array.isArray(item?.images) ? [] : item.images;
  if (currentBackendMode === 'standalone') {
    activeStreamId = `s-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  } else {
    activeStreamId = null;
  }
  streamingReplyText = '';
  streamEarlyEmotionFired = false;
  lastStreamUiAt = 0;
  sending = true;
  updateSendButton();
  try {
    const req = (activeStreamId || payloadImages.length > 0)
      ? { text: payloadText, images: payloadImages, streamId: activeStreamId || '' }
      : payloadText;
    const data = await window.pet.say(req);
    const wasStreamed = Boolean(data?.streamed);
    activeStreamId = null;
    streamingReplyText = '';
    if (data?.mode === 'unified') { presentUnifiedReply(data); return; }
    if (data?.ok) {
      const reply = String(data.reply || '').trim();
      const recent = Array.isArray(data.recent) ? data.recent : [];
      const newestSelf = recent
        .filter((m) => !!(m.self ?? m.isSelf))
        .reduce((m, r) => Math.max(m, Number(r.ts ?? r.time) || 0), 0);
      if (reply) {
        chatStore.append({ role: 'pet', text: reply });
        renderChatDrawer();
        enqueueSpeech(reply, newestSelf);        // 念一遍，并记住"这批已经说过"
      } else {
        say('（她这次没接话）', 3);
      }
      const newest = recent.reduce((m, r) => Math.max(m, Number(r.ts ?? r.time) || 0), lastSeenTs);
      lastSeenTs = newest;
      if (newestSelf) speech.spokenTs = Math.max(speech.spokenTs, newestSelf);
    } else if (data?.aborted) {
      renderChatDrawer();
      say('（已停止生成）', 2.5);
    } else {
      const partialReply = String(data?.partialReply || '').trim();
      if (partialReply) {
        chatStore.append({ role: 'pet', text: partialReply });
      }
      const errText = partialReply
        ? ('流式回复中断：' + (data?.error || '未知错误'))
        : ('接不上她：' + (data?.error || '未知错误'));
      const retryEntry = chatStore.append({ role: 'error', text: errText, retryText: payloadText });
      if (retryEntry && payloadImages.length > 0) {
        retryPayloads.set(retryEntry.id, { text: payloadText, images: payloadImages });
        pruneRetryPayloads();
      }
      renderChatDrawer();
      say(partialReply ? `${partialReply}\n（中断：${data?.error || '未知错误'}）` : errText, 7);
    }
    if (wasStreamed && !data?.ok && !data?.aborted) renderChatDrawer();
  } catch (err) {
    activeStreamId = null;
    streamingReplyText = '';
    const errText = '接不上她：' + (err?.message || err);
    const retryEntry = chatStore.append({ role: 'error', text: errText, retryText: payloadText });
    if (retryEntry && payloadImages.length > 0) {
      retryPayloads.set(retryEntry.id, { text: payloadText, images: payloadImages });
      pruneRetryPayloads();
    }
    renderChatDrawer();
    say(errText, 6);
  } finally {
    activeStreamId = null;
    streamingReplyText = '';
    sending = false;
    updateSendButton();
    if (document.body.classList.contains('chat')) input.focus();
    if (pendingSends.length) runSendQueue();
  }
}

// 她在 QQ 私聊里说的话，也会在桌面上冒出来
async function pollHerMessages() {
  if (polling) return;
  polling = true;
  try {
    const data = await window.pet.recent();
    if (data?.ok && Array.isArray(data.messages)) {
      const msgs = data.messages
        .map((m) => ({ ts: Number(m.ts ?? m.time) || 0, self: !!(m.self ?? m.isSelf), text: String(m.text ?? '') }))
        .filter((m) => m.ts && m.text);
      const newest = msgs.reduce((mx, m) => Math.max(mx, m.ts), 0);
      if (!lastSeenTs) {
        lastSeenTs = newest;            // 第一轮只记水位，不补历史
      } else {
        const fresh = msgs.filter((m) => m.ts > lastSeenTs && m.self);
        if (fresh.length) {
          lastSeenTs = newest;
          // 逐条排队：一条念完再念下一条，不会叠在一起
          for (const m of fresh) {
            chatStore.append({ role: 'pet', text: m.text, ts: m.ts });
            enqueueSpeech(m.text, m.ts);
          }
          renderChatDrawer();
        } else if (newest > lastSeenTs) {
          lastSeenTs = newest;
        }
      }
    }
  } catch { /* 网络抖动就下一轮再说 */ } finally {
    polling = false;
  }
}

sendBtn.addEventListener('click', () => {
  if (sending && activeStreamId) {
    window.pet?.abortSay?.(activeStreamId).catch?.(() => {});
    return;
  }
  sendToHer();
});
imgBtn?.addEventListener('click', () => imgInput?.click());
imgInput?.addEventListener('change', () => {
  if (imgInput.files?.length) attachImageFiles(imgInput.files);
  imgInput.value = '';
});
input.addEventListener('paste', (e) => {
  const items = Array.from(e.clipboardData?.items || []);
  const files = items
    .filter((it) => it.kind === 'file' && it.type.startsWith('image/'))
    .map((it) => it.getAsFile())
    .filter(Boolean);
  if (files.length) {
    e.preventDefault();
    attachImageFiles(files);
  }
});
const hasDraggedFiles = (e) => Array.from(e.dataTransfer?.types || []).includes('Files');
window.addEventListener('dragenter', (e) => {
  if (!hasDraggedFiles(e)) return;
  e.preventDefault();
  dragDepth += 1;
  if (dropOverlayText) dropOverlayText.textContent = `松开把图片发给${currentRoleName}看`;
  if (dropOverlay) dropOverlay.hidden = false;
});
window.addEventListener('dragover', (e) => {
  if (!hasDraggedFiles(e)) return;
  e.preventDefault();
  if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
});
window.addEventListener('dragleave', (e) => {
  if (!hasDraggedFiles(e) && dragDepth <= 0) return;
  dragDepth = Math.max(0, dragDepth - 1);
  if (dragDepth === 0 && dropOverlay) dropOverlay.hidden = true;
});
window.addEventListener('drop', async (e) => {
  if (!hasDraggedFiles(e)) return;
  e.preventDefault();
  dragDepth = 0;
  if (dropOverlay) dropOverlay.hidden = true;
  if (!state.composerOpen) openComposer();
  if (e.dataTransfer?.files?.length) await attachImageFiles(e.dataTransfer.files);
  input.focus();
});
closeComposerBtn?.addEventListener('click', closeComposer);
chatHistoryBtn?.addEventListener('click', () => toggleChatDrawer());
chatDrawerCloseBtn?.addEventListener('click', () => toggleChatDrawer(false));
chatClearBtn?.addEventListener('click', () => {
  chatStore.clear();
  retryPayloads.clear();
  renderChatDrawer();
  window.pet?.clearHistory?.().catch?.(() => {});
});
input.addEventListener('input', () => {
  autoResizeInput();
  chatStore.resetRecall();
});
input.addEventListener('keydown', (e) => {
  const action = classifyComposerKeydown({
    key: e.key,
    shiftKey: e.shiftKey,
    isComposing: e.isComposing,
    keyCode: e.keyCode,
    value: input.value,
    selectionStart: input.selectionStart ?? 0,
    selectionEnd: input.selectionEnd ?? 0,
  });
  if (action === 'ignore') return;
  if (action === 'send') { e.preventDefault(); sendToHer(); return; }
  if (action === 'close') { e.preventDefault(); closeComposer(); return; }
  if (action === 'history-prev') {
    const prev = chatStore.recallPrev(input.value);
    if (prev !== null) {
      e.preventDefault();
      input.value = prev;
      autoResizeInput();
      input.setSelectionRange(prev.length, prev.length);
    }
    return;
  }
  if (action === 'history-next') {
    const next = chatStore.recallNext();
    if (next !== null) {
      e.preventDefault();
      input.value = next;
      autoResizeInput();
      input.setSelectionRange(next.length, next.length);
    }
  }
});
applyRoleUiTheme(formKey);

// ── 她的"耳朵"：按住 🎤 说话（2026-10-11 语音对讲）──────────────────
// 录音（webm/opus）→ 重采样成 16k 单声道 WAV → 主进程 whisper.cpp 转写 → 进现有发送队列
const rec = { active: false, mr: null, stream: null, chunks: [], t0: 0 };

// 2026-10-11 用户点单：语音两种模式（按住 / 免提）+ 位置锁
let posLocked = false;
try { posLocked = localStorage.getItem('posLocked') === '1'; } catch { /* 忽略 */ }
function getVoiceMode() { try { return localStorage.getItem('voiceMode') === 'hands' ? 'hands' : 'hold'; } catch { return 'hold'; } }
let cheekMode = 'off', cheekGesture = null, cheekPointer = null;
let freeRoamSynced = params.get('free') !== '0';
function reportUiState() {
  const st = companionTimer.getState();
  lastReportedTimerSig = `${st.phase}|${st.paused ? 1 : 0}|${st.careIntervalMin}|${st.phase !== 'idle' ? st.remainingText : ''}`;
  window.pet?.uiState?.({
    locked: posLocked,
    voiceMode: getVoiceMode(),
    form: formKey,
    cheekMode,
    cheekSupported: Boolean(cheekProfile && cheekGesture),
    cheekMuted: cheekSfx.isMuted(),
    freeRoam: freeRoamSynced,
    timerPhase: st.phase,
    timerPaused: st.paused,
    timerRemainingText: st.remainingText,
    careIntervalMin: st.careIntervalMin,
  });
}
function handleCompanionReminderEvent(ev) {
  if (!ev) return;
  if (ev.line) say(ev.line, 8);
  triggerReplyEmotion(ev.emotionText || ev.line || '', 5);
  playHeadpatSoftSound('satisfied');
  if (
    ev.motion &&
    cheekMode === 'off' &&
    !lastCheekFrame?.isActive &&
    !lastHeadpatFrame?.petting &&
    !motionPlaying &&
    behavior.mode !== 'walking' &&
    !feed.active
  ) {
    playProcedural(ev.motion, false);
  }
}
function renderTimerPill() {
  const st = companionTimer.getState();
  if (timerPill && timerText) {
    const wasHidden = timerPill.hidden;
    timerPill.hidden = st.phase === 'idle';
    if (!timerPill.hidden) {
      const icon = st.phase === 'break' ? '☕' : '🍅';
      const pauseSuffix = st.paused ? ' 暂停' : '';
      const careSuffix = st.careIntervalMin ? ' · 💧' : '';
      timerText.textContent = `${icon} ${st.remainingText}${pauseSuffix}${careSuffix}`;
    }
    if (wasHidden !== timerPill.hidden) invalidateHitTest?.();
  }
  const sig = `${st.phase}|${st.paused ? 1 : 0}|${st.careIntervalMin}|${st.phase !== 'idle' ? st.remainingText : ''}`;
  if (sig !== lastReportedTimerSig) reportUiState();
}
timerPill?.addEventListener('click', () => {
  const st = companionTimer.togglePause();
  renderTimerPill();
  say(st.paused ? '（专注先暂停一下，等你准备好了再点继续～）' : '（继续计时啦，加油～）', 3);
});
timerStopBtn?.addEventListener('click', (e) => {
  e.stopPropagation();
  companionTimer.stopFocus();
  renderTimerPill();
  say('（好呀，先收起番茄钟啦～）', 3);
});
setInterval(() => {
  const { events } = companionTimer.tick(Date.now(), formKey);
  renderTimerPill();
  for (const ev of events) handleCompanionReminderEvent(ev);
}, 1000);
renderTimerPill();
reportUiState();
const hf = { on: false, stream: null, ctx: null, analyser: null, mr: null, chunks: [], speech: false, lastVoice: 0, t0: 0, timer: null, floor: 0.008, level: 0 };

async function blobToWav16k(blob) {
  const arr = await blob.arrayBuffer();
  const AC = window.AudioContext || window.webkitAudioContext;
  const ctx = new AC();
  let buf;
  try {
    buf = await ctx.decodeAudioData(arr);
  } finally {
    try { ctx.close(); } catch { /* 忽略 */ }
  }
  const sr = 16000;
  const n = Math.max(1, Math.ceil(buf.duration * sr));
  const off = new OfflineAudioContext(1, n, sr);
  const src = off.createBufferSource();
  src.buffer = buf;
  src.connect(off.destination);
  src.start();
  const rendered = await off.startRendering();
  const data = rendered.getChannelData(0);
  const out = new ArrayBuffer(44 + data.length * 2);
  const v = new DataView(out);
  const wstr = (o, s) => { for (let i = 0; i < s.length; i += 1) v.setUint8(o + i, s.charCodeAt(i)); };
  wstr(0, 'RIFF'); v.setUint32(4, 36 + data.length * 2, true); wstr(8, 'WAVE');
  wstr(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, sr, true); v.setUint32(28, sr * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  wstr(36, 'data'); v.setUint32(40, data.length * 2, true);
  let o = 44;
  for (let i = 0; i < data.length; i += 1, o += 2) {
    const s = Math.max(-1, Math.min(1, data[i]));
    v.setInt16(o, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return new Uint8Array(out);
}

async function startListening() {
  if (rec.active) return;
  if (voicePlaying) { say('等她说完再按住说哦～', 3); return; }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
    rec.stream = stream;
    rec.chunks = [];
    const mime = (window.MediaRecorder && MediaRecorder.isTypeSupported('audio/webm;codecs=opus')) ? 'audio/webm;codecs=opus' : undefined;
    const mr = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
    rec.mr = mr;
    mr.ondataavailable = (e) => { if (e.data && e.data.size) rec.chunks.push(e.data); };
    mr.start();
    rec.active = true;
    rec.t0 = performance.now();
    micBtn?.classList.add('listening');
    say('（正在听你说…松开就发给她）', 120);
  } catch (err) {
    say('麦克风起不来：' + (err?.message || err), 6);
  }
}

// 公共尾巴：blob → 文字（成功返回文字；空/失败返回 ''，气泡由这里负责）
async function transcribeBlob(blob) {
  say('（正在认字…）', 60);
  let text = '';
  try {
    const wav = await blobToWav16k(blob);
    const r = await window.pet.asr(wav);
    if (!r?.ok) { say('没听清：' + (r?.error || '识别失败'), 6); return ''; }
    text = String(r.text || '').trim();
  } catch (err) {
    say('没听清：' + (err?.message || err), 6);
    return '';
  }
  if (!text || /^[。,.，、!?！？…\s]*$/.test(text)) { say('（没听清你说啥，再来一次？）', 4); return ''; }
  if (window.__voiceMute) { say('（测得的文字：' + text + '）', 8); return ''; }  // 联测用：只显示不发送
  return text;
}

async function stopListening() {
  if (!rec.active || !rec.mr) return undefined;
  rec.active = false;
  micBtn?.classList.remove('listening');
  const mr = rec.mr;
  const stopped = new Promise((r) => { mr.onstop = r; });
  try { mr.stop(); } catch { /* 忽略 */ }
  await stopped;
  try { rec.stream?.getTracks().forEach((t) => t.stop()); } catch { /* 忽略 */ }
  const durMs = performance.now() - rec.t0;
  rec.mr = null;
  rec.stream = null;
  const blob = new Blob(rec.chunks, { type: 'audio/webm' });
  rec.chunks = [];
  if (durMs < 350 || blob.size < 1200) { say('（太短啦，按住多说几个字～）', 4); return undefined; }
  const text = await transcribeBlob(blob);
  if (text) sendText(text);
  return text || undefined;
}

// ── 免提对话（2026-10-11 用户点单）─────────────────────────────────
// 常开麦：检测到说话就录一小段，说完静音 ~1.2 秒自动转写发送；她说话/等回复时自动闭麦。
async function handsFreeStart() {
  if (hf.on || rec.active) return;
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
    hf.stream = stream;
    const AC = window.AudioContext || window.webkitAudioContext;
    hf.ctx = new AC();
    const src = hf.ctx.createMediaStreamSource(stream);
    hf.analyser = hf.ctx.createAnalyser();
    hf.analyser.fftSize = 1024;
    src.connect(hf.analyser);
    hf.on = true;
    hf.speech = false;
    micBtn?.classList.add('handsfree');
    say('（免提开着——直接说就行；再点 🎤 就关）', 6);
    hf.timer = setInterval(hfTick, 80);
  } catch (err) {
    say('麦克风起不来：' + (err?.message || err), 6);
  }
}

function handsFreeStop(quiet = false) {
  if (!hf.on) return;
  hf.on = false;
  if (hf.timer) { clearInterval(hf.timer); hf.timer = null; }
  if (hf.mr) { try { hf.mr.onstop = null; hf.mr.stop(); } catch { /* 忽略 */ } hf.mr = null; }
  hf.chunks = [];
  hf.speech = false;
  try { hf.stream?.getTracks().forEach((t) => t.stop()); } catch { /* 忽略 */ }
  try { hf.ctx?.close(); } catch { /* 忽略 */ }
  hf.stream = null;
  hf.ctx = null;
  hf.analyser = null;
  micBtn?.classList.remove('handsfree');
  if (!quiet) say('（免提关掉了）', 4);
}

function hfTick() {
  if (!hf.on || !hf.analyser) return;
  // 2026-10-11 放宽：只有她"正在出声"才必须让麦（防回声）；
  // 之前连"等回复中(sending)"也闭麦，导致陪看/聊天时你说什么她都收不到。
  const micHold = voicePlaying;
  micBtn?.classList.toggle('wait', hf.on && micHold);
  if (micHold) {
    if (hf.mr) { try { hf.mr.onstop = null; hf.mr.stop(); } catch { /* 忽略 */ } hf.mr = null; }
    hf.chunks = [];
    hf.speech = false;
    return;
  }
  const data = new Uint8Array(hf.analyser.fftSize);
  hf.analyser.getByteTimeDomainData(data);
  let sum = 0;
  for (let i = 0; i < data.length; i += 1) { const x = (data[i] - 128) / 128; sum += x * x; }
  const rms = Math.sqrt(sum / data.length);
  hf.level = rms;
  const now = performance.now();
  // 自适应环境噪声：门限 = max(0.016, 噪声底×2.2)（原来写死 0.03，小声说话会漏）
  if (!hf.mr) hf.floor = Math.min(0.05, hf.floor * 0.96 + rms * 0.04 + 0.00002);
  const loud = rms > Math.max(0.016, hf.floor * 2.2);
  if (loud) {
    hf.lastVoice = now;
    if (!hf.mr) {
      hf.chunks = [];
      const mime = (window.MediaRecorder && MediaRecorder.isTypeSupported('audio/webm;codecs=opus')) ? 'audio/webm;codecs=opus' : undefined;
      const mr = new MediaRecorder(hf.stream, mime ? { mimeType: mime } : undefined);
      mr.ondataavailable = (e) => { if (e.data && e.data.size) hf.chunks.push(e.data); };
      mr.start();
      hf.mr = mr;
      hf.speech = true;
      hf.t0 = now;
    }
  } else if (hf.mr && hf.speech && now - hf.lastVoice > 1200) {
    hfStopSegment();
  } else if (hf.mr && hf.speech && now - hf.t0 > 20000) {
    hfStopSegment();                      // 单段太长就掐掉，别无限录
  }
}

async function hfStopSegment() {
  const mr = hf.mr;
  if (!mr) return;
  hf.mr = null;
  hf.speech = false;
  const stopped = new Promise((r) => { mr.onstop = r; });
  try { mr.stop(); } catch { /* 忽略 */ }
  await stopped;
  const blob = new Blob(hf.chunks, { type: 'audio/webm' });
  hf.chunks = [];
  if (blob.size < 2500) return;           // 太短（咳嗽/杂音）就算了
  const text = await transcribeBlob(blob);
  if (text) sendText(text);
}

if (micBtn) {
  micBtn.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    if (getVoiceMode() === 'hands') return;      // 免提模式：用单击开关
    try { micBtn.setPointerCapture(e.pointerId); } catch { /* 忽略 */ }
    startListening();
  });
  const stopMic = (e) => { if (rec.active) { e.preventDefault?.(); stopListening(); } };
  micBtn.addEventListener('pointerup', stopMic);
  micBtn.addEventListener('pointercancel', stopMic);
  micBtn.addEventListener('lostpointercapture', () => { if (rec.active) stopListening(); });
  micBtn.addEventListener('click', () => {
    if (getVoiceMode() !== 'hands') return;
    if (hf.on) handsFreeStop();
    else handsFreeStart();
  });
  micBtn.addEventListener('contextmenu', (e) => e.preventDefault());
}

// 滑块跟随窗口右下角；拖动中保持鼠标接管，避免透明画布穿透造成断拖。
const sizeCtl = document.getElementById('sizeCtl');
const sizeRange = document.getElementById('sizeRange');
let sizePointer = null;
let volumePointer = null;
const volumeRange = document.getElementById('volumeRange');
const volumeValue = document.getElementById('volumeValue');
volumeRange.value = playbackVolume;
volumeValue.value = playbackVolume + '%';
volumeRange.addEventListener('input', () => {
  playbackVolume = volumeRange.valueAsNumber;
  volumeValue.value = playbackVolume + '%';
  if (playbackGain) playbackGain.gain.setTargetAtTime(playbackVolume / 100, audioCtx.currentTime, .008);
  try { localStorage.setItem('denia.playbackVolume', String(playbackVolume)); } catch { /* 本次仍然生效 */ }
});
volumeRange.addEventListener('pointerdown', event => {
  if (event.button !== 0 || !event.isPrimary) return;
  volumePointer = event.pointerId;
  cancelFreeActivity();
  volumeRange.setPointerCapture(event.pointerId);
  updateInteractive();
});
function finishVolumeDrag(event) {
  if (volumePointer === null || (event.pointerId !== undefined && event.pointerId !== volumePointer)) return;
  volumePointer = null;
  updateInteractive();
}
for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) volumeRange.addEventListener(type, finishVolumeDrag);
window.addEventListener('blur', finishVolumeDrag);

let sizeRequest = 0;
async function syncSizeRange() {
  const request = ++sizeRequest;
  const range = await window.pet?.sizeRange?.();
  if (!range || request !== sizeRequest || sizePointer !== null) return;
  sizeRange.min = range.min;
  sizeRange.max = range.max;
  sizeRange.value = range.value;
}
function sizeCtlShow(on) {
  if (sizePointer !== null || volumePointer !== null) return;
  sizeCtl.classList.toggle('show', on);
  if (on) syncSizeRange();
}
// Snapshot the track in screen coordinates; resizing the window changes clientX.
let sizeTrack = null;
function placeSizeControl() {
  if (!sizeTrack) return;
  sizeCtl.style.left = Math.max(0, Math.min(innerWidth - sizeTrack.width, sizeTrack.left - window.screenX)) + 'px';
  sizeCtl.style.right = 'auto';
  sizeCtl.style.top = Math.max(0, Math.min(innerHeight - sizeTrack.height, sizeTrack.top - window.screenY)) + 'px';
  sizeCtl.style.bottom = 'auto';
}
function sizeAtPointer(e) {
  if (sizePointer !== e.pointerId) return;
  const fraction = Math.min(1, Math.max(0, (e.screenX - sizeTrack.start) / sizeTrack.travel));
  const next = Math.round(sizeTrack.min + fraction * (sizeTrack.max - sizeTrack.min));
  if (next === sizeRange.valueAsNumber) return;
  sizeRange.valueAsNumber = next;
  window.pet?.sizeWidth?.(next);
}
sizeRange.addEventListener('pointerdown', e => {
  if (e.button !== 0 || sizePointer !== null) return;
  e.preventDefault();
  sizeRange.focus({ preventScroll: true });
  const bounds = sizeCtl.getBoundingClientRect();
  const track = sizeRange.getBoundingClientRect();
  const screenLeft = e.screenX - e.clientX;
  sizeTrack = { left: screenLeft + bounds.left, top: e.screenY - e.clientY + bounds.top,
    width: bounds.width, height: bounds.height, start: screenLeft + track.left + 8,
    travel: Math.max(1, track.width - 16), min: Number(sizeRange.min), max: Number(sizeRange.max) };
  sizePointer = e.pointerId;
  cancelFreeActivity();
  sizeRange.setPointerCapture(e.pointerId);
  window.pet?.sizing?.(true);
  sizeAtPointer(e);
});
sizeRange.addEventListener('pointermove', sizeAtPointer);
sizeRange.addEventListener('input', () => {
  if (sizePointer === null) window.pet?.sizeWidth?.(sizeRange.valueAsNumber);
});
function finishSizeDrag(event) {
  if (sizePointer === null || (event.pointerId !== undefined && event.pointerId !== sizePointer)) return;
  if (event.type === 'pointerup') sizeAtPointer(event);
  sizePointer = null;
  sizeTrack = null;
  for (const prop of ['left','right','top','bottom']) sizeCtl.style.removeProperty(prop);
  window.pet?.sizing?.(false);
  syncSizeRange();
}
sizeRange.addEventListener('pointerup', finishSizeDrag);
sizeRange.addEventListener('lostpointercapture', finishSizeDrag);
sizeRange.addEventListener('pointercancel', finishSizeDrag);
window.addEventListener('blur', finishSizeDrag);
window.addEventListener('resize', () => {
  if (sizeTrack) placeSizeControl();
  else if (sizeCtl.classList.contains('show')) syncSizeRange();
});

// ── 锁定位置（防误拖，2026-10-11 用户点单）──────────────────────────
function toggleLock() {
  posLocked = !posLocked;
  try { localStorage.setItem('posLocked', posLocked ? '1' : '0'); } catch { /* 忽略 */ }
  if (posLocked) cancelFreeActivity();
  reportUiState();
  say(posLocked ? '（位置锁上了——放心，戳我不动窝）' : '（解锁啦，可以拖我了）', 4);
}

// 坐姿加高窗口（2026-10-11 用户点单：透明框拉高一点，给头顶留空间）
let sitTall = false;
function syncSitTall() {
  const want = postureTarget === 'sit';
  if (want !== sitTall) { sitTall = want; window.pet?.sitTall?.(want); }
}

// 陪看两档（2026-10-11 用户点单）：话痨 / 安静；默认记住上次选的那档
function getWatchMode() { try { return localStorage.getItem('watchMode') === 'chatty' ? 'chatty' : 'quiet'; } catch { return 'quiet'; } }
function startWatch(mode) {
  const m = mode === 'chatty' ? 'chatty' : 'quiet';
  try { localStorage.setItem('watchMode', m); } catch { /* 忽略 */ }
  setPosture('sit');
  sendText('陪我看会儿');
  say(m === 'chatty' ? '（陪看·话痨版——她会多念叨几句）' : '（陪看·安静版——静静陪你看）', 6);
  const t0 = Date.now();
  const iv = setInterval(() => {
    // 等这轮发送落地（她回话完）再把陪看参数换成对应档，避免和文本默认档互相顶掉
    if (!sending || Date.now() - t0 > 90000) {
      clearInterval(iv);
      window.pet?.watchPreset?.(m);
    }
  }, 800);
}

// ── 鼠标交互（窗口默认穿透，只有指向她时才接管）─────────────────────
let beatGame = null;
function changeCheekMode(mode) {
  if (mode === 'mute:toggle') {
    const muted = cheekSfx.toggleMuted();
    reportUiState();
    say(muted ? '（脸颊互动音效已静音）' : '（脸颊互动音效已开启）', 2.5);
    return;
  }
  cancelCheek('mode-change');
  beatGame = null;
  if (mode === 'rhythm') {
    cheekMode = 'off';
    reportUiState();
    say('音游模式暂未开放～', 2.5);
    return;
  }
  const cheekAvailable = Boolean(cheekProfile && cheekGesture);
  cheekMode = cheekAvailable ? mode : 'off';
  if (cheekMode !== 'off') {
    cancelFreeActivity();
    cancelHeadpat();
    replyEmotion.clear();
  }
  reportUiState();
  if (mode !== 'off') say(cheekAvailable ? '点住脸颊试试～  Esc 退出' : '这套造型还没有适配脸颊互动。', 3);
}
function releaseCheek() {
  if (cheekPointer !== null && canvas.hasPointerCapture(cheekPointer)) canvas.releasePointerCapture(cheekPointer);
  cheekPointer = null;
  const rel = cheekGesture?.release?.();
  if (cheekProfile) cheekEngine.release({ now: performance.now(), releaseStrength: rel?.releaseStrength });
}
function cancelCheek(reason = 'cancel') {
  if (cheekPointer !== null && canvas.hasPointerCapture(cheekPointer)) canvas.releasePointerCapture(cheekPointer);
  cheekPointer = null;
  cheekGesture?.cancel?.();
  cheekEngine.cancel(reason);
  cheekSfx.stopContinuous();
  for (const oldName of cheekOwnedMorphs) {
    setMorph(oldName, 0);
  }
  cheekOwnedMorphs.clear();
  lastCheekFrame = null;
}
function beatTap() {
  if (!beatGame || beatGame.tapped || Math.abs(performance.now() - (beatGame.next - 720)) > 240) return;
  beatGame.tapped = true;
  beatGame.hits++;
  state.smile = 0.7;
  say('合拍！ ' + beatGame.hits + ' / ' + beatGame.count, .6);
}
function updateBeat() {
  if (!beatGame || performance.now() < beatGame.next) return;
  if (beatGame.count === 12) {
    say('结束啦，合上了 ' + beatGame.hits + ' / 12 拍。', 4);
    changeCheekMode('off');
    return;
  }
  const beat = ++beatGame.count;
  beatGame.next = performance.now() + 720;
  beatGame.tapped = false;
  say('♪  ' + beat + ' / 12', .6);
  const beatAudio = ensureAudio();
  if (beatAudio.state === 'suspended') void beatAudio.resume().catch(() => {});
  const tone = beatAudio.createOscillator(), volume = beatAudio.createGain();
  tone.frequency.value = [392, 494, 440, 523][(beat - 1) % 4];
  volume.gain.setValueAtTime(.055, beatAudio.currentTime);
  volume.gain.exponentialRampToValueAtTime(.001, beatAudio.currentTime + .14);
  tone.connect(volume).connect(playbackGain);
  tone.start(); tone.stop(beatAudio.currentTime + .15);
}
window.addEventListener('keydown', e => {
  if (beatGame && !state.composerOpen && e.code === 'Space') { e.preventDefault(); if (!e.repeat) beatTap(); }
  if (e.key === 'Escape' && cheekMode !== 'off') changeCheekMode('off');
  if (e.key === 'Escape' && state.composerOpen) { e.preventDefault(); closeComposer(); }
});
let pointerDownAt = null;
let dragging = false;

function cancelHeadpat(opts) {
  if (headpatPointer !== null && canvas.hasPointerCapture(headpatPointer)) {
    canvas.releasePointerCapture(headpatPointer);
  }
  headpatPointer = null;
  headpatEngine.cancel(opts);
}

canvas.addEventListener('pointerdown', (e) => {
  if (e.button !== 0 || cheekPointer !== null || headpatPointer !== null) return;
  idleSeconds = 0;
  if (drowsy.on) exitDrowsy(false);
  if (cheekMode !== 'off') {
    const hit = cheekGesture?.press(e, cheekMode);
    if (hit) {
      cheekPointer = e.pointerId;
      canvas.setPointerCapture(e.pointerId);
      cheekSfx.unlock();
      if (cheekProfile) {
        cheekEngine.press({
          mode: cheekMode,
          side: hit.side,
          grabY: hit.grabY,
          clientX: e.clientX,
          clientY: e.clientY,
          now: performance.now(),
        });
      }
      beatTap();
      return;
    }
  }
  cancelFreeActivity();
  const region = cheekMode === 'off'
    ? classifyBodyRegion({ x: e.clientX, y: e.clientY }, projectBodyLandmarks())
    : 'body';
  pointerDownAt = { x: e.clientX, y: e.clientY, region, pointerId: e.pointerId };
  dragging = false;
  if (cheekMode === 'off' && region === 'crown') {
    headpatEngine.press({ x: e.clientX, y: e.clientY, region, posLocked, now: performance.now() });
  }
});
canvas.addEventListener('pointermove', (e) => {
  if (cheekPointer === e.pointerId) {
    const mv = cheekGesture?.move(e);
    if (mv && cheekProfile) {
      cheekEngine.move({
        clientX: e.clientX,
        clientY: e.clientY,
        pullStrength: mv.pullStrength,
        pullNormY: mv.pullNormY,
        grabY: mv.grabY,
      });
    }
    return;
  }
  if (headpatPointer === e.pointerId) {
    const hp = headpatEngine.move({ x: e.clientX, y: e.clientY, now: performance.now() });
    if (hp.emitSparkle) spawnHeadpatSparkle(e.clientX, e.clientY - 12);
    return;
  }
  if (!pointerDownAt) return;
  if (pointerDownAt.region === 'crown' && cheekMode === 'off' && !dragging) {
    const hp = headpatEngine.move({ x: e.clientX, y: e.clientY, now: performance.now() });
    if (hp.mode === 'petting') {
      headpatPointer = e.pointerId;
      try { canvas.setPointerCapture(e.pointerId); } catch { /* 忽略 */ }
      playHeadpatSoftSound('pat');
      if (hp.emitSparkle) spawnHeadpatSparkle(e.clientX, e.clientY - 12);
      return;
    }
    if (hp.mode === 'armed') return;
  }
  if (posLocked) return;                 // 锁定位置：拖不动（2026-10-11 用户点单）
  if (!dragging && Math.hypot(e.clientX - pointerDownAt.x, e.clientY - pointerDownAt.y) > 6) {
    dragging = true;
    window.pet?.dragStart();
  }
});
canvas.addEventListener('pointerup', (e) => {
  if (cheekPointer === e.pointerId) { releaseCheek(); return; }
  if (headpatPointer === e.pointerId) {
    if (canvas.hasPointerCapture(e.pointerId)) canvas.releasePointerCapture(e.pointerId);
    const rel = headpatEngine.release({ now: performance.now() });
    headpatPointer = null;
    pointerDownAt = null;
    dragging = false;
    if (rel.satisfied) {
      spawnHeadpatSparkle(e.clientX, e.clientY - 16);
      playHeadpatSoftSound('satisfied');
    }
    if (rel.shouldSpeak) speakDailyLine('headpat', 3.6);
    return;
  }
  if (dragging) {
    window.pet?.dragEnd();
  } else if (pointerDownAt && cheekMode === 'off') {
    headpatEngine.release({ now: performance.now() });
    const now = performance.now();
    if (now - (onPoke.lastClick || 0) < 350) {
      onPoke.lastClick = 0;
      cancelHeadpat();
      openComposer();
    } else {
      onPoke.lastClick = now;
      onPoke(pointerDownAt.region, pointerDownAt);
    }
  }
  pointerDownAt = null;
  dragging = false;
});
canvas.addEventListener('lostpointercapture', (e) => {
  if (cheekPointer === e.pointerId) cancelCheek('lostpointercapture');
  if (headpatPointer === e.pointerId) cancelHeadpat();
});
// ⚠️ 兜底：鼠标在她窗口外面松开 / 指针被系统取消 / 窗口失焦时，画布收不到 pointerup，
//    主进程会一直以为"还在拖拽"，于是每 16ms 按旧偏移钉住窗口 —— 实测能把她钉到屏幕外面
//    （y=−784，看着就像"坐/趴/蹲沉下去了"）。这几个监听专门用来收尾。
const endDragSafely = (e) => {
  if (e.pointerId === undefined || e.pointerId === cheekPointer) {
    if (e.type === 'pointerup' && cheekPointer !== null) releaseCheek();
    else if (e.type !== 'pointerup' && (cheekPointer !== null || cheekEngine.hasPendingState() || lastCheekFrame?.isActive)) {
      cancelCheek(e.type || 'blur');
    }
  }
  if (e.pointerId === undefined || e.pointerId === headpatPointer || (e.type !== 'pointerup' && headpatEngine.getState().state === 'armed')) {
    if (e.type === 'pointerup' && headpatPointer !== null) {
      const rel = headpatEngine.release({ now: performance.now() });
      headpatPointer = null;
      if (rel.satisfied) playHeadpatSoftSound('satisfied');
      if (rel.shouldSpeak) speakDailyLine('headpat', 3.6);
    } else if (e.type !== 'pointerup' && (headpatPointer !== null || headpatEngine.getState().state === 'armed')) {
      cancelHeadpat();
    }
  }
  pointerDownAt = null;
  if (!dragging) return;
  dragging = false;
  window.pet?.dragEnd();
};
window.addEventListener('pointerup', endDragSafely);
window.addEventListener('pointercancel', endDragSafely);
window.addEventListener('blur', endDragSafely);
window.addEventListener('contextmenu', (e) => {
  e.preventDefault();
  window.pet?.contextMenu();
});

// ── 把她的矩形报给主进程（做鼠标穿透）─────────────────────────────
// （"坐着时屁股底下的泡泡"2026-10-10 晚按用户要求整套移除——想恢复可从
//   main.js.bak-20261010-sit2 里把这段拣回来。）
let lastRect = null;
let lastStateSyncRectKey = null;
function reportStateSyncHitRect() {
  if (typeof window.pet?.stateSyncHitRect !== 'function') return;
  const rect = stateSyncPanel.getHitRect?.() || null;
  const clipped = rect ? {
    x: Math.max(0, Math.min(window.innerWidth, Number(rect.x) || 0)),
    y: Math.max(0, Math.min(window.innerHeight, Number(rect.y) || 0)),
    w: 0,
    h: 0,
  } : null;
  if (clipped) {
    clipped.w = Math.max(0, Math.min(window.innerWidth - clipped.x, Number(rect.w) || 0));
    clipped.h = Math.max(0, Math.min(window.innerHeight - clipped.y, Number(rect.h) || 0));
    if (clipped.w <= 0 || clipped.h <= 0) return;
  }
  const key = clipped ? `${clipped.x},${clipped.y},${clipped.w},${clipped.h}` : 'null';
  if (key === lastStateSyncRectKey) return;
  lastStateSyncRectKey = key;
  window.pet.stateSyncHitRect(clipped);
}
function reportHitRect() {
  if (!mesh) { reportStateSyncHitRect(); return; }
  mesh.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(mesh);
  const xs = [];
  const ys = [];
  for (const x of [box.min.x, box.max.x]) {
    for (const y of [box.min.y, box.max.y]) {
      for (const z of [box.min.z, box.max.z]) {
        const v = new THREE.Vector3(x, y, z).project(camera);
        xs.push((v.x + 1) / 2 * window.innerWidth);
        ys.push((1 - v.y) / 2 * window.innerHeight);
      }
    }
  }
  const rect = {
    x: Math.max(0, Math.min(...xs)),
    y: Math.max(0, Math.min(...ys)),
    w: 0,
    h: 0,
  };
  rect.w = Math.min(window.innerWidth, Math.max(...xs)) - rect.x;
  rect.h = Math.min(window.innerHeight, Math.max(...ys)) - rect.y;
  const changed = !lastRect || Math.abs(rect.x - lastRect.x) > 2 || Math.abs(rect.y - lastRect.y) > 2
    || Math.abs(rect.w - lastRect.w) > 2 || Math.abs(rect.h - lastRect.h) > 2;
  if (changed) {
    lastRect = rect;
    let control = null;
    if (sizeCtl.classList.contains('show')) {
      const box = sizeCtl.getBoundingClientRect();
      control = { x: box.x, y: box.y, w: box.width, h: box.height };
    }
    window.pet?.hitRect({ ...rect, control });
    window.__hitRect = rect;
  }
  reportStateSyncHitRect();
}

// 像素级命中判定：在 render() 之后采集 WebGL 绘制缓冲，只对人物可见像素及可见 UI 接管鼠标，
// 透明空白保持穿透（不会再被包围盒或隐藏控件误挡桌面点击）。
const hitDrawSize = new THREE.Vector2();
const hitPixelBuf = new Uint8Array(36);
const hoverCtl = createHoverControlController({ hideDelayMs: 260 });
let hoverHideTimer = null;
let cursorPos = null;
let cursorInWindow = false;
let lastInteractive = null;
let lastCaptureLock = null;
let lastPixelSample = { x: NaN, y: NaN, at: 0, alpha: 0 };
let lastHitResult = null;

function invalidateHitTest() {
  lastPixelSample.at = 0;
  lastPixelSample.x = NaN;
  lastPixelSample.y = NaN;
}

window.addEventListener('mousemove', (e) => {
  cursorPos = { x: e.clientX, y: e.clientY };
  cursorInWindow = true;
});
window.addEventListener('mouseleave', () => {
  cursorPos = null;
  cursorInWindow = false;
  invalidateHitTest();
});
window.pet?.onCursor?.((pos) => {
  if (!pos) {
    cursorPos = null;
    cursorInWindow = false;
    invalidateHitTest();
  } else {
    cursorPos = { x: pos.x, y: pos.y };
    cursorInWindow = true;
  }
});

function toDomRect(el) {
  if (!el) return null;
  const r = el.getBoundingClientRect();
  if (!r || r.width <= 0 || r.height <= 0) return null;
  return { x: r.left, y: r.top, w: r.width, h: r.height };
}

function collectVisibleDomRects() {
  const rects = [];
  if (state.composerOpen) {
    const compRect = toDomRect(composer);
    if (compRect) rects.push({ kind: 'composer', rect: compRect });
    if (chatDrawer && !chatDrawer.hidden) {
      const drawerRect = toDomRect(chatDrawer);
      if (drawerRect) rects.push({ kind: 'chatDrawer', rect: drawerRect });
    }
  }
  if (sizeCtl.classList.contains('show')) {
    const sizeRect = toDomRect(sizeCtl);
    if (sizeRect) rects.push({ kind: 'sizeCtl', rect: sizeRect });
  }
  if (timerPill && !timerPill.hidden) {
    const timerRect = toDomRect(timerPill);
    if (timerRect) rects.push({ kind: 'timerPill', rect: timerRect });
  }
  const panelRect = stateSyncPanel.getHitRect?.();
  if (panelRect && panelRect.w > 0 && panelRect.h > 0) {
    rects.push({ kind: 'stateSyncPanel', rect: panelRect });
  }
  return rects;
}

function sampleCanvasAlphaAt(pt, force = false) {
  if (!mesh || !pt) return 0;
  const now = performance.now();
  if (!force && pt.x === lastPixelSample.x && pt.y === lastPixelSample.y && (now - lastPixelSample.at) < 80) {
    return lastPixelSample.alpha;
  }
  renderer.getDrawingBufferSize(hitDrawSize);
  const box = cssToFramebufferSampleBox({
    x: pt.x,
    y: pt.y,
    viewportWidth: window.innerWidth,
    viewportHeight: window.innerHeight,
    bufferWidth: hitDrawSize.x,
    bufferHeight: hitDrawSize.y,
    radius: 1,
  });
  if (!box) {
    lastPixelSample = { x: pt.x, y: pt.y, at: now, alpha: 0 };
    return 0;
  }
  const gl = renderer.getContext();
  let alpha = 0;
  try {
    gl.readPixels(box.x, box.y, box.width, box.height, gl.RGBA, gl.UNSIGNED_BYTE, hitPixelBuf);
    alpha = maxAlphaInBuffer(hitPixelBuf, box.width * box.height);
  } catch {
    alpha = 0;
  }
  lastPixelSample = { x: pt.x, y: pt.y, at: now, alpha };
  return alpha;
}

function applyHoverControlState(res, now) {
  const hv = hoverCtl.update({
    hitPet: res.hitPet,
    hitControl: res.hitControl,
    inWindow: cursorInWindow,
    sizing: sizePointer !== null || volumePointer !== null,
    composerOpen: state.composerOpen,
    now,
  });
  if (hv.visible !== sizeCtl.classList.contains('show')) {
    sizeCtlShow(hv.visible);
  }
  if (hoverHideTimer) {
    clearTimeout(hoverHideTimer);
    hoverHideTimer = null;
  }
  if (hv.scheduleInMs > 0) {
    hoverHideTimer = setTimeout(() => {
      hoverHideTimer = null;
      if (lastHitResult) applyHoverControlState(lastHitResult, performance.now());
    }, hv.scheduleInMs + 8);
  }
}

function updateInteractive() {
  const captureLock = cheekPointer !== null || headpatPointer !== null || sizePointer !== null || volumePointer !== null || rec.active;
  const res = evaluateHitTest({
    cursor: cursorInWindow ? cursorPos : null,
    captureLock,
    domRects: collectVisibleDomRects(),
    sampleAlpha: (pt) => sampleCanvasAlphaAt(pt),
  });
  lastHitResult = res;
  if (res.interactive !== lastInteractive || res.lock !== lastCaptureLock) {
    lastInteractive = res.interactive;
    lastCaptureLock = res.lock;
    window.pet?.setInteractive({ interactive: res.interactive, lock: res.lock });
    window.__interactive = res.interactive;
  }
  applyHoverControlState(res, performance.now());
}

// ── 椅子（2026-10-10 用户点单：坐着的时候给她一把椅子）──────────────
// 全用基础几何拼的：四条金腿 + 白框 + 软粉坐垫 + 金色圆环靠背（配她的配色）。
// 只在她「坐着」时淡入；坐垫顶面自动贴到屁股底下、椅腿自动落到"地板"（≈她站立脚底）。
// 刻度/落点能现场调：window.__chairCfg（下一帧生效）；__chairReset() 让她下次坐时重新落位。
const chairCfg = {
  seatW: 4.8,            // 坐垫宽（要宽过她的裙摆，两侧才露得出来）
  seatD: 3.0,            // 坐垫深（浅一点：前缘别顶出她裙子外面）
  seatTopOffset: 0.78,   // 坐垫顶面 = 骨盆高度 − 这个数
  floorY: 0.55,          // 椅脚落在"地板"上的高度（≈她站立时的脚底）
  backZ: 0.3,            // 靠背离坐垫后缘往里多少
  backTop: 3.3,          // 靠背顶（相对坐垫顶的高度；≈她坐着的肩膀一带，不再做过高的大靠背）
  backW: 4.4,            // 靠背宽
};
const chair = new THREE.Group();
const chairMats = [];
const chairLegs = [];
function buildChair() {
  chair.clear();
  chairMats.length = 0;
  chairLegs.length = 0;
  // ⚠️ 这个场景没有环境贴图，metalness 高了会发黑 —— 用低金属度提亮金
  const gold = new THREE.MeshStandardMaterial({ color: 0xe6c07a, metalness: 0.25, roughness: 0.42, transparent: true, opacity: 0 });
  const ivory = new THREE.MeshStandardMaterial({ color: 0xf4f0e8, roughness: 0.6, transparent: true, opacity: 0 });
  const blush = new THREE.MeshStandardMaterial({ color: 0xf5c6cf, roughness: 0.85, transparent: true, opacity: 0 });
  chairMats.push(gold, ivory, blush);
  // 2026-11-15：OutlineEffect 对没有 outlineParameters 的材质也照样描（visible 跟原材质），
  // 椅子必须显式关掉，否则坐着时会多出一圈黑边。
  for (const m of chairMats) m.userData.outlineParameters = { visible: false };
  const W = chairCfg.seatW; const D = chairCfg.seatD;
  // 软坐垫：压扁的球（顶面贴着本地 y=0）
  const pillow = new THREE.Mesh(new THREE.SphereGeometry(W / 2, 24, 16), blush);
  pillow.scale.set(1, 0.38, D / W);
  pillow.position.y = -(W / 2) * 0.38;
  chair.add(pillow);
  // 白框（坐垫底下的板）
  const board = new THREE.Mesh(new THREE.BoxGeometry(W - 0.25, 0.22, D - 0.2), ivory);
  board.position.y = -(W / 2) * 0.38 * 2 - 0.05;
  chair.add(board);
  // 四条金腿：单位长（顶端在本地 y=0、往下长 1），落位时按高度 scale.y
  const legGeo = new THREE.CylinderGeometry(0.1, 0.145, 1, 10);
  legGeo.translate(0, -0.5, 0);
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    const leg = new THREE.Mesh(legGeo, gold);
    leg.position.set(sx * (W / 2 - 0.32), board.position.y - 0.1, sz * (D / 2 - 0.28));
    leg.rotation.z = -sx * 0.045;
    leg.rotation.x = sz * 0.045;
    chairLegs.push(leg);
    chair.add(leg);
  }
  // 靠背：正常高度（顶在她坐着的肩膀一带）——金框 + 软粉背板
  const backCz = -(D / 2) + chairCfg.backZ;
  const backTop = chairCfg.backTop;
  const backW = chairCfg.backW;
  const backPad = new THREE.Mesh(new THREE.BoxGeometry(backW, backTop - 0.6, 0.3), blush);
  backPad.position.set(0, (backTop - 0.6) / 2 + 0.25, backCz);
  chair.add(backPad);
  const backRail = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.11, backW + 0.15, 12), gold);
  backRail.rotation.z = Math.PI / 2;
  backRail.position.set(0, backTop, backCz);
  chair.add(backRail);
  for (const sx of [-1, 1]) {
    const post = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.08, backTop - 0.3, 10), gold);
    post.position.set(sx * (backW / 2), (backTop - 0.3) / 2 + 0.15, backCz);
    chair.add(post);
  }
  chair.visible = false;
}
buildChair();
scene.add(chair);
window.__chair = chair;
window.__chairCfg = chairCfg;
window.__chairRebuild = () => { buildChair(); chairPlaced = false; };
let chairFade = 0;
let chairPlaced = false;
window.__chairReset = () => { chairPlaced = false; };
window.__chairDbg = () => ({ placed: chairPlaced, fade: Number(chairFade.toFixed(2)), rem: Number(poseRemainder.toFixed(3)), vis: chair.visible });
function updateChair(dt) {
  const want = CHAIR_ON && postureTarget === 'sit';   // 2026-10-11 用户点单：椅子整套关掉（?chair=1 可恢复）
  if (want && !chairPlaced && poseRemainder < 0.02 && bones['下半身']) {
    // 落位：坐垫顶面贴屁股、椅腿落到地板（都在她的画布坐标系里，窗口挪了也不跑）
    const V = bones['下半身'].position.constructor;
    const hip = bones['下半身'].getWorldPosition(new V());
    const seatTop = hip.y - chairCfg.seatTopOffset;
    chair.position.set(hip.x, seatTop, hip.z - 0.12);
    const legTopLocal = chairLegs[0].position.y;
    const legLen = Math.max(0.8, seatTop - chairCfg.floorY + legTopLocal);
    for (const leg of chairLegs) leg.scale.y = legLen;
    chairPlaced = true;
  }
  chairFade += ((want ? 1 : 0) - chairFade) * Math.min(1, dt * 3.0);
  chair.visible = chairFade > 0.01;
  if (chair.visible) for (const m of chairMats) m.opacity = Math.max(0, Math.min(1, chairFade));
  if (!want && chairFade < 0.02) chairPlaced = false;
}

// ── 主循环 ─────────────────────────────────────────────────────────
let hitTimer = 0;
function tick() {
  const dt = Math.min(0.05, clock.getDelta());
  const t = clock.elapsedTime;
  // 跨屏拖动时 devicePixelRatio 会变（如 1x 外接屏 ↔ 1.5x/2x 笔记本屏）。
  // 只在启动时设一次的话，拖过去后备缓冲还是旧 DPR，整只角色发虚。
  // 每帧一次数值比较可忽略；真变化时 setPixelRatio 才重建缓冲。上限来自 ?dpr=（默认 2）。
  const dpr = Math.min(window.devicePixelRatio || 1, DPR_CAP);
  if (dpr !== renderer.getPixelRatio()) renderer.setPixelRatio(dpr);
  if (mesh) {
    applyIdle(dt, t);
    sparseMorphController?.update();
    updateBeat();
    tickBehavior(dt);
    tickDrowsy();               // 困的自动进出：没动静就犯困、人回来就惊醒
    updateChair(dt);            // 椅子：坐着时淡入，坐垫自动落到她屁股底下
    hitTimer += dt;
    // 2026-10-25：0.12s → 0.25s。命中矩形只在"她在窗口内移动"时变化（走路/换姿势），
    // 0.25s 的陈旧度对悬停判定无感；渲染层→主进程的常驻 IPC 频次减半。
    if (hitTimer > 0.25) { hitTimer = 0; reportHitRect(); }
    syncSitTall();              // 坐姿加高/还原窗口（2026-10-11）
  }
  if (state.bubbleUntil && performance.now() / 1000 > state.bubbleUntil) {
    bubbleEl.classList.remove('show');
    state.bubbleUntil = 0;
  }
  window.__mouth = Number(mouthValue.toFixed(3));
  window.__voicePlaying = voicePlaying;
  const posAttr = mesh?.geometry?.attributes?.position;
  const posVerBeforeCheek = posAttr ? posAttr.version : 0;
  cheekGesture?.apply(dt);
  if (posAttr && posAttr.version !== posVerBeforeCheek) {
    window.__posNeedsUpdateCount = (window.__posNeedsUpdateCount || 0) + 1;
  }
  if (OUTLINE_ON) outlineEffect.render(scene, camera);   // 正常渲染 + 描边 pass（背面外扩）
  else renderer.render(scene, camera);
  if (mesh) updateInteractive();
  cheekGesture?.restore();
  requestAnimationFrame(tick);
}

// ── 加载模型 ───────────────────────────────────────────────────────

// ── 内存优化（2026-10-22）：morph 白名单前置到 GeometryBuilder ─────────
// 红色 PMX 自带 232 个 morph，全身 position 缓冲约 257 MiB；应用只用 16 个名字。
// 且 setMorph 对缺失 morph 安全 no-op。旧做法是加载完再裁 morph 缓冲，
// 峰值内存照样爆；现在交给 MMDLoader，在生成 morph attribute 之前就只产出这 16 个。
// 默认加载器行为不变：只有显式 setMorphWhitelist 才会过滤。
// 表情白名单按形态/角色分表（2026-10-26）：白名单按名字精确匹配，不同角色的表情名
// 完全不同——娅娅四套（达妮娅管线）共用一版；两个新角色各自的清单来自体检
// （research/new-characters-2026-10-26/），覆盖眨眼/视线/口型/常用情绪。
const DANIA_MORPHS = ['まばたき', 'left', 'right', 'up', 'down',
  'あ', 'い', 'う', 'え', 'お', '口', 'にこり', '笑い', '照れ', 'びっくり', '笑い目'];
const MORPH_ALLOW_BY_FORM = {
  red: buildCheekMorphWhitelist(DANIA_MORPHS, 'red'),
  blue: buildCheekMorphWhitelist(DANIA_MORPHS, 'blue'),
  solar5: buildCheekMorphWhitelist(DANIA_MORPHS, 'solar5'),
  white: buildCheekMorphWhitelist(DANIA_MORPHS, 'white'),
  // 爱弥斯（鸣潮_爱弥斯1.05.pmx）：基础表情 + 原生脸颊互动表情与 emo3 符号定位槽
  aimisi: buildCheekMorphWhitelist(DANIA_MORPHS, 'aimisi'),
  // 西格莉卡：16 个基础表情 + 原生脸颊互动表情与 Facial 顶点符号（#/汗/はちゅ）
  sigrid: buildCheekMorphWhitelist([
    'まばたき', 'Left', 'Right', 'Up', 'Down',
    'あ', 'い', 'う', 'え', 'お', 'ああ', 'にこり', '照れ', 'びっくり', '笑い目+', 'ウィンク２',
  ], 'sigrid'),
  // 莉莉三套（1.05/护士服/黑丝裤袜）：含原生脸颊互动表情与 emo43 顶点符号
  lily: buildCheekMorphWhitelist(DANIA_MORPHS, 'lily'),
  lily_nurse: buildCheekMorphWhitelist(DANIA_MORPHS, 'lily_nurse'),
  lily_tights: buildCheekMorphWhitelist(DANIA_MORPHS, 'lily_tights'),
};

// 驱动逻辑用"角色中立名"（达妮娅名）调用，M() 按当前形态映射成实际名：
// 视线/口型/情绪的 setMorph 调用点全部经 M() 取名；未列映射 = 名字相同。
// （体检实证：西格莉卡视线方向与达妮娅同向，Left meanDx=+0.153 ≈ 达妮娅 left +0.122，换名无需翻符号）
const MORPH_ALIASES_BY_FORM = {
  red: {}, blue: {}, solar5: {}, white: {}, aimisi: {},
  sigrid: { left: 'Left', right: 'Right', up: 'Up', down: 'Down', '口': 'ああ', '笑い目': '笑い目+' },
  lily: {}, lily_nurse: {}, lily_tights: {},
};
const M = name => MORPH_ALIASES_BY_FORM[formKey]?.[name] || name;
const EXTRA_MORPH_ALIASES_BY_FORM = {
  sigrid: {
    '口角上げ': ['口角上げ左', '口角上げ右'],
    '口角下げ': ['口角下げ左', '口角下げ右'],
  },
};
function resolveEmotionMorphTargets(name) {
  const mapped = EXTRA_MORPH_ALIASES_BY_FORM[formKey]?.[name];
  if (mapped) return mapped;
  return [M(name)];
}
let requestedForm;
let loadingModel = false;
function disposeModel(model) {
  const textures = new Set();
  for (const mat of model.material) {
    for (const value of Object.values(mat)) if (value?.isTexture) textures.add(value);
    for (const uniform of Object.values(mat.uniforms || {})) {
      if (uniform.value?.isTexture) textures.add(uniform.value);
    }
    mat.dispose();
  }
  for (const tex of textures) tex.dispose();
  model.geometry.dispose();
  model.skeleton?.dispose();
}
async function switchModel(key) {
  if (!Object.hasOwn(FORMS, key)) return;
  if (mesh && formKey === key && !loadingModel) {
    window.pet?.modelState?.({ state: 'running', form: key });
    return;
  }
  requestedForm = key;
  if (loadingModel) return;
  loadingModel = true;
  try {
    while (!mesh || formKey !== requestedForm) {
      const next = requestedForm;
      const form = FORMS[next];
      status('加载中：' + form[2]);
      let candidate;
      try {
        candidate = await new Promise((resolve, reject) => {
          const manager = new THREE.LoadingManager();
          let parsed;
          manager.onLoad = () => { if (parsed) resolve(parsed); };
          const loader = new MMDLoader(manager);
          loader.setMorphWhitelist(MORPH_ALLOW_BY_FORM[next] || DANIA_MORPHS);
          loader.load(modelRoot + form.map(encodeURIComponent).join('/'), model => { parsed = model; },
            undefined, error => { if (!parsed) reject(error); });
        });
      } catch (error) {
        if (requestedForm !== next) continue;
        window.__error = String(error);
        status('加载失败：' + form[2]);
        window.pet?.modelState?.({
          state: 'error',
          form: next,
          error: String(error?.message || error || '模型加载失败'),
          keepingCurrent: Boolean(mesh),
        });
        if (mesh) say('模型加载失败，继续使用当前外观。', 4);
        break;
      }
      if (requestedForm !== next) { disposeModel(candidate); continue; }
      installModel(next, candidate);
    }
  } finally {
    loadingModel = false;
  }
}
function installModel(next, loaded) {
    const first = !mesh;
    if (mesh) {
      cancelFreeActivity();
      stopRoleVoice();
      cancelCheek('model-switch');
      cheekGesture = null;
      beatGame = null;
      cheekMode = 'off';
      cheekOwnedMorphs.clear();
      mixer?.stopAllAction();
      mixer?.uncacheRoot(mesh);
      mixer = null;
      motionFade = null;
      motionPlaying = false;
      pmot.name = null;
      document.body.classList.remove('motioning');
      disposePhysics(physics);
      physics = null;
      physicsBones = [];
      SEC.ready = false;
      SEC.hipInit = false;
      SEC.hipQInit = false;
      SEC.hipAcc.set(0, 0, 0);
      SEC.omega.set(0, 0, 0);
      SEC.restQuat.clear(); SEC.restPos.clear(); SEC.baseQ.clear();
      SEC.hipVel.set(0, 0, 0);
      bones = {};
      scene.remove(mesh);
      disposeModel(mesh);
    }
    formKey = next;
    applyRoleUiTheme(next);
    invalidateHitTest();
    const form = FORMS[next];
    updateModelLighting(next);
    mesh = loaded;
    scene.add(mesh);
    // ── 清晰度（2026-10-25）：贴图各向异性过滤 ──────────────────────
    // MMDLoader 产出的贴图默认 anisotropy=1：正对相机没问题，但袖口/裙摆/头发
    // 这类斜视角表面，1024 贴图被压进几百像素高的窗口里会明显发糊。
    // 在首帧渲染前设置（此时贴图尚未上传 GPU），首次上传即生效，无重传成本。
    // 代价可忽略（现代 GPU 各向异性采样是硬件能力），不增加显存。
    // gradientMap（toon 渐变查找表）不动：NearestFilter 是它的语义要求。
    {
      const maxAniso = renderer.capabilities.getMaxAnisotropy();
      for (const material of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
        if (!material) continue;
        for (const key of ['map', 'matcap']) {
          const t = material[key];
          if (t && t.isTexture) t.anisotropy = maxAniso;
        }
      }
      window.__maxAnisotropy = maxAniso;   // 调试/验收用
    }
    // ── fresnel rim（2026-11-15）：MMDToonShader 已加 uniform，这里按参数打开 ──
    // 原来的"rim"只是一盏朝后的方向光；这个给边缘一个真正的视角依赖高光。
    // ?rim= 强度（0 关，默认 0.30）/?rimpow= 幂次（默认 2.6）/?rimcol= 十六进制颜色（默认暖白）。
    {
      const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      const rimStrength = params.has('rim') ? Number(params.get('rim')) : (lilyForm ? 0.11 : (furSleeveForm ? 0.14 : 0.30));
      const rimPower = Number(params.get('rimpow')) || (lilyForm ? 3.3 : 2.6);
      const rimColor = new THREE.Color(parseInt(params.get('rimcol') || (lilyForm ? 'e8e2ff' : 'fff1e0'), 16));
      for (const material of materials) {
        if (!material?.uniforms?.rimStrength) continue;
        material.uniforms.rimStrength.value = rimStrength;
        material.uniforms.rimPower.value = rimPower;
        material.uniforms.rimColor.value.copy(rimColor);
      }
      window.__rim = { strength: rimStrength, power: rimPower };
      // 描边粗细整体缩放（?outscale=）
      if (OUT_SCALE !== 1) {
        for (const material of materials) {
          const op = material?.userData?.outlineParameters;
          if (op && op.thickness !== undefined) op.thickness *= OUT_SCALE;
        }
      }
      // ── 眼部防过曝（2026-11-15 诊断，证据见 research/visual-check-模型精细度-20261115/）──
      // 症状：虹膜贴图的深紫+金瞳环被渲染成粉蓝白（用户对照人物卡反馈"眼睛白白的"）。
      // 运行时逐层实验定位（round3/4/6/7）：隐藏 hi 高光层/白眼球层/关眼 rim 都无效；
      // 根因是 ambient(1.9) + 眼球正面 toon 渐变照度把 Eye_D 的中间调推过 1.0 → 过曝洗色
      // （Neutral tonemap 再把过曝区压成粉蓝）。
      // 修复（round7 四变体对比选定 I）：只压虹膜基层——toon 渐变关 + emissive 清零 +
      // color 压暗（0.75，round9 扫描 0.55/0.65/0.72/0.80 后按用户"略深了"反馈定值；
      // 0.55 偏深、0.80 略亮）。眼白层/高光层/睫毛全部不动（眼白保持纯白、高光保留"神"）。
      // 规则按名字匹配虹膜基层：达妮娅管线 MI_Eye1/MI_Eye2、爱弥斯 MI_Eye、西格莉卡 Eye_、莉莉 eye
      // （各模型虹膜基层同构）。?iris=0.68 现场微调；
      // ?eyeflat=1 完全恢复原始行为。
      if (params.get('eyeflat') !== '1') {
        const irisK = Number(params.get('iris')) || (lilyForm ? 0.92 : 0.75);
        let irisMats = 0;
        for (const material of materials) {
          if (!material?.uniforms?.gradientMap) continue;
          const nm = (material.name || '').toLowerCase();
          if (!/^(mi_eye\d*|eye_|eye)$/.test(nm)) continue;
          // 红形态的 Eye1_D 已绘制完整的深紫、青蓝与金环渐变。基层按原图显示，
          // 高光仍由原模型的独立材质绘制，避免场景填充光或色调映射二次改变眼色。
          if (furSleeveForm && nm === 'mi_eye1') {
            material.color.setScalar(Number(params.get('iris')) || 1);
            material.toneMapped = false;
            material.fragmentShader = material.fragmentShader.replace(
              '#include <opaque_fragment>',
              'outgoingLight = diffuseColor.rgb;\n#include <opaque_fragment>'
            );
            irisMats++;
            continue;
          }
          material.color.setScalar(irisK);
          material.uniforms.gradientMap.value = null;
          material.emissive.setScalar(0);
          irisMats++;
        }
        window.__irisFix = irisMats;
        window.__irisK = furSleeveForm ? (Number(params.get('iris')) || 1) : irisK;
      }
    }
    // ── 形态条件化材质修复（2026-10-25）：黑娅娅胸口"声痕"镂空板透桌面 ──
    // 现象：blue 形态胸口星形饰件区域半透明，桌面文字穿透（用户截图 + blue-before-capture.png
    // 品红底透色都在同一位置）；red/solar5/white 无此症状。
    // 依据（research/blue-transparency-fix-2026-10-25/，全部为脚本实测）：
    //   · 材质表对照（dump-materials.mjs）：蓝模 28 个、红模 33 个材质的 PMX diffuse alpha
    //     全部 = 1.0，按名对齐无可疑差值——不存在"不透明度被调低"，改 opacity 无对象可修。
    //   · 「声痕」（蓝模材质表 idx 16）是蓝模独有材质，红模/solar5/white 的材质表里都没有
    //     （逐个解析核对过）。它的贴图 tex/T_R2T1DaniyaMd10011Fx_D.png 使用区 656 个采样点
    //     alpha 直方图 = {0:323, 1-127:3, 128-252:20, 253-254:2, 255:308}——一块比星形大的
    //     镂空板（约一半全透明），透明区 RGB 纯黑（check-textures.mjs / finalize.mjs）。
    //   · 机制：MMDLoader 给所有 MMD 材质恒设 CustomBlending+SrcAlpha（MMDLoader.js:1221-1225），
    //     three.module.js:23240 只对 NormalBlending&&!transparent 关混合 → 贴图 alpha 直接
    //     写进画布 alpha；透明窗口合成时 alpha<1 的像素就让桌面透进来。且镂空片元仍写深度，
    //     把她胸口皮肤挡在深度测试外，皮肤补不上来 → 文字穿透"身体"。
    // 修法：alphaTest=0.5 镂空。alpha<0.5 的片元整片 discard（不写色、不写深度）→ 身后皮肤
    //     正常渲染；星形主体（alpha=255）完全不透明。直方图 0/255 两极分布，0.5 阈值两侧都
    //     干净；透明区 RGB 本来就是黑色，也不存在"强制不透明露出黑底"的副作用。
    // 安全性：formKey==="blue" 且材质名精确匹配「声痕」双重限定；眼睛高光（hi li/hi*.png）、
    //     头发高光（*_hi.png）、圈、emo 这些两形态一致且本来就该镂空的材质一律不动；
    //     不复制贴图（零额外显存），不改共享 shader。
    if (formKey === 'blue') {
      for (const material of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
        if (material?.name !== '声痕') continue;
        material.alphaTest = 0.5;                  // 驱动 USE_ALPHATEST（three.module.js:20574→20005）
        if (material.uniforms?.alphaTest) material.uniforms.alphaTest.value = 0.5; // ShaderMaterial 的 uniform 不会被 renderer 自动同步（refreshUniformsCommon 只管内置材质）
        material.needsUpdate = true;
      }
    }
    // 莉莉自发光归一化：压低整体发灰泛白（黑丝裤袜版原始 ambient=0.65 转线性约 0.076，与原皮 0.043 拉齐），眼瞳除外。
    if (lilyForm) {
      for (const material of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
        if (!material || !material.emissive) continue;
        const nm = (material.name || '').toLowerCase();
        if (nm === 'eye') continue;
        const scale = material.emissive.r > 0.06 ? 0.45 : 0.78;
        material.emissive.multiplyScalar(scale);
        if (material.uniforms?.emissive?.value) material.uniforms.emissive.value.copy(material.emissive);
      }
    }
    // 莉莉原皮/护士服头发叠加高光层防 Z-fighting：MI_Bangs1+/MI_Hair1+ 与底层发片共面且 95%~99% 透明，
    // 关掉 depthWrite 并偏移深度，同时关闭重复描边，避免微动/开物理时整片头发高频闪烁。
    if (formKey === 'lily' || formKey === 'lily_nurse') {
      for (const material of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
        if (!material || (material.name !== 'MI_Bangs1+' && material.name !== 'MI_Hair1+')) continue;
        material.depthWrite = false;
        material.polygonOffset = true;
        material.polygonOffsetFactor = -1;
        material.polygonOffsetUnits = -1;
        if (material.userData?.outlineParameters) material.userData.outlineParameters.visible = false;
        material.needsUpdate = true;
      }
    }
    // 莉莉黑丝裤袜版材质穿搭预设：three.js MMDLoader 不执行 PMX 材质表情（type=8），
    // 这里直接按「黑丝裤袜 + 紫色高跟凉鞋（主裙保持不透明）」预设显隐对应材质，并隐藏其余未启用换装部件。
    if (formKey === 'lily_tights') {
      const HIDE_MATS = new Set(['素体_腰部裸肤', '下身_蕾丝内裤', '丝袜_白丝花纹过膝袜', '鞋履_白色系带短靴']);
      const SHOW_MATS = new Set(['素体_腰部裤袜边', '下身_黑丝裤袜蕾丝', '丝袜_透肉黑丝腿部', '丝袜_透肉黑丝足部', '鞋履_紫色高跟凉鞋']);
      for (const material of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
        if (!material) continue;
        if (HIDE_MATS.has(material.name)) {
          material.opacity = 0;
          material.visible = false;
          material.needsUpdate = true;
        } else if (SHOW_MATS.has(material.name)) {
          material.opacity = 1;
          material.transparent = false;
          material.visible = true;
          material.needsUpdate = true;
        } else if (material.opacity <= 0.001) {
          // 其余未启用的透纱/裸足/换衣材质直接置不可见，避免幽灵描边或深度干扰
          material.visible = false;
          material.needsUpdate = true;
        }
      }
      // 修复原模型「服饰_哥特宽袖」右侧 504 个顶点错绑到「左腕」骨骼的问题
      const skelBones = mesh.skeleton?.bones || [];
      const leftArmIdx = skelBones.findIndex((b) => b?.name === '左腕');
      const rightArmIdx = skelBones.findIndex((b) => b?.name === '右腕');
      const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      const sleeveMatIdx = mats.findIndex((m) => m?.name === '服饰_哥特宽袖');
      const geom = mesh.geometry;
      const posAttr = geom?.getAttribute('position');
      const skinIndexAttr = geom?.getAttribute('skinIndex');
      const skinWeightAttr = geom?.getAttribute('skinWeight');
      const indexAttr = geom?.getIndex();
      let fixedVerts = 0;
      if (leftArmIdx >= 0 && rightArmIdx >= 0 && sleeveMatIdx >= 0 && posAttr && skinIndexAttr && skinWeightAttr) {
        const seenVerts = new Set();
        for (const g of geom.groups || []) {
          if (g.materialIndex !== sleeveMatIdx) continue;
          const end = g.start + g.count;
          for (let i = g.start; i < end; i++) {
            const vi = indexAttr ? indexAttr.getX(i) : i;
            if (seenVerts.has(vi)) continue;
            seenVerts.add(vi);
            if (posAttr.getX(vi) >= -0.5) continue;
            let changed = false;
            const slots = [
              [skinIndexAttr.getX(vi), skinWeightAttr.getX(vi), (v) => skinIndexAttr.setX(vi, v)],
              [skinIndexAttr.getY(vi), skinWeightAttr.getY(vi), (v) => skinIndexAttr.setY(vi, v)],
              [skinIndexAttr.getZ(vi), skinWeightAttr.getZ(vi), (v) => skinIndexAttr.setZ(vi, v)],
              [skinIndexAttr.getW(vi), skinWeightAttr.getW(vi), (v) => skinIndexAttr.setW(vi, v)],
            ];
            for (const [idx, w, setter] of slots) {
              if (idx === leftArmIdx && w > 0) {
                setter(rightArmIdx);
                changed = true;
              }
            }
            if (changed) fixedVerts += 1;
          }
        }
        if (fixedVerts > 0) skinIndexAttr.needsUpdate = true;
      }
      window.__sleeveFixCount = fixedVerts;
    }
    cheekProfile = getCheekProfile(next);
    rebuildManagedSymMorphs(cheekProfile);
    if (cheekProfile) cheekEngine.setProfile(cheekProfile);
    else cheekEngine.cancel('no-profile');
    void cheekSfx.setCharacter(cheekProfile?.id || 'default');
    cancelHeadpat({ resetCooldowns: true });
    replyEmotion.clear({ resetCooldown: true });
    emotionOwnedMorphs.clear();
    morphs = { dict: mesh.morphTargetDictionary || {}, inf: mesh.morphTargetInfluences || [] };
    cheekGesture = cheekProfile ? createCheekGesture(mesh, camera, canvas, cheekProfile) : null;
    if (params.get('morph') !== 'dense') sparseMorphController = createSparseMorphController(mesh);
    window.__sparseMorphStats = sparseMorphController?.stats || { mode: 'dense' };
    window.__sparseMorphUpdate = () => sparseMorphController?.update();
    if (sparseMorphController) {
      const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (const material of materials) if (material) material.needsUpdate = true;
    }
    // 调试/验收：原始 vs 实际生成的 morph 数与字节
    const morphStats = mesh.geometry.userData?.MMD?.morphStats || null;
    window.__morphStats = morphStats;
    if (morphStats) {
      console.log(`[morph] 原始 ${morphStats.sourceMorphCount} 个 / `
        + `${(morphStats.sourceBytes / 1048576).toFixed(1)} MiB → 生成 `
        + `${morphStats.generatedMorphCount} 个 / ${(morphStats.generatedBytes / 1048576).toFixed(1)} MiB`);
    }

    // ── 内存优化（2026-10-15）：剥离未使用的 morph
    // （morph 白名单已在 MMDLoader 侧前置过滤，这里不再做后置裁剪。）
    bindPos = {};
    bindRot = {};
    for (const b of mesh.skeleton?.bones ?? []) {
      bones[b.name] = b;
      bindPos[b.name] = b.position.clone();
      bindRot[b.name] = b.quaternion.clone();
    }
    // 手臂自然下垂一点（默认是 A 字站姿，收一点更像站在桌边）
    // 手臂放下多少（度）：模型原始是 A 字张开，放下来更像"站在旁边陪着"。
    // 2026-10-10 用 Blender 重新量过权重：手臂转到 24° 时**裙摆材质 12218 个顶点位移为 0**，
    // 跟着手臂走的是袖子 / 手套 / 毛袖（跟着动才是对的）。所以"裙子会被拽走"是误判——
    // 当初看到的其实是袖子层盖过来。实测 −25° 时袖子自然垂在身侧、裙子不受影响。
    // 想调：?armdrop=<度>（0 = 保持模型原始姿势；实测 −40° 起袖子会明显盖到裙子上）。
    const armDrop = (Number(params.get('armdrop') ?? -25) * Math.PI) / 180;
    if (armDrop && bones['左腕']) bones['左腕'].rotation.z += armDrop;
    if (armDrop && bones['右腕']) bones['右腕'].rotation.z -= armDrop;
    // 记录"默认姿态"作为基准：之后所有姿态/待机微动都是在这个基准上叠加
    baseRot = {};
    basePos = {};
    for (const [name, b] of Object.entries(bones)) {
      baseRot[name] = { x: b.rotation.x, y: b.rotation.y, z: b.rotation.z };
      basePos[name] = b.position.clone();
    }
    bindLilySleeves();
    stanceCurrent = {};
    setStance(stanceName);
    basePose = { centreY: basePos['センター']?.y ?? 0 };
    if (first && params.get('pose')) setPosture(params.get('pose'));
    window.__mesh = mesh;          // 调试用
    window.__camera = camera;      // 调试用（量姿势在屏幕上的实际范围）

    resize();
    frameCamera();
    if (first) tick();
    // 物理：Ammo 懒加载（2026-10-15 优化）——默认 off 不拉 wasm；开物理时才按需加载
    if (physicsMode === 'off') {
      setPhysicsMode('off');
    } else {
      window.__ensureAmmo?.().then((ok) => {
        if (!ok) { window.__physicsError = 'Ammo 没加载成功'; return; }
        setPhysicsMode(physicsMode);
      });
    }
    if (first) setInterval(pollHerMessages, 4000);
    if (first) startGazePoll();               // 全局鼠标跟随（眼神）——模型就位后才开始轮询
    // 表情诊断（2026-11-15）：按"角色中立名"核对实际存在的 morph，配新模型时一眼看出缺什么。
    // setMorph 对缺失名字安全 no-op 并返回 false，所以这里置 0 无任何视觉影响。
    window.__morphCheck = {
      blink: setMorph(M('まばたき'), 0), left: setMorph(M('left'), 0), right: setMorph(M('right'), 0),
      up: setMorph(M('up'), 0), down: setMorph(M('down'), 0),
      mouth: setMorph(M('口'), 0), smile: setMorph(M('にこり'), 0), laugh: setMorph(M('笑い'), 0),
      blush: setMorph(M('照れ'), 0), surprise: setMorph(M('びっくり'), 0), smileEyes: setMorph(M('笑い目'), 0),
    };
    if (first) setTimeout(async () => {
      const st = await window.pet?.bridgeStatus?.();
      if (st?.ok) {
        await pollHerMessages();
        say('我在这儿呢～', 4);
        playProcedural('greeting');      // 2026-11-15：连线成功打个招呼（程序化动作）
      } else {
        say('（连不上她的那边，先自己待会儿）', 5);
      }
    }, 800);
    window.__ready = true;
    if (first) {
      const epoch = roleVoiceEpoch;
      window.pet?.claimOpeningVoice?.(formKey).then(pref => {
        if (!pref || epoch !== roleVoiceEpoch) return;
        roleVoiceEnabled = pref.enabled;
        if (pref.opening) playLilyLine('opening');
      }).catch(() => {});
    }
    window.pet?.modelState?.({ state: 'running', form: next });
    window.__morphCount = Object.keys(morphs.dict).length;
    window.__boneCount = Object.keys(bones).length;
    status(`已加载 ${form[2]}\n顶点 ${mesh.geometry.attributes.position.count} · 骨骼 ${window.__boneCount} · 表情 ${window.__morphCount}`);
    try { localStorage.setItem('deniaForm', next); } catch {}
    reportUiState();
}
switchModel(formKey);


window.pet?.onCommand?.((cmd) => {
  if (cmd.startsWith('model:')) { void switchModel(cmd.slice(6)); return; }
  if (cmd.startsWith('cheek:')) { changeCheekMode(cmd.slice(6)); return; }
  if (cmd === 'wave') { state.wave = 1; say('在呢在呢～', 3); }
  if (cmd === 'rest') { state.smile = 0.1; say('那我先歇会儿。', 3); }
  if (cmd === 'chat') {
    openComposer();
    say('嗯？你说。', 3);
  }
  if (cmd === 'chat:voice') {
    openComposer();
    say('按住 🎤 说话，松开就发给她～', 6);
  }
  if (cmd === 'voice:mode:hold' || cmd === 'voice:mode:hands') {
    const m = cmd.endsWith('hands') ? 'hands' : 'hold';
    try { localStorage.setItem('voiceMode', m); } catch { /* 忽略 */ }
    if (m === 'hold') handsFreeStop(true);
    if (m === 'hands') handsFreeStart();     // 2026-10-11：选免提就直接开麦（不用再点 🎤）
    reportUiState();
    say(m === 'hands' ? '（免提到手——已经开麦，直接说就行；再点 🎤 就关）' : '（按住说话模式：按着 🎤 说话）', 6);
  }
  if (cmd === 'lock:toggle') toggleLock();
  if (cmd.startsWith('timer:focus:')) {
    const min = Number(cmd.slice('timer:focus:'.length));
    const preset = POMODORO_PRESETS[min] || POMODORO_PRESETS[25];
    const started = companionTimer.startFocus({ ...preset, formKey });
    renderTimerPill();
    handleCompanionReminderEvent(started.event);
    return;
  }
  if (cmd === 'timer:toggle-pause') {
    const st = companionTimer.togglePause();
    renderTimerPill();
    say(st.paused ? '（专注先暂停一下～）' : '（继续专注计时啦～）', 3);
    return;
  }
  if (cmd === 'timer:stop') {
    companionTimer.stopFocus();
    renderTimerPill();
    say('（好呀，先结束这轮番茄钟～）', 3);
    return;
  }
  if (cmd.startsWith('timer:care:')) {
    const min = Number(cmd.slice('timer:care:'.length));
    if (CARE_INTERVAL_OPTIONS.includes(min)) {
      companionTimer.setCareInterval(min);
      renderTimerPill();
      say(min > 0 ? `（记好啦，每 ${min} 分钟提醒你喝水或伸展一下～）` : '（喝水 / 伸展定时提醒先关掉啦）', 4);
    }
    return;
  }
  // 2026-10-11 用户点单：看屏幕接入（走现有 pet-chat；桥接会现拍全分辨率桌面挂给她）
  if (cmd === 'screen:look') { window.pet?.peek?.(); sendText('看看屏幕'); }
  if (cmd === 'screen:watch') startWatch(getWatchMode());
  if (cmd === 'screen:watch:quiet') startWatch('quiet');
  if (cmd === 'screen:watch:chatty') startWatch('chatty');
  if (cmd === 'screen:stop') sendText('别看了');
  if (cmd === 'screen:allow30') sendText('允许你看屏幕 30 分钟');
  if (/^(pose|motion|pmotion):/.test(cmd)) cancelFreeActivity();
  if (cmd.startsWith('pose:')) {
    const name = cmd.slice(5);
    setPosture(name);
    const label = POSTURES[postureTarget]?.label || '';
    say(label ? '（换了个姿势：' + label + '）' : '', 2);
  }
  if (cmd.startsWith('motion:')) playMotion(cmd.slice(7));
  if (cmd.startsWith('pmotion:')) playProcedural(cmd.slice(8));
  if (cmd === 'free:toggle') {
    behavior.free = !behavior.free;
    freeRoamSynced = behavior.free;
    if (!behavior.free) cancelFreeActivity();
    behavior.timer = behavior.free ? 3 : Infinity;
    say(behavior.free ? '那我到处走走了～' : '那我待在这儿不动。', 3);
    reportUiState();
  }
  if (cmd.startsWith('phys:')) {
    const mode = cmd.slice(5);
    if (mode.startsWith('blend')) {
      physicsBlend = Number(mode.slice(5)) || 0.55;
      window.__physics = { ...(window.__physics || {}), blend: physicsBlend };
      say('（飘动力度：' + Math.round(physicsBlend * 100) + '%）', 2.5);
      return;
    }
    setPhysicsMode(mode);
    const label = { safe: '只让裙摆和头发飘', skirt: '只让裙摆飘', full: '全部飘（可能穿模）', off: '不动了' }[mode] || mode;
    say('（物理：' + label + '）', 2.5);
  }
});

window.pet?.onFeed?.((p) => {
  const x = Number(p?.x);
  const y = Number(p?.y);
  feedHer(p?.kind || 'random', Number.isFinite(x) ? x : undefined, Number.isFinite(y) ? y : undefined);
});

window.__setPosture = setPosture;
window.__postures = Object.keys(POSTURES);
window.__POSTURES = POSTURES;            // 试摆用：能直接改数值再 setPosture 看效果
window.__setDrowsy = (on, startle = true) => (on ? enterDrowsy('manual') : exitDrowsy(startle));
window.__drowsyState = () => ({ on: drowsy.on, mode: drowsy.mode, blend: Number(drowsy.blend.toFixed(3)), startle: Number(drowsy.startle.toFixed(2)), idleSeconds });
window.__feed = (k, x, y) => feedHer(k || 'random', x, y);
window.__feedState = () => ({ active: feed.active, t: Number(feed.t.toFixed(2)), count: feedCountToday });
window.__headXY = headScreenPos;
window.__sendText = sendText;
window.__voice = { start: () => startListening(), stop: () => stopListening(), handsOn: () => handsFreeStart(), handsOff: (q) => handsFreeStop(q), seg: () => hfStopSegment(), state: () => ({ on: hf.on, rec: !!hf.mr, speech: hf.speech, floor: Number((hf.floor || 0).toFixed(4)), level: Number((hf.level || 0).toFixed(4)) }) };
window.__toggleLock = () => toggleLock();
window.__setVoiceMode = (m) => { try { localStorage.setItem('voiceMode', m); } catch { /* 忽略 */ } reportUiState(); };
window.__sizeCtlShow = (on) => {
  hoverCtl.force(on);
  sizeCtlShow(on);
};
window.__hitTestDebug = {
  probe(x, y) {
    const pt = { x, y };
    return evaluateHitTest({
      cursor: pt,
      captureLock: cheekPointer !== null || headpatPointer !== null || sizePointer !== null || volumePointer !== null || rec.active,
      domRects: collectVisibleDomRects(),
      sampleAlpha: (p) => sampleCanvasAlphaAt(p, true),
    });
  },
  setCursor(pos) {
    if (!pos) {
      cursorPos = null;
      cursorInWindow = false;
      invalidateHitTest();
    } else {
      cursorPos = { x: pos.x, y: pos.y };
      cursorInWindow = true;
    }
    updateInteractive();
    return lastHitResult;
  },
  getState() {
    return {
      cursorPos,
      cursorInWindow,
      interactive: lastInteractive,
      lock: lastCaptureLock,
      lastHitResult,
      sizeCtlShown: sizeCtl.classList.contains('show'),
      composerOpen: state.composerOpen,
    };
  },
  invalidate: invalidateHitTest,
};
window.__composerDebug = {
  open: openComposer,
  close: closeComposer,
  toggleDrawer: toggleChatDrawer,
  getHistory: () => chatStore.getItems(),
  getTheme: () => getRoleUiMeta(formKey, PET_ID),
  clearHistory: () => {
    chatStore.clear();
    renderChatDrawer();
  },
};
window.__lifeDebug = {
  analyzeReply: analyzeReplyEmotion,
  triggerReplyEmotion,
  getEmotionState: () => ({ ...replyEmotion.getDebugState(), frame: lastReplyEmotionFrame }),
  getHeadpatState: () => ({ ...headpatEngine.getDebugState(), pointer: headpatPointer, frame: lastHeadpatFrame }),
  getLandmarks: projectBodyLandmarks,
  classifyPoint: (x, y) => classifyBodyRegion({ x, y }, projectBodyLandmarks()),
  tapRegion: (region = 'body') => onPoke(region),
  getSparkleCount: () => activeSparkleCount,
};
window.__stage4Debug = {
  getAttachState: () => ({ count: attachQueue.count(), items: attachQueue.list(), barHidden: !!attachBar?.hidden }),
  addDataUrl: (dataUrl, name = 'test.png') => {
    const res = attachQueue.add({ dataUrl, name });
    renderAttachBar();
    return res;
  },
  getTimerState: () => ({ ...companionTimer.getState(), pillHidden: !!timerPill?.hidden, pillText: timerText?.textContent || '' }),
  startTimerMs: (focusMs = 1200, breakMs = 1000) => {
    const started = companionTimer.startFocus({ focusMs, breakMs, formKey });
    renderTimerPill();
    handleCompanionReminderEvent(started.event);
    return started.state;
  },
  stopTimer: () => {
    companionTimer.stopFocus();
    renderTimerPill();
    return companionTimer.getState();
  },
  setCareInterval: (min) => {
    const st = companionTimer.setCareInterval(min);
    renderTimerPill();
    return st;
  },
  simulateStreamDelta: (text = '这是一段流式测试回复…') => {
    if (!activeStreamId) activeStreamId = 'debug-stream';
    sending = true;
    handleStreamEvent({ streamId: activeStreamId, type: 'delta', delta: text, text });
    updateSendButton();
    return { activeStreamId, streamingReplyText, sendText: sendBtn.textContent, isStop: sendBtn.classList.contains('stop') };
  },
  clearSimulatedStream: () => {
    activeStreamId = null;
    streamingReplyText = '';
    sending = false;
    updateSendButton();
  },
  getStreamingState: () => ({ sending, activeStreamId, streamingReplyText, sendText: sendBtn.textContent, isStop: sendBtn.classList.contains('stop') }),
  retryPayloadCount: () => retryPayloads.size,
  appendFailedImages: (images, errorText = '图片发送失败测试') => {
    const entry = chatStore.append({ role: 'error', text: errorText, retryText: '' });
    if (entry && Array.isArray(images) && images.length > 0) {
      retryPayloads.set(entry.id, { text: '', images });
      pruneRetryPayloads();
    }
    renderChatDrawer();
    return entry;
  },
  getBackendMode: () => currentBackendMode,
  setBackendMode: (mode) => { currentBackendMode = mode; },
};
window.__gesturesOn = GESTURES_ON;
window.__chairVisible = () => chair.visible;
window.__watchStart = (m) => startWatch(m);
window.__voiceTest = async (url) => {
  const resp = await fetch(url);
  const blob = await resp.blob();
  const wav = await blobToWav16k(blob);
  return await window.pet.asr(wav);
};
window.__cheekDebug = {
  getMode: () => cheekMode,
  setMode: (m) => changeCheekMode(m),
  switchForm: (k) => switchModel(k),
  getState: () => ({
    mode: cheekMode,
    supported: Boolean(cheekProfile && cheekGesture),
    muted: cheekSfx.isMuted(),
    profile: cheekProfile?.id || null,
    formKey,
    activeSymbol: lastCheekFrame?.symbol?.key || null,
    posNeedsUpdateCount: window.__posNeedsUpdateCount || 0,
    engine: cheekEngine.getDebugState(),
    frame: lastCheekFrame,
    gesture: cheekGesture?.getDebugState?.() || null,
    sfx: cheekSfx.getDebugState(),
  }),
  setNextRoll: (v) => { queuedCheekRoll = v; },
  resetUploadCount: () => { window.__posNeedsUpdateCount = 0; },
  projectCheek: (side = 1) => {
    if (!mesh || !cheekGesture) return null;
    const g = cheekGesture.getDebugState();
    const geom = mesh.geometry;
    const pos = geom.attributes.position;
    const idx = geom.index;
    const targetX = g.middle + (side >= 0 ? 1 : -1) * g.width * 0.27;
    const targetY = g.eyeFloor - g.width * 0.16;
    let bestVi = -1;
    let bestDist = Infinity;
    const tmp = new THREE.Vector3();
    for (const grp of geom.groups) {
      const m = mesh.material[grp.materialIndex];
      if (!m || !/^(?:face_?\d*|顔|脸|臉)$/i.test(m.name)) continue;
      for (let i = grp.start; i < grp.start + grp.count; i++) {
        const vi = idx.getX(i);
        tmp.fromBufferAttribute(pos, vi);
        if (tmp.z <= 0) continue;
        const d = (tmp.x - targetX) ** 2 + (tmp.y - targetY) ** 2;
        if (d < bestDist) { bestDist = d; bestVi = vi; }
      }
    }
    if (bestVi < 0) return null;
    mesh.updateMatrixWorld(true);
    tmp.fromBufferAttribute(pos, bestVi);
    mesh.applyBoneTransform(bestVi, tmp);
    tmp.applyMatrix4(mesh.matrixWorld);
    tmp.project(camera);
    const r = canvas.getBoundingClientRect();
    return {
      x: r.left + (tmp.x * 0.5 + 0.5) * r.width,
      y: r.top + (0.5 - tmp.y * 0.5) * r.height,
      vi: bestVi,
    };
  },
};

// ── VMD 动作播放（把 .vmd 丢进 E:\denia-desktop\motions\ 就能用）──────
let mixer = null;
let motionPlaying = false;
let motionRestoreMode = null;   // 动作开始时如果是 safe，动作结束要切回来
let motionFade = null;      // 动作进出时的过渡：{ from: [[bone, quat], ...], t, dur }

/** 记下当前所有骨骼的旋转，用于动作进出的"淡入/淡出"。 */
function snapshotBoneQuats() {
  const out = [];
  for (const name of Object.keys(bones)) out.push([bones[name], bones[name].quaternion.clone()]);
  return out;
}

/** 姿态算完之后调用：把过渡权重掺回去（k 从 1 衰减到 0）。 */
function applyMotionFade(dt) {
  if (!motionFade) return;
  motionFade.t += dt;
  const k = 1 - Math.min(1, motionFade.t / motionFade.dur);
  for (const [bone, q] of motionFade.from) bone.quaternion.slerp(q, k);
  if (k <= 0) motionFade = null;
}

// ── 物理：按部位开关（这个模型的刚体全是动态的，且按原始站姿调过参数）──
//  safe（默认）= 只让裙摆 + 头发模拟，披风/袖子/缎带/链子跟着骨骼走
//  skirt      = 只让裙摆模拟（头发也关掉，穿越最严重时用）
//  full       = 全部模拟（最飘，也最容易穿模）
//  off        = 完全关掉
// 2026-10-11 用户点单：默认 off（衣服头发不飘）；想飘用右键「衣服头发飘动」或 ?phys=safe。
// （写飞救援的机制仍在：谁把 safe 打开也照样有兜底。）
let physicsMode = params.get('phys') || 'off';
let lastPhysicsError = null;
let physicsBlend = Number(params.get('physblend') ?? 0.55);   // 物理结果只取多少（越小越不容易穿模）
let physicsBones = [];                                       // 参与模拟的骨骼
let physicsWasPaused = false;

// ── 物理"写飞"救援 ────────────────────────────────────────────────
// 背景：这个模型的布料/头发刚体一旦被约束解算带飞，会把骨骼 position 写到几百单位外
// （实测裙摆骨骼 = (422, -25, -786)，模型才 18 单位高），顶点被拉成糊满屏幕的巨大平面。
// 实测还踩过两个坑（都是"看着像修好了、其实每帧接着炸"的坑）：
//  ① 只判位置不判旋转：被打飞时旋转能偏到 176°，身体位置却只偏十几个单位，
//     漏掉旋转 → 坏姿态留在链上，下一帧又把整条链带炸（实测连炸 36 帧）。
//  ② 只用 physics.reset() 就地复位：reset() 是拿骨骼的 **matrixWorld** 重新种刚体的，
//     而物理写回时顺手刷新过 matrixWorld——不先刷新世界矩阵，等于把坏值原样种回去。
// 所以救援动作 = 整批骨骼拉回"模拟前姿态" → 刷新世界矩阵 → 整块重建物理世界（连约束里
// 的残留冲量一起扔掉；比就地 reset 干净得多）。
const PHYS_BONE_POS_LIMIT = () => Math.max(2, bodyHeight * 0.5);   // 相对"模拟前姿态"的容忍偏移（单位）
// 旋转阈值只作为"位置还正常、但布料整根翻过去"的兜底判据：定太高漏判、定太低会在
// 蹲/靠这类本来就穿模的姿势里反复触发救援（实测 150° 时 lean 每 4 秒救 5 次、裙子一直抖）。
// 写飞实测偏 176~180°，正常摆幅 ≤105°，取 170°。
const PHYS_BONE_ROT_LIMIT = 170;
const physicsBeforeP = [];        // 复用缓冲：物理前的骨骼位置
const physicsBeforeQ = [];        // 复用缓冲：物理前的骨骼旋转
const physicsSmoothP = [];        // 复用缓冲：低通平滑后的骨骼位置
const physicsSmoothQ = [];        // 复用缓冲：低通平滑后的骨骼旋转
let physicsSmoothReady = false;
const PHYS_SMOOTH_TAU = 0.032;    // 32ms 低通时间常数：滤除 30Hz 求解微抖、保留 1~3Hz 自然飘动
function resetPhysicsSmooth() { physicsSmoothReady = false; }
let physicsRecoveries = 0;        // 累计救援次数
let physicsRebuilds = 0;          // 累计重建物理世界次数
let physicsFallbackOff = false;   // 是不是已经放弃物理、回落 off
let physicsRecoverAt = 0;         // 最近一次救援时间（判定"反复发作"用）
let physicsRecoverBurst = 0;      // 一个时间窗内的救援次数
let physicsMaxDev = 0;            // 见过的最大位置偏移（证据用）
let physicsFallbackAt = 0;        // 回落 off 的时间（用来自动重试）
let physicsRetryWait = 45000;     // 自动重试的间隔（失败一次翻倍，最长 10 分钟）

function isFiniteVec3(v) {
  return !!v && Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z);
}

/** 记下物理模拟前的骨骼姿态（复用缓冲，正常运行时不产生垃圾）。 */
function snapshotPhysicsBones() {
  physicsBeforeP.length = physicsBones.length;
  physicsBeforeQ.length = physicsBones.length;
  for (let i = 0; i < physicsBones.length; i++) {
    const b = physicsBones[i];
    const p = physicsBeforeP[i] || (physicsBeforeP[i] = new THREE.Vector3());
    const q = physicsBeforeQ[i] || (physicsBeforeQ[i] = new THREE.Quaternion());
    p.copy(b.position);
    q.copy(b.quaternion);
  }
}

/** 判断这一帧物理有没有把骨头写飞（位置离谱或旋转离谱都算），返回中招骨骼数；只判定、不动手。 */
function detectBlownPhysicsBones() {
  const posLimit = PHYS_BONE_POS_LIMIT();
  const rotLimit = PHYS_BONE_ROT_LIMIT;
  let blown = 0;
  let worstDev = 0, worstName = '', worstRot = 0, worstRotName = '';
  for (let i = 0; i < physicsBones.length; i++) {
    const b = physicsBones[i];
    const p0 = physicsBeforeP[i];
    const q0 = physicsBeforeQ[i];
    if (!p0 || !q0) continue;
    const bad = !isFiniteVec3(b.position) || !isFiniteVec3(b.quaternion);
    const dev = bad ? Infinity
      : Math.max(Math.abs(b.position.x - p0.x), Math.abs(b.position.y - p0.y), Math.abs(b.position.z - p0.z));
    const rot = bad ? Infinity : 2 * Math.acos(Math.min(1, Math.abs(
      q0.x * b.quaternion.x + q0.y * b.quaternion.y + q0.z * b.quaternion.z + q0.w * b.quaternion.w,
    ))) * 180 / Math.PI;
    if (rot > worstRot) { worstRot = rot; worstRotName = b.name; }
    if (Number.isFinite(dev) && dev > physicsMaxDev) physicsMaxDev = dev;
    if (dev > worstDev) { worstDev = dev; worstName = b.name; }
    if (dev > posLimit || rot > rotLimit) blown += 1;
  }
  const info = window.__physics || (window.__physics = {});
  info.maxDev = Number(physicsMaxDev.toFixed(3));
  info.limit = Number(posLimit.toFixed(3));
  info.rotLimit = rotLimit;
  info.lastDev = Number.isFinite(worstDev) ? Number(worstDev.toFixed(3)) : 'Infinity';
  info.lastDevBone = worstName;
  info.lastRotDeg = Number.isFinite(worstRot) ? Number(worstRot.toFixed(1)) : 'Infinity';
  info.lastRotBone = worstRotName;
  return blown;
}

/** 把参与模拟的骨骼整批拉回"模拟前姿态"（位置和旋转都拉）。 */
function restorePhysicsBonesFromSnapshot() {
  for (let i = 0; i < physicsBones.length; i++) {
    const b = physicsBones[i];
    const p0 = physicsBeforeP[i];
    const q0 = physicsBeforeQ[i];
    if (p0 && q0) { b.position.copy(p0); b.quaternion.copy(q0); }
  }
}

/** 清掉所有刚体的线速度/角速度和残余外力：爆炸的冲劲不清，复位完下一帧照样再炸。 */
function calmPhysicsBodies() {
  const AmmoLib = window.Ammo;
  const zero = AmmoLib?.btVector3 ? new AmmoLib.btVector3(0, 0, 0) : null;
  // 注意：MMDPhysics 里的刚体数组叫 bodies（不是 rigidBodies）——名字写错会静默失效
  for (const rb of (physics?.bodies || [])) {
    const body = rb?.body;
    if (!body) continue;
    body.clearForces?.();
    if (zero) {
      body.setLinearVelocity?.(zero);
      body.setAngularVelocity?.(zero);
    }
  }
  if (zero) AmmoLib.destroy?.(zero);
}

/** 就地救援（首选、不新建对象）：骨骼归位 → 刷新世界矩阵 → reset() 把刚体重新种回去 → 清速度。 */
function resetPhysicsInPlace() {
  restorePhysicsBonesFromSnapshot();
  mesh?.updateMatrixWorld(true);   // reset() 是拿骨骼的 matrixWorld 种刚体的，不刷新就把坏值原样种回去
  physics?.reset?.();
  calmPhysicsBodies();
  resetPhysicsSmooth();
}

// ── Ammo 世界的创建与释放 ─────────────────────────────────────────
// 以前用 MMDPhysics 自建的世界，它把 config/dispatcher/broadphase/solver 全藏在内部，
// 从外面既拿不到、也释放不掉——实测反复切物理模式 9 次就 abort(OOM)、物理直接失效。
// 现在改成这边自己建、自己持有（MMDPhysics 支持 `params.world` 传外部世界），切模式时
// 能整套 destroy。注意：走外部世界这条路径 MMDPhysics 不会再设重力，得自己 setGravity。
let physicsWorldParts = null;

function createPhysicsWorldParts() {
  const AmmoLib = window.Ammo;
  const config = new AmmoLib.btDefaultCollisionConfiguration();
  const dispatcher = new AmmoLib.btCollisionDispatcher(config);
  const broadphase = new AmmoLib.btDbvtBroadphase();
  const solver = new AmmoLib.btSequentialImpulseConstraintSolver();
  const world = new AmmoLib.btDiscreteDynamicsWorld(dispatcher, broadphase, solver, config);
  return { world, config, dispatcher, broadphase, solver };
}

function disposePhysicsWorldParts(parts) {
  const AmmoLib = window.Ammo;
  if (!parts || !AmmoLib?.destroy) return;
  // 顺序：先世界，再它引用的那几个（Bullet 的约定是这些由调用方自己删）
  for (const key of ['world', 'solver', 'broadphase', 'dispatcher', 'config']) {
    const obj = parts[key];
    if (obj) AmmoLib.destroy(obj);
  }
}

/** 释放旧物理：刚体/形状/约束 → 世界 → 求解器/宽相/调度器/配置。Ammo 对象不 destroy 会一路漏到 abort(OOM)。 */
function disposePhysics(p) {
  const AmmoLib = window.Ammo;
  if (!p) { physicsWorldParts = null; return; }
  try {
    for (const rb of (p.bodies || [])) {
      const body = rb?.body;
      if (!body) continue;
      const shape = body.getCollisionShape?.();
      p.world?.removeRigidBody?.(body);
      AmmoLib.destroy(body);
      if (shape) AmmoLib.destroy(shape);      // 形状是 RigidBody 内部建的，跟着一起收
    }
    for (const c of (p.constraints || [])) {
      const con = c?.constraint;
      if (!con) continue;
      p.world?.removeConstraint?.(con);
      AmmoLib.destroy(con);
    }
    p.bodies = [];
    p.constraints = [];
    if (physicsWorldParts) disposePhysicsWorldParts(physicsWorldParts);
    else if (p.world) AmmoLib.destroy(p.world);   // 兜底：万一是模块自建的世界
  } catch (e) {
    window.__physicsDisposeError = String(e?.message || e);
  }
  physicsWorldParts = null;
}

/** 拆掉当前物理实例并重建一个干净的（mode 不变）。调试与"就地复位压不住"时用。 */
function rebuildPhysics() {
  const keep = physicsMode === 'off' ? 'safe' : physicsMode;
  disposePhysics(physics);
  physics = null;
  physicsBones = [];
  physicsRebuilds += 1;
  setPhysicsMode(keep);
  return window.__physics;
}
window.__physicsRebuildNow = rebuildPhysics;      // 调试/自检：连按多次，验证不会漏 Ammo 内存

/**
 * 救援：先就地复位；同一个时间窗里连着压不住才升级到"重建"，再压不住就回落 off。
 * 三级阶梯的理由：就地复位零开销、也不动 Ammo 堆；重建虽然干净，但每建一次都要新建
 * 544 个刚体 + 781 个约束，属于重活，不能当成每帧都走的路。
 */
function recoverPhysics(blown) {
  physicsRecoveries += 1;
  const now = performance.now();
  if (now - physicsRecoverAt > 8000) { physicsRecoverAt = now; physicsRecoverBurst = 0; }
  physicsRecoverBurst += 1;
  let action = 'reset';
  if (physicsRecoverBurst <= 3) {
    resetPhysicsInPlace();
  } else if (physicsRecoverBurst <= 6) {
    action = 'rebuild';
    rebuildPhysics();
  } else {
    action = 'off';
    disposePhysics(physics);
    physics = null;
    physicsBones = [];
    physicsFallbackOff = true;
    physicsFallbackAt = now;
    physicsRetryWait = 45000;
    setPhysicsMode('off');
    if (!recoverPhysics.said) {
      recoverPhysics.said = true;
      say('（布料物理老出岔子，我先把它收起来，衣服就先不飘了）', 4);
    }
  }
  const info = window.__physics || (window.__physics = {});
  info.recoveries = physicsRecoveries;
  info.rebuilds = physicsRebuilds;
  info.fallbackOff = physicsFallbackOff;
  info.lastBlown = blown;
  info.lastAction = action;
}

/**
 * 物理被"收起来"之后，过一阵子悄悄再试一次。
 * 场景：她趴下去（这个姿势布料刚体压不住）→ 物理收起；过一会儿站起来 → 应该自己飘回来。
 * 重试间隔失败一次翻倍（45s → 90s → …，上限 10 分钟），避免和"必炸的姿势"来回拉扯。
 */
function maybeRetryPhysics() {
  if (!physicsFallbackOff || physics) return;
  const now = performance.now();
  if (now - physicsFallbackAt < physicsRetryWait) return;
  physicsFallbackOff = false;
  physicsRecoverAt = 0;
  physicsRecoverBurst = 0;
  physicsRetryWait = Math.min(600000, physicsRetryWait * 2);
  setPhysicsMode('safe');
}

const PHYS_SAFE_OFF = /披风|袖|リボン|缎带|结|链子|发带|小辫子|香水瓶|头花|后带子|小挂饰/;
const PHYS_SKIRT_ONLY = /^(?!スカート)/;

function setPhysicsMode(mode) {
  physicsMode = mode;
  window.__physicsMode = mode;
  if (!mesh) return;
  // Ammo 懒加载兜底：从 off 直接开物理（托盘菜单）时按需拉 wasm
  if (mode !== 'off' && !window.Ammo) {
    window.__ensureAmmo?.().then((ok) => {
      if (ok) setPhysicsMode(mode);
      else { window.__physicsError = 'Ammo 没加载成功'; }
    });
    return;
  }
  disposePhysics(physics);          // 先整套放掉旧世界（不释放的话切几次就 abort(OOM)）
  physics = null;
  physicsBones = [];
  resetPhysicsSmooth();
  const mmd = mesh.geometry.userData.MMD || {};
  const raw = mmd.rigidBodies || [];
  const joints = mmd.constraints || [];
  const skelBones = mesh.skeleton?.bones || [];
  if (mode === 'off') {
    window.__physicsObj = null;          // 调试/自检用（注入冲量复现"写飞"就是靠它）
    window.__physics = { mode, dynamic: 0 };
    return;
  }
  const test = mode === 'full' ? null : (mode === 'skirt' ? PHYS_SKIRT_ONLY : PHYS_SAFE_OFF);
  const bodies = raw.map((b) => {
    const boneName = skelBones[b.boneIndex]?.name || b.name || '';
    // 被 safe/skirt 模式禁用的动态部件改为 kinematic 并清零碰撞掩码，避免成为卡在布料里的静止碰撞体
    if (test && b.type !== 0 && test.test(boneName)) {
      return { ...b, type: 0, groupTarget: 0 };
    }
    if (b.type === 0) return b;
    const nb = {
      ...b,
      // 避免 0.001 等极小质量造成 1000:1 质量比抖动；Bullet 中 damping=1.0 会每步 pow(0,dt)=0 抹零速度，封顶 0.97 保留顺滑惯性
      weight: b.weight > 0 ? Math.max(0.02, b.weight) : b.weight,
      positionDamping: Math.min(0.97, b.positionDamping),
      rotationDamping: Math.min(0.97, b.rotationDamping),
    };
    // 莉莉头纱/toujin 与发束、以及左辫(g5)与侧发(g1)在静止态存在穿插，隔离跨层互撞并抬高头纱低阻尼
    if (lilyForm) {
      if (/头纱|toujin/.test(boneName)) {
        nb.groupTarget = nb.groupTarget & ~((1 << 1) | (1 << 5));
        nb.positionDamping = Math.min(0.97, Math.max(0.88, nb.positionDamping));
        nb.rotationDamping = Math.min(0.97, Math.max(0.94, nb.rotationDamping));
      } else if (nb.groupIndex === 5 && /Hair/.test(boneName)) {
        nb.groupTarget = nb.groupTarget & ~(1 << 1);
      }
    }
    return nb;
  });
  // 清理锁死轴上的高刚度弹簧（如 Bone_Hair001_M 在 tl=[0..0] 上带 sp=10000），避免弹簧与硬限位互殴
  const sanitizedJoints = joints.map((c) => {
    let changed = false;
    const sp = c.springPosition.slice();
    const sr = c.springRotation.slice();
    for (let i = 0; i < 3; i++) {
      if (sp[i] !== 0 && c.translationLimitation1[i] === c.translationLimitation2[i]) { sp[i] = 0; changed = true; }
      if (sr[i] !== 0 && c.rotationLimitation1[i] === c.rotationLimitation2[i]) { sr[i] = 0; changed = true; }
    }
    return changed ? { ...c, springPosition: sp, springRotation: sr } : c;
  });
  // 在 Bind Pose 下创建 MMDPhysics：约束锚点取 PMX 原始 Bind Pose 坐标，若在 armDrop/站姿下构造会导致约束自带杠杆臂拉扯。
  const savedPose = [];
  for (const [name, b] of Object.entries(bones)) {
    savedPose.push([b, b.position.clone(), b.quaternion.clone()]);
    if (bindPos[name]) b.position.copy(bindPos[name]);
    if (bindRot[name]) b.quaternion.copy(bindRot[name]);
  }
  mesh.updateMatrixWorld(true);
  try {
    physicsWorldParts = createPhysicsWorldParts();
    physics = new MMDPhysics(mesh, bodies, sanitizedJoints, {
      unitStep: 1 / 120, maxStepNum: 4, world: physicsWorldParts.world,
    });
    physics.setGravity?.(physics.gravity);   // 自带重力和模块内部建世界时一致：(0, -98, 0)
    // Bullet 求解器抗抖配置：开启 splitImpulse（穿透修正不再注入虚假速度）+ 24 次迭代 + 适度软化约束限位
    const solverInfo = physics.world?.getSolverInfo?.();
    solverInfo?.set_m_numIterations?.(24);
    solverInfo?.set_m_splitImpulse?.(1);
    solverInfo?.set_m_splitImpulsePenetrationThreshold?.(-0.02);
    for (const c of (physics.constraints || [])) {
      const con = c?.constraint;
      if (!con?.setParam) continue;
      for (let i = 0; i < 6; i++) {
        con.setParam(2, 0.2, i);   // BT_CONSTRAINT_STOP_ERP
        con.setParam(3, 0.02, i);  // BT_CONSTRAINT_CFM
        con.setParam(4, 0.02, i);  // BT_CONSTRAINT_STOP_CFM
      }
    }
    window.__physicsObj = physics;       // 调试/自检用
    // 记下"哪些骨骼是物理驱动的"——每帧把它往动画姿态拉回一点，限制摆幅
    const seen = new Set();
    for (const b of bodies) {
      if (b.type === 0 || b.boneIndex === undefined || b.boneIndex < 0) continue;
      const bone = skelBones[b.boneIndex];
      if (bone && !seen.has(bone)) { seen.add(bone); physicsBones.push(bone); }
    }
    window.__physics = {
      mode, rigidBodies: bodies.length, constraints: sanitizedJoints.length,
      dynamic: bodies.filter((b) => b.type !== 0).length,
      blend: physicsBlend, bones: physicsBones.length,
    };
    lastPhysicsError = null;
  } catch (e) {
    lastPhysicsError = String(e?.message || e);
    window.__physicsError = lastPhysicsError;
  } finally {
    for (const [b, p, q] of savedPose) {
      b.position.copy(p);
      b.quaternion.copy(q);
    }
    mesh.updateMatrixWorld(true);
    if (physics) {
      physics.reset?.();
      calmPhysicsBodies();
    }
    resetPhysicsSmooth();
  }
}

window.__setPhysicsMode = setPhysicsMode;
window.__setStance = setStance;          // 调试/预设：window.__setStance('歪头')、window.__setStance('auto')
window.__stances = STANCE_NAMES;

// ── 动作期间的"次级运动"：扭腕骨 + 裙摆（邮件 YA-20261010-05）────────────
// 为什么要有这一段（2026-10-10 在模型里一条条量过，不是猜）：
//  ① 毛袖 / 手套的顶点挂在 腕捩1/2/3、手捩1/2/3 上（2923/2165/770 + 138/109/91
//     个顶点），可 VMD 只驱动主骨骼 —— 这几根"扭腕骨"从来没被驱动过，整条袖子只能
//     刚性跟着上臂扫过去，扫到裙子就是穿模、看着也僵。
//  ② 裙摆是 12 层 × 16 个方位 = 186 根骨，平时全靠物理飘；动作期间物理是停的
//     （快舞里布料会被骨头拽到约束解不开，实测必炸），于是裙子成了冻住的锥体，
//     腿在里头摆就从裙面穿出来。
// 这里补上"程序化的活"：不改模型、不动动作文件，走路时也一起生效。
// 整段关掉：?secondary=0；幅度可调：?twist= / ?swing=；动作速度：?motionrate=
let secondaryOn = params.get('secondary') !== '0';
const twistGain = Number(params.get('twist') ?? 1);           // 扭腕骨幅度（1 = 默认）
const swingGain = Number(params.get('swing') ?? 1);           // 裙摆摆幅（1 = 默认）
const motionRate = Number(params.get('motionrate') ?? 0.9);   // 非循环动作的播放速度

const SEC_HIST = 48;       // 每条骨柱留住最近多少帧的角度（给"层层延迟"用）
const SEC_FALL = 98;       // MMD 的重力加速度（单位/秒²）
const SEC_LAYER_LAG = 0.8; // 每往下一层，慢几帧（60fps 下 ≈ 13ms/层）
const SEC = {
  ready: false,
  restQuat: new Map(),     // 骨骼名 -> 静止姿态的旋转（模型空间）
  restPos: new Map(),      // 骨骼名 -> 静止姿态的位置（模型空间）
  baseQ: new Map(),        // 骨骼名 -> 静止的局部旋转
  twist: [],               // 两条手臂的扭腕骨
  cols: [],                // 裙摆的 16 条"骨柱"
  hipNow: new THREE.Vector3(), hipPrev: new THREE.Vector3(),
  hipVel: new THREE.Vector3(), hipAcc: new THREE.Vector3(),
  hipQ: new THREE.Quaternion(), omega: new THREE.Vector3(),
};
const meshQuatInv = new THREE.Quaternion();
const SEC_IDENT = new THREE.Quaternion();
const SEC_Q1 = new THREE.Quaternion();
const SEC_Q2 = new THREE.Quaternion();
const SEC_Q3 = new THREE.Quaternion();
const SEC_V1 = new THREE.Vector3();
const SEC_V2 = new THREE.Vector3();
const SEC_V3 = new THREE.Vector3();
const SEC_AXIS_X = new THREE.Vector3(1, 0, 0);
const SEC_AXIS_Z = new THREE.Vector3(0, 0, 1);
const secClamp = (v, lo, hi) => (v < lo ? lo : (v > hi ? hi : v));

/** 骨骼静止的局部旋转（baseRot 是欧拉角，这里统一成四元数）。 */
function baseQuatOf(name) {
  let q = SEC.baseQ.get(name);
  if (q) return q;
  const r = baseRot[name] || { x: 0, y: 0, z: 0 };
  q = new THREE.Quaternion().setFromEuler(new THREE.Euler(r.x, r.y, r.z, 'XYZ'));
  SEC.baseQ.set(name, q);
  return q;
}

/** 静止姿态的位置 + 旋转（模型空间 = 不含她转身的朝向）。一次算好，之后每帧用。 */
function buildRestPose() {
  const walk = (b, parentQ, parentP) => {
    const bq = baseQuatOf(b.name);
    const wq = parentQ ? parentQ.clone().multiply(bq) : bq.clone();
    const bp = basePos[b.name] || b.position;
    const wp = parentP ? parentP.clone().add(bp.clone().applyQuaternion(parentQ)) : bp.clone();
    SEC.restQuat.set(b.name, wq);
    SEC.restPos.set(b.name, wp);
    for (const c of b.children) if (c.isBone) walk(c, wq, wp);
  };
  for (const b of mesh.skeleton.bones) if (!b.parent || !b.parent.isBone) walk(b, null, null);
}

/**
 * 一条手臂的扭腕骨设置。
 * 绕的那根"臂轴" = 静止时 腕 → ひじ 的方向。量"拧了多少"和"往哪拧"都用这根轴，
 * 只是各自换算到相关骨骼的父级坐标系里 —— 这样转出来的方向和源动作里手腕的拧转
 * 一定同号（不然袖子会逆着手腕拧，看着更怪）。
 */
function setupTwistSide(pre) {
  const arm = bones[pre + '腕'];
  const fore = bones[pre + 'ひじ'];
  const hand = bones[pre + '手首'];
  if (!arm || !fore || !hand) return null;
  const pArm = SEC.restPos.get(arm.name);
  const pFore = SEC.restPos.get(fore.name);
  if (!pArm || !pFore) return null;
  const axisModel = pFore.clone().sub(pArm).normalize();
  const axisInParentOf = (b) => {
    const p = b.parent && b.parent.isBone ? b.parent : null;
    const rq = p ? (SEC.restQuat.get(p.name) || SEC_IDENT) : SEC_IDENT;
    return axisModel.clone().applyQuaternion(rq.clone().invert()).normalize();
  };
  const mk = (b, f) => ({ b, f, axis: axisInParentOf(b), q0: baseQuatOf(b.name) });
  return {
    fore,
    hand,
    foreAxis: axisInParentOf(fore),
    handAxis: axisInParentOf(hand),
    // 毛袖挂在 腕捩1/2/3 上：越靠肘的那根，跟前臂的拧转跟得越多
    sleeve: [1, 2, 3].map((i) => bones[pre + '腕捩' + i]).filter(Boolean).map((b, i) => mk(b, [0.30, 0.60, 0.90][i])),
    // 手套挂在 手捩1/2/3 上：它们只缺"手腕自己"那一段拧转
    glove: [1, 2, 3].map((i) => bones[pre + '手捩' + i]).filter(Boolean).map((b, i) => mk(b, [0.40, 0.70, 1.00][i])),
    smooth: 0,
    handSmooth: 0,
  };
}

/** 把 186 根裙摆骨按"方位"分成 16 条骨柱（每柱从上到下 12 层）。 */
function setupSkirtCols() {
  const rings = new Map();
  for (const name of Object.keys(bones)) {
    const m = /^スカート_(\d+)_(\d+)$/.exec(name);
    if (!m) continue;
    const ring = Number(m[2]);
    if (!rings.has(ring)) rings.set(ring, []);
    rings.get(ring).push({ layer: Number(m[1]), b: bones[name] });
  }
  const hipName = bones['下半身'] ? '下半身' : 'センター';
  const hipRest = SEC.restPos.get(hipName) || new THREE.Vector3();
  const flatDir = (p) => {
    const v = p.clone().sub(hipRest);
    v.y = 0;
    return v.lengthSq() > 1e-6 ? v.normalize() : new THREE.Vector3();
  };
  const dL = SEC.restPos.get('左足') ? flatDir(SEC.restPos.get('左足')) : new THREE.Vector3();
  const dR = SEC.restPos.get('右足') ? flatDir(SEC.restPos.get('右足')) : new THREE.Vector3();
  const out = [];
  for (const [ring, arr] of rings) {
    arr.sort((a, b) => a.layer - b.layer);
    const bs = arr.map((x) => x.b);
    const head = SEC.restPos.get(bs[0].name);
    const tail = SEC.restPos.get(bs[bs.length - 1].name);
    if (!head || !tail) continue;
    const dir = flatDir(head);
    const anchor = head.clone().sub(hipRest);
    anchor.y = 0;
    const len = Math.max(0.6, Math.abs(head.y - tail.y) + 0.35);   // 摆长（单位）≈ 柱高
    out.push({
      ring,
      bones: bs,
      q0: bs.map((b) => baseQuatOf(b.name)),
      pRest: bs.map((b) => SEC.restQuat.get(b.parent ? b.parent.name : '') || SEC_IDENT),
      dir,
      front: Math.max(0, dir.z),
      wL: Math.max(0, dir.dot(dL)),
      wR: Math.max(0, dir.dot(dR)),
      // 腿往前抬时"顶裙子"的权重：靠前的裙片最挡路（前方 0.6），同侧的再补 0.4。
      // 光看"离哪条腿近"是不够的 —— 正前方那片的 wL/wR 都是 0，恰恰是膝盖最容易顶出来的地方。
      legWL: 0.6 * Math.max(0, dir.z) + 0.4 * Math.max(0, dir.dot(dL)),
      legWR: 0.6 * Math.max(0, dir.z) + 0.4 * Math.max(0, dir.dot(dR)),
      anchor,
      len,
      ux: 0, uz: 0, vx: 0, vz: 0,
      hist: new Float32Array(SEC_HIST * 2),
      ptr: 0,
    });
  }
  out.sort((a, b) => a.ring - b.ring);
  return out;
}

/**
 * 骨骼"绕这根轴拧了多少"（弧度）。读前臂/手腕的拧转量用。
 * 轴要换算到"该骨骼父级的静止坐标系"里，增量也取同一坐标系（q_local ⊗ q_rest⁻¹），
 * 这样算出来的正负号就是"绕世界那根轴按右手方向转"的正负号，和写袖子的方向一致。
 */
function ownRollOf(b, axisInParent) {
  SEC_Q2.copy(b.quaternion).multiply(baseQuatOf(b.name).clone().invert());
  if (SEC_Q2.w < 0) SEC_Q2.set(-SEC_Q2.x, -SEC_Q2.y, -SEC_Q2.z, -SEC_Q2.w);
  const s = SEC_Q2.x * axisInParent.x + SEC_Q2.y * axisInParent.y + SEC_Q2.z * axisInParent.z;
  return 2 * Math.asin(secClamp(s, -1, 1));
}

/** 大腿往前抬了多少（弧度，正 = 往前）。走路/跳舞的腿摆都有这个量。 */
function swingForwardOf(b) {
  if (!b) return 0;
  SEC_Q2.copy(baseQuatOf(b.name)).invert().multiply(b.quaternion);
  const s = Math.hypot(SEC_Q2.x, SEC_Q2.y, SEC_Q2.z);
  if (s < 1e-6) return 0;
  const ang = 2 * Math.atan2(s, Math.abs(SEC_Q2.w));
  SEC_V2.set(SEC_Q2.x / s, SEC_Q2.y / s, SEC_Q2.z / s)
    .applyQuaternion(SEC.restQuat.get(b.name) || SEC_IDENT)
    .normalize();
  const sx = SEC_V2.x;                                  // 轴在模型空间的左右分量
  return ang * (sx <= 0 ? 1 : -1) * Math.min(1, Math.abs(sx) * 1.5);
}

/** 把一段"绕父级坐标系里某根轴"的旋转写进骨骼（保留它自己的静止旋转）。 */
function writeRollBone(t, theta) {
  SEC_Q1.setFromAxisAngle(t.axis, theta);
  t.b.quaternion.copy(t.q0).premultiply(SEC_Q1);
}

/** 裙摆骨：把"模型空间的一小段旋转"换算到它父级的坐标系里写进去。 */
function writeSkirtBone(c, i, dx, dz) {
  SEC_Q1.setFromAxisAngle(SEC_AXIS_X, dx).multiply(SEC_Q2.setFromAxisAngle(SEC_AXIS_Z, dz));
  SEC_Q3.copy(c.pRest[i]).invert().multiply(SEC_Q1).multiply(c.pRest[i]);
  c.bones[i].quaternion.copy(c.q0[i]).premultiply(SEC_Q3);
}

/** 每帧调用：先算骨盆在干什么，再把扭腕骨 / 裙摆写出来。 */
function applySecondaryMotion(dt) {
  if (!mesh || !mesh.skeleton || !window.__ready) return;
  if (!SEC.ready) {
    buildRestPose();
    SEC.twist = [setupTwistSide('左'), setupTwistSide('右')].filter(Boolean);
    SEC.cols = setupSkirtCols();
    SEC.ready = true;
    window.__secondaryInfo = {
      twistSides: SEC.twist.length,
      sleeve: SEC.twist.map((s) => s.sleeve.map((x) => x.b.name)),
      glove: SEC.twist.map((s) => s.glove.map((x) => x.b.name)),
      cols: SEC.cols.length,
      colsInfo: SEC.cols.map((c) => ({
        ring: c.ring, layers: c.bones.length,
        dir: [+c.dir.x.toFixed(2), +c.dir.z.toFixed(2)],
        wL: +c.wL.toFixed(2), wR: +c.wR.toFixed(2), len: +c.len.toFixed(2),
      })),
    };
  }
  if (!secondaryOn) {
    // 关掉的时候把写过的地方还原成静止姿态，别把"半截姿势"留在她身上
    if (SEC.applied) {
      SEC.applied = false;
      for (const side of SEC.twist) {
        for (const t of side.sleeve) t.b.quaternion.copy(t.q0);
        for (const t of side.glove) t.b.quaternion.copy(t.q0);
      }
      for (const c of SEC.cols) for (let i = 0; i < c.bones.length; i++) c.bones[i].quaternion.copy(c.q0[i]);
    }
    return;
  }
  const dtc = secClamp(dt, 0.001, 1 / 30);
  mesh.updateMatrixWorld(true);
  meshQuatInv.copy(mesh.quaternion).invert();
  // 她在动（走路/做动作/换姿势）时物理是停的，这时候次级运动由我们接管；
  // 站着不动时物理在跑，裙摆交给物理，别和它打架。
  const active = behavior.mode === 'walking' || motionPlaying || poseRemainder > 0.02 || !physics;

  // ── 骨盆在做什么（模型空间的位置/加速度/角速度）────────────────────
  const hipBone = bones['下半身'] || bones['センター'];
  SEC.hipNow.copy(hipBone.getWorldPosition(SEC_V1)).sub(mesh.position).applyQuaternion(meshQuatInv);
  if (!SEC.hipInit) { SEC.hipInit = true; SEC.hipPrev.copy(SEC.hipNow); }
  SEC_V2.copy(SEC.hipNow).sub(SEC.hipPrev).divideScalar(dtc);        // 瞬时速度
  SEC_V3.copy(SEC_V2).sub(SEC.hipVel).divideScalar(dtc);             // 瞬时加速度
  SEC.hipAcc.multiplyScalar(0.7).addScaledVector(SEC_V3, 0.3);       // 平滑一下，别被单帧抖动带跑
  SEC.hipVel.copy(SEC_V2);
  SEC.hipPrev.copy(SEC.hipNow);
  SEC_Q3.copy(meshQuatInv).multiply(hipBone.getWorldQuaternion(SEC_Q1));   // 骨盆当前的旋转（模型空间）
  if (SEC.hipQInit) {
    SEC_Q1.copy(SEC.hipQ).invert().multiply(SEC_Q3);
    if (SEC_Q1.w < 0) SEC_Q1.set(-SEC_Q1.x, -SEC_Q1.y, -SEC_Q1.z, -SEC_Q1.w);
    const s = Math.hypot(SEC_Q1.x, SEC_Q1.y, SEC_Q1.z);
    if (s > 1e-6) {
      const ang = (2 * Math.atan2(s, SEC_Q1.w)) / dtc;
      SEC.omega.set((SEC_Q1.x / s) * ang, (SEC_Q1.y / s) * ang, (SEC_Q1.z / s) * ang);
    } else SEC.omega.set(0, 0, 0);
  }
  SEC.hipQ.copy(SEC_Q3);
  SEC.hipQInit = true;

  // ── ① 扭腕骨：把"前臂 + 手腕自己拧了多少"分给袖子 / 手套 ──────────
  for (const side of SEC.twist) {
    const fore = ownRollOf(side.fore, side.foreAxis);
    const hand = ownRollOf(side.hand, side.handAxis);
    const sleeveWant = secClamp(fore + hand * 0.5, -1.2, 1.2) * twistGain;
    const gloveWant = secClamp(hand, -1.0, 1.0) * twistGain;
    side.smooth += (sleeveWant - side.smooth) * Math.min(1, dtc * 14);
    side.handSmooth += (gloveWant - side.handSmooth) * Math.min(1, dtc * 14);
    if (!active) continue;
    for (const t of side.sleeve) writeRollBone(t, side.smooth * t.f);
    for (const t of side.glove) writeRollBone(t, side.handSmooth * t.f);
    SEC.applied = true;
  }

  // ── ② 裙摆：每条骨柱一个"带阻尼的摆"，再加一点腿的推力 ────────────
  const swingL = swingForwardOf(bones['左足']);
  const swingR = swingForwardOf(bones['右足']);
  const ox = SEC.omega.x, oy = SEC.omega.y, oz = SEC.omega.z;
  for (const c of SEC.cols) {
    // 锚点的加速度 = 骨盆平动 + 转动（离心项）
    const rx = c.anchor.x, rz = c.anchor.z;
    const u1 = oy * rz, u2 = oz * rx - ox * rz, u3 = -oy * rx;    // u = ω × r
    const accX = SEC.hipAcc.x + (oy * u3 - oz * u2);
    const accZ = SEC.hipAcc.z + (ox * u2 - oy * u1);
    const w0 = Math.sqrt(SEC_FALL / c.len);
    const damp = 2 * 0.42 * w0;
    c.vz += (-(w0 * w0) * c.uz - damp * c.vz - accZ) * dtc;
    c.vx += (-(w0 * w0) * c.ux - damp * c.vx - accX) * dtc;
    c.uz = secClamp(c.uz + c.vz * dtc, -0.45 * c.len, 0.45 * c.len);
    c.ux = secClamp(c.ux + c.vx * dtc, -0.45 * c.len, 0.45 * c.len);
    // 腿往前抬：对应方位的裙片会被膝盖顶出去（这也是"腿从裙面穿出来"的解药）
    const legPush = (c.legWL * swingL + c.legWR * swingR) * 0.55 * c.len;
    const phiX = -(c.uz + legPush) / c.len;    // 绕模型 X 轴：正 = 前摆
    const phiZ = c.ux / c.len;                 // 绕模型 Z 轴：正 = 往左甩
    c.hist[c.ptr * 2] = phiX;
    c.hist[c.ptr * 2 + 1] = phiZ;
    c.ptr = (c.ptr + 1) % SEC_HIST;
    if (!active) continue;
    const n = c.bones.length;
    const readHist = (lag) => {
      const i = (((c.ptr - 1 - lag) % SEC_HIST) + SEC_HIST) % SEC_HIST;
      return [c.hist[i * 2], c.hist[i * 2 + 1]];
    };
    let tipX = 0;
    let layerMax = 0;
    // 每层的"总摆角"= 该层延迟后的摆角 × 该层的份量（越往下份量越大）；
    // 每根骨写的是"和上一层之差"。gain 一定放在做差**之前**：
    // 不然一个稳定的摆角（比如膝盖一直顶着裙子）做差之后就归零了，裙子会自己弹回去。
    const shaped = (i, lag) => {
      const g = i < 0 ? 0 : 0.35 + 0.65 * (n > 1 ? i / (n - 1) : 1);
      const h = readHist(lag);
      return [h[0] * g, h[1] * g];
    };
    for (let i = 0; i < n; i++) {
      const now = shaped(i, Math.round(i * SEC_LAYER_LAG));
      const prev = shaped(i - 1, i > 0 ? Math.round((i - 1) * SEC_LAYER_LAG) : 0);
      const dx = secClamp((now[0] - prev[0]) * swingGain, -0.16, 0.16);
      const dz = secClamp((now[1] - prev[1]) * swingGain, -0.16, 0.16);
      tipX += dx;
      layerMax = Math.max(layerMax, Math.abs(dx), Math.abs(dz));
      writeSkirtBone(c, i, dx, dz);
    }
    c.tipX = tipX;
    c.layerMax = layerMax;
    SEC.applied = true;
  }

  // 自检用：每 6 帧刷一次当前的拧转量 / 前两条骨柱的摆角
  SEC.frame = (SEC.frame || 0) + 1;
  if (SEC.frame % 6 === 1) {
    window.__secondary = {
      active,
      sleeveRoll: SEC.twist.map((s) => +s.smooth.toFixed(3)),
      handRoll: SEC.twist.map((s) => +s.handSmooth.toFixed(3)),
      sleeveDeg: SEC.twist.map((s) => +(s.smooth * 57.2958).toFixed(1)),
      handDeg: SEC.twist.map((s) => +(s.handSmooth * 57.2958).toFixed(1)),
      swingLegs: [+swingL.toFixed(3), +swingR.toFixed(3)],
      hipAcc: +SEC.hipAcc.length().toFixed(2),
      skirtDeg: SEC.cols.map((c) => +((c.tipX || 0) * 57.2958).toFixed(1)),
      skirtMaxDeg: +Math.max(0, ...SEC.cols.map((c) => (c.layerMax || 0) * 57.2958)).toFixed(1),
      cols: SEC.cols.slice(0, 4).map((c) => [+c.uz.toFixed(3), +c.ux.toFixed(3)]),
    };
  }
}

window.__setSecondary = (on) => { secondaryOn = !!on; return secondaryOn; };
window.__secondaryOn = () => secondaryOn;

/** VMD 只会驱动主骨骼；这个模型的腿等部位是靠"付与"的 D 骨骼形变的，
 *  所以把 `足` 的轨道复制一份给 `足D`（three.js 不跑 MMDAnimationHelper 时不会自动继承）。 */
function mirrorGrantTracks(clip) {
  const names = new Set(Object.keys(bones));
  const extra = [];
  for (const track of clip.tracks) {
    // three.js 的轨道名格式：".bones[センター].quaternion"（也可能是 "センター.quaternion"）
    const m = /^(?:\.bones\[([^\]]+)\]|([^.]+))\.(quaternion|position|scale)$/.exec(track.name);
    if (!m) continue;
    const bone = m[1] || m[2];
    const prop = m[3];
    if (bone.endsWith('D')) continue;
    const dName = `${bone}D`;
    if (!names.has(dName)) continue;
    const clone = track.clone();
    clone.name = m[1] ? `.bones[${dName}].${prop}` : `${dName}.${prop}`;
    extra.push(clone);
  }
  if (extra.length) {
    clip.tracks = clip.tracks.concat(extra);
    window.__grantTracks = extra.length;
  }
}

function playMotion(fileName) {
  if (!mesh) return;
  if (drowsy.on) exitDrowsy(false);          // 要播动作先安静地醒过来
  pmot.name = null;                          // VMD 优先：顶掉程序化动作
  window.__motionError = null;
  const url = (viaProtocol ? 'denia://motions/' : '/motions/') + encodeURIComponent(fileName);
  const loop = /idle|待机|呼吸/i.test(fileName);
  const sourceModel = mesh;
  new MMDLoader().loadAnimation(url, mesh, (clip) => {
    if (sourceModel !== mesh) return;
    window.__lastClip = { names: clip.tracks.map((t) => t.name).slice(0, 25), total: clip.tracks.length };
    mirrorGrantTracks(clip);          // 让"付与"骨骼（足D 等）跟着动，否则腿不动
    if (mixer) { mixer.stopAllAction(); mixer.uncacheRoot(mesh); }
    mixer = new THREE.AnimationMixer(mesh);
    const action = mixer.clipAction(clip);
    action.setLoop(loop ? THREE.LoopRepeat : THREE.LoopOnce, loop ? Infinity : 1);
    action.clampWhenFinished = !loop;
    // 非循环动作稍微放慢一点：快舞对这个模型的布料本来就吃力，慢一点读起来更顺。
    // 想调回原速：?motionrate=1
    action.timeScale = loop ? 1 : motionRate;
    motionFade = { from: snapshotBoneQuats(), t: 0, dur: 0.30 };    // 淡入：从当前姿态滑进动作
    // ⚠️ 试过"动作时切 full（袖子也模拟）"：站着切没事，但快舞里袖子刚体会被骨头拽到
    //    约束解不开 → 连炸（实测一次舞蹈触发 7 次救援、最后自己回落 off）。所以先不切模式，
    //    袖子照旧跟骨走；袖子的"僵"改由动作文件里的腕捩/手捩（扭腕骨）来缓解。
    action.play();
    motionPlaying = true;
    document.body.classList.add('motioning');   // 气泡挪到左上角，别盖住全身取景时的脸
    mixer.addEventListener('finished', () => {
      motionFade = { from: snapshotBoneQuats(), t: 0, dur: 0.35 };  // 淡出：从动作最后一帧滑回姿态
      motionPlaying = false;
      mixer = null;
      document.body.classList.remove('motioning');
      if (motionRestoreMode) { setPhysicsMode(motionRestoreMode); motionRestoreMode = null; }
      setPosture(postureTarget);          // 动作结束后回到当前姿态
    });
    window.__motion = { file: fileName, loop, duration: clip.duration };
    say(loop ? '（活动了一下）' : '（做了个动作）', 2);
  }, undefined, (err) => {
    window.__motionError = String(err?.message || err);
    say('这个动作放不了：' + (err?.message || err), 5);
  });
}

window.__playMotion = playMotion;
window.__playProcedural = playProcedural;   // 2026-11-15：程序化动作调试/冒烟用
// ── 画质/眼神/小动作的调试钩子（2026-11-15，冒烟与 A/B 用）────────────
window.__renderer = renderer;
window.__outlineEffect = outlineEffect;
window.__gazeDebug = (x, y) => {   // 伪装全局光标（窗口内坐标），验证眼神方向用
  gaze.sx = (window.screenX || 0) + x;
  gaze.sy = (window.screenY || 0) + y;
  gaze.ts = performance.now();
};
window.__idleActState = () => ({ kind: idleAct.kind, t: +idleAct.t.toFixed(2), nextIn: Math.max(0, Math.round(idleAct.nextAt - clock.elapsedTime)) });
window.__forceIdleAct = (k) => { if (!IDLE_ACTIONS[k]) return false; idleAct.kind = k; idleAct.t = 0; return true; };
window.__fakeSpeak = (sec) => { state.speakingUntil = performance.now() / 1000 + Number(sec || 5); };
window.__forceGesture = (idx) => {
  const i = Number(idx);
  if (!Number.isFinite(i) || i < 0 || i >= GESTURES.length) return;
  gesture.idx = i;
  gesture.t = 0;
  gesture.dur = 99;
  gesture.weight = 1;
  gesture.locked = true;
  state.speakingUntil = performance.now() / 1000 + 99;
};

// ── 自由活动：自己在桌面上走来走去 ─────────────────────────────────
const behavior = {
  free: freeRoamSynced,
  mode: 'idle',            // idle | walking
  timer: 8 + Math.random() * 10,
  phase: 0,
  dir: 1,
  speed: 155,              // 像素/秒（会被 updateWalkSpeed() 按步频重算）
  cadence: (Number(params.get('cadence')) || 4.2),   // 步周期角速度（rad/s）：4.2 ≈ 每秒 1.3 步
  armSwing: (Number(params.get('armswing') ?? 18) * Math.PI) / 180,   // 走路摆臂幅度（弧度）
  styleName: '悠闲',
  screen: null,
  generation: 0,
  planning: false,
  recentActions: [],
  walkEndsAt: 0,
  hoverSince: 0,
};
window.__behavior = behavior;

function cancelFreeActivity() {
  behavior.generation++;
  if (behavior.mode === 'walking') window.pet?.walkStop?.();
  behavior.mode = 'idle';
  behavior.pendingDecision = null;
  behavior.timer = Math.max(behavior.timer, 5);
}

function freeActivityBlocked() {
  return !behavior.free || !mesh || posLocked || sizePointer !== null || volumePointer !== null || pointerDownAt ||
    headpatPointer !== null || Boolean(lastHeadpatFrame?.active) || Boolean(lastReplyEmotionFrame?.active) ||
    state.composerOpen || cheekMode !== 'off' || lastCheekFrame?.isActive || drowsy.on ||
    motionPlaying || pmot.name || voicePlaying || feed.active || performance.now() / 1000 < state.speakingUntil;
}

async function startWalk() {
  if (behavior.planning || freeActivityBlocked()) return;
  behavior.planning = true;
  const generation = behavior.generation;
  behavior.timer = 6;
  let env;
  try {
    env = await (window.pet?.env?.() ?? window.pet?.getScreen?.());
  } catch { return; }
  finally { behavior.planning = false; }
  if (behavior.generation !== generation || freeActivityBlocked() || !env?.bounds || !env.workArea) return;
  behavior.screen = env;
  const decision = decideDestination(env);
  behavior.lastDecision = decision;
  decisionLog.push({ t: new Date().toLocaleTimeString('zh-CN'), ...decision, fg: env.fg?.process || '' });
  if (decisionLog.length > 30) decisionLog.shift();
  if (decision.say) say(decision.say, 3.5);

  if (decision.id === 'stay') {
    finishActivity(decision);
    return;
  }
  if (postureTarget !== 'stand') {          // 先站起来再走
    setPosture('stand');
    behavior.timer = 1.6;
    behavior.pendingDecision = decision;
    return;
  }
  walkToSpot(decision);
}

function walkToSpot(decision) {
  const s = behavior.screen;
  if (!s?.bounds) return;
  // 走路也有预设：每次出门随机挑一种（步频和摆臂配套，速度按步频反推）
  const style = WALK_STYLES[Math.floor(Math.random() * WALK_STYLES.length)];
  behavior.cadence = style.cadence;
  behavior.armSwing = (style.armSwingDeg * Math.PI) / 180;
  behavior.styleName = style.name;
  updateWalkSpeed();
  window.__walkStyle = style.name;
  const curX = s.bounds.x;
  const targetX = decision.x;
  const dist = Math.abs(targetX - curX);
  const duration = Math.max(1000, (dist / behavior.speed) * 1000);
  behavior.mode = 'walking';
  behavior.phase = 0;
  behavior.dir = targetX < curX ? -1 : 1;
  behavior.walkEndsAt = performance.now() + duration;
  behavior.arrival = decision;
  behavior.spotId = decision.id;
  // 朝向交给"平滑转身"处理（见 applyIdle 里的 yaw）：走路时侧身对着行进方向，
  // 站住时再转回正面。这里不再直接写死（原来写 0/π = 正对镜头平移 / 背对镜头，看着像螃蟹走）。
  window.pet?.walkTo?.(targetX, decision.y, duration);
  behavior.screen = null;
  window.__behaviorLog = { dir: behavior.dir, dist: Math.round(dist), duration: Math.round(duration), spot: decision.id, why: decision.why };
}

// ── 她的"决定"：不是随机，是按自己的偏好 + 当下的情况挑地方 ─────────
const decisionLog = [];
const visitCooldown = new Map();     // 地点 -> 上次去的时间

// 她的性子（从人设来：懒散、爱打盹、喜欢靠在边上、也想被看见）
const PERSONALITY = {
  corner: 1.35,       // 喜欢待在角落
  edge: 1.15,         // 喜欢靠边
  window: 1.0,        // 陪在你正用的窗口边
  mouse: 1.05,        // 有点好奇你在点什么
  middle: 0.7,        // 不太喜欢正中间（挡人）
};
const GAME_HINTS = /game|steam|epic|genshin|wuthering|kuro|yuanshen|honkai|league|valorant|dota|cs2|witcher|eldenring|danganronpa/i;
const CHAT_HINTS = /chatgpt|qq|wechat|weixin|discord|telegram|feishu|lark|dingtalk/i;

// 她自己的偏好（存本地，跨重启保留）：今天喜欢待在哪个角、想不想黏人
const pref = (() => {
  try {
    const saved = JSON.parse(localStorage.getItem('denia.pref') || 'null');
    if (saved && saved.at && Date.now() - saved.at < 6 * 3600_000) return saved;   // 六小时内保持同一个性子
  } catch { /* 坏了就重来 */ }
  const fresh = {
    at: Date.now(),
    corner: Math.random() < 0.5 ? 'right' : 'left',
    sociability: 0.7 + Math.random() * 0.7,     // 0.7 高冷 ~ 1.4 黏人
    restful: 0.6 + Math.random() * 0.8,         // 越大越爱坐下/趴着
  };
  try { localStorage.setItem('denia.pref', JSON.stringify(fresh)); } catch { /* 忽略 */ }
  return fresh;
})();

function pickSpots(env) {
  const wa = env.workArea;
  const b = env.bounds;
  const standYv = wa.y + wa.height - b.height + 10;
  const minX = wa.x + 6;
  const maxX = Math.max(minX, wa.x + wa.width - b.width - 6);
  const clamp = (x) => Math.max(minX, Math.min(maxX, Math.round(x)));
  const out = [
    { id: 'corner-right', kind: 'corner', x: clamp(wa.x + wa.width - b.width - 24), y: standYv, label: '右下角' },
    { id: 'corner-left', kind: 'corner', x: clamp(wa.x + 24), y: standYv, label: '左下角' },
    { id: 'edge-left', kind: 'edge', x: clamp(minX + (maxX - minX) * 0.18), y: standYv, label: '左边缘' },
    { id: 'edge-right', kind: 'edge', x: clamp(maxX - (maxX - minX) * 0.18), y: standYv, label: '右边缘' },
    { id: 'bottom-mid', kind: 'middle', x: clamp(wa.x + wa.width / 2 - b.width / 2), y: standYv, label: '底边中间' },
  ];
  if (env.mouse && env.mouse.x >= wa.x && env.mouse.x < wa.x + wa.width &&
      env.mouse.y >= wa.y && env.mouse.y < wa.y + wa.height) {
    const side = env.mouse.x > wa.x + wa.width / 2 ? -1 : 1;
    out.push({ id: 'near-mouse', kind: 'mouse', x: clamp(env.mouse.x + side * 280 - b.width / 2), y: standYv, label: '你鼠标旁边' });
  }
  const fg = env.fg;
  if (fg && fg.w > 400 && fg.h > 300 && fg.process !== 'electron' &&
      fg.x < wa.x + wa.width && fg.x + fg.w > wa.x && fg.y < wa.y + wa.height && fg.y + fg.h > wa.y) {
    out.push({ id: 'window-right', kind: 'window', x: clamp(fg.x + fg.w + 16), y: standYv, label: '你窗口右边' });
    out.push({ id: 'window-left', kind: 'window', x: clamp(fg.x - b.width - 16), y: standYv, label: '你窗口左边' });
  }
  return out;
}

const ACTIVITY_POOLS = {
  chat: ['listen', 'greeting', 'softLaugh', 'shy'],
  work: ['think', 'listen', 'lean', 'pause'],
  quiet: ['pause', 'lean', 'listen'],
  leisure: ['greeting', 'think', 'softLaugh', 'shy', 'clap', 'lean'],
};

function chooseActivity(context, kind) {
  const pool = context === 'quiet' ? ACTIVITY_POOLS.quiet
    : kind === 'mouse' ? ACTIVITY_POOLS.chat : ACTIVITY_POOLS[context];
  const fresh = pool.filter(action => !behavior.recentActions.includes(action));
  const options = fresh.length ? fresh : pool;
  return options[Math.floor(Math.random() * options.length)];
}

function finishActivity(decision) {
  playLilyLine('activity');
  const action = decision.action;
  behavior.timer = decision.dwell;
  if (action === 'sit') setPosture('sit', true);
  else if (action === 'lean') setPosture('lean');
  else if (action !== 'pause') playProcedural(action, false);
  behavior.recentActions.push(action);
  if (behavior.recentActions.length > 2) behavior.recentActions.shift();
}

function decideDestination(env) {
  const fg = env.fg || {};
  const hour = new Date().getHours();
  const late = hour >= 23 || hour < 7;
  const isGame = GAME_HINTS.test(fg.process || '');
  const chatting = !isGame && (CHAT_HINTS.test(fg.process || '') || CHAT_HINTS.test(fg.title || ''));
  const busyWork = !isGame && !chatting && /code|devenv|pycharm|idea|word|excel|powerpnt|chrome|edge|notepad|obsidian|typora|zotero/i.test(fg.process || '');
  const context = isGame ? 'quiet' : chatting ? 'chat' : busyWork ? 'work' : late ? 'quiet' : 'leisure';
  const dwell = context === 'quiet' ? 32 + Math.random() * 32 : 14 + Math.random() * 21;
  const stay = () => ({
    id: 'stay', x: env.bounds.x, y: env.bounds.y, context, dwell,
    action: chooseActivity(context), why: '她想留在这里陪你',
  });
  if (Math.random() < (context === 'quiet' ? 0.7 : 0.43) / pref.sociability) return stay();

  const now = performance.now();
  let best = null;
  let totalWeight = 0;
  for (const spot of pickSpots(env)) {
    let score = PERSONALITY[spot.kind] ?? 1;
    if (isGame) {
      if (spot.kind === 'corner') score += 1.4;               // 你在玩，她去角落不挡视线
      if (spot.kind === 'mouse') score -= 1.2;
      if (spot.kind === 'window') score -= 0.8;
      if (spot.kind === 'middle') score -= 1.0;
    } else if (chatting) {
      // 你在聊天/跟 AI 说话 —— 她会想凑过来（黏人程度决定多想去）
      if (spot.kind === 'window') score += 1.0 * pref.sociability;
      if (spot.kind === 'mouse') score += 0.4 * pref.sociability;
    } else if (busyWork) {
      if (spot.kind === 'window') score += 1.2;               // 你在干活，她凑过去陪着
      if (spot.kind === 'mouse') score += 0.5;
      if (spot.kind === 'corner') score -= 0.2;
    } else {
      if (spot.kind === 'mouse') score += 0.6;                // 你闲着，她会来撩你
      if (spot.kind === 'middle') score += 0.2;
    }
    // 她自己偏好的那个角
    if (spot.id === `corner-${pref.corner}`) score += 0.9;
    if (spot.id === `edge-${pref.corner}`) score += 0.3;
    if (late) {
      if (spot.kind === 'corner') score += 0.8;
      if (spot.kind === 'mouse') score -= 0.5;
    }
    const last = visitCooldown.get(spot.id);
    if (last !== undefined && now - last < 180000) score -= 1.5;
    if (Math.abs(spot.x - env.bounds.x) < 95) continue;
    if (isGame && !['corner', 'edge'].includes(spot.kind)) continue;
    const weight = Math.exp(score);
    totalWeight += weight;
    if (Math.random() * totalWeight < weight) best = spot;
  }
  if (!best) return stay();
  visitCooldown.set(best.id, now);

  const sayPool = {
    corner: ['我去那边待着，不挡你。', '角落比较舒服～', '我在这儿坐会儿。'],
    window: ['我在这儿陪你。', '你忙你的，我看着。', '凑近点看你干嘛。'],
    mouse: ['你点什么呢？', '我过来了哦。', '手别动，我看看。'],
    edge: ['我到边上待着。', '这儿安静。', '我挪挪位置。'],
    middle: ['我出来逛逛。', '换个地方站站。'],
  };
  const why = isGame ? '你在忙，她躲角落'
    : chatting ? '你在说话，她凑过来看'
      : busyWork ? '你在干活，她凑过来陪'
        : late ? '夜深了，她想安静一点'
          : '她自己想换个地方';
  const lines = sayPool[best.kind] || [''];
  return {
    id: best.id, x: best.x, y: best.y,
    context, dwell, action: best.id === 'corner-right' && !behavior.recentActions.includes('sit') && Math.random() < 0.4 * pref.restful
      ? 'sit' : chooseActivity(context, best.kind),
    why,
    label: best.label,
    say: context !== 'quiet' && Math.random() < 0.15 ? lines[Math.floor(Math.random() * lines.length)] : '',
  };
}

// 调试出口（放在声明之后，避免 TDZ）
window.__decisions = decisionLog;
window.__decide = decideDestination;

async function launchPendingWalk(decision) {
  if (behavior.planning || freeActivityBlocked()) return;
  behavior.planning = true;
  const generation = behavior.generation;
  let env;
  try {
    env = await (window.pet?.env?.() ?? window.pet?.getScreen?.());
  } catch {
    return;
  } finally {
    behavior.planning = false;
  }
  if (behavior.generation !== generation || freeActivityBlocked() || !env?.bounds || !env.workArea) return;
  const wa = env.workArea;
  const b = env.bounds;
  const minX = wa.x + 6;
  const maxX = Math.max(minX, wa.x + wa.width - b.width - 6);
  const freshX = Math.max(minX, Math.min(maxX, Math.round(decision.x)));
  const freshY = Math.round(wa.y + wa.height - b.height + 10);
  behavior.screen = env;
  walkToSpot({ ...decision, x: freshX, y: freshY });
}

function tickBehavior(dt) {
  if (behavior.mode === 'walking') {
    if (performance.now() >= behavior.walkEndsAt) {
      behavior.mode = 'idle';
      if (!freeActivityBlocked()) finishActivity(behavior.arrival);
      else behavior.timer = 6;
      window.__behaviorLog = { mode: 'idle', posture: postureTarget };
    }
    return;
  }
  if (freeActivityBlocked()) return;
  behavior.timer -= dt;
  if (behavior.timer > 0) return;
  if (behavior.pendingDecision && postureTarget === 'stand') {
    const d = behavior.pendingDecision;
    behavior.pendingDecision = null;
    behavior.timer = 6;
    launchPendingWalk(d);
    return;
  }
  behavior.pendingDecision = null;
  startWalk();
}




