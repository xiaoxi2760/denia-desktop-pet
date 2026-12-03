import * as THREE from 'three';

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const clamp01 = (v) => clamp(v, 0, 1);

/** 解析欠阻尼谐振子步进，用于松手回弹与脸颊微抖 */
function oscStep(x, v, dampRate, omega, dt) {
  const dec = Math.exp(-dampRate * dt);
  const c = Math.cos(omega * dt);
  const s = Math.sin(omega * dt);
  const nx = dec * (x * c + ((v + dampRate * x) / omega) * s);
  const nv = dec * (v * c - ((dampRate * v + (omega * omega + dampRate * dampRate) * x) / omega) * s);
  return [nx, nv];
}

/** 柔膝盖超越函数：低于 slack - knee 为 0，之后光滑过渡并线性跟随 */
function smoothExceed(x, knee) {
  const k = Math.max(knee, 1e-4);
  if (x <= -k) return 0;
  if (x >= k) return x;
  return ((x + k) * (x + k)) / (4 * k);
}

/** 将少量分散顶点合并为紧致连续上传区间（间隙 <= 32 顶点合并） */
function buildUploadRanges(vertexSet, stride = 3) {
  const sorted = [...vertexSet].sort((a, b) => a - b);
  const ranges = [];
  for (const v of sorted) {
    const last = ranges[ranges.length - 1];
    if (last && v * stride <= last.start + last.count + 32 * stride) {
      last.count = v * stride + stride - last.start;
    } else {
      ranges.push({ start: v * stride, count: stride });
    }
  }
  return ranges;
}

/**
 * 原生脸颊形变、局部泛红、前发避让（含 Outline 同步）及顶点漫画符号控制器。
 * 必须在 createSparseMorphController(mesh) 之前创建，以便在剥离 dense morph 前
 * 预测量顶点漫画符号的展开坐标包络与中心高度。
 */
