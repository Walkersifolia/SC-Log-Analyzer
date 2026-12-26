import { test } from 'node:test';
import assert from 'node:assert/strict';
import { labelEventLanguage } from '../src/event-language.js';
import { analyze, LogBuffer } from '../src/engine.js';
import { filterData, indexData, serialize } from '../src/query.js';

const event = (kind, text, f = {}, extra = {}) => ({ kind, text, f, ...extra });

test('固定采集提示支持英式拼写、弯引号和换行，回显仍然只有一条通知', () => {
  const rows = [
    '<2031-02-03T01:02:03.000Z> [Notice] <SHUDEvent_OnNotification> Added notification "FPS Harvesting - Collection: You have found a harvestable item but you don’t have an armor with an inventory equipped.',
    '<2031-02-03T01:02:03.001Z> You cannot store this item without one." [43] to queue.',
  ];
  const lines = new LogBuffer().push(Buffer.from(rows.join('\n')), true);
  const events = labelEventLanguage(analyze(lines));
  const ix = indexData(events, lines);
  const hud = events.filter((e) => e.kind === 'hud');
  assert.equal(hud.length, 1);
  assert.match(hud[0].text, /采集.*护甲/);
  assert.match(hud[0].f.通知原文, /harvestable item/);
  assert.deepEqual(hud[0].lines, [1, 2]);
  assert.deepEqual(lines.map((l) => l.raw), rows);
  for (const q of ['harvestable item', '护甲']) assert.deepEqual(filterData(ix, { q }), hud);
  const variant = event('hud', "FPS Harvesting – Collection: You have found a harvestable item but you don't have an armour with an inventory equipped. You cannot store this item without one.", {}, { summary: 'FPS Harvesting - Collection' });
  labelEventLanguage([variant]);
  assert.equal(variant.summary, '徒步采集 · 收取物品');
  assert.match(variant.text, /护甲/);
  assert.doesNotMatch(serialize(hud, false, 'json', true, false), /harvestable|护甲/);
});

test('任务结果、目标标志、退出原因与组内摘要一致，状态原值不变', () => {
  const extra = { group: 'm:1', summary: 'Test Plan · Abandon · 1 分 3 秒' };
  const objective = event('objective', 'Go to Beacon · MISSION_OBJECTIVE_STATE_INPROGRESS', {
    目标状态: 'MISSION_OBJECTIVE_STATE_INPROGRESS', 标记: 'ShowInLog|RespectInheritedVisibility|',
  }, extra);
  const end = event('endmission', extra.summary, { 结果: 'Abandon', 结束类型: 'Abandon', 原因: 'Player left', 耗时: '1 分 3 秒' }, extra);
  const title = event('acceptmission', 'Abandon', { 合约名: 'Abandon' });
  const events = [objective, end, title];
  labelEventLanguage(events);
  assert.equal(objective.f.目标状态说明, '进行中');
  assert.equal(objective.f.标记说明, '在日志中显示、继承可见性');
  assert.equal(end.f.结果, 'Abandon');
  assert.equal(end.f.原因, 'Player left');
  assert.equal(end.f.原因说明, '玩家离开');
  assert.equal(end.f.结果说明, '放弃');
  assert.equal(end.text, 'Test Plan · 放弃 · 1 分 3 秒');
  assert.equal(objective.summary, end.text);
  assert.equal(title.text, 'Abandon');
  const snapshot = structuredClone(events);
  labelEventLanguage(events);
  assert.deepEqual(events, snapshot);
});

