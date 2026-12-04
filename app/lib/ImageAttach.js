export const MAX_ATTACHMENTS = 3;
export const MAX_IMAGE_EDGE = 1280;
export const JPEG_QUALITY = 0.82;
export const ACCEPTED_IMAGE_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
]);

const DATA_URL_IMAGE_RE = /^data:image\/(png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=\s]+$/i;

/**
 * 校验文件对象是否为支持的图片类型（MIME 或扩展名）。
 */
export function isAcceptedImageFile(file) {
  if (!file || typeof file !== 'object') return false;
  if (typeof file.type === 'string' && ACCEPTED_IMAGE_TYPES.has(file.type.toLowerCase())) {
    return true;
  }
  return typeof file.name === 'string' && /\.(png|jpe?g|webp|gif)$/i.test(file.name);
}

/**
 * 计算按最长边等比缩放后的整数尺寸（不放大原图）。
 */
export function computeFitDimensions(width, height, maxEdge = MAX_IMAGE_EDGE) {
  const w = Math.max(1, Math.round(Number(width) || 1));
  const h = Math.max(1, Math.round(Number(height) || 1));
  const limit = Math.max(1, Math.round(Number(maxEdge) || MAX_IMAGE_EDGE));
  const longest = Math.max(w, h);
  if (longest <= limit) return { width: w, height: h };
  const scale = limit / longest;
  return {
    width: Math.max(1, Math.round(w * scale)),
    height: Math.max(1, Math.round(h * scale)),
  };
}

function defaultReadFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(reader.error || new Error('读取图片失败'));
    reader.readAsDataURL(file);
  });
}

/**
 * 优先按原始对象/位图解码后再决定是否保留原图或等比缩放转 JPEG，避免大图缩放前全量转 Base64。
 */
export async function compressImageFile(file, deps = {}) {
  const maxEdge = Math.max(1, Number(deps.maxEdge) || MAX_IMAGE_EDGE);
  const quality = Number.isFinite(Number(deps.quality)) ? Number(deps.quality) : JPEG_QUALITY;
  const smallRawBytes = Math.max(1, Number(deps.smallRawBytes) || 220 * 1024);
  const readAsDataUrl = deps.readFileAsDataUrl || defaultReadFileAsDataUrl;
  const createBitmapFn = Object.hasOwn(deps, 'createImageBitmap')
    ? deps.createImageBitmap
    : (typeof createImageBitmap === 'function' ? createImageBitmap : null);
  const createUrlFn = Object.hasOwn(deps, 'createObjectURL')
    ? deps.createObjectURL
    : (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function' ? (f) => URL.createObjectURL(f) : null);
  const revokeUrlFn = Object.hasOwn(deps, 'revokeObjectURL')
    ? deps.revokeObjectURL
    : (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function' ? (u) => URL.revokeObjectURL(u) : null);
  const createImg = deps.createImage || (() => new Image());
  const createCvs = deps.createCanvas || (() => document.createElement('canvas'));

  const drawScaledToJpeg = (source, width, height) => {
    const fit = computeFitDimensions(width, height, maxEdge);
    const cvs = createCvs();
    cvs.width = fit.width;
    cvs.height = fit.height;
    cvs.getContext('2d').drawImage(source, 0, 0, fit.width, fit.height);
    return cvs.toDataURL('image/jpeg', quality);
  };

  let bitmap = null;
  if (typeof createBitmapFn === 'function') {
    try {
      bitmap = await createBitmapFn(file);
    } catch {
      bitmap = null;
    }
  }
  if (bitmap) {
    try {
      const width = bitmap.width;
      const height = bitmap.height;
      const isSmallRaw = file.size > 0 && file.size < smallRawBytes && Math.max(width, height) <= maxEdge;
      if (isSmallRaw) return await readAsDataUrl(file);
      return drawScaledToJpeg(bitmap, width, height);
    } finally {
      try { bitmap.close?.(); } catch { /* 忽略 */ }
    }
  }

  let objectUrl = '';
  let sourceUrl = '';
  if (typeof createUrlFn === 'function') {
    try {
      objectUrl = createUrlFn(file);
      sourceUrl = objectUrl;
    } catch {
      objectUrl = '';
    }
  }
  if (!sourceUrl) {
    sourceUrl = await readAsDataUrl(file);
  }
  try {
    const imgEl = await new Promise((resolve, reject) => {
      const im = createImg();
      im.onload = () => resolve(im);
      im.onerror = () => reject(new Error('图片解码失败'));
      im.src = sourceUrl;
    });
    const width = imgEl.naturalWidth || imgEl.width;
    const height = imgEl.naturalHeight || imgEl.height;
    const isSmallRaw = file.size > 0 && file.size < smallRawBytes && Math.max(width, height) <= maxEdge;
    if (isSmallRaw) {
      return objectUrl ? await readAsDataUrl(file) : sourceUrl;
    }
    return drawScaledToJpeg(imgEl, width, height);
  } finally {
    if (objectUrl && typeof revokeUrlFn === 'function') {
      try { revokeUrlFn(objectUrl); } catch { /* 忽略 */ }
    }
  }
}

/**
 * 管理当前待发送的截图/图片附件队列（最多 maxItems 张）。
 */
export function createAttachmentQueue({ maxItems = MAX_ATTACHMENTS } = {}) {
  const items = [];
  let nextSeq = 1;

  return {
    add({ dataUrl, name = '' } = {}) {
      if (items.length >= maxItems) {
        return { ok: false, reason: 'full', item: null };
      }
      const raw = typeof dataUrl === 'string' ? dataUrl.trim() : '';
      if (!DATA_URL_IMAGE_RE.test(raw)) {
        return { ok: false, reason: 'invalid', item: null };
      }
      const item = {
        id: `img-${nextSeq++}`,
        dataUrl: raw.replace(/\s+/g, ''),
        name: typeof name === 'string' ? name.trim().slice(0, 80) : '',
      };
      items.push(item);
      return { ok: true, reason: '', item: { ...item } };
    },
    remove(id) {
      const idx = items.findIndex((x) => x.id === id);
      if (idx === -1) return false;
      items.splice(idx, 1);
      return true;
    },
    clear() {
      items.length = 0;
    },
    list() {
      return items.map((x) => ({ ...x }));
    },
    hasItems() {
      return items.length > 0;
    },
    count() {
      return items.length;
    },
  };
}
