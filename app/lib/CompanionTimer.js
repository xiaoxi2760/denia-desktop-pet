export const POMODORO_PRESETS = {
  15: { focusMin: 15, breakMin: 3 },
  25: { focusMin: 25, breakMin: 5 },
  45: { focusMin: 45, breakMin: 10 },
};

export const CARE_INTERVAL_OPTIONS = [0, 30, 45, 60];

export const REMINDER_LINES = {
  yaya: {
    focus_started: [
      '好呀，这段时间我安静陪你专注～别偷偷走神哦。',
      '计时开始啦，我在桌边乖乖守着你。',
      '嗯！加油干吧，休息时间到了我叫你。',
    ],
    focus_done: [
      '叮——专注时间到啦！快歇几分钟，喝口水喘口气吧。',
      '辛苦啦，这一轮完成得很棒呢～先放空一会儿！',
      '好耶，准时收工休息！伸个懒腰再继续吧。',
    ],
    break_done: [
      '休息差不多啦，要不要继续下一轮专注？我随时在哦。',
      '时间到啦，回来接着忙还是歇着，都听你的～',
      '休息结束～精神回来一点了吗？',
    ],
    care_water: [
      '盯屏幕好久啦，先喝一大口水润润嗓子吧～',
      '喂喂，水杯在旁边落灰啦，快喝一口！',
      '稍微停下喝点水吧，别把喉咙干坏了。',
    ],
    care_stretch: [
      '肩膀是不是僵啦？起来活动一下脖子扭扭腰嘛！',
      '坐太久咯～站起来伸个懒腰顺便看看远处！',
      '闭上眼转转肩背再看屏幕吧，听我的准没错。',
    ],
  },
  lily: {
    focus_started: [
      '收到任务～这段专注时间由莉莉看着你，不许摸鱼哦。',
      '好嘞，进入工作状态！到点了我会准时喊你的。',
      '加油呀，我在旁边安静给你打气呢。',
    ],
    focus_done: [
      '嘀嘀——任务完成！快奖励自己休息几分钟吧～',
      '太棒了！一鼓作气做完了呢，起来歇歇肩吧。',
      '辛苦啦～休息倒计时开始，先离开键盘喘口气吧！',
    ],
    break_done: [
      '充电完毕～准备好继续了吗？我随时陪你开始。',
      '休息时间到啦，随时可以开下一轮哦。',
      '缓过来了吗？我们随时都能接着上。',
    ],
    care_water: [
      '小提醒！记得补充水分哦，快拿起水杯喝几口吧～',
      '喝水时间到！保持清醒和元气都要靠水哦～',
      '别只顾着忙啦，先喝口温水歇一拍吧。',
    ],
    care_stretch: [
      '久坐警告！快站起来伸展一下肩膀和手臂吧～',
      '起来抖抖手脚看看窗外吧，不然腰会抗议的！',
      '该活动一下咯，转转脖子放松一下眼睛吧～',
    ],
  },
  aimisi: {
    focus_started: [
      '计时开启咯，我会安安静静坐在旁边看着你的。',
      '好，这段专注归你，我就负责别让人打扰到你啦。',
      '走起～等你忙完这阵，我再凑过来聊天。',
    ],
    focus_done: [
      '时间刚好到点啦～先把手上的事放一放，休息会儿吧。',
      '辛苦辛苦，这阶段稳稳拿下～去倒杯水歇一歇？',
      '咚——专注打卡成功！趁现在活动一下嘛。',
    ],
    break_done: [
      '休息结束咯，要不要再来一轮，还是慢慢收尾？',
      '电充好啦？接下来不管做什么我都陪你。',
      '缓够了就继续吧，节奏拿捏得刚刚好呢。',
    ],
    care_water: [
      '顺手喝口水呀，别坐着坐着就忘掉时间了。',
      '喝口水润一润吧，我看着水杯都替你着急了。',
      '喂，先停两秒喝口水再继续好不好？',
    ],
    care_stretch: [
      '站起来伸个懒腰吧，整个人都要窝成一团啦。',
      '把视线从屏幕挪开一分钟，扭扭腰会舒服很多哦。',
      '活动一下肩颈嘛，状态恢复好了才跑得快～',
    ],
  },
  sigrid: {
    focus_started: [
      '专注时段启动。我会守在这里，帮你留意休息时间。',
      '嗯，进入专注状态吧。到点时我会提醒你的。',
      '了解，接下来保持安静陪伴。放心去忙吧。',
    ],
    focus_done: [
      '专注时间结束了。做得很稳，现在请认真休息几分钟。',
      '计时结束。稍微松口气，离开屏幕喘息一下吧。',
      '这一段完成了呢。请按节奏先歇一会儿吧。',
    ],
    break_done: [
      '休息时段结束，恢复得怎么样？随时可以开启下一轮。',
      '休息时间到了，接下来还要继续专注吗？',
      '缓和差不多了，需要我再计时的话随时叫我。',
    ],
    care_water: [
      '到补充水分的时间了，请顺手喝一口水吧。',
      '记得喝水。长时间专注容易忘记照顾自己。',
      '先停一下，喝点水让大脑和眼睛都清醒一点吧。',
    ],
    care_stretch: [
      '起来伸展一下肩背吧，久坐会让肌肉发紧的。',
      '稍微活动一下颈部和手腕，再远眺片刻会好很多。',
      '该起立舒展一下身体了，不要一直维持同一个姿势哦。',
    ],
  },
};

