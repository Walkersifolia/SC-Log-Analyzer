// 纯合成的物理日志；不依赖本机游戏文件、昵称或实体编号。
import test from 'node:test';
import assert from 'node:assert/strict';
import { LogBuffer, analyze } from '../src/engine.js';
import { incidentSummary } from '../src/incidents.js';
import { indexData, filterData, serialize } from '../src/query.js';

const line = (ms, tag, body) => `<${new Date(Date.UTC(2034, 2, 6, 11, 0, 0, ms)).toISOString()}> [Notice] <${tag}> ${body}`;
const impact = (ms, part, velocity, collider = 'Id: -1, Name: UNKNOWN, PhysType: -1, Entity: UNKNOWN') =>
  line(ms, 'FatalCollision', `Fatal Collision occured for vehicle TEST_Glider_853 [Part: ${part}, Pos: x: 5, y: 6, z: 7, Zone: cluster_demo (Frost Camp), PlayerPilot: 1] after hitting entity: UNKNOWN [Zone: UNKNOWN State: ]. Hit Pos: x: 0, y: 0, z: 0, Distance: 4.25, Relative Vel: ${velocity}, Collider [${collider}, LocalExtents: x: 0, y: 0, z: 0], LastFrameTime (ms): 37.212500 [Tracking]`);
const destroyed = line(270, 'Vehicle Destroyed', "Vehicle 'TEST_Glider_853' [853] class 'TEST_Glider' (owner player [700], driver [0]) destroyed: reason [Collision] level [0] -> [2] flags [10] killer 'Tester' [700] authority [0]");
const dead = line(511, '[ActorState] Dead', "Actor 'Tester' [700] ejected from zone 'TEST_Glider_853' [853] to zone 'Outside' [900] due to previous zone being in a destroyed vehicle with detached interior.");
function analyzeSample(...rows) {
  const lines = new LogBuffer().push(Buffer.from(rows.join('\n')), true);
  return indexData(analyze(lines), lines);
}

test('致命碰撞：部位、向量、相对速率及末帧时间各自独立，零坐标不代表识别到物体', () => {
  const raw = impact(20, 'body', 'x: -3, y: +4.0, z: 0');
  const ix = analyzeSample(raw, destroyed, dead);
  const [hit] = filterData(ix, { q: '类别:致命碰撞' });
  assert.equal(hit.f.部位原名, 'body');
  assert.equal(hit.f.撞击部位, '机身');
  assert.equal(hit.f.相对速度向量, 'x: -3, y: +4.0, z: 0');
  assert.equal(hit.f.相对速率, '5.00 m/s');
  assert.equal(hit.f.最后一帧耗时, '37.212500 ms');
  assert.equal(hit.f.地点, 'Frost Camp');
  assert.equal(hit.f.距离, '4.25');
  assert.equal(hit.f.撞击实体, '未知');
  assert.equal(hit.f.撞击位置, 'x: 0, y: 0, z: 0');
  assert.equal(hit.f.载具位置, 'x: 5, y: 6, z: 7');
  for (const k of ['碰撞体ID', '碰撞体名称', '碰撞体物理类型', '碰撞体实体']) assert.equal(hit.f[k], '未知');
  assert.match(hit.incident.facts.join(' '), /机身.*相对速率.*5\.00 m\/s/);
  assert.doesNotMatch(hit.incident.facts.join(' '), /FPS|帧率|障碍物|地形|地面|自杀/);
  assert.deepEqual(filterData(ix, { q: '撞击部位:机身 部位原名:body' }), [hit]);
  assert.equal(serialize([ix.lines[0]], true, 'txt', false, true), raw);
});

