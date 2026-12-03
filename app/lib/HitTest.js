export const DEFAULT_ALPHA_THRESHOLD = 28;

export function isPointInRect(point, rect) {
  if (!point || !rect) return false;
  const { x, y } = point;
  const { x: rx, y: ry, w, h } = rect;
  if (!Number.isFinite(x) || !Number.isFinite(y)) return false;
  if (!Number.isFinite(rx) || !Number.isFinite(ry) || !Number.isFinite(w) || !Number.isFinite(h)) return false;
  if (w <= 0 || h <= 0) return false;
  return x >= rx && x <= rx + w && y >= ry && y <= ry + h;
}

export function cssToFramebufferSampleBox({
  x,
  y,
  viewportWidth,
  viewportHeight,
  bufferWidth,
  bufferHeight,
  radius = 1,
}) {
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  if (!Number.isFinite(viewportWidth) || !Number.isFinite(viewportHeight) || viewportWidth <= 0 || viewportHeight <= 0) {
    return null;
  }
  if (!Number.isFinite(bufferWidth) || !Number.isFinite(bufferHeight) || bufferWidth <= 0 || bufferHeight <= 0) {
    return null;
  }
  if (x < 0 || y < 0 || x >= viewportWidth || y >= viewportHeight) return null;

  const scaleX = bufferWidth / viewportWidth;
  const scaleY = bufferHeight / viewportHeight;
  const cx = Math.min(bufferWidth - 1, Math.max(0, Math.floor(x * scaleX)));
  const cy = Math.min(bufferHeight - 1, Math.max(0, Math.floor((viewportHeight - y) * scaleY)));
  const r = Number.isFinite(radius) ? Math.max(0, Math.floor(radius)) : 1;

  const x0 = Math.max(0, cx - r);
  const y0 = Math.max(0, cy - r);
  const x1 = Math.min(bufferWidth, cx + r + 1);
  const y1 = Math.min(bufferHeight, cy + r + 1);
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

export function maxAlphaInBuffer(rgba, pixelCount) {
  if (!rgba || !Number.isFinite(pixelCount) || pixelCount <= 0) return 0;
  const count = Math.min(pixelCount, Math.floor(rgba.length / 4));
  let max = 0;
  for (let i = 0; i < count; i += 1) {
    const a = rgba[i * 4 + 3];
    if (a > max) max = a;
  }
  return max;
}

export function evaluateHitTest({
  cursor,
  captureLock = false,
  domRects = [],
  sampleAlpha = null,
  alphaThreshold = DEFAULT_ALPHA_THRESHOLD,
}) {
  if (captureLock) {
    return { interactive: true, lock: true, hitKind: 'capture', hitPet: false, hitControl: false, maxAlpha: 0 };
  }
  if (!cursor || !Number.isFinite(cursor.x) || !Number.isFinite(cursor.y)) {
    return { interactive: false, lock: false, hitKind: 'outside', hitPet: false, hitControl: false, maxAlpha: 0 };
  }
  if (Array.isArray(domRects)) {
    for (const item of domRects) {
      if (item && isPointInRect(cursor, item.rect)) {
        const kind = item.kind || 'dom';
        return {
          interactive: true,
          lock: false,
          hitKind: kind,
          hitPet: false,
          hitControl: kind === 'sizeCtl',
          maxAlpha: 0,
        };
      }
    }
  }
  const maxAlpha = typeof sampleAlpha === 'function' ? Number(sampleAlpha(cursor)) || 0 : 0;
  const hitPet = maxAlpha > alphaThreshold;
  return {
    interactive: hitPet,
    lock: false,
    hitKind: hitPet ? 'pet' : 'empty',
    hitPet,
    hitControl: false,
    maxAlpha,
  };
}

export function createHoverControlController({ hideDelayMs = 260 } = {}) {
  let visible = false;
  let hideAt = 0;

  return {
    update({
      hitPet = false,
      hitControl = false,
      inWindow = false,
      sizing = false,
      composerOpen = false,
      now = 0,
    } = {}) {
      if (composerOpen) {
        visible = false;
        hideAt = 0;
        return { visible: false, scheduleInMs: 0 };
      }
      if (sizing || hitPet || hitControl) {
        visible = true;
        hideAt = 0;
        return { visible: true, scheduleInMs: 0 };
      }
      if (!inWindow) {
        visible = false;
        hideAt = 0;
        return { visible: false, scheduleInMs: 0 };
      }
      if (!visible) {
        hideAt = 0;
        return { visible: false, scheduleInMs: 0 };
      }
      if (!hideAt) hideAt = now + hideDelayMs;
      if (now >= hideAt) {
        visible = false;
        hideAt = 0;
        return { visible: false, scheduleInMs: 0 };
      }
      return { visible: true, scheduleInMs: Math.max(1, hideAt - now) };
    },
    force(on) {
      visible = !!on;
      hideAt = 0;
      return visible;
    },
    isVisible() {
      return visible;
    },
  };
}
