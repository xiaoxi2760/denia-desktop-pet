import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createRequire } from 'node:module';
import {
  MAX_IMAGES,
  normalizeChatInput,
  buildStandaloneUserTurn,
  createSseDeltaParser,
  readChatCompletionResponse,
} from '../electron/standalone-stream.cjs';
import {
  isAcceptedImageFile,
  computeFitDimensions,
  createAttachmentQueue,
} from '../app/lib/ImageAttach.js';
import {
  POMODORO_PRESETS,
  CARE_INTERVAL_OPTIONS,
  formatRemaining,
  pickReminderLine,
  createCompanionTimer,
} from '../app/lib/CompanionTimer.js';

const require = createRequire(import.meta.url);
assert.ok(require('../electron/standalone-stream.cjs'));

const TINY_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

test('normalizeChatInput 兼容字符串与多模态对象、限 3 张图并拒绝非法载荷', () => {
  assert.deepEqual(normalizeChatInput('  你好呀  '), { text: '你好呀', images: [], streamId: '' });

  const norm = normalizeChatInput({
    text: ' 帮我看图 ',
    streamId: ' s-1 ',
    images: [
      { dataUrl: TINY_PNG, name: 'a.png' },
      { dataUrl: 'javascript:alert(1)', name: 'bad' },
      { dataUrl: TINY_PNG, name: 'b.png' },
      { dataUrl: TINY_PNG, name: 'c.png' },
      { dataUrl: TINY_PNG, name: 'overflow.png' },
    ],
  });
  assert.equal(norm.text, '帮我看图');
  assert.equal(norm.streamId, 's-1');
  assert.equal(norm.images.length, MAX_IMAGES);
  assert.deepEqual(norm.images.map((x) => x.name), ['a.png', 'b.png', 'c.png']);
});

test('buildStandaloneUserTurn 构造看图载荷且历史摘要不含 base64', () => {
  const turn = buildStandaloneUserTurn({
    text: '这只猫好可爱',
    images: [{ dataUrl: TINY_PNG, name: 'cat.png' }],
  });
  assert.equal(turn.apiMessage.role, 'user');
  assert.equal(Array.isArray(turn.apiMessage.content), true);
  assert.equal(turn.apiMessage.content[0].text, '这只猫好可爱');
  assert.equal(turn.apiMessage.content[1].image_url.url, TINY_PNG);
  assert.equal(turn.historyContent, '这只猫好可爱 [附图片×1]');
  assert.equal(turn.historyContent.includes('base64'), false);

  const imgOnly = buildStandaloneUserTurn({ text: '', images: [{ dataUrl: TINY_PNG }] });
  assert.match(imgOnly.apiMessage.content[0].text, /看看这张图/);
  assert.equal(imgOnly.historyContent, '[发了1张图片]');
});

test('createSseDeltaParser 正确解析断行分片、注释、[DONE] 与报错体', () => {
  const parser = createSseDeltaParser();
  const s1 = parser.feed(': keep-alive\r\ndata: {"choices":[{"delta":{"content":"你"}}]}\r\ndata: {"choices":[{"delta":');
  assert.deepEqual(s1.deltas, ['你']);
  assert.equal(s1.done, false);
  assert.equal(s1.error, null);

  const s2 = parser.feed('{"content":"好呀"}}]}\n\ndata: [DONE]\n');
  assert.deepEqual(s2.deltas, ['好呀']);
  assert.equal(s2.done, true);

  const errParser = createSseDeltaParser();
  const se = errParser.feed('data: {"base_resp":{"status_code":1001,"status_msg":"rate limit"}}\n');
  assert.match(se.error || '', /rate limit/);
});