function resolveRole(formKey) {
  if (formKey === 'aimisi') return 'aimisi';
  if (formKey === 'sigrid') return 'sigrid';
  if (formKey && formKey.startsWith('lily')) return 'lily';
  return 'yaya';
}

/**
 * 为角色与提醒事件挑选一句防重复人设台词。
 */
export function pickReminderLine(formKey, eventType, rng = Math.random, lastLine = '') {
  const role = resolveRole(formKey);
  const pool = REMINDER_LINES[role]?.[eventType] || REMINDER_LINES.yaya[eventType] || [];
  if (!pool.length) return '';
  if (pool.length === 1) return pool[0];
  const candidates = lastLine ? pool.filter((line) => line !== lastLine) : pool;
  const list = candidates.length ? candidates : pool;
  const idx = Math.floor(Math.max(0, Math.min(0.999999, Number(rng?.()) || 0)) * list.length);
  return list[idx] || list[0];
}

/**
 * 把剩余毫秒格式化为 MM:SS（向上取整到秒，归零显示 00:00）。
 */
export function formatRemaining(ms) {
  const safeMs = Math.max(0, Number(ms) || 0);
  const totalSec = Math.ceil(safeMs / 1000);
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return `${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
}

/**
 * 桌面陪伴计时器：支持 番茄专注/休息循环 与 可持久化的喝水/伸展提醒。
 */
export function createCompanionTimer({
  storage = null,
  storageKey = 'denia.companionTimer.yaya',
  rng = Math.random,
} = {}) {
  let phase = 'idle';
  let paused = false;
  let focusMs = 25 * 60000;
  let breakMs = 5 * 60000;
  let endsAt = 0;
  let remainingMs = 0;
  let completedCycles = 0;

  let careIntervalMin = 0;
  let nextCareAt = 0;
  let nextCareKind = 'water';
  let lastLine = '';

  if (storage && typeof storage.getItem === 'function') {
    try {
      const saved = JSON.parse(storage.getItem(storageKey) || 'null');
      const m = Number(saved?.careIntervalMin) || 0;
      if (CARE_INTERVAL_OPTIONS.includes(m) && m > 0) {
        careIntervalMin = m;
        nextCareAt = Date.now() + m * 60000;
      }
    } catch { /* 忽略坏配置 */ }
  }

  function persist() {
    if (!storage || typeof storage.setItem !== 'function') return;
    try {
      storage.setItem(storageKey, JSON.stringify({ careIntervalMin }));
    } catch { /* 忽略存储异常 */ }
  }

  function emitLine(formKey, type) {
    const line = pickReminderLine(formKey, type, rng, lastLine);
    lastLine = line;
    return line;
  }

  function snapshot(now = Date.now()) {
    const rem = phase === 'idle'
      ? 0
      : (paused ? remainingMs : Math.max(0, endsAt - now));
    return {
      phase,
      paused,
      active: phase !== 'idle',
      remainingMs: rem,
      remainingText: formatRemaining(rem),
      completedCycles,
      careIntervalMin,
      nextCareAt,
    };
  }

  return {
    getState(now = Date.now()) {
      return snapshot(now);
    },
    startFocus({
      focusMin = 25,
      breakMin = 5,
      focusMs: customFocusMs,
      breakMs: customBreakMs,
      now = Date.now(),
      formKey = 'red',
    } = {}) {
      focusMs = Math.max(200, Number(customFocusMs) || Math.max(1, Number(focusMin) || 25) * 60000);
      breakMs = Math.max(200, Number(customBreakMs) || Math.max(1, Number(breakMin) || 5) * 60000);
      phase = 'focus';
      paused = false;
      remainingMs = focusMs;
      endsAt = now + focusMs;
      return {
        state: snapshot(now),
        event: {
          type: 'focus_started',
          line: emitLine(formKey, 'focus_started'),
          motion: 'greeting',
          emotionText: '加油专注开始',
        },
      };
    },
    togglePause(now = Date.now()) {
      if (phase === 'idle') return snapshot(now);
      if (!paused) {
        remainingMs = Math.max(0, endsAt - now);
        paused = true;
      } else {
        endsAt = now + Math.max(200, remainingMs);
        paused = false;
      }
      return snapshot(now);
    },
    stopFocus(now = Date.now()) {
      phase = 'idle';
      paused = false;
      remainingMs = 0;
      endsAt = 0;
      return snapshot(now);
    },
    setCareInterval(minutes, { now = Date.now() } = {}) {
      const n = Number(minutes) || 0;
      careIntervalMin = CARE_INTERVAL_OPTIONS.includes(n) ? n : 0;
      nextCareAt = careIntervalMin > 0 ? now + careIntervalMin * 60000 : 0;
      persist();
      return snapshot(now);
    },
    tick(now = Date.now(), formKey = 'red') {
      const events = [];
      if (phase === 'focus' && !paused && now >= endsAt) {
        const focusEndedAt = endsAt;
        const breakEndsAt = focusEndedAt + breakMs;
        completedCycles += 1;
        events.push({
          type: 'focus_done',
          line: emitLine(formKey, 'focus_done'),
          motion: 'clap',
          emotionText: '太棒啦完成专注休息一下',
        });
        if (now >= breakEndsAt) {
          phase = 'idle';
          paused = false;
          remainingMs = 0;
          endsAt = 0;
          events.push({
            type: 'break_done',
            line: emitLine(formKey, 'break_done'),
            motion: 'greeting',
            emotionText: '休息好啦继续加油',
          });
        } else {
          phase = 'break';
          endsAt = breakEndsAt;
          remainingMs = Math.max(0, breakEndsAt - now);
        }
      } else if (phase === 'break' && !paused && now >= endsAt) {
        phase = 'idle';
        paused = false;
        remainingMs = 0;
        endsAt = 0;
        events.push({
          type: 'break_done',
          line: emitLine(formKey, 'break_done'),
          motion: 'greeting',
          emotionText: '休息好啦继续加油',
        });
      }

      if (careIntervalMin > 0 && nextCareAt > 0 && now >= nextCareAt) {
        const isWater = nextCareKind === 'water';
        const evType = isWater ? 'care_water' : 'care_stretch';
        nextCareKind = isWater ? 'stretch' : 'water';
        nextCareAt = now + careIntervalMin * 60000;
        events.push({
          type: evType,
          line: emitLine(formKey, evType),
          motion: isWater ? 'softLaugh' : 'shy',
          emotionText: isWater ? '记得喝水休息一下呀' : '起来伸个懒腰活动一下吧',
        });
      }

      return { state: snapshot(now), events };
    },
  };
}
