import test from 'node:test';
import assert from 'node:assert/strict';

import {
  EMOTION_PRESETS,
  analyzeReplyEmotion,
  createReplyEmotionController,
} from '../app/lib/ReplyEmotion.js';
import {
  ROLE_DAILY_LINES,
  classifyBodyRegion,
  pickRoleReactionLine,
  createHeadpatEngine,
} from '../app/lib/HeadpatInteraction.js';

test('analyzeReplyEmotion classifies stage directions, punctuation, and text across emotions', () => {
  assert.ok(EMOTION_PRESETS.shy && EMOTION_PRESETS.laugh && EMOTION_PRESETS.pout);

  const shy = analyzeReplyEmotion('（害羞）讨厌啦，突然这么夸我…');
  assert.equal(shy.emotion, 'shy');
  assert.equal(shy.motion, 'shy');
  assert.ok(shy.blush >= 0.7);

  const laugh = analyzeReplyEmotion('（轻笑）哈哈，这主意不错呀');
  assert.equal(laugh.emotion, 'laugh');
  assert.equal(laugh.motion, 'softLaugh');

  const clap = analyzeReplyEmotion('太棒了！恭喜你呀 🎉');
  assert.equal(clap.emotion, 'laugh');
  assert.equal(clap.motion, 'clap');
  assert.ok(clap.extraMorphs['星目'] > 0.4);

  const greet = analyzeReplyEmotion('早安～今天精神不错嘛');
  assert.equal(greet.emotion, 'greet');
  assert.equal(greet.motion, 'greeting');

  const bow = analyzeReplyEmotion('谢谢你一直陪着我呀');
  assert.equal(bow.emotion, 'greet');
  assert.equal(bow.motion, 'bow');

  const surprise = analyzeReplyEmotion('诶？真的假的？！');
  assert.equal(surprise.emotion, 'surprise');
  assert.equal(surprise.motion, 'listen');

  const thinkShortQ = analyzeReplyEmotion('去哪儿吃？');
  assert.equal(thinkShortQ.emotion, 'think');
  assert.equal(thinkShortQ.motion, 'listen');

  const thinkDeep = analyzeReplyEmotion('（歪头想了想）嗯…也许还有别的办法。');
  assert.equal(thinkDeep.emotion, 'think');
  assert.equal(thinkDeep.motion, 'think');

  const pout = analyzeReplyEmotion('哼！才不是因为担心你呢');
  assert.equal(pout.emotion, 'pout');
  assert.equal(pout.motion, 'headshake');

  const comfort = analyzeReplyEmotion('抱抱，今天辛苦了，别难过啦');
  assert.equal(comfort.emotion, 'comfort');
  assert.equal(comfort.motion, 'listen');

  const warm = analyzeReplyEmotion('好呀，我就在旁边陪你～');
  assert.equal(warm.emotion, 'warm');
  assert.equal(warm.motion, null);

  const neutral = analyzeReplyEmotion('桌面右边还有一点空位。');
  assert.equal(neutral.emotion, 'neutral');
  assert.equal(neutral.motion, null);
});

test('createReplyEmotionController manages attack/release envelope and motion cooldown', () => {
  const ctl = createReplyEmotionController({ motionCooldownMs: 4500 });

  const first = ctl.trigger('（害羞）别这样看我啦', { now: 1000, speakingSec: 2.0 });
  assert.equal(first.emotion, 'shy');
  assert.equal(first.motion, 'shy');

  const attack = ctl.update(0.016, 1140);
  assert.equal(attack.active, true);
  assert.ok(attack.intensity > 0.3 && attack.intensity < 1.0);

  const peak = ctl.update(0.016, 1500);
  assert.equal(peak.active, true);
  assert.ok(peak.blush > 0.7);

  // Rapid consecutive trigger within cooldown suppresses second arm motion while keeping facial emotion.
  const second = ctl.trigger('哈哈哈哈太好笑了', { now: 2200, speakingSec: 2.0 });
  assert.equal(second.emotion, 'laugh');
  assert.equal(second.motion, null);

  // After duration expires, emotion clears cleanly.
  const expired = ctl.update(0.016, 10000);
  assert.equal(expired.active, false);
  assert.equal(expired.blush, 0);
  assert.deepEqual(expired.extraMorphs, {});

  // After cooldown elapses, motion can fire again.
  const third = ctl.trigger('早安呀', { now: 7000, speakingSec: 2.0 });
  assert.equal(third.motion, 'greeting');
  ctl.clear();
  assert.equal(ctl.getDebugState().active, false);
});