test('readChatCompletionResponse 在真实 HTTP SSE 下支持多字节 UTF-8、JSON 回退与中止取消', async () => {
  let mode = 'sse';
  const server = http.createServer((_req, res) => {
    if (mode === 'sse') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
      const b1 = Buffer.from('data: {"choices":[{"delta":{"content":"星炬学院"}}]}\n\n', 'utf8');
      const fullChunk2 = Buffer.from('data: {"choices":[{"delta":{"content":"的夕阳很美"}}]}\n\ndata: [DONE]\n\n', 'utf8');
      // 故意在多字节中文 UTF-8 字节中间切分 chunk
      const splitIdx = fullChunk2.indexOf(Buffer.from('夕阳')) + 1;
      res.write(b1);
      setTimeout(() => {
        res.write(fullChunk2.subarray(0, splitIdx));
        setTimeout(() => {
          res.write(fullChunk2.subarray(splitIdx));
          res.end();
        }, 15);
      }, 15);
      return;
    }
    if (mode === 'json') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { content: '非流式兜底成功' } }] }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
    res.write('data: {"choices":[{"delta":{"content":"先说一半"}}]}\n\n');
    // 故意挂起等待客户端 abort
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    // 1) SSE 分片 + UTF-8 跨字节完整解码
    const seen = [];
    const r1 = await fetch(`http://127.0.0.1:${port}/chat/completions`, { method: 'POST' });
    const parsed1 = await readChatCompletionResponse(r1, {
      onDelta: (d, acc) => seen.push({ d, acc }),
    });
    assert.equal(parsed1.ok, true);
    assert.equal(parsed1.streamed, true);
    assert.equal(parsed1.reply, '星炬学院的夕阳很美');
    assert.equal(seen.length >= 2, true);
    assert.equal(parsed1.reply.includes('\uFFFD'), false);

    // 2) JSON fallback
    mode = 'json';
    const r2 = await fetch(`http://127.0.0.1:${port}/chat/completions`, { method: 'POST' });
    const parsed2 = await readChatCompletionResponse(r2);
    assert.equal(parsed2.ok, true);
    assert.equal(parsed2.streamed, false);
    assert.equal(parsed2.reply, '非流式兜底成功');

    // 3) AbortController 取消挂起流
    mode = 'hang';
    const ctl = new AbortController();
    const r3 = await fetch(`http://127.0.0.1:${port}/chat/completions`, { method: 'POST', signal: ctl.signal });
    setTimeout(() => ctl.abort(), 50);
    await assert.rejects(() => readChatCompletionResponse(r3), (e) => e && (e.name === 'AbortError' || /abort/i.test(String(e))));
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('ImageAttach 验证文件类型、等比缩放上限与队列 3 张上限', () => {
  assert.equal(isAcceptedImageFile({ type: 'image/png', name: 'snap.png' }), true);
  assert.equal(isAcceptedImageFile({ type: '', name: 'photo.JPEG' }), true);
  assert.equal(isAcceptedImageFile({ type: 'text/plain', name: 'note.txt' }), false);

  assert.deepEqual(computeFitDimensions(800, 600, 1280), { width: 800, height: 600 });
  assert.deepEqual(computeFitDimensions(2560, 1440, 1280), { width: 1280, height: 720 });
  assert.deepEqual(computeFitDimensions(1000, 2000, 1000), { width: 500, height: 1000 });

  const q = createAttachmentQueue();
  assert.equal(q.add({ dataUrl: 'bad', name: 'x' }).reason, 'invalid');
  const a1 = q.add({ dataUrl: TINY_PNG, name: '1.png' });
  const a2 = q.add({ dataUrl: TINY_PNG, name: '2.png' });
  const a3 = q.add({ dataUrl: TINY_PNG, name: '3.png' });
  const a4 = q.add({ dataUrl: TINY_PNG, name: '4.png' });
  assert.equal(a1.ok && a2.ok && a3.ok, true);
  assert.equal(a4.ok, false);
  assert.equal(a4.reason, 'full');
  assert.equal(q.count(), 3);
  assert.equal(q.remove(a2.item.id), true);
  assert.equal(q.count(), 2);
  q.clear();
  assert.equal(q.hasItems(), false);
});

test('CompanionTimer 番茄专注周期、喝水/伸展交替提醒与四角色台词', () => {
  assert.equal(POMODORO_PRESETS[25].focusMin, 25);
  assert.equal(CARE_INTERVAL_OPTIONS.includes(30), true);
  assert.equal(formatRemaining(0), '00:00');
  assert.equal(formatRemaining(61000), '01:01');

  const lines = new Set([
    pickReminderLine('red', 'care_water', () => 0),
    pickReminderLine('lily', 'care_water', () => 0),
    pickReminderLine('aimisi', 'care_water', () => 0),
    pickReminderLine('sigrid', 'care_water', () => 0),
  ]);
  assert.equal(lines.size, 4, '四个角色应各有专属喝水提醒文案');

  const storeMap = new Map();
  const storage = {
    getItem: (k) => storeMap.get(k) ?? null,
    setItem: (k, v) => storeMap.set(k, v),
  };
  const timer = createCompanionTimer({ storage, storageKey: 'timer.test', rng: () => 0.1 });
  let now = 10_000;

  const started = timer.startFocus({ focusMs: 5000, breakMs: 3000, now, formKey: 'aimisi' });
  assert.equal(started.state.phase, 'focus');
  assert.equal(started.event.type, 'focus_started');

  // 暂停与恢复不应推进结束时间
  timer.togglePause(now + 2000);
  const pausedSnap = timer.getState(now + 10_000);
  assert.equal(pausedSnap.paused, true);
  assert.equal(pausedSnap.remainingMs, 3000);
  timer.togglePause(now + 10_000);

  // 推进完成专注 -> 进入休息
  const mid = timer.tick(now + 13_000, 'aimisi');
  assert.equal(mid.state.phase, 'break');
  assert.equal(mid.state.completedCycles, 1);
  assert.equal(mid.events[0].type, 'focus_done');
  assert.equal(mid.events[0].motion, 'clap');

  // 推进完成休息 -> 回到空闲
  const done = timer.tick(now + 16_000, 'aimisi');
  assert.equal(done.state.phase, 'idle');
  assert.equal(done.events[0].type, 'break_done');

  // 设置并验证喝水 / 伸展交替提醒与持久化
  timer.setCareInterval(30, { now });
  const c1 = timer.tick(now + 30 * 60000, 'lily');
  assert.equal(c1.events[0].type, 'care_water');
  const c2 = timer.tick(now + 60 * 60000, 'lily');
  assert.equal(c2.events[0].type, 'care_stretch');

  const reloaded = createCompanionTimer({ storage, storageKey: 'timer.test' });
  assert.equal(reloaded.getState(now).careIntervalMin, 30);
});
