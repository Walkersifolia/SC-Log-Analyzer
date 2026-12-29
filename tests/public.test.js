// 纯合成公开样例。测试只用 Node 标准库，不读游戏目录。
import { test } from 'node:test';
import { isCritical, criticalCategory } from '../src/ui.js';
import { vehicleName } from '../src/vehicles.js';
import assert from 'node:assert/strict';
import { LogBuffer, analyze } from '../src/engine.js';
import { indexData, filterData, project, serialize } from '../src/query.js';
import { incidentSummary } from '../src/incidents.js';
const at = (ms, s) => `<${new Date(Date.UTC(2031, 1, 3, 1, 2, 3, ms)).toISOString()}> ${s}`;
const notice = (ms, k, s) => at(ms, `[Notice] <${k}> ${s}`);
function sample(...rows) {
  const lines = new LogBuffer().push(Buffer.from(rows.join('\r\n')), true);
  return indexData(analyze(lines), lines);
}
const who = notice(
  0,
  'AccountLoginCharacterStatus_Character',
  'Character: geid 90000000000001011 - name DemoNorth - state STATE_CURRENT',
);
const death = (ms, n, a, b, k = 'DemoNorth') =>
  notice(
    ms,
    'Vehicle Destroyed',
    `Vehicle 'NOVA_Rover_${n}' [${n}] class 'NOVA_Rover' (owner player [321], driver [0]) destroyed: reason [Combat] level [${a}] -> [${b}] flags [9] killer '${k}' [${k ? 123 : 0}] authority [0]`,
  );