test('classifyBodyRegion partitions crown, face, and body across scales', () => {
  const pocketLandmarks = { crownY: 110, headY: 165, neckY: 205, centerX: 180 };
  assert.equal(classifyBodyRegion({ x: 180, y: 125 }, pocketLandmarks), 'crown');
  assert.equal(classifyBodyRegion({ x: 195, y: 180 }, pocketLandmarks), 'face');
  assert.equal(classifyBodyRegion({ x: 180, y: 270 }, pocketLandmarks), 'body');
  assert.equal(classifyBodyRegion({ x: 10, y: 130 }, pocketLandmarks), 'body');

  const largeLandmarks = { crownY: 180, headY: 290, neckY: 370, centerX: 330 };
  assert.equal(classifyBodyRegion({ x: 335, y: 210 }, largeLandmarks), 'crown');
  assert.equal(classifyBodyRegion({ x: 340, y: 320 }, largeLandmarks), 'face');
  assert.equal(classifyBodyRegion({ x: 330, y: 480 }, largeLandmarks), 'body');
});

test('createHeadpatEngine disambiguates rub vs drag, ramps comfort/blink, and resets on cancel', () => {
  const engine = createHeadpatEngine({ bubbleCooldownMs: 4200, sparkleIntervalMs: 400 });

  // Non-crown press does not arm headpat.
  assert.deepEqual(engine.press({ x: 180, y: 260, region: 'body', posLocked: false, now: 0 }), { armed: false });

  // Horizontal back-and-forth rub on crown enters petting without window drag.
  assert.deepEqual(engine.press({ x: 180, y: 130, region: 'crown', posLocked: false, now: 100 }), { armed: true });
  assert.equal(engine.move({ x: 194, y: 131, now: 130 }).mode, 'armed');
  const started = engine.move({ x: 178, y: 130, now: 160 });
  assert.equal(started.mode, 'petting');
  assert.equal(started.justStarted, true);

  for (let i = 0; i < 40; i += 1) {
    engine.update({ dt: 0.03, now: 200 + i * 30 });
  }
  const mid = engine.move({ x: 192, y: 130, now: 1400 });
  assert.equal(mid.mode, 'petting');
  assert.equal(mid.emitSparkle, true);

  const frame = engine.update({ dt: 0.03, now: 1430 });
  assert.equal(frame.petting, true);
  assert.ok(frame.comfort > 0.5);
  assert.ok(frame.blink > 0.05);
  assert.ok(frame.blush > 0.25);

  const rel = engine.release({ now: 1500 });
  assert.deepEqual(rel, { wasPetting: true, satisfied: true, shouldSpeak: true });

  // Cooldown prevents instant repeat bubble if rubbed again immediately.
  engine.press({ x: 180, y: 130, region: 'crown', posLocked: true, now: 2000 });
  assert.equal(engine.move({ x: 188, y: 130, now: 2040 }).mode, 'petting');
  const rel2 = engine.release({ now: 3000 });
  assert.equal(rel2.satisfied, true);
  assert.equal(rel2.shouldSpeak, false);

  // Straight vertical pull when unlocked hands off cleanly to window drag.
  engine.cancel();
  engine.press({ x: 180, y: 130, region: 'crown', posLocked: false, now: 4000 });
  const dragOut = engine.move({ x: 182, y: 156, now: 4030 });
  assert.equal(dragOut.mode, 'drag');

  // Tap crown pulses and cancel zeroes state.
  const tap = engine.tapCrown({ now: 9000 });
  assert.equal(tap.emitSparkle, true);
  assert.equal(tap.shouldSpeak, true);
  assert.equal(engine.update({ dt: 0.016, now: 9016 }).active, true);
  engine.cancel();
  assert.equal(engine.update({ dt: 0.016, now: 9032 }).active, false);
});

test('pickRoleReactionLine delivers distinct persona-matching lines per role', () => {
  const roles = [
    ['red', 'yaya'],
    ['lily_tights', 'lily'],
    ['aimisi', 'aimisi'],
    ['sigrid', 'sigrid'],
  ];
  for (const [formKey, roleKey] of roles) {
    for (const kind of ['headpat', 'tap_crown', 'tap_face', 'tap_body']) {
      const line = pickRoleReactionLine(formKey, kind, () => 0.1);
      assert.ok(ROLE_DAILY_LINES[roleKey][kind].includes(line));
      const next = pickRoleReactionLine(formKey, kind, () => 0.1, line);
      assert.notEqual(next, line);
    }
  }
});
