import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DEFAULT_BOT_LOOK_AROUND_SETTING,
  computeLookAroundDueSlot,
  computeLookAroundNextSlot,
  lookAroundSchedule,
  normalizeLookAroundSetting,
  patchLookAroundSetting,
  type BotLookAroundSetting,
} from '../../apps/web/src/lib/botLookAround';
import {
  DEFAULT_PROACTIVE_CHECKS,
  DEFAULT_RADAR_INTERVAL_MINUTES,
  normalizeProactiveChecks,
  readProactiveChecks,
  useProactiveChecks,
} from '../../apps/web/src/stores/proactiveChecks';
import {
  DEFAULT_AMBIENT_ENABLED,
  DEFAULT_DREAM_ENABLED,
  useButlerCognition,
} from '../../apps/web/src/stores/butlerCognition';
import {
  DEFAULT_BUTLER_GUIDE,
  butlerGuideStorageKey,
  isButlerGuideCompleted,
  readButlerGuide,
  useButlerGuide,
} from '../../apps/web/src/stores/butlerGuide';
import { useBotLookAround } from '../../apps/web/src/stores/botLookAround';
import { BUILTIN_BUTLER_BOT_ID } from '../../apps/web/src/lib/botProfiles';
import { applyButlerGuideSelection } from '../../apps/web/src/components/ButlerGuideSurface';
import { effectiveLookAroundCadence, formatMinuteOfDay, parseTimeInput } from '../../apps/web/src/components/ProactiveChecksControl';

const at = (hour: number, minute = 0, day = 10) => new Date(2026, 5, day, hour, minute, 0, 0).getTime(); // 2026-06-10 is a Wednesday
const custom = (patch: Partial<BotLookAroundSetting>): BotLookAroundSetting => normalizeLookAroundSetting({
  ...DEFAULT_BOT_LOOK_AROUND_SETTING,
  intervalMinutes: 30,
  windowStartMinutes: 9 * 60,
  windowEndMinutes: 19 * 60,
  ...patch,
});
const armed = { armedAt: at(0, 0, 1), runs: [] };

test('自定义每 30 分钟只在工作时段内按整点和半点检查，结束后不追补', () => {
  const setting = custom({});
  const schedule = lookAroundSchedule(setting);
  assert.equal(schedule.slotMinutes.length, 21);
  assert.equal(schedule.slotMinutes[0], 9 * 60);
  assert.equal(schedule.slotMinutes.at(-1), 19 * 60);
  assert.equal(computeLookAroundDueSlot(setting, armed, at(10, 35)), at(10, 30));
  assert.equal(computeLookAroundDueSlot(setting, armed, at(8, 50)), null, '时段开始前不检查');
  assert.equal(computeLookAroundDueSlot(setting, armed, at(19, 10)), at(19, 0), '最后一个时点可以在稍后补上');
  assert.equal(computeLookAroundDueSlot(setting, armed, at(20, 0)), null, '时段结束后不追补');
  assert.equal(computeLookAroundNextSlot(setting, armed, at(19, 10)), at(9, 0, 11));
});

test('短间隔下刚跑过的检查只顶替半个间隔内的时点，不会每隔一次被跳过', () => {
  const setting = custom({});
  const ranAt = (hour: number, minute: number) => ({ armedAt: armed.armedAt, runs: [{ id: 'r', trigger: 'manual', engineKind: 'pi', startedAt: at(hour, minute), endedAt: at(hour, minute + 1), outcome: 'quiet' }] }) as never;
  assert.equal(computeLookAroundDueSlot(setting, ranAt(10, 20), at(10, 31)), null);
  assert.equal(computeLookAroundDueSlot(setting, ranAt(10, 0), at(10, 31)), at(10, 30));
});

test('每天一次只在时段开始时检查，仅工作日时周末保持静默', () => {
  const daily = custom({ intervalMinutes: 1440, windowStartMinutes: 8 * 60 + 30 });
  assert.deepEqual(lookAroundSchedule(daily).slotMinutes, [8 * 60 + 30]);
  assert.equal(computeLookAroundDueSlot(daily, armed, at(9, 0)), at(8, 30));
  assert.equal(computeLookAroundDueSlot(daily, armed, at(9, 0, 13)), null, '周六');
  assert.equal(computeLookAroundDueSlot({ ...daily, weekdaysOnly: false }, armed, at(9, 0, 13)), at(8, 30, 13));
});

test('无效的自定义设置回退到安全值，重新选择预设会回到预设', () => {
  assert.equal(normalizeLookAroundSetting({ intervalMinutes: 5 }).intervalMinutes, undefined, '过短的间隔不接受');
  const badWindow = normalizeLookAroundSetting({ intervalMinutes: 60, windowStartMinutes: 18 * 60, windowEndMinutes: 9 * 60 });
  assert.equal(badWindow.windowStartMinutes, 9 * 60);
  assert.equal(badWindow.windowEndMinutes, 19 * 60);
  const customized = patchLookAroundSetting(DEFAULT_BOT_LOOK_AROUND_SETTING, { intervalMinutes: 60 }, at(9));
  assert.equal(customized.intervalMinutes, 60);
  const keptOnToggle = patchLookAroundSetting(customized, { on: false }, at(9));
  assert.equal(keptOnToggle.intervalMinutes, 60, '开关不影响频率');
  const preset = patchLookAroundSetting(customized, { every: 'every-2h' }, at(9));
  assert.equal(preset.intervalMinutes, undefined);
  assert.equal(lookAroundSchedule(preset).slotMinutes[0], 8 * 60);
});