test('物理行保留空白、坏字节、无换行末行和字节下标', () => {
  const bytes = Buffer.concat([Buffer.from('风\r\n\n'), Buffer.of(0xff, 0x41, 10), Buffer.from('终')]);
  const data = new LogBuffer();
  for (const b of bytes) data.push(Uint8Array.of(b));
  data.push(new Uint8Array(), true);
  assert.deepEqual(
    data.lines.map((l) => l.raw),
    ['风', '', '�A', '终'],
  );
  assert.deepEqual(
    data.lines.map((l) => l.offset),
    [0, 5, 6, 9],
  );
  assert.deepEqual(data.lines[2].badBytes, [6]);
});
test('流式 HUD 跨时间戳和半个汉字，回显不新增事件', () => {
  const b = new LogBuffer(),
    msg = Buffer.from(
      [
        notice(5, 'SHUDEvent_OnNotification', 'Added notification "医疗提示：'),
        at(6, '演示换行" [44] to queue.'),
        notice(10, 'UpdateNotificationItem', 'Notification "医疗提示：'),
        at(11, '演示换行" [44], Action: Remove'),
      ].join('\n') + '\n',
    );
  const cut = msg.indexOf('演示') + 1;
  b.push(msg.subarray(0, cut));
  assert(!analyze(b.lines).some((e) => e.cats.includes('HUD 通知')));
  b.push(msg.subarray(cut));
  const i = indexData(analyze(b.lines), b.lines);
  const hits = filterData(i, { q: '演示换行' });
  assert.equal(hits.length, 1);
  assert.deepEqual(hits[0].lines, [1, 2, 3, 4]);
  assert.equal(hits[0].f.界面更新, '1');
});
test('残段不得吞掉新事件，复用编号仍是两次加入', () => {
  const add = notice(
    1,
    'SHUDEvent_OnNotification',
    'Added notification "DemoEast joined channel: Fleet" [13] to queue.',
  );
  const i = sample(
    notice(0, 'SHUDEvent_OnNotification', 'Added notification "test'),
    at(0, 'ScreenShot: ScreenShots/Sample-A.png'),
    add,
    add,
  );
  assert.equal(i.events.filter((e) => e.kind === 'shot').length, 1);
  assert.equal(i.events.filter((e) => e.kind === 'channel').length, 2);
});
test('旧损毁、致命碰撞、人物死亡与独立击杀', () => {
  const i = sample(
    who,
    notice(
      10,
      'FatalCollision',
      'Fatal Collision occured for vehicle MockRunner Zone: test, PlayerPilot: 1, hitting entity: Dummy, Distance: 2.25',
    ),
    notice(
      15,
      'Vehicle Destruction',
      "Vehicle 'MockRunner_202' in zone 'Port Alpha' destroy level 1 to 2 caused by 'DemoNorth'",
    ),
    notice(30, '[ActorState] Dead', "Actor 'DemoNorth' [151] ejected from zone 'Bay' to zone 'Outside'"),
    notice(
      35,
      'Actor Death',
      "Actor 'DemoSouth' [555] in zone 'FOO' killed by 'DemoNorth' [151] using 'MockGun' with damage type 'Energy'",
    ),
    notice(40, 'Actor Death', "Actor 'DemoWest' killed by 'DemoWest'"),
  );
  assert.equal(i.events.find((e) => e.kind === 'fatal').f.距离, '2.25');
  assert.equal(i.events.find((e) => e.kind === 'destroy').f.后等级, '2');
  assert.equal(i.events.find((e) => e.kind === 'death').f.目标区域, 'Outside');
  const stats = i.events.find((e) => e.kind === 'statistics').f;
  assert.equal(stats.击杀, '1');
  assert.equal(stats.死亡, '1');
  assert.equal(stats.本人造成解体, '1');
  assert.equal(stats.自杀, '0');
});
test('实体、等级、首条起 250 ms、未知归属与分组边界', () => {
  const i = sample(
    who,
    death(0, 101, 0, 1),
    death(1, 101, 0, 1),
    death(100, 102, 0, 1),
    death(251, 103, 0, 1),
    death(300, 103, 1, 2),
    death(310, 105, 0, 1, ''),
    death(320, 106, 0, 1, ''),
  );
  const a = filterData(i, { q: '类别:载具损毁 原因:Combat' });
  assert.equal(a.length, 6);
  assert.equal(a[0].lines.length, 2);
  assert.deepEqual(
    project(i, a, 'summary', new Set(), new Set(), false).map((r) => r.items?.length || 1),
    [2, 1, 1, 1, 1],
  );
  assert.equal(project(i, a, 'detail', new Set(), new Set(), true).length, 6);
});
test('同号请求按玩家隔离、装备不另计一条、长 ID 精确匹配', () => {
  const i = sample(
    who,
    notice(
      1,
      'Add Inventory Management Move',
      'New Request[7] Player[DemoNorth] Type[Interaction] ItemClass[Demo_Coat]',
    ),
    notice(2, 'EquipItem', 'Request[7] Class[Demo_Coat] Port[Base:Armor_Torso]'),
    notice(3, 'Add Inventory Management Move', 'New Request[7] Player[DemoWest] Type[Stack]'),
    notice(4, 'Inventory Request Completed', 'Request[7] Player[DemoWest] Result[Fail]'),
    notice(9, 'Inventory Request Completed', 'Request[7] Player[DemoNorth] Result[succeed] Elapsed[0.008]'),
  );
  const a = filterData(i, { q: '请求编号=7' });
  assert.equal(a.length, 2);
  assert.equal(a[0].f.结果, '成功');
  assert(a[1].bad);
  assert.equal(filterData(i, { q: '玩家ID:90000000000001011' }).length, 1);
  assert.equal(filterData(i, { q: '玩家ID:90000000000001012' }).length, 0);
});
test('购物按终端配对，不合并相同商品与报价', () => {
  const ask = (n) =>
    notice(
      n,
      'SendStandardItemBuyRequest',
      'shopName[Mock] playerId[56] kioskId[88] itemName[Test_Vial] quantity[2] client_price[34] currencyType[Demo]',
    );
  const reply = (n) =>
    notice(n, 'RmShopFlowResponse', 'shopName[Mock] playerId[56] kioskId[88] result[Success]');
  const i = sample(ask(0), ask(10), reply(20), reply(30));
  const a = filterData(i, { q: '类别:购物交易 商品:vial' });
  assert.deepEqual(
    a.map((e) => e.lines),
    [
      [1, 3],
      [2, 4],
    ],
  );
  assert.equal(a[0].f.报价, '34');
  assert.equal(a[1].f.结果, '成功');
});
test('引擎消息仅保留原文，不生成事件、分组、统计或导出', () => {
  const i = sample(
    at(11, '[Warning] <SensorA> Unknown drift now'),
    at(11, '[Warning] <SensorB> Unknown drift now'),
    at(6, '[Notice] <SensorC> More noise'),
  );
  assert.equal(i.events.length, 0);
  assert.equal(i.groups.size, 0);
  assert.equal(serialize(i.events, false, 'txt', false, false), '');
  const a = filterData(i, {
    q: '"unknown drift" NOW',
    bad: true,
    raw: true,
    reverse: true,
    filters: ['SensorA', 'SensorB'].map((value) => ({ key: '标签', value, exact: true })),
  });
  assert.deepEqual(
    a.map((e) => e.n),
    [1, 2],
  );
  assert.deepEqual(
    filterData(i, { q: '行号:3', raw: true }).map((l) => l.n),
    [3],
  );
  assert.equal(filterData(i, { q: 'more', raw: true, to: i.lines[2].t - 1 }).length, 0);
  const mixed = sample(
    at(0, '[Error] <FoIP> watchdog'),
    notice(1, 'Join PU', 'port[22] shard[Demo]'),
    at(2, '[Error] <Connection> watchdog'),
  );
  assert.equal(mixed.counts.get('服务器与网络'), 1);
  assert.equal(filterData(mixed, { q: 'watchdog' }).length, 0);
  assert.equal(filterData(mixed, { q: '原文:watchdog', raw: true }).length, 2);
  assert.deepEqual(
    filterData(mixed, { raw: true, cats: new Set(['服务器与网络']) }).map((l) => l.n),
    [2],
  );
  assert.equal(mixed.sources.has(3), false);
});
test('同刻排序与多分类取并集，不把主动离线当异常', () => {
  const i = sample(
    notice(11, 'Join PU', 'shard[alpha]'),
    notice(11, 'Join PU', 'shard[beta]'),
    notice(
      10,
      'Channel Disconnected',
      'cause=111 reason="Remote Disconnect - Player requested disconnect" isRemote=1',
    ),
  );
  assert.deepEqual(
    filterData(i, { cats: new Set(['基础信息', '服务器与网络']), reverse: true }).map((e) => e.n),
    [1, 2, 3],
  );
  assert.equal(filterData(i, { bad: true }).length, 0);
  assert.equal(i.events.find((e) => e.n === 3 && e.kind === 'disconnect').title, '主动断开');
});
test('完整车型优先，双语名称和原始 ID 均可检索', () => {
  const dict = new Map([
    ['nova_rover', { zh: '星原 漫游者', en: 'Nova Rover' }],
    ['nova_rover_ex', { zh: '星原 漫游者 EX', en: 'Nova Rover EX' }],
  ]);
  const lines = new LogBuffer().push(Buffer.from(death(10, 123, 0, 2)), true);
  const i = indexData(analyze(lines, 'sample.log', dict), lines);
  const hit = i.events.find((e) => e.kind === 'destroy');
  assert.equal(hit.f.载具, 'NOVA_Rover');
  assert.equal(hit.f.名称, '星原 漫游者');
  assert.equal(hit.f.英文名, 'Nova Rover');
  for (const q of ['漫游者', '载具:"Nova Rover"', '型号ID:NOVA_Rover', '载具:星原', '损毁状态:直接解体'])
    assert.equal(filterData(i, { q }).length, 1, q);
  assert.match(serialize([hit], false, 'txt', false, false), /星原 漫游者 \/ Nova Rover · 直接解体/);
  assert.equal(vehicleName('Nova_Rover_EX_98765', dict).zh, '星原 漫游者 EX');
  assert.equal(vehicleName('NOVA_Rover_PU_AI_Example', dict).base, true);
  assert.deepEqual(vehicleName('NOVA_Rover_Unlisted', dict), {});
  assert.equal(analyze(lines).find((e) => e.kind === 'destroy').f.载具, 'NOVA_Rover');
});
test('离线词库不带排序前缀，不误删型号数字或原始实例', () => {
  assert.match(vehicleName('ORIG_300i').zh, /300i/);
  assert.match(vehicleName('ORIG_890Jump').en, /890 Jump/);
  assert.equal(vehicleName('RSI_Perseus').zh, 'RSI 英仙座');
  assert.match(vehicleName('ARGO_Mole_Teach').zh, /^南船座/);
  const ix = sample(death(5, 48001, 0, 2).replaceAll('NOVA_Rover', 'AEGS_Idris_P'));
  const [v] = filterData(ix, { q: '载具:伊德里斯-P' });
  assert.equal(v.f.名称, '圣盾 伊德里斯-P');
  assert.equal(v.f.实体ID, '48001');
  assert.equal(filterData(ix, { q: '载具:001' }).length, 0);
  assert.match(ix.lines[0].raw, /AEGS_Idris_P_48001/);
});
test('瘫痪、直接解体及瘫痪后解体分开显示，未知等级保留原始数值', () => {
  const i = sample(death(5, 71, 0, 1), death(300, 72, 0, 2), death(750, 71, 1, 2), death(1100, 73, 2, 9));
  const changes = i.events.filter((e) => e.kind === 'destroy');
  assert.deepEqual(
    changes.map((e) => e.f.损毁状态),
    ['载具瘫痪', '直接解体', '瘫痪后解体', '载具损毁'],
  );
  assert.equal(changes.at(-1).f.后等级, '9');
  for (const e of changes) assert.doesNotMatch(e.text, /\d\s*→\s*\d/);
  assert.equal(filterData(i, { q: '软死亡 类别:载具损毁' }).length, 1);
  assert.equal(filterData(i, { q: '前等级:1 后等级:2' }).length, 1);
});
test('分享不含个人信息或原文、CSV 公式转义、纯文本限所选范围', () => {
  const i = sample(who, '=2+1', at(2, 'SecretMarker'));
  const e = i.events.find((x) => x.kind === 'login');
  for (const ext of ['json', 'csv', 'txt'])
    assert.doesNotMatch(serialize([e], false, ext, true, false), /DemoNorth|90000000000001011|SecretMarker/);
  assert.match(serialize([i.lines[1]], true, 'csv', false, false), /'=2\+1/);
  assert.equal(serialize([i.lines[1]], true, 'txt', false, false), '=2+1');
});
test('会话间不合组，原文不随事件排序反转', () => {
  const start = at(0, 'BackupNameAttachment=" Build(999)"');
  const i = sample(start, death(20, 900, 0, 2), start, death(30, 900, 0, 2));
  const both = filterData(i, { q: '载具:Rover' });
  assert.equal(both.length, 2);
  assert.notEqual(both[0].group, both[1].group);
  assert.deepEqual(
    filterData(i, { raw: true, reverse: true }).map((l) => l.n),
    [1, 2, 3, 4],
  );
});

test('关键事件以红色标识，正常事件和异常筛选不受影响', () => {
  const ix = sample(
    who,
    death(30, 731, 0, 1),
    death(230, 739, 0, 2),
    death(900, 731, 1, 2),
    notice(
      950,
      'FatalCollision',
      'Fatal Collision occured for vehicle MockRunner Zone: Demo, PlayerPilot: 1',
    ),
    notice(990, '[ActorState] Dead', "Actor 'DemoNorth' [151] ejected from zone 'Pilot' to zone 'Bay'"),
    notice(1200, 'Actor Death', "Actor 'DemoWest' killed by 'DemoWest'"),
  );
  const marked = ix.events.filter(isCritical);
  assert.deepEqual(
    marked.map((e) => e.kind),
    ['destroy', 'destroy', 'destroy', 'fatal', 'death', 'death'],
  );
  assert(marked.every((e) => e.cats.some(criticalCategory)));
  const rows = project(ix, ix.events, 'summary', new Set(), new Set(), true);
  assert(rows.some((row) => row.type === 'group' && isCritical(row.e)));
  assert.equal(rows.filter((row) => row.child && isCritical(row.e)).length, 2);
  assert.deepEqual(
    filterData(ix, { bad: true }).map((e) => e.kind),
    ['fatal'],
  );
});

const stationAI = 'AIModule_Unmanned_PU_SecurityNetwork_876543210';
const hud = (t, number, msg) => notice(t, 'SHUDEvent_OnNotification', `Added notification "${msg}" [${number}] to queue.`);
const inside = (t, id, actor = 'DemoNorth', pid = '90000000000001011') => notice(
  t, '[ActorState] Dead',
  `Actor '${actor}' [${pid}] ejected from zone 'NOVA_Rover_${id}' [${id}] to zone 'Outside' [999] due to previous zone being in a destroyed vehicle with detached interior.`,
);
const impact = (t, vehicle, hit) => notice(
  t, 'FatalCollision',
  `Fatal Collision occurred for vehicle ${vehicle} [Zone: cluster_demo (Frost Camp), PlayerPilot: 1] hitting entity: ${hit}`,
);
const find = (i, kind) => i.events.find((e) => e.kind === kind);

test('R1 安防：同船死亡与罪名建立复盘，回显不增加事件或玩家击杀', () => {
  const id = '98765432100002113';
  const i = sample(
    who, hud(20, 1, '正在进入私人领地: '),
    notice(8997, 'Vehicle Control Flow', `Local client node [90000000000001011] releasing control token for 'NOVA_Rover_${id}' [${id}]`),
    death(9000, id, 0, 2, stationAI), inside(9040, id),
    hud(9048, 2, '犯罪记录：擅闯（一级）: '), at(9048, '"犯罪记录：擅闯（一级）: " [2]'),
    notice(9049, 'UpdateNotificationItem', 'Notification "犯罪记录：擅闯（一级）: " [2], Action: Remove'),
    hud(9050, 3, '日志条目已添加: 犯罪记录'), hud(9130, 4, '犯罪等级已上升'),
    hud(30000, 5, '已进入 克莱舍尔更生设施 管辖区'),
  );
  const ship = find(i, 'destroy'), actor = find(i, 'death'), crime = find(i, 'crime');
  assert.equal(ship.f.来源类型, 'AI');
  assert.equal(ship.f.来源名称, '无人安防系统');
  assert.equal(ship.f.责任来源, stationAI);
  assert.equal(actor.f.实体ID, id);
  assert.equal(actor.f.凶手, undefined);
  assert.equal(actor.f.武器, undefined);
  assert.notEqual(ship.group, actor.group);
  assert.deepEqual(ship.lines, [4]);
  assert.deepEqual(actor.lines, [5]);
  assert.deepEqual(crime.lines, [6, 7, 8]);
  assert.equal(crime.f.罪名程度, '一级');
  assert.equal(crime.f.犯罪等级, undefined);
  assert.equal(find(i, 'statistics').f.击杀, '0');
  assert.equal(find(i, 'statistics').f.死亡, '1');
  assert.equal(find(i, 'statistics').f['HUD 通知'], '5');
  assert.deepEqual(filterData(i, { q: '类别:犯罪与执法 罪名:擅闯' }), [crime]);
  assert.equal(actor.incident.anchor, ship.id);
  assert.deepEqual(ship.incident.links.map((x) => x.ms), [-8980, -3, 0, 40, 48, 130, 21000]);
  assert.match(ship.incident.hint, /擅闯/);
  assert.match(ship.incident.unknown, /武器/);
  assert.match(actor.text, /关联载具/);
  assert.doesNotMatch(incidentSummary(ship), /主动弹射|自杀|CS1|DemoNorth|876543210|98765432100002113|Outside/);
  assert.equal(incidentSummary(ship), incidentSummary(structuredClone(actor)));
  for (const q of ['来源:安防', '来源类型:AI', 'SecurityNetwork', '无人安防', '自动控制模块', stationAI])
    assert.deepEqual(filterData(i, { q }).map((e) => e.id), [ship.id]);
  for (const q of [`实体ID=${id}`, '载具:NOVA_Rover'])
    assert.deepEqual(filterData(i, { q }).map((e) => e.kind), ['control', 'destroy', 'death']);
  assert.equal(filterData(i, { q: '实体ID=999' }).length, 0);
  assert.equal(filterData(i, { q: '实体ID=90000000000001011' }).length, 0);
  assert.equal(filterData(i, { q: '事故类型:安防' }).length, 2);
});

test('R1 不将离开后的告警、他人事故、未知 AI 或日志解锁推断为执法', () => {
  const entry = hud(1, 1, 'Entering private property');
  const crime = hud(100, 2, 'Criminal Record: Trespassing (First Degree)');
  const ai = death(80, 777, 0, 2, stationAI);
  for (const rows of [
    [entry, hud(12, 3, 'Leaving private property'), ai, inside(90, 777), crime],
    [entry, ai, inside(90, 777, 'DemoWest', '70'), crime],
    [entry, ai, inside(90, 777), hud(100, 2, 'Journal Entry Added: Criminal Record')],
    [entry, ai, inside(90, 777), crime, hud(105, 4, 'CrimeStat has been cleared')],
    [entry, ai.replace(stationAI, stationAI + '_Other'), inside(90, 777), crime],
  ]) assert.equal(find(sample(who, ...rows), 'destroy').incident.hint, undefined);
  const i = sample(who, entry, ai.replace(stationAI, 'AIModule_Unmanned_PU_SecurityNetwork_OrbitalSentry_45'), inside(90, 777), crime);
  assert.equal(find(i, 'destroy').f.来源名称, '轨道哨戒安防系统');
  assert.match(find(i, 'destroy').incident.hint, /擅闯/);
  assert.equal(find(i, 'crime').f.罪名程度, '一级');
  assert.equal(find(sample(who, entry, hud(5, 2, '正在远离私人领地')), 'destroy'), undefined);
});

test('R2 碰撞：独立地点、未知对象、死亡与原文行号，缺少实例仅列相邻线索', () => {
  for (const vehicle of ['NOVA_Rover_701', 'NOVA_Rover']) {
    const i = sample(who, impact(10, vehicle, 'UNKNOWN [Zone: UNKNOWN State: ], Distance: 2.25'),
      death(200, 701, 0, 2).replace('Combat', 'Collision'), inside(518, 701));
    const f = find(i, 'fatal'), s = find(i, 'destroy'), d = find(i, 'death');
    assert.equal(f.f.地点, 'Frost Camp');
    assert.equal(f.f.区域, 'cluster_demo (Frost Camp)');
    assert.equal(f.f.撞击实体, '未知');
    assert.equal(f.f.撞击对象区域, '未知');
    assert.equal(f.f.撞击对象状态, '未记录');
    assert.equal(f.f.距离, '2.25');
    assert.match(f.text, /地点：Frost Camp · 撞击对象：未知/);
    assert.equal(d.f.自杀, '未记录');
    assert.equal(s.incident.anchor, s.id);
    assert.deepEqual(f.incident.links.map((x) => x.ms), [-190, 0, 318]);
    assert.equal(f.incident.links[0].level, vehicle.endsWith('701') ? '关联分析' : '相邻线索');
    assert.equal(f.f.实体ID, vehicle.endsWith('701') ? '701' : undefined);
    assert.equal(incidentSummary(f), incidentSummary(d));
    assert.deepEqual(filterData(i, { q: '地点:"Frost Camp" 撞击实体:未知' }), [f]);
    assert.match(serialize([f], false, 'txt', false, false), /来源行：L2$/);
    assert.equal(serialize([i.lines[1]], true, 'txt', false, false), i.lines[1].raw);
  }
});

test('R3 碰撞边界：对象具名、嵌套区域、破损括号及无主区域', () => {
  const i = sample(impact(1, "'NOVA_Rover' [707]", 'Steel Wall [Zone: Object Room State: Still [88888]'),
    notice(3, 'FatalCollision', 'Fatal Collision occured for vehicle Ship hitting entity: Post [Zone: Gate State: Idle]'));
  const [a, b] = i.events.filter((x) => x.kind === 'fatal');
  assert.equal(a.f.实体ID, '707');
  assert.equal(a.f.撞击实体, 'Steel Wall');
  assert.equal(a.f.撞击对象区域, 'Object Room');
  assert.equal(a.f.撞击对象状态, 'Still');
  assert.match(a.incident.facts.join(' '), /地点：Frost Camp · 撞击对象：Steel Wall/);
  assert.equal(b.f.地点, '未记录');
  assert.equal(b.f.撞击对象区域, 'Gate');
  assert.equal(b.f.撞击实体, 'Post');
  assert.doesNotMatch(incidentSummary(a), /Steel|Frost|Object Room|88888/);
});

test('R4 多人、同型不同船、时间倒序、历史瘫痪与重复上报不影响统计', () => {
  const i = sample(who, death(100, 401, 0, 1), inside(6502, 401), death(6500, 401, 1, 2),
    death(6501, 401, 1, 2), death(6502, 402, 0, 2), inside(6503, 401, 'Another', '880'),
    inside(6504, 402, 'Passenger', '881'), notice(6505, 'Actor Death', "Actor 'Else' killed by 'Other' using 'Example'"));
  const [soft, a, b] = i.events.filter((e) => e.kind === 'destroy');
  assert.equal(soft.incident.anchor, a.id);
  assert.deepEqual(a.lines, [4, 5]);
  assert.deepEqual(a.incident.links.map((x) => x.ms), [-6400, 0, 2, 3]);
  assert.match(incidentSummary(a), /同船关联角色死亡：2 条/);
  assert.deepEqual(b.incident.links.map((x) => x.ms), [0, 2]);
  assert.equal(i.events.find((e) => e.f.受害者 === 'Else').incident.links.length, 1);
  assert.equal(find(i, 'statistics').f.载具损毁, '3');
  assert.equal(filterData(i, { q: '类别:角色死亡 载具:Rover' }).length, 3);
  assert.doesNotThrow(() => JSON.stringify(i.events));
});

test('R4 跨会话、跨 PU、范围外、ID 冲突、普通区域和多候选都不硬连', () => {
  const start = at(0, 'BackupNameAttachment=" Build(777)"');
  const v = death(200, 99, 0, 2, stationAI), d = inside(240, 99);
  for (const rows of [
    [start, v, start, d], [v, notice(212, 'Join PU', 'shard[shard-2]'), d], [v, inside(2301, 99)],
    [v, d.replace('[99]', '[100]')], [v.replace('[99]', '[100]'), d],
    [v, d.replace('NOVA_Rover_99', 'Building_Floor_99')], [v, d, death(470, 99, 0, 2, 'Other')],
  ]) {
    const i = sample(...rows);
    assert.equal(find(i, 'death').incident.links.length, 1);
    assert.equal(find(i, 'destroy').incident.links.length, 1);
  }
  const i = sample(impact(100, 'NOVA_Rover', 'Block'), ...[1, 2].map((n) => death(200, n, 0, 2).replace('Combat', 'Collision')));
  assert.equal(find(i, 'fatal').incident.links.length, 1);
});

test('独立死亡只说明所在载具，不借用临近解体、目标区域或私人字段', () => {
  const row = notice(120, 'Actor Death', "Actor 'PrivateName' [88001] in zone 'GRIN_STV_37011' [37011] killed by 'OtherName' using 'HiddenItem' with damage type 'Bullet'");
  const actor = find(sample(who, death(100, 37011, 0, 2), row), 'death');
  assert.equal(actor.incident.anchor, actor.id);
  assert.equal(actor.incident.links.length, 1);
  assert.equal(actor.f.实体ID, undefined);
  assert.equal(actor.f.所在载具, '灰猫 STV');
  assert.match(incidentSummary(actor), /所在载具：灰猫 STV/);
  assert.match(incidentSummary(actor), /弹药伤害/);
  assert.doesNotMatch(incidentSummary(actor), /解体|同船|PrivateName|OtherName|HiddenItem|37011|88001/);
  for (const invalid of [row.replace('[37011]', '[37012]'), row.replace('GRIN_STV', 'PrivateZone'), row.replace('in zone', 'to zone')])
    assert.doesNotMatch(incidentSummary(find(sample(invalid), 'death')), /所在载具|PrivateZone|STV/);
});

test('瘫痪组与解体组各自统计，经过按解体对齐，不把同组事件当成同船', () => {
  const i = sample(who, death(100, 411, 0, 1), death(125, 412, 0, 1),
    death(6210, 411, 1, 2), death(6210, 413, 0, 2), inside(6270, 413));
  const [soft, , hard] = i.events.filter(e => e.kind === 'destroy');
  const early = incidentSummary(soft), late = incidentSummary(hard);
  assert.match(early, /瘫痪时同组：25 ms 内，2 辆载具全部瘫痪/);
  assert.match(late, /解体时同组：同一毫秒内，2 辆载具/);
  assert.doesNotMatch(early, /同组关联|角色死亡/);
  assert.match(late, /同组关联：.*解体后 60 ms/);
  for (const text of [early, late]) {
    assert.match(text, /会话开始后 00:00:06\.210.*解体/);
    assert.match(text, /-6110 ms .*瘫痪[\s\S]*\r\n0 ms .*解体/);
  }
});

test('旧格式原因和驾驶员归属可识别，未知来源和枚举不进入分享', () => {
  const row = notice(17, 'Vehicle Destruction', "Vehicle 'GRIN_STV_222' in zone 'PrivatePlace' driven by 'DemoNorth' [90000000000001011] destroy level 0 to 2 caused by 'UnknownPilot' [8899] with 'Combat'");
  const vehicle = find(sample(who, row), 'destroy');
  assert.equal(vehicle.f.原因, 'Combat');
  assert.equal(vehicle.f.驾驶员ID, '90000000000001011');
  assert.match(incidentSummary(vehicle), /灰猫 STV.*本人驾驶.*战斗.*直接解体/);
  assert.doesNotMatch(incidentSummary(vehicle), /Private|Demo|Unknown|8899|001011/);
  const other = find(sample(who, row.replace('Combat', 'CustomReason')), 'destroy');
  assert.doesNotMatch(incidentSummary(other), /CustomReason|战斗/);
});

test('R4 连续事故：同船同伴不截断执法通知，下一次事故不复用上次警告或迟到的回执', () => {
  const first = [who, hud(1, 1, '正在进入私人领地'), death(6100, 601, 0, 2, stationAI),
    inside(6140, 601), inside(6144, 601, 'Guest', '222'), hud(6150, 2, '犯罪记录：擅闯（一级）'),
    hud(6170, 3, '犯罪等级已上升')];
  for (const t of [7200, 55100]) {
    const i = sample(...first, impact(t - 190, 'NOVA_Rover_602', 'UNKNOWN'),
      death(t, 602, 0, 2).replace('Combat', 'Collision'), inside(t + 318, 602));
    const [a, b] = i.events.filter((e) => e.kind === 'destroy');
    assert.match(a.incident.hint, /擅闯/);
    assert.match(incidentSummary(a), /同船关联角色死亡：2 条/);
    assert.deepEqual(b.incident.links.map((x) => x.ms), [-190, 0, 318]);
    assert.doesNotMatch(incidentSummary(b), /安防|私人领地|擅闯|犯罪/);
  }
  const other = sample(who, hud(5, 7, '正在进入私人领地'), notice(500, 'Actor Death', "Actor 'DemoNorth' killed by 'Other'"),
    death(6666, 703, 0, 2, stationAI), inside(6766, 703), hud(6770, 8, '犯罪记录：擅闯（一级）'));
  assert.equal(find(other, 'destroy').incident.hint, undefined);
});

test('R5 流式追加与快照相同，毫秒摘要跨格式、未知昵称及诊断文字不泄露', () => {
  const rows = [who, death(700, 773, 0, 2, 'AIModule_SecretPilot_778899'), inside(740, 773),
    hud(748, 4, '犯罪记录：擅闯（一级）'), hud(752, 5, '犯罪记录：SecretRoom'), at(755, 'SecretChat')];
  const b = new LogBuffer();
  b.push(Buffer.from(rows.slice(0, 2).join('\n') + '\n'));
  assert.equal(analyze(b.lines).find((e) => e.kind === 'destroy').incident.links.length, 1);
  b.push(Buffer.from(rows.slice(2).join('\n') + '\n'));
  const i = sample(...rows);
  const s = find(i, 'destroy');
  assert.deepEqual(analyze(b.lines).find((e) => e.kind === 'destroy').incident, s.incident);
  assert.match(s.text, /AI 控制实体.*SecretPilot/);
  assert.match(incidentSummary(s), /\+48 ms.*擅闯（一级）/);
  assert.doesNotMatch(incidentSummary(s), /Secret|778899|DemoNorth|2031|90000000000001011/);
  const items = [s, find(i, 'death'), find(i, 'crime')];
  for (const format of ['txt', 'json', 'csv']) {
    const str = serialize(items, false, format, true, false);
    assert.match(str, /0\.04\b/);
    assert.match(str, /0\.048/);
    assert.match(str, /擅闯/);
    assert.doesNotMatch(str, /Secret|778899|DemoNorth|2031|90000000000001011/);
  }
  assert.doesNotMatch(serialize([s], false, 'json', false, true), /擅闯|SecretRoom/);
});