export function createCheekGesture(mesh, camera, canvas, profile = null) {
  const geometry = mesh.geometry;
  const positions = geometry.attributes.position;
  const indices = geometry.index;
  const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];

  const skinSet = profile?.materials?.skin?.length ? new Set(profile.materials.skin) : null;
  const hitSet = profile?.materials?.hitTest?.length ? new Set(profile.materials.hitTest) : null;
  const blushSet = profile?.materials?.blush?.length ? new Set(profile.materials.blush) : (hitSet || skinSet);
  const hairSet = profile?.materials?.hairOnCheek?.length ? new Set(profile.materials.hairOnCheek) : null;

  const skinHitIndices = new Set();
  const skinShaderMaterials = [];
  const hairMaterials = [];
  const cheekVertices = new Set();
  const bounds = new THREE.Box3();
  const eyes = new THREE.Box3();
  const point = new THREE.Vector3();

  for (const group of geometry.groups) {
    const material = materials[group.materialIndex];
    if (!material) continue;
    const matName = material.name || '';
    const texture = material.map?.image?.src || '';

    const isEye = /^(?:MI_)?eye_?\d*$/i.test(matName);
    if (isEye && indices) {
      for (let i = group.start; i < group.start + group.count; i++) {
        eyes.expandByPoint(point.fromBufferAttribute(positions, indices.getX(i)));
      }
    }

    const isSkin = skinSet
      ? skinSet.has(matName)
      : (/^(face_?\d*|顔|脸|臉|cheek)$/i.test(matName) || /(?:face\d*_d|\/face_d)\b/i.test(texture.replace(/_noalpha/i, '')));
    const isHit = hitSet
      ? hitSet.has(matName)
      : (/^(face_?\d*|顔|脸|臉)$/i.test(matName) || /(?:face\d*_d|\/face_d)\b/i.test(texture.replace(/_noalpha/i, '')));
    const isBlush = blushSet ? blushSet.has(matName) : isHit;

    if (hairSet && hairSet.has(matName) && !hairMaterials.includes(material)) {
      hairMaterials.push(material);
    }

    if (!isSkin && !isHit && !isBlush) continue;
    if (isHit) skinHitIndices.add(group.materialIndex);
    if (isBlush && !skinShaderMaterials.includes(material)) skinShaderMaterials.push(material);

    if (indices && (isSkin || isHit)) {
      for (let i = group.start; i < group.start + group.count; i++) {
        const v = indices.getX(i);
        cheekVertices.add(v);
        if (isHit) bounds.expandByPoint(point.fromBufferAttribute(positions, v));
      }
    }
  }

  if (!skinHitIndices.size) return null;

  const width = eyes.isEmpty() ? bounds.max.x - bounds.min.x : (eyes.max.x - eyes.min.x) * 1.65;
  const halfW = Math.max(0.1, width * 0.5);
  const eyeFloor = eyes.isEmpty() ? bounds.min.y + width * 0.42 : eyes.min.y;
  const middle = (bounds.max.x + bounds.min.x) * 0.5;
  const originY = eyeFloor - width * 0.16;

  let zSum = 0;
  let zCount = 0;
  for (const v of cheekVertices) {
    point.fromBufferAttribute(positions, v);
    const lat = Math.abs(point.x - middle) / width;
    if (lat >= 0.20 && lat <= 0.38 && point.y >= eyeFloor - width * 0.25 && point.y <= eyeFloor - width * 0.05 && point.z > 0) {
      zSum += point.z;
      zCount += 1;
    }
  }
  const originZ = zCount > 0 ? zSum / zCount : bounds.max.z * 0.45;
  const cheekRanges = buildUploadRanges(cheekVertices);

  const resolveSymbolPos = (cfg, fallback = [-0.52, 17.98, 0.66]) => {
    if (Array.isArray(cfg?.atOffset)) {
      return [middle + cfg.atOffset[0], originY + cfg.atOffset[1], originZ + cfg.atOffset[2]];
    }
    return cfg?.at || fallback;
  };

  // ── 1. 注入皮肤局部泛红着色器（零闲置额外绘制）──
  const blushUniforms = {
    uCheekFrame: { value: new THREE.Vector4(middle, originY, originZ, halfW) },
    uCheekPullBlush: { value: new THREE.Vector2(0, 0) }, // x = right(-X), y = left(+X)
    uCheekBlushY: { value: new THREE.Vector2(0, 0) },
    uCheekCupBlush: { value: 0 },
  };
  let hasBlushShader = false;
  for (const mat of skinShaderMaterials) {
    if (mat.isShaderMaterial && mat.vertexShader?.includes('#include <begin_vertex>') && mat.fragmentShader?.includes('#include <color_fragment>')) {
      Object.assign(mat.uniforms, blushUniforms);
      if (!mat.vertexShader.includes('vCheekFacePos')) {
        mat.vertexShader = `uniform vec4 uCheekFrame;\nvarying vec3 vCheekFacePos;\n${mat.vertexShader}`
          .replace('#include <begin_vertex>', '#include <begin_vertex>\nvCheekFacePos = (transformed - uCheekFrame.xyz) / uCheekFrame.w;');
      }
      if (!mat.fragmentShader.includes('uCheekPullBlush')) {
        mat.fragmentShader = `uniform vec2 uCheekPullBlush, uCheekBlushY;\nuniform float uCheekCupBlush;\nvarying vec3 vCheekFacePos;\n${mat.fragmentShader}`
          .replace('#include <color_fragment>', `#include <color_fragment>
if (uCheekPullBlush.x + uCheekPullBlush.y + uCheekCupBlush > 0.001) {
  float chLat = abs(vCheekFacePos.x);
  float chSide = step(0.0, vCheekFacePos.x);
  float chDepth = -0.15 - 0.35 * smoothstep(0.35, 0.80, chLat);
  vec3 chOff = (vec3(chLat, vCheekFacePos.y, vCheekFacePos.z) - vec3(0.54, mix(uCheekBlushY.x, uCheekBlushY.y, chSide), chDepth)) / vec3(0.28, 0.21, 0.48);
  float chWarm = exp(-dot(chOff, chOff)) * mix(uCheekPullBlush.x, uCheekPullBlush.y, chSide);
  diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * vec3(1.0, 0.70, 0.73), 0.56 * chWarm);
  vec2 chCupCoord = vec2((chLat - 0.50) / 0.33, (vCheekFacePos.y - 0.14) / 0.18);
  float chTint = exp(-dot(chCupCoord, chCupCoord)) * uCheekCupBlush * smoothstep(-0.55, -0.22, vCheekFacePos.z);
  diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * vec3(1.0, 0.72, 0.75), 0.50 * chTint);
}`);
      }
      mat.needsUpdate = true;
      hasBlushShader = true;
    }
  }

  // ── 2. 注入前发脸颊带避让（主材质 + OutlineEffect 描边共享 uniform）──
  const hairUniforms = {
    uCheekFrame: blushUniforms.uCheekFrame,
    uCheekHairR: { value: new THREE.Vector3() }, // x < 0 角色右(屏左)
    uCheekHairL: { value: new THREE.Vector3() }, // x > 0 角色左(屏右)
  };
  const patchHairVertex = (shaderMat) => {
    if (!shaderMat?.vertexShader?.includes('#include <morphtarget_vertex>') || shaderMat.vertexShader.includes('uCheekHairL')) return false;
    Object.assign(shaderMat.uniforms, hairUniforms);
    shaderMat.vertexShader = `uniform vec4 uCheekFrame;\nuniform vec3 uCheekHairR, uCheekHairL;\n${shaderMat.vertexShader}`
      .replace('#include <morphtarget_vertex>', `#include <morphtarget_vertex>
{
  vec3 hfp = (transformed - uCheekFrame.xyz) / uCheekFrame.w;
  float hBand = smoothstep(0.20, 0.44, abs(hfp.x)) * (1.0 - smoothstep(0.22, 0.76, hfp.y))
    * smoothstep(-1.55, -0.60, hfp.y) * smoothstep(-1.12, -0.72, hfp.z);
  transformed += (hfp.x < 0.0 ? uCheekHairR : uCheekHairL) * (hBand * uCheekFrame.w);
}`);
    shaderMat.needsUpdate = true;
    return true;
  };

  let hasHairAvoid = false;
  for (const hMat of hairMaterials) {
    if (patchHairVertex(hMat)) hasHairAvoid = true;
    hMat.userData = hMat.userData || {};
    hMat.userData.outlineParameters = {
      ...(hMat.userData.outlineParameters || {}),
      onCreate: (outlineMat) => {
        patchHairVertex(outlineMat);
      },
    };
  }

  // ── 3. 预测量并配置顶点漫画符号（如莉莉 emo43、西格莉卡 Facial 共享材质）──
  const vsCfg = profile?.vertexSymbols;
  const vertexSymMat = vsCfg?.material ? materials.find((m) => m?.name === vsCfg.material) : null;
  const sharedVertexSym = !!vsCfg?.sharedMaterial;
  const vertexSymEntries = new Map();
  const vertexSymUniforms = {
    uVSymActive: { value: 0 },
    uVSymOpacity: { value: 0 },
    uVSymMin: { value: new THREE.Vector3() },
    uVSymMax: { value: new THREE.Vector3() },
    uVSymFrom: { value: new THREE.Vector3() },
    uVSymTo: { value: new THREE.Vector3() },
    uVSymScale: { value: 0.34 },
    uVSymHeight: { value: 1 },
    uVSymClip: { value: 100 },
    uVSymTint: { value: new THREE.Vector3(0.92, 0.40, 0.48) },
    uVSymLine: { value: new THREE.Vector3(0.58, 0.14, 0.24) },
  };
  let hasVertexSymbols = false;

  if (vertexSymMat && vsCfg?.list && geometry.morphAttributes?.position && mesh.morphTargetDictionary && indices) {
    const matIdx = materials.indexOf(vertexSymMat);
    const matVerts = new Set();
    for (const g of geometry.groups) {
      if (g.materialIndex !== matIdx) continue;
      for (let i = g.start; i < g.start + g.count; i++) matVerts.add(indices.getX(i));
    }
    const baseArr = positions.array;
    const relative = !!geometry.morphTargetsRelative;

    for (const [semKey, opt] of Object.entries(vsCfg.list)) {
      const pmxName = profile?.morphs?.[semKey];
      const mi = pmxName ? mesh.morphTargetDictionary[pmxName] : undefined;
      if (mi === undefined) continue;
      const morphAttr = geometry.morphAttributes.position[mi];
      if (!morphAttr) continue;
      const ma = morphAttr.array;

      const boxMin = new THREE.Vector3(Infinity, Infinity, Infinity);
      const boxMax = new THREE.Vector3(-Infinity, -Infinity, -Infinity);
      const center = new THREE.Vector3();
      let count = 0;

      for (const v of matVerts) {
        const o = v * 3;
        const bx = baseArr[o], by = baseArr[o + 1], bz = baseArr[o + 2];
        const dx = relative ? ma[o] : ma[o] - bx;
        const dy = relative ? ma[o + 1] : ma[o + 1] - by;
        const dz = relative ? ma[o + 2] : ma[o + 2] - bz;
        if (Math.abs(dx) + Math.abs(dy) + Math.abs(dz) < 1e-4) continue;
        const ux = bx + dx, uy = by + dy, uz = bz + dz;
        center.x += ux; center.y += uy; center.z += uz;
        boxMin.x = Math.min(boxMin.x, ux); boxMin.y = Math.min(boxMin.y, uy); boxMin.z = Math.min(boxMin.z, uz);
        boxMax.x = Math.max(boxMax.x, ux); boxMax.y = Math.max(boxMax.y, uy); boxMax.z = Math.max(boxMax.z, uz);
        count += 1;
      }

      if (count > 0) {
        center.divideScalar(count);
        const height = Math.max(0.05, boxMax.y - boxMin.y);
        boxMin.addScalar(-0.025);
        boxMax.addScalar(0.025);
        vertexSymEntries.set(semKey, {
          key: semKey,
          pmxMorph: pmxName,
          center,
          height,
          boxMin,
          boxMax,
          config: opt,
        });
      }
    }

    if (vertexSymEntries.size > 0 && vertexSymMat.isShaderMaterial) {
      if (!sharedVertexSym) {
        vertexSymMat.transparent = true;
        vertexSymMat.depthWrite = false;
        vertexSymMat.side = THREE.DoubleSide;
        vertexSymMat.opacity = 0;
        vertexSymMat.visible = false;
      }
      vertexSymMat.userData = vertexSymMat.userData || {};
      vertexSymMat.userData.outlineParameters = {
        ...(vertexSymMat.userData.outlineParameters || {}),
        visible: false,
      };
      Object.assign(vertexSymMat.uniforms, vertexSymUniforms);

      if (!vertexSymMat.vertexShader.includes('uVSymActive')) {
        vertexSymMat.vertexShader = `uniform float uVSymActive, uVSymScale;\nuniform vec3 uVSymMin, uVSymMax, uVSymFrom, uVSymTo;\nvarying vec3 vSymLocal;\nvarying float vSymKeep;\n${vertexSymMat.vertexShader}`
          .replace('#include <morphtarget_vertex>', `#include <morphtarget_vertex>
vSymLocal = vec3(0.0);
vSymKeep = 0.0;
if (uVSymActive > 0.5 && all(greaterThanEqual(transformed, uVSymMin)) && all(lessThanEqual(transformed, uVSymMax))) {
  vSymLocal = transformed - uVSymFrom;
  transformed = uVSymTo + vSymLocal * uVSymScale;
  vSymKeep = 1.0;
}`);
      }
      if (!vertexSymMat.fragmentShader.includes('uVSymTint')) {
        const clipInject = sharedVertexSym
          ? `#include <clipping_planes_fragment>
if (vSymKeep > 0.5 && (uVSymOpacity < 0.01 || length(vSymLocal.xy) > uVSymClip * uVSymHeight * 0.5)) discard;`
          : `#include <clipping_planes_fragment>
if (vSymKeep < 0.5 || length(vSymLocal.xy) > uVSymClip * uVSymHeight * 0.5) discard;`;
        const mapInject = sharedVertexSym
          ? `#include <map_fragment>
vec3 symColor = diffuseColor.rgb;
float symAlpha = diffuseColor.a;
if (vSymKeep > 0.5) {
  float symLum = dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114));
  float symLine = 1.0 - smoothstep(0.03, 0.20, symLum);
  float symTop = clamp(vSymLocal.y / max(0.001, uVSymHeight) + 0.5, 0.0, 1.0);
  vec3 symFill = mix(uVSymTint, mix(uVSymTint, vec3(1.0), 0.62), smoothstep(0.20, 0.85, symTop));
  symColor = mix(symFill, uVSymLine, symLine);
  symColor = mix(symColor, vec3(1.0), smoothstep(0.70, 0.95, symLum) * (1.0 - symLine));
  symAlpha = diffuseColor.a * mix(0.82, 0.95, symLine) * uVSymOpacity;
}`
          : `#include <map_fragment>
float symLum = dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114));
float symLine = 1.0 - smoothstep(0.03, 0.20, symLum);
float symTop = clamp(vSymLocal.y / max(0.001, uVSymHeight) + 0.5, 0.0, 1.0);
vec3 symFill = mix(uVSymTint, mix(uVSymTint, vec3(1.0), 0.62), smoothstep(0.20, 0.85, symTop));
vec3 symColor = mix(symFill, uVSymLine, symLine);
symColor = mix(symColor, vec3(1.0), smoothstep(0.70, 0.95, symLum) * (1.0 - symLine));
float symAlpha = diffuseColor.a * mix(0.82, 0.95, symLine);`;
        const opaqueInject = sharedVertexSym
          ? `if (vSymKeep > 0.5) {
  outgoingLight = symColor;
  diffuseColor.a = symAlpha;
}
#include <opaque_fragment>`
          : `outgoingLight = symColor;
diffuseColor.a = symAlpha;
#include <opaque_fragment>`;

        vertexSymMat.fragmentShader = `uniform vec3 uVSymTint, uVSymLine;\nuniform float uVSymHeight, uVSymClip, uVSymOpacity;\nvarying vec3 vSymLocal;\nvarying float vSymKeep;\n${vertexSymMat.fragmentShader}`
          .replace('#include <clipping_planes_fragment>', clipInject)
          .replace('#include <map_fragment>', mapInject)
          .replace('#include <opaque_fragment>', opaqueInject);
      }
      vertexSymMat.needsUpdate = true;
      hasVertexSymbols = true;
    }
  }

  // ── 3b. 预测量并配置 UV 贴片漫画符号（如达妮娅 emo3：位置 spot + 稀疏 UV morph）──
  const uvCfg = profile?.uvSymbol;
  const uvSymMat = uvCfg?.material ? materials.find((m) => m?.name === uvCfg.material) : null;
  const uvAttr = geometry.attributes.uv;
  const uvSpotEntries = new Map();
  const uvMorphMap = new Map();
  const uvBaseByVert = new Map();
  let uvUploadRanges = [];
  let activeUvMorphName = null;
  let uvNeedsUpdateCount = 0;
  const uvSymUniforms = {
    uSymFrom: { value: new THREE.Vector3() },
    uSymTo: { value: new THREE.Vector3() },
    uSymScale: { value: 0.5 },
    uSymHeight: { value: 1.0 },
    uSymTint: { value: new THREE.Vector3(0.24, 0.50, 0.84) },
    uSymLine: { value: new THREE.Vector3(0.08, 0.13, 0.26) },
  };
  let hasUvSymbols = false;

  if (uvSymMat && uvAttr && uvCfg?.spots?.length && geometry.morphAttributes?.position && mesh.morphTargetDictionary && indices) {
    const uvMatIdx = materials.indexOf(uvSymMat);
    const uvMatVerts = new Set();
    for (const g of geometry.groups) {
      if (g.materialIndex !== uvMatIdx) continue;
      for (let i = g.start; i < g.start + g.count; i++) uvMatVerts.add(indices.getX(i));
    }

    const baseArr = positions.array;
    const relative = !!geometry.morphTargetsRelative;
    for (const spotName of uvCfg.spots) {
      const mi = mesh.morphTargetDictionary[spotName];
      if (mi === undefined) continue;
      const morphAttr = geometry.morphAttributes.position[mi];
      if (!morphAttr) continue;
      const ma = morphAttr.array;
      const center = new THREE.Vector3();
      let minY = Infinity;
      let maxY = -Infinity;
      let count = 0;
      for (const v of uvMatVerts) {
        const o = v * 3;
        const bx = baseArr[o], by = baseArr[o + 1], bz = baseArr[o + 2];
        const ux = relative ? bx + ma[o] : ma[o];
        const uy = relative ? by + ma[o + 1] : ma[o + 1];
        const uz = relative ? bz + ma[o + 2] : ma[o + 2];
        center.x += ux; center.y += uy; center.z += uz;
        if (uy < minY) minY = uy;
        if (uy > maxY) maxY = uy;
        count += 1;
      }
      if (count > 0) {
        center.divideScalar(count);
        uvSpotEntries.set(spotName, {
          name: spotName,
          center,
          height: Math.max(0.1, maxY - minY),
        });
      }
    }

    const rawUvMorphs = geometry.userData?.MMD?.uvMorphs || [];
    const uvInvolvedVerts = new Set();
    for (const m of rawUvMorphs) {
      if (!m?.indices?.length || !m?.offsets?.length) continue;
      uvMorphMap.set(m.name, { indices: m.indices, offsets: m.offsets });
      for (let i = 0; i < m.indices.length; i++) {
        const vi = m.indices[i];
        uvInvolvedVerts.add(vi);
        if (!uvBaseByVert.has(vi)) {
          uvBaseByVert.set(vi, [uvAttr.array[vi * 2], uvAttr.array[vi * 2 + 1]]);
        }
      }
    }

    if (uvSpotEntries.size > 0 && uvMorphMap.size > 0 && uvSymMat.isShaderMaterial) {
      if (typeof uvAttr.setUsage === 'function') uvAttr.setUsage(THREE.DynamicDrawUsage);
      uvUploadRanges = buildUploadRanges(uvInvolvedVerts, 2);

      uvSymMat.transparent = true;
      uvSymMat.depthWrite = false;
      uvSymMat.side = THREE.DoubleSide;
      uvSymMat.opacity = 0;
      uvSymMat.visible = false;
      uvSymMat.userData = uvSymMat.userData || {};
      uvSymMat.userData.outlineParameters = {
        ...(uvSymMat.userData.outlineParameters || {}),
        visible: false,
      };
      Object.assign(uvSymMat.uniforms, uvSymUniforms);

      if (!uvSymMat.vertexShader.includes('uSymFrom')) {
        uvSymMat.vertexShader = `uniform vec3 uSymFrom, uSymTo;\nuniform float uSymScale;\nvarying vec3 vSymLocal;\n${uvSymMat.vertexShader}`
          .replace('#include <morphtarget_vertex>', `#include <morphtarget_vertex>
vSymLocal = transformed - uSymFrom;
transformed = uSymTo + vSymLocal * uSymScale;`);
      }
      if (!uvSymMat.fragmentShader.includes('uSymTint')) {
        uvSymMat.fragmentShader = `uniform vec3 uSymTint, uSymLine;\nuniform float uSymHeight;\nvarying vec3 vSymLocal;\n${uvSymMat.fragmentShader}`
          .replace('#include <map_fragment>', `#include <map_fragment>
float symLum = dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114));
float symLine = 1.0 - smoothstep(0.03, 0.20, symLum);
float symTop = clamp(vSymLocal.y / max(0.001, uSymHeight) + 0.5, 0.0, 1.0);
vec3 symFill = mix(uSymTint, mix(uSymTint, vec3(1.0), 0.62), smoothstep(0.20, 0.85, symTop));
vec3 symColor = mix(symFill, uSymLine, symLine);
symColor = mix(symColor, vec3(1.0), smoothstep(0.70, 0.95, symLum) * (1.0 - symLine));
float symAlpha = diffuseColor.a * mix(0.82, 0.95, symLine);`)
          .replace('#include <opaque_fragment>', `outgoingLight = symColor;
diffuseColor.a = symAlpha;
#include <opaque_fragment>`);
      }
      uvSymMat.needsUpdate = true;
      hasUvSymbols = true;
    }
  }

  function applyUvMorph(name) {
    const next = name && uvMorphMap.has(name) ? name : null;
    if (activeUvMorphName === next) return;
    activeUvMorphName = next;
    const a = uvAttr.array;
    for (const [vi, baseUv] of uvBaseByVert) {
      a[vi * 2] = baseUv[0];
      a[vi * 2 + 1] = baseUv[1];
    }
    if (next) {
      const m = uvMorphMap.get(next);
      for (let i = 0; i < m.indices.length; i++) {
        const vi = m.indices[i];
        a[vi * 2] += m.offsets[i * 2];
        a[vi * 2 + 1] += m.offsets[i * 2 + 1];
      }
    }
    if (typeof uvAttr.addUpdateRange === 'function') {
      for (const r of uvUploadRanges) uvAttr.addUpdateRange(r.start, r.count);
    }
    uvAttr.needsUpdate = true;
    uvNeedsUpdateCount += 1;
  }

  // ── 4. 形变与物理弹簧状态 ──
  const smooth = THREE.MathUtils.smoothstep;
  const ray = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  const offset = new THREE.Vector3();
  const target = new THREE.Vector3();
  const vel = new THREE.Vector3();
  const jiggle = { armed: false, t: Infinity, amp: 0, side: 1, mirror: false, dirX: 0, dirY: 0 };

  let weights = [];
  let saved = null;
  let start = null;
  let active = false;
  let dirty = false;
  let gpuDirty = false;
  let currentGrabY = 0;

  function actionLimit(mode) {
    const acts = profile?.actions;
    if (mode === 'double') return acts?.double?.limit ?? 0.056;
    if (mode === 'single') return acts?.single?.limit ?? 0.085;
    return 0.085;
  }

  function actionInwardLimit(mode) {
    const acts = profile?.actions;
    if (mode === 'double') return acts?.double?.inwardLimit ?? 0.024;
    if (mode === 'single') return acts?.single?.inwardLimit ?? 0.030;
    return 0.030;
  }

  function queueCheekUpload() {
    if (typeof positions.addUpdateRange === 'function') {
      for (const r of cheekRanges) positions.addUpdateRange(r.start, r.count);
    }
    positions.needsUpdate = true;
  }

  function resetHairUniforms() {
    hairUniforms.uCheekHairL.value.set(0, 0, 0);
    hairUniforms.uCheekHairR.value.set(0, 0, 0);
  }

  function updateHairAvoid() {
    if (!hasHairAvoid || !start) {
      resetHairUniforms();
      return;
    }
    const isPull = start.mode === 'single' || start.mode === 'double';
    if (!isPull) {
      resetHairUniforms();
      return;
    }
    const ha = profile?.hairAvoid || { slack: 0.11, knee: 0.03, follow: 0.8 };
    const slack = ha.slack ?? 0.11;
    const knee = ha.knee ?? 0.03;
    const follow = ha.follow ?? 0.8;

    for (const sx of [-1, 1]) {
      const targetVec = sx > 0 ? hairUniforms.uCheekHairL.value : hairUniforms.uCheekHairR.value;
      const applies = start.mode === 'double' || start.side === sx;
      if (!applies) {
        targetVec.set(0, 0, 0);
        continue;
      }
      const outwardHalfW = Math.max(0, (offset.x * start.side) / halfW);
      const ex = smoothExceed(outwardHalfW - slack, knee);
      targetVec.set(sx * ex * follow, 0, ex * 0.35);
    }
  }

  function setBlush(blush) {
    if (!hasBlushShader) return;
    if (!blush) {
      blushUniforms.uCheekPullBlush.value.set(0, 0);
      blushUniforms.uCheekCupBlush.value = 0;
      return;
    }
    blushUniforms.uCheekPullBlush.value.set(blush.right || 0, blush.left || 0);
    blushUniforms.uCheekBlushY.value.set(blush.rightY || 0, blush.leftY || 0);
    blushUniforms.uCheekCupBlush.value = blush.cup || 0;
  }

  function clearVertexSymbol() {
    if (!hasVertexSymbols || !vertexSymMat) return;
    if (!sharedVertexSym) {
      vertexSymMat.opacity = 0;
      vertexSymMat.visible = false;
    }
    vertexSymUniforms.uVSymActive.value = 0;
    vertexSymUniforms.uVSymOpacity.value = 0;
  }

  function clearUvSymbol() {
    if (!hasUvSymbols || !uvSymMat) return;
    uvSymMat.opacity = 0;
    uvSymMat.visible = false;
    applyUvMorph(null);
  }

  function setSymbol(symState) {
    if (!symState || (symState.opacity ?? 0) <= 0.005) {
      clearVertexSymbol();
      clearUvSymbol();
      return { activeMorphName: null, activeSpotMorph: null };
    }

    if (symState.kind === 'vertex') {
      clearUvSymbol();
      const entry = hasVertexSymbols ? vertexSymEntries.get(symState.key) : null;
      if (!entry || !vertexSymMat) {
        clearVertexSymbol();
        return { activeMorphName: null, activeSpotMorph: null };
      }
      const op = clamp01(symState.opacity);
      if (!sharedVertexSym) {
        vertexSymMat.visible = true;
        vertexSymMat.opacity = op;
      }
      vertexSymUniforms.uVSymActive.value = 1;
      vertexSymUniforms.uVSymOpacity.value = op;
      vertexSymUniforms.uVSymMin.value.copy(entry.boxMin);
      vertexSymUniforms.uVSymMax.value.copy(entry.boxMax);
      vertexSymUniforms.uVSymFrom.value.copy(entry.center);
      const at = resolveSymbolPos(entry.config, [-0.52, 17.98, 0.66]);
      const slide = 0.07 * (1 - THREE.MathUtils.smoothstep(symState.weight ?? symState.opacity, 0, 1));
      vertexSymUniforms.uVSymTo.value.set(at[0], at[1] + slide, at[2]);
      vertexSymUniforms.uVSymScale.value = entry.config.scale ?? 0.34;
      vertexSymUniforms.uVSymHeight.value = entry.height;
      vertexSymUniforms.uVSymClip.value = entry.config.clip ?? 100;
      vertexSymUniforms.uVSymTint.value.set(...(entry.config.tint || [0.92, 0.40, 0.48]));
      vertexSymUniforms.uVSymLine.value.set(...(entry.config.line || [0.58, 0.14, 0.24]));
      return { activeMorphName: entry.pmxMorph, activeSpotMorph: null };
    }

    if (symState.kind === 'uv') {
      clearVertexSymbol();
      const spot = hasUvSymbols ? uvSpotEntries.get(symState.spot) : null;
      if (!spot || !uvSymMat || !uvMorphMap.has(symState.key)) {
        clearUvSymbol();
        return { activeMorphName: null, activeSpotMorph: null };
      }
      applyUvMorph(symState.key);
      uvSymMat.visible = true;
      uvSymMat.opacity = clamp01(symState.opacity);
      uvSymUniforms.uSymFrom.value.copy(spot.center);
      const at = resolveSymbolPos(symState.config, [middle + 0.78, originY + 0.24, originZ + 0.52]);
      const slide = 0.07 * (1 - THREE.MathUtils.smoothstep(symState.weight ?? symState.opacity, 0, 1));
      uvSymUniforms.uSymTo.value.set(at[0], at[1] + slide, at[2]);
      uvSymUniforms.uSymScale.value = symState.config?.scale ?? 0.50;
      uvSymUniforms.uSymHeight.value = spot.height;
      uvSymUniforms.uSymTint.value.set(...(symState.config?.tint || profile?.eggs?.tint || [0.24, 0.50, 0.84]));
      uvSymUniforms.uSymLine.value.set(...(symState.config?.line || [0.08, 0.13, 0.26]));
      return { activeMorphName: null, activeSpotMorph: spot.name };
    }

    clearVertexSymbol();
    clearUvSymbol();
    return { activeMorphName: null, activeSpotMorph: null };
  }

  return {
    press(event, mode) {
      const r = canvas.getBoundingClientRect();
      ndc.set((2 * (event.clientX - r.left)) / r.width - 1, 1 - (2 * (event.clientY - r.top)) / r.height);
      ray.setFromCamera(ndc, camera);
      const hit = ray.intersectObject(mesh, false).find((h) => skinHitIndices.has(h.face.materialIndex));
      if (!hit) return null;

      const anchor = new THREE.Vector3();
      for (const v of [hit.face.a, hit.face.b, hit.face.c]) anchor.add(point.fromBufferAttribute(positions, v));
      anchor.multiplyScalar(1 / 3);

      const side = Math.sign(anchor.x - middle) || 1;
      const lateral = Math.abs(anchor.x - middle) / width;
      const belowEye = (eyeFloor - anchor.y) / width;
      if (lateral < 0.10 || lateral > 0.48 || belowEye < -0.015 || belowEye > 0.38) return null;

      anchor.x = middle + side * width * clamp(lateral, 0.23, 0.34);
      anchor.y = eyeFloor - width * clamp(belowEye, 0.08, 0.25);
      currentGrabY = (anchor.y - originY) / halfW;

      const mirror = mode === 'double' || mode === 'cup';
      weights = [];
      for (const v of cheekVertices) {
        point.fromBufferAttribute(positions, v);
        const opposite = mirror && (point.x - middle) * (anchor.x - middle) < 0;
        if (opposite) point.x = 2 * middle - point.x;
        const falloff = Math.max(0, 1 - point.distanceToSquared(anchor) / (width * 0.31) ** 2);
        // 锁住嘴唇、鼻梁与下眼睑接缝，防止露齿/露眼球
        const sideWeight = smooth(Math.abs(point.x - middle) / width, 0.12, 0.25);
        const lidWeight = smooth((eyeFloor - point.y) / width, 0.005, 0.11);
        const weight = falloff * falloff * sideWeight * lidWeight;
        if (weight > 0.0001) weights.push([v, weight, opposite ? -1 : 1]);
      }

      saved = new Float32Array(weights.length * 3);
      const distance = camera.position.distanceTo(hit.point);
      const scale = (2 * distance * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2))) / r.height / mesh.getWorldScale(point).x;
      start = { x: event.clientX, y: event.clientY, scale, side, mode, mirror };
      active = true;
      offset.set(0, 0, 0);
      vel.set(0, 0, 0);
      jiggle.armed = false;
      jiggle.t = Infinity;
      jiggle.amp = 0;

      const isPoke = mode === 'poke' || mode === 'rhythm';
      const cupPush = profile?.actions?.cup?.push ?? 0.035;
      target.set(0, mode === 'cup' ? width * cupPush : 0, isPoke ? -width * 0.023 : 0);

      return {
        hit: true,
        mode,
        side,
        grabY: currentGrabY,
        clientX: event.clientX,
        clientY: event.clientY,
      };
    },

    move(e) {
      if (!active || !start || start.mode === 'poke' || start.mode === 'rhythm') return null;
      const outward = (start.side * (e.clientX - start.x) * start.scale) / width;
      const outMax = actionLimit(start.mode);
      const inMax = actionInwardLimit(start.mode);
      const limit = outward < 0 ? inMax : outMax;
      target.x = start.side * width * limit * Math.tanh(outward / limit);

      const cupPush = profile?.actions?.cup?.push ?? 0.035;
      const lift = ((start.y - e.clientY) * start.scale) / width + (start.mode === 'cup' ? cupPush : 0);
      target.y = width * 0.065 * Math.tanh(lift / 0.065);

      // 轻微向前拽出体积感
      const pullFwd = Math.max(0, outward) / outMax;
      target.z = start.mode === 'cup' ? width * 0.012 : width * 0.020 * Math.tanh(pullFwd);

      const pullStrength = start.mode === 'cup'
        ? 0
        : clamp01(Math.hypot(target.x, target.y) / (Math.max(0.02, outMax) * width));
      const pullNormY = clamp(target.y / (width * 0.065), -1, 1);

      return {
        pullStrength,
        pullNormY,
        grabY: currentGrabY,
        clientX: e.clientX,
        clientY: e.clientY,
      };
    },

    release() {
      if (!active && !weights.length) return { releaseStrength: 0 };
      const limit = actionLimit(start?.mode);
      const releaseStrength = clamp01(offset.length() / (Math.max(0.02, limit) * width));
      active = false;
      target.set(0, 0, 0);
      if (offset.lengthSq() > width * width * 1e-6) {
        jiggle.armed = true;
        jiggle.dirX = offset.x;
        jiggle.dirY = offset.y;
        jiggle.side = start?.side || 1;
        jiggle.mirror = !!start?.mirror;
      }
      return { releaseStrength };
    },

    cancel() {
      if (dirty && saved) {
        for (let i = 0; i < weights.length; i++) {
          positions.setXYZ(weights[i][0], saved[i * 3], saved[i * 3 + 1], saved[i * 3 + 2]);
        }
        dirty = false;
      }
      active = false;
      weights = [];
      start = null;
      offset.set(0, 0, 0);
      target.set(0, 0, 0);
      vel.set(0, 0, 0);
      jiggle.armed = false;
      jiggle.t = Infinity;
      jiggle.amp = 0;
      resetHairUniforms();
      setBlush(null);
      return setSymbol(null);
    },

    setBlush,
    setSymbol,

    apply(dt) {
      const e = Math.min(Math.max(dt || 0, 0), 0.033);

      if (!weights.length) {
        resetHairUniforms();
        if (gpuDirty) {
          queueCheekUpload();
          gpuDirty = false;
        }
        return;
      }

      if (active) {
        const k = 180;
        const dec = Math.exp(-20 * e);
        vel.x = (vel.x + (target.x - offset.x) * k * e) * dec;
        vel.y = (vel.y + (target.y - offset.y) * k * e) * dec;
        vel.z = (vel.z + (target.z - offset.z) * k * e) * dec;
        offset.addScaledVector(vel, e);
      } else {
        const [nx, vx] = oscStep(offset.x, vel.x, 6.8, 22, e);
        const [ny, vy] = oscStep(offset.y, vel.y, 6.8, 22, e);
        const [nz, vz] = oscStep(offset.z, vel.z, 6.8, 22, e);
        offset.set(nx, ny, nz);
        vel.set(vx, vy, vz);

        if (start && start.mode !== 'cup') {
          const inLim = actionInwardLimit(start.mode) * width;
          if (offset.x * start.side < -inLim) {
            offset.x = -start.side * inLim;
            vel.x *= -0.45;
          }
        }

        if (jiggle.armed && offset.x * jiggle.dirX + offset.y * jiggle.dirY <= 0) {
          jiggle.armed = false;
          jiggle.t = 0;
          jiggle.amp = Math.min(1, vel.length() / (width * 1.4));
        }
      }

      if (Number.isFinite(jiggle.t)) {
        jiggle.t += e;
        if (jiggle.t >= 0.7) jiggle.t = Infinity;
      }

      const jiggleActive = Number.isFinite(jiggle.t);
      const settled = !active
        && !jiggleActive
        && offset.lengthSq() < width * width * 1e-7
        && vel.lengthSq() < width * width * 1e-5;

      if (settled) {
        offset.set(0, 0, 0);
        vel.set(0, 0, 0);
        weights = [];
        start = null;
        resetHairUniforms();
        if (gpuDirty) {
          queueCheekUpload();
          gpuDirty = false;
        }
        return;
      }

      const wob = jiggleActive
        ? jiggle.amp * width * 0.028 * Math.exp(-6.2 * jiggle.t) * Math.sin(24 * jiggle.t)
        : 0;

      for (let i = 0; i < weights.length; i++) {
        const [v, w, sign] = weights[i];
        point.fromBufferAttribute(positions, v).toArray(saved, i * 3);
        const wx = offset.x + jiggle.side * wob * 0.85;
        const wy = offset.y + wob * 0.35;
        positions.setXYZ(v, point.x + wx * w * sign, point.y + wy * w, point.z + offset.z * w);
      }

      updateHairAvoid();
      dirty = true;
      gpuDirty = true;
      queueCheekUpload();
    },

    restore() {
      if (!dirty) return;
      for (let i = 0; i < weights.length; i++) {
        positions.setXYZ(weights[i][0], saved[i * 3], saved[i * 3 + 1], saved[i * 3 + 2]);
      }
      dirty = false;
    },

    getDebugState() {
      return {
        width,
        eyeFloor,
        middle,
        originY,
        originZ,
        hasBlush: hasBlushShader,
        hasHairAvoid,
        hasVertexSymbols,
        sharedVertexSym,
        hasUvSymbols,
        active,
        dirty,
        gpuDirty,
        weightCount: weights.length,
        offset: [offset.x, offset.y, offset.z],
        blush: {
          pullL: blushUniforms.uCheekPullBlush.value.y,
          pullR: blushUniforms.uCheekPullBlush.value.x,
          cup: blushUniforms.uCheekCupBlush.value,
        },
        hairUniforms: {
          left: hairUniforms.uCheekHairL.value.toArray(),
          right: hairUniforms.uCheekHairR.value.toArray(),
        },
        symbolVisible: hasUvSymbols ? !!uvSymMat?.visible : !!vertexSymMat?.visible,
        symbolOpacity: hasUvSymbols ? (uvSymMat?.opacity ?? 0) : (sharedVertexSym ? vertexSymUniforms.uVSymOpacity.value : (vertexSymMat?.opacity ?? 0)),
        uvSymbolVisible: !!uvSymMat?.visible,
        uvSymbolOpacity: uvSymMat?.opacity ?? 0,
        activeUvMorph: activeUvMorphName,
        uvNeedsUpdateCount,
      };
    },
  };
}