test('真正具名的碰撞体与撞击实体分开，长 ID 精确保留；未知部位不臆译或泄露', () => {
  const ix = analyzeSample(impact(3, 'customPart', 'x: .5, y: 0, z: 1.2e+1',
    'Id: 9007199254740993157, Name: Private Hull, PhysType: 2, Entity: Internal_Instance'));
  const hit = ix.events.find(e => e.kind === 'fatal');
  assert.equal(hit.f.撞击部位, 'customPart');
  assert.equal(hit.f.碰撞体ID, '9007199254740993157');
  assert.equal(hit.f.碰撞体名称, 'Private Hull');
  assert.equal(hit.f.碰撞体物理类型, '2');
  assert.equal(hit.f.碰撞体实体, 'Internal_Instance');
  assert.equal(hit.f.撞击实体, '未知');
  assert.equal(hit.f.相对速率, '12.01 m/s');
  assert.doesNotMatch(incidentSummary(hit), /Internal|9007199254740993157|Hull|customPart|Frost|x:/);
});

test('分享区域只使用内嵌索引中的地点和完整星区词组，不复制自由文本', () => {
  const summary = zone => incidentSummary(analyzeSample(impact(4, 'cockpit', 'x: 3, y: 4, z: 0')
    .replace('cluster_demo (Frost Camp)', zone)).events.find(e => e.kind === 'fatal'));
  for (const place of ['Golden Ridge', 'Wild Acres']) {
    const text = summary(`cluster_demo (${place})`);
    assert.ok(text.includes(place));
    assert.match(text, /驾驶舱.*相对速率 5\.00 m\/s.*撞击对象未知/);
  }
  for (const zone of ['cluster_demo (Private Ridge)', 'cluster_demo (Wild Private)', 'Private (Wild Acres)', 'cluster_demo (Wild Acres 98765)'])
    assert.doesNotMatch(summary(zone), /Private|Wild|Ridge|Acres|98765/);
});

test('无效或缺失速度分量不得借用后续碰撞体坐标、距离或帧时间', () => {
  for (const v of ['x: 3, y: 4', 'x: 3, y: 4, z: 5oops', 'x: 3, y: 4, z: 1e999', 'x: 0, y: NaN, z: 0', '']) {
    const e = analyzeSample(impact(5, 'tail', v)).events.find(x => x.kind === 'fatal');
    assert.equal(e.f.相对速率, undefined);
    assert.doesNotMatch(e.incident.facts.join(' '), /m\/s|NaN|Infinity/);
  }
  const zero = analyzeSample(impact(9, 'nose', 'x: 0, y: 0, z: 0')).events.find(e => e.kind === 'fatal');
  assert.equal(zero.f.相对速率, '0.00 m/s');
});

test('同船多部位：三条碰撞证据只对应一次解体与一次死亡，保留不同速率和全部原行', () => {
  const v = 'x: 3, y: 4, z: 0';
  const ix = analyzeSample(impact(10, 'body', v), impact(10, 'tail', v),
    impact(40, 'nose', 'x: 6, y: 8, z: 0'), destroyed, dead);
  const { events } = ix;
  const ship = events.find(e => e.kind === 'destroy');
  const hits = events.filter(e => e.kind === 'fatal');
  assert.equal(hits.length, 3);
  assert.equal(events.filter(e => e.kind === 'destroy').length, 1);
  assert.equal(events.filter(e => e.kind === 'death').length, 1);
  assert.equal(events.find(e => e.kind === 'statistics').f.载具损毁, '1');
  assert.deepEqual(hits.map(e => e.lines), [[1], [2], [3]]);
  assert(hits.every(e => e.incident.anchor === ship.id));
  assert.deepEqual(ship.incident.links.map(v => v.ms), [-260, -260, -230, 0, 241]);
  const facts = ship.incident.facts.join(' ');
  assert.match(facts, /机身.*机尾.*机头/);
  assert.match(facts, /5\.00.*10\.00 m\/s/);
  assert.equal(facts.match(/地点：Frost Camp/g)?.length, 1);
  assert.equal(incidentSummary(ship).match(/直接解体/g)?.length, 1);
});
