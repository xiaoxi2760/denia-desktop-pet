const MAX_IMAGES = 3;
const MAX_IMAGE_DATA_URL_CHARS = 6 * 1024 * 1024;
const DATA_URL_RE = /^data:image\/(png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=\s]+$/i;

/**
 * 规范化 pet:say 入参（兼容纯文本字符串与多模态/流式对象）。
 */
function normalizeChatInput(raw) {
  if (typeof raw === 'string') {
    return { text: raw.trim(), images: [], streamId: '' };
  }
  if (!raw || typeof raw !== 'object') {
    return { text: '', images: [], streamId: '' };
  }
  const text = String(raw.text || '').trim();
  const streamId = String(raw.streamId || '').trim();
  const rawImages = Array.isArray(raw.images) ? raw.images : [];
  const images = [];
  for (const item of rawImages) {
    if (images.length >= MAX_IMAGES) break;
    const rawUrl = typeof item === 'string' ? item : item?.dataUrl;
    if (typeof rawUrl !== 'string') continue;
    const trimmed = rawUrl.trim();
    if (!DATA_URL_RE.test(trimmed)) continue;
    const compact = trimmed.replace(/\s+/g, '');
    if (compact.length > MAX_IMAGE_DATA_URL_CHARS) continue;
    const name = typeof item?.name === 'string' ? item.name.trim().slice(0, 80) : '';
    images.push({ dataUrl: compact, name });
  }
  return { text, images, streamId };
}

/**
 * 构造发送给 OpenAI 兼容接口的 user turn 与轻量持久化历史摘要（不写入 base64）。
 */
function buildStandaloneUserTurn({ text = '', images = [], screenJpegBase64 = '' } = {}) {
  if (screenJpegBase64) {
    return {
      apiMessage: {
        role: 'user',
        content: [
          { type: 'text', text: '（给你看了一眼我现在的屏幕，随便看看，懒散地说一两句就行，不要提问。）' },
          { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,' + screenJpegBase64 } },
        ],
      },
      historyContent: '（她看了一眼我现在的屏幕）',
    };
  }

  const cleanText = String(text || '').trim();
  if (Array.isArray(images) && images.length > 0) {
    const prompt = cleanText || '帮我看看这张图，用你自己的语气自然聊聊～';
    return {
      apiMessage: {
        role: 'user',
        content: [
          { type: 'text', text: prompt },
          ...images.map((img) => ({ type: 'image_url', image_url: { url: img.dataUrl } })),
        ],
      },
      historyContent: cleanText ? `${cleanText} [附图片×${images.length}]` : `[发了${images.length}张图片]`,
    };
  }

  return {
    apiMessage: { role: 'user', content: cleanText },
    historyContent: cleanText,
  };
}

function extractDeltaText(parsed) {
  const choice = parsed?.choices?.[0];
  if (!choice) return '';
  const deltaContent = choice?.delta?.content;
  if (typeof deltaContent === 'string') return deltaContent;
  if (Array.isArray(deltaContent)) {
    return deltaContent
      .filter((part) => part && part.type === 'text' && typeof part.text === 'string')
      .map((part) => part.text)
      .join('');
  }
  const msgContent = choice?.message?.content;
  if (typeof msgContent === 'string') return msgContent;
  return '';
}

/**
 * 按行缓冲解析 OpenAI 兼容 SSE 流，支持断帧、注释行、[DONE] 与报错体。
 */
function createSseDeltaParser() {
  let buffer = '';
  let done = false;
  let error = null;
  let sawSseData = false;

  function processLine(rawLine, deltas) {
    if (done || error) return;
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
    if (!line || line.startsWith(':')) return;
    if (!line.startsWith('data:')) return;
    sawSseData = true;
    const payload = line.startsWith('data: ') ? line.slice(6) : line.slice(5);
    const trimmed = payload.trim();
    if (!trimmed) return;
    if (trimmed === '[DONE]') {
      done = true;
      return;
    }
    let parsed;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      return;
    }
    if (parsed?.error?.message) {
      error = String(parsed.error.message);
      return;
    }
    if (parsed?.base_resp && Number(parsed.base_resp.status_code) !== 0) {
      error = '接口返回错误：' + String(parsed.base_resp.status_msg || parsed.base_resp.status_code);
      return;
    }
    const piece = extractDeltaText(parsed);
    if (piece) deltas.push(piece);
  }

  return {
    hasSeenSseData() {
      return sawSseData;
    },
    feed(chunkStr) {
      const deltas = [];
      if (!chunkStr) return { deltas, done, error };
      buffer += chunkStr;
      let nl = buffer.indexOf('\n');
      while (nl !== -1) {
        const line = buffer.slice(0, nl);
        buffer = buffer.slice(nl + 1);
        processLine(line, deltas);
        if (done || error) break;
        nl = buffer.indexOf('\n');
      }
      return { deltas, done, error };
    },
    flush() {
      const deltas = [];
      if (buffer.length > 0 && !done && !error) {
        const rest = buffer;
        buffer = '';
        processLine(rest, deltas);
      } else {
        buffer = '';
      }
      return { deltas, done, error };
    },
  };
}