test('默认采用低频预设，旧的预设仍按原时点运行，面板展示对应的频率和时段', () => {
  const defaultSetting = normalizeLookAroundSetting({});
  assert.equal(defaultSetting.every, 'mornings');
  assert.equal(defaultSetting.autoVetoEnabled, false);
  assert.deepEqual(lookAroundSchedule(defaultSetting).slotMinutes, [8 * 60]);
  assert.deepEqual(effectiveLookAroundCadence(defaultSetting), { intervalMinutes: 1440, start: 8 * 60, end: 19 * 60 });

  const every4h = normalizeLookAroundSetting({ every: 'every-4h' });
  assert.deepEqual(lookAroundSchedule(every4h).slotMinutes, [8, 12, 16, 20].map(hour => hour * 60));
  assert.deepEqual(effectiveLookAroundCadence(every4h), { intervalMinutes: 240, start: 8 * 60, end: 20 * 60 });
  assert.equal(effectiveLookAroundCadence(normalizeLookAroundSetting({ every: 'twice-daily' })).intervalMinutes, null);
  assert.equal(formatMinuteOfDay(9 * 60 + 5), '09:05');
  assert.equal(parseTimeInput('18:30'), 18 * 60 + 30);
  assert.equal(parseTimeInput('25:00'), null);
});

test('主动检查默认关闭且低频，按账号保存，损坏的数据回到安全默认值', async ctx => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const data = new Map<string, string>();
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => data.set(key, value),
    removeItem: (key: string) => data.delete(key),
  } });
  ctx.after(() => {
    if (previous) Object.defineProperty(globalThis, 'localStorage', previous);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  });
  assert.equal(DEFAULT_PROACTIVE_CHECKS.enabled, false, '主动检查总开关必须默认关闭以防静默消耗 Token');
  assert.equal(DEFAULT_RADAR_INTERVAL_MINUTES, 30, '远端雷达默认 30 分钟低频轮询');
  assert.equal(DEFAULT_AMBIENT_ENABLED, false, '后台感知默认关闭');
  assert.equal(DEFAULT_DREAM_ENABLED, false, '每日整理默认关闭');
  assert.deepEqual(readProactiveChecks('alice'), DEFAULT_PROACTIVE_CHECKS);
  useProactiveChecks.getState().update('alice', { enabled: true, radarIntervalMinutes: 60 });
  assert.equal(readProactiveChecks('alice').enabled, true);
  assert.equal(readProactiveChecks('alice').radarIntervalMinutes, 60);
  assert.equal(readProactiveChecks('bob').enabled, false, '其他账号保持默认关闭');
  assert.equal(normalizeProactiveChecks({ radarIntervalMinutes: 7, enabled: 'yes' }).radarIntervalMinutes, DEFAULT_PROACTIVE_CHECKS.radarIntervalMinutes);
  data.set('rcx-proactive-checks-v1:carol', '{broken');
  assert.deepEqual(readProactiveChecks('carol'), DEFAULT_PROACTIVE_CHECKS);
});

test('管家引导页状态按账号隔离，选择关闭或低频模式后写入对应省 Token 配置', async ctx => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const data = new Map<string, string>();
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => data.set(key, value),
    removeItem: (key: string) => data.delete(key),
  } });
  ctx.after(() => {
    if (previous) Object.defineProperty(globalThis, 'localStorage', previous);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  });

  assert.deepEqual(readButlerGuide('alice@test'), DEFAULT_BUTLER_GUIDE);
  assert.equal(isButlerGuideCompleted('alice@test'), false);

  // Mode 'off': keeps proactive checks disabled & marks guide complete
  applyButlerGuideSelection('alice@test', 'off');
  assert.equal(isButlerGuideCompleted('alice@test'), true);
  assert.equal(readButlerGuide('alice@test').selectedMode, 'off');
  assert.equal(readProactiveChecks('alice@test').enabled, false);
  assert.equal(isButlerGuideCompleted('bob@test'), false, '其他账号引导状态不受影响');

  // Mode 'low': enables low-frequency daily look-around + 30m radar while keeping ambient/dream off
  useButlerCognition.setState({
    accountScope: 'bob@test',
    hydrated: true,
    ambientEnabled: true,
    dreamEnabled: true,
  });
  applyButlerGuideSelection('bob@test', 'low', {
    intervalMinutes: 1440,
    startMinute: 9 * 60,
    weekdaysOnly: true,
    radarIntervalMinutes: 30,
  });
  assert.equal(isButlerGuideCompleted('bob@test'), true);
  assert.equal(readButlerGuide('bob@test').selectedMode, 'low');
  assert.equal(readProactiveChecks('bob@test').enabled, true);
  assert.equal(readProactiveChecks('bob@test').radar, true);
  assert.equal(readProactiveChecks('bob@test').radarIntervalMinutes, 30);
  const bobLook = useBotLookAround.getState().getBotState(BUILTIN_BUTLER_BOT_ID).setting;
  assert.equal(bobLook.on, true);
  assert.equal(bobLook.intervalMinutes, 1440);
  assert.equal(bobLook.windowStartMinutes, 9 * 60);
  assert.equal(bobLook.weekdaysOnly, true);
  assert.equal(bobLook.autoVetoEnabled, false);
  assert.equal(useButlerCognition.getState().ambientEnabled, false);
  assert.equal(useButlerCognition.getState().dreamEnabled, false);

  // Corrupt guide storage falls back safely to incomplete
  data.set(butlerGuideStorageKey('corrupt@test'), '{broken');
  assert.deepEqual(readButlerGuide('corrupt@test'), DEFAULT_BUTLER_GUIDE);
  useButlerGuide.getState().reset('alice@test');
  assert.equal(isButlerGuideCompleted('alice@test'), false);
});
