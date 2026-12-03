import * as THREE from 'three';

// Use the PMX face material and its own width so the same gesture follows different heads.
export function createCheekGesture(mesh, camera, canvas) {
  const geometry = mesh.geometry;
  const positions = geometry.attributes.position;
  const indices = geometry.index;
  const skin = new Set(), vertices = new Set(), bounds = new THREE.Box3();
  const point = new THREE.Vector3();
  const eyes = new THREE.Box3();
  for (const group of geometry.groups) {
    const material = mesh.material[group.materialIndex];
    const texture = material.map?.image?.src || '';
    const face = /^(face_?\d*|顔|脸|臉)$/i.test(material.name) || /(?:face\d*_d|\/face_d)\b/i.test(texture.replace(/_noalpha/i, ''));
    if (/^(?:MI_)?eye_?\d*$/i.test(material.name)) {
      for (let i = group.start; i < group.start + group.count; i++) {
        eyes.expandByPoint(point.fromBufferAttribute(positions, indices.getX(i)));
      }
    }
    if (!face && !/^cheek$/i.test(material.name)) continue;
    if (face) skin.add(group.materialIndex);
    for (let i = group.start; i < group.start + group.count; i++) {
      const v = indices.getX(i);
      vertices.add(v);
      if (face) bounds.expandByPoint(point.fromBufferAttribute(positions, v));
    }
  }
  if (!skin.size) return null;
  // Ears and accessories can extend beyond the cheeks. The iris span is a
  // steadier ruler; use the face bounds on models without named eye materials.
  const width = eyes.isEmpty() ? bounds.max.x - bounds.min.x : (eyes.max.x - eyes.min.x) * 1.65;
  const eyeFloor = eyes.isEmpty() ? bounds.min.y + width * .42 : eyes.min.y;
  const smooth = THREE.MathUtils.smoothstep;
  const middle = (bounds.max.x + bounds.min.x) / 2;
  const ray = new THREE.Raycaster(), ndc = new THREE.Vector2();
  const offset = new THREE.Vector3(), target = new THREE.Vector3();
  let weights = [], saved, start, active = false, dirty = false;
  return {

    press(event, mode) {
      const r = canvas.getBoundingClientRect();
      ndc.set(2 * (event.clientX - r.left) / r.width - 1, 1 - 2 * (event.clientY - r.top) / r.height);
      ray.setFromCamera(ndc, camera);
      const hit = ray.intersectObject(mesh, false).find(h => skin.has(h.face.materialIndex));
      if (!hit) return false;
      const anchor = new THREE.Vector3();
      for (const v of [hit.face.a, hit.face.b, hit.face.c]) anchor.add(point.fromBufferAttribute(positions, v));
      anchor.multiplyScalar(1 / 3);
      const side = Math.sign(anchor.x - middle);
      const lateral = Math.abs(anchor.x - middle) / width;
      const belowEye = (eyeFloor - anchor.y) / width;
      if (lateral < .10 || lateral > .48 || belowEye < -.015 || belowEye > .38) return false;
      anchor.x = middle + side * width * THREE.MathUtils.clamp(lateral, .23, .34);
      anchor.y = eyeFloor - width * THREE.MathUtils.clamp(belowEye, .08, .25);
      const mirror = mode === 'double' || mode === 'cup';
      weights = [];
      for (const v of vertices) {
        point.fromBufferAttribute(positions, v);
        const opposite = mirror && (point.x - middle) * (anchor.x - middle) < 0;
        if (opposite) point.x = 2 * middle - point.x;
        const falloff = Math.max(0, 1 - point.distanceToSquared(anchor) / (width * .31) ** 2);
        // Pin the lips, nose ridge and lower eyelid. Their PMX surfaces share
        // seams with separate mouth and eye materials that do not stretch.
        const sideWeight = smooth(Math.abs(point.x - middle) / width, .12, .25);
        const lidWeight = smooth((eyeFloor - point.y) / width, .005, .11);
        const weight = falloff * falloff * sideWeight * lidWeight;
        if (weight > .0001) weights.push([v, weight, opposite ? -1 : 1]);
      }
      saved = new Float32Array(weights.length * 3);
      const distance = camera.position.distanceTo(hit.point);
      start = { x: event.clientX, y: event.clientY, scale: 2 * distance * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) / r.height / mesh.getWorldScale(point).x, side, mode };
      active = true;
      offset.set(0, 0, 0);
      const poke = mode === 'poke' || mode === 'rhythm';
      target.set(0, mode === 'cup' ? width * .035 : 0, poke ? -width * .023 : 0);
      return true;
    },
    move(e) {
      if (!active || start.mode === 'poke' || start.mode === 'rhythm') return;
      // Large inward drags used to turn cheek triangles inside out near the
      // mouth. Compression has much less travel than an outward stretch.
      const outward = start.side * (e.clientX - start.x) * start.scale / width;
      const limit = outward < 0 ? .032 : .12;
      target.x = start.side * width * limit * Math.tanh(outward / limit);
      const lift = (start.y - e.clientY) * start.scale / width + (start.mode === 'cup' ? .035 : 0);
      target.y = width * .065 * Math.tanh(lift / .065);
    },
    release() { active = false; target.set(0, 0, 0); },
    apply(dt) {
      if (!weights.length) return;
      offset.lerp(target, 1 - Math.exp(-18 * dt));
      positions.needsUpdate = true;
      if (!active && offset.lengthSq() < width * width * 1e-7) { weights = []; return; }
      for (let i = 0; i < weights.length; i++) {
        const [v, w, sign] = weights[i];
        point.fromBufferAttribute(positions, v).toArray(saved, i * 3);
        positions.setXYZ(v, point.x + offset.x * w * sign, point.y + offset.y * w, point.z + offset.z * w);
      }
      dirty = true;
    },
    restore() {
      if (!dirty) return;
      for (let i = 0; i < weights.length; i++) positions.setXYZ(weights[i][0], saved[i*3], saved[i*3+1], saved[i*3+2]);
      dirty = false;
    },
  };
}