test('货梯状态和组末摘要、拾取方式、部位、重生阶段及对接回执保留原标识', () => {
  const platform = 'LoadingPlatformManager_FreightElevator_HT_HangarLarge';
  const rows = ['OpenIdle', 'LoweringPlatform', 'ClosedIdle'].map((stage) =>
    event('platform', `${stage} · FreightElevator_HT_HangarLarge`, { 平台: platform, 平台状态: stage }, { group: 'demo' }));
  const pickup = event('pickup', 'Carry · 777', { 后续动作: 'Carry' });
  const inv = event('inventory', 'Item · 胸部 / backpack / wep_stocked_3 · 成功', { 槽位: '胸部 / backpack / wep_stocked_3', 返回值: 'Succeed' });
  const respawn = event('respawn', 'Setup · Setup → SpawnVehicle', { 阶段: 'SpawnVehicle' });
  const dock = event('dock', 'Port · broadcasting OnShipCanDock (reserved vehicle [7001])', { 原因: 'broadcasting OnShipCanDock (reserved vehicle [7001])', 预留载具: '7001' });
  labelEventLanguage([...rows, pickup, inv, respawn, dock]);
  assert.equal(rows[0].f.平台, platform);
  assert.equal(rows[0].summary, '大型机库货梯 · 已关闭，待命');
  assert.match(rows[1].text, /下降中/);
  assert.equal(pickup.text, '拿取 · 777');
  assert.equal(inv.text, 'Item · 胸部 / 背包 / 长枪位 3 · 成功');
  assert.equal(inv.f.返回值, 'Succeed');
  assert.equal(respawn.text, 'Setup · 准备 → 生成载具');
  assert.equal(dock.f.预留载具, '7001');
  assert.match(dock.text, /已通知预留载具可以对接/);
});

test('载入任务中文名不改原步骤，量子航线保留位置和编号，不补造中止详情', () => {
  const route = event('route', 'test', {}, { steps: [
    { title: '起点', text: 'Projected Start Location is Demo A for route to destination 444' },
    { title: '绕行', text: 'Found obsruction while routing from Demo A to Demo B Routing around Obstructing Entity 777' },
    { title: '估算', text: 'Successfully calculated route to 444 fuel estimate 56.7' },
  ] });
  const load = event('load', 'PU', { 模式: 'PU' }, { steps: [{ title: 'WaitForAsyncSpawns', text: '3.00 秒', runs: '45' }, { title: 'DemoUnmappedStep', text: '1 秒' }] });
  const abort = event('abort', 'Interdiction · 777', { 原因: 'Interdiction', 阶段: 'Pre_Ramp_Up', 充能状态: 'Complete' });
  const popup = event('popup', '错误码 123 · 长时间未操作', { 原因: 'Remote Disconnect - player inactive' });
  labelEventLanguage([route, load, abort, popup]);
  assert.deepEqual(route.steps.map((s) => s.text), ['预计起点：Demo A · 目标 444', 'Demo A → Demo B · 绕开阻挡实体 777', '已规划至目标 444 · 燃料估算 56.7']);
  assert.equal(load.steps[0].title, 'WaitForAsyncSpawns');
  assert.equal(load.steps[0].displayTitle, '等待异步生成完成');
  assert.equal(load.steps[1].displayTitle, undefined);
  assert.equal(abort.text, '拦截 · 777');
  assert.equal(abort.f.阶段说明, '加速准备');
  assert.equal(abort.f.充能状态说明, '完成');
  assert.equal(popup.f.原因说明, '长时间未操作');
});

test('未知枚举、其他玩家文字和同名实体不做全局替换', () => {
  const rows = [
    event('channel', 'Idle · Next', { 玩家: 'Idle', 频道: 'Next' }),
    event('party', 'Player left', { 玩家: 'Player' }),
    event('actor', 'Lost control · Unknown', { 玩家: 'Lost control', 原因: 'Unknown' }),
    event('death', 'Idle · Setup · End', { 受害者: 'Idle', 凶手: 'Setup', 武器: 'End' }),
    event('hud', 'DemoPilot: Player left'), event('hud', 'Unrecognized: It might be a weapon.'),
    event('pickup', 'toString', { 后续动作: 'toString' }),
    event('load', 'Other', { 模式: '__proto__' }, { steps: [{ title: 'constructor', text: '—' }] }),
  ];
  assert.deepEqual(labelEventLanguage(structuredClone(rows)), rows);
});