function parseJsonCompletionBody(data) {
  if (!data || typeof data !== 'object') {
    return { ok: true, reply: '', streamed: false };
  }
  if (data?.error?.message) {
    return { ok: false, error: String(data.error.message), reply: '', streamed: false };
  }
  if (data?.base_resp && Number(data.base_resp.status_code) !== 0) {
    return { ok: false, error: '接口返回错误：' + String(data.base_resp.status_msg || data.base_resp.status_code), reply: '', streamed: false };
  }
  const reply = extractDeltaText(data).trim();
  return { ok: true, reply, streamed: false };
}

/**
 * 读取 chat/completions 响应（自动适配 text/event-stream 流式与 JSON / text-plain JSON 回退）。
 */
async function readChatCompletionResponse(res, { onDelta } = {}) {
  const contentType = String(res?.headers?.get?.('content-type') || '').toLowerCase();
  const isExplicitJson = contentType.includes('application/json');
  const canStream = Boolean(res?.body && typeof res.body.getReader === 'function') && !isExplicitJson;

  if (canStream) {
    const reader = res.body.getReader();
    const decoder = new TextDecoder('utf-8');
    const parser = createSseDeltaParser();
    let accumulated = '';
    let rawText = '';

    const emitDeltas = (step) => {
      for (const delta of step.deltas) {
        accumulated += delta;
        if (onDelta) onDelta(delta, accumulated);
      }
    };

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      const chunkStr = decoder.decode(value, { stream: true });
      if (!parser.hasSeenSseData() && rawText.length < 2 * 1024 * 1024) {
        rawText += chunkStr;
      }
      const resStep = parser.feed(chunkStr);
      emitDeltas(resStep);
      if (resStep.error) {
        try { await reader.cancel(); } catch { /* 忽略 */ }
        return { ok: false, error: resStep.error, reply: accumulated.trim(), streamed: true };
      }
      if (resStep.done) {
        try { await reader.cancel(); } catch { /* 忽略 */ }
        break;
      }
    }
    const tailStr = decoder.decode();
    if (tailStr) {
      if (!parser.hasSeenSseData() && rawText.length < 2 * 1024 * 1024) {
        rawText += tailStr;
      }
      const tailFeed = parser.feed(tailStr);
      emitDeltas(tailFeed);
      if (tailFeed.error) {
        return { ok: false, error: tailFeed.error, reply: accumulated.trim(), streamed: true };
      }
    }
    const flushStep = parser.flush();
    emitDeltas(flushStep);
    if (flushStep.error) {
      return { ok: false, error: flushStep.error, reply: accumulated.trim(), streamed: true };
    }

    if (!parser.hasSeenSseData()) {
      const candidate = rawText.trim();
      if (candidate.startsWith('{') || candidate.startsWith('[')) {
        try {
          const parsedJson = JSON.parse(candidate);
          return parseJsonCompletionBody(parsedJson);
        } catch { /* 非完整 JSON 时按空 SSE 结果处理 */ }
      }
    }

    return { ok: true, reply: accumulated.trim(), streamed: true };
  }

  const data = await res.json().catch(() => null);
  return parseJsonCompletionBody(data);
}

module.exports = {
  MAX_IMAGES,
  MAX_IMAGE_DATA_URL_CHARS,
  DATA_URL_RE,
  normalizeChatInput,
  buildStandaloneUserTurn,
  createSseDeltaParser,
  readChatCompletionResponse,
};
