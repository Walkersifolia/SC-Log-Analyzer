import { labelVehicles, vehicleName } from './vehicles.js';
import { indexedPlace } from './localize.js';
import { itemName } from './item-names.js';

// 只派生关系，不移动原文行、不合并事件，也不修改已有的损毁分组。
export function isIncidentBoundary(e) {
  return ['pu', 'disconnect', 'quit', 'crash', 'arena'].includes(e.kind) ||
    (e.kind === 'load' && ['主菜单', 'PU'].includes(e.f.模式));
}

const compare = (a, b) => a.t - b.t || a.n - b.n;
const validId = (id) => /^\d+$/.test(id) && !/^0+$/.test(id);
const windowMs = 2000;
const trespassHint = '擅闯受保护区域';
const isSecurity = (e) => e.f.来源类别 === '安防网络' && e.f.原因 === 'Combat';
const isPrivate = (e) => e.kind === 'restriction' && e.f.区域 === '私人领地';
const isLaw = (e) => isPrivate(e) || ['crime', 'crimestat', 'trespass'].includes(e.kind) || e.f.监狱管辖 === '进入';

function add(map, key, e) {
  if (!map.has(key)) map.set(key, []);
  map.get(key).push(e);
}

// 索引按时间排好序。只在同一次进入宇宙的候选表中做小窗口查找。
function nearby(rows, t, before = windowMs, after = windowMs) {
  if (!rows?.length || !t) return [];
  let lo = 0, hi = rows.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (rows[mid].t < t - before) lo = mid + 1;
    else hi = mid;
  }
  const found = [];
  for (let i = lo; i < rows.length && rows[i].t <= t + after; i++) found.push(rows[i]);
  return found;
}

function deathVehicle(f) {
  const name = f.区域 || '';
  const suffix = name.match(/_(\d+)$/)?.[1];
  if (suffix && f.原区域ID && suffix !== f.原区域ID) return null;
  const id = f.原区域ID || suffix;
  if (!validId(id)) return null;
  return { id, model: name.replace(/_\d+$/, '') };
}

function attachCandidate(e, ships, models, names) {
  const f = e.f;
  if (f.实例冲突 || !e.t) return;
  const from = e.kind === 'death' ? deathVehicle(f) : { id: f.实体ID, model: f.载具 };
  if (!from) return;
  const type = from.model?.toLowerCase();
  // 没有实例号的碰撞只可作为唯一同型、同原因记录的相邻线索；不填实体 ID。
  const weak = e.kind === 'fatal' && !from.id && type;
  const possible = weak ? models.get(type) : ships.get(from.id);
  const hits = nearby(possible, e.t).filter((a) => {
    if (type && type !== a.f.载具?.toLowerCase()) return false;
    if (e.kind === 'fatal') return a.f.原因 === 'Collision' || (!weak && !a.f.原因);
    return true;
  });
  if (hits.length !== 1) return;
  const anchor = hits[0];
  if (e.kind === 'death') {
    // 相同区域名不足以证明船毁人亡；这里只确认已知载具上的死亡，不代填击杀字段。
    f.载具 = anchor.f.载具;
    f.实体ID = from.id;
    labelVehicles([e], names);
  }
  return { anchor, weak: Boolean(weak) };
}

function isMyDeath(e, c) {
  if (e.kind !== 'death') return false;
  return validId(e.f.玩家ID) && validId(c.pid) ? e.f.玩家ID === c.pid : c.me && e.f.受害者 === c.me;
}

function localOccupant(root, members, c) {
  if (validId(c.pid) && root.f.驾驶员ID === c.pid) return true;
  return members.some(({ e }) => (e.kind === 'control' && e.mine) || isMyDeath(e, c));
}

function lawContext(root, law, previous, following, claimed) {
  const context = nearby(law, root.t, 120000, 30000).filter((e) =>
    (!previous || compare(e, previous) > 0) && (!following || compare(e, following) < 0) && !claimed.has(e));
  const warning = context.findLast((e) => isPrivate(e) && compare(e, root) <= 0);
  const entered = warning?.f.动作 === '进入';
  const next = context.find((e) => isPrivate(e) && compare(e, root) > 0);
  const related = context.filter((e) => {
    if (isPrivate(e)) return entered && e === warning;
    if (e.f.监狱管辖) return e.t >= root.t;
    if (warning && compare(e, warning) < 0) return false;
    if (next && compare(e, next) >= 0) return false;
    return e.t >= root.t - (entered ? 120000 : windowMs);
  });
  const trespass = related.some((e) => e.kind === 'crime' && e.f.罪名 === '擅闯');
  const conflict = related.some((e) => (e.kind === 'crime' && e.f.罪名 !== '擅闯') || e.f.犯罪等级变化 === '清除');
  return { related, hint: isSecurity(root) && entered && trespass && !conflict ? trespassHint : undefined };
}

// 分享只使用已识别的词条、枚举和计数，不能直接复制本地详情或原文。
const states = ['载具瘫痪', '直接解体', '瘫痪后解体', '载具解体', '载具损毁'];
const reasons = ['战斗', '碰撞', '自毁', '越界', '边界', '弹射', '组件严重受损'];
const kinds = ['无人安防系统', '轨道哨戒安防系统', 'AI 控制实体'];
const labels = new Set([
  '释放控制权', '取得控制权', '控制权变化', '进入私人领地提示', '非法侵入提示', '进入监狱管辖区',
  '犯罪记录', '擅闯', '擅闯（一级）', '擅闯（二级）', '擅闯（三级）', '犯罪等级上升', '犯罪等级下降', '犯罪等级清除',
]);

function label(e) {
  const f = e.f;
  switch (e.kind) {
    case 'destroy': {
      const source = f.来源类型 === 'AI' && (kinds.includes(f.来源名称) ? f.来源名称 : 'AI 控制实体');
      return [f.损毁状态, reasons.includes(f.原因说明) && f.原因说明, source].filter(Boolean).join(' · ');
    }
    case 'fatal': return ['未知', '未记录'].includes(f.撞击实体) ? `致命碰撞 · 撞击对象${f.撞击实体}` : '致命碰撞';
    case 'control': return f.动作;
    case 'death': return '角色死亡';
    case 'restriction': return '进入私人领地提示';
    case 'jurisdiction': return '进入监狱管辖区';
    case 'trespass': return '非法侵入提示';
    case 'crimestat': return `犯罪等级${f.犯罪等级变化}`;
    case 'crime': return f.罪名 === '擅闯' ? `擅闯${f.罪名程度 ? `（${f.罪名程度}）` : ''}` : '犯罪记录';
  }
}

// 同一艘船可在数帧内分部位上报。只合并复盘概述，不合并事件、原文或时间点。
function collisionFacts(impacts) {
  const groups = new Map();
  for (const { e: { f }, weak } of impacts) {
    const what = `${weak ? '相邻线索：' : ''}致命碰撞 · 地点：${f.地点} · 撞击对象：${f.撞击实体}`;
    add(groups, what, f);
  }
  const facts = [];
  for (const [what, rows] of groups) {
    const parts = [...new Set(rows.map((r) => r.撞击部位).filter(Boolean))];
    const speeds = [...new Set(rows.map((r) => r.相对速率).filter(Boolean))];
    const speed = speeds.length > 1 ? speeds.map((v) => v.replace(/ m\/s$/, '')).join('、') + ' m/s' : speeds[0];
    facts.push([what, parts.length && `部位：${parts.join('、')}`, speed && `相对速率：${speed}`].filter(Boolean).join(' · '));
  }
  return facts;
}

const damageTypes = new Map(Object.entries({
  Bullet: '弹药伤害', Explosion: '爆炸', TakeDown: '处决', VehicleDestruction: '载具损毁',
  Suicide: '自杀', Crash: '撞击', Collision: '碰撞', Melee: '近战', BleedOut: '失血',
  BoundaryViolation: '越界', SelfDestruct: '自毁', Hazard: '环境伤害',
}));
const knownParts = new Set(['机身', '机头', '机尾', '船体', '驾驶舱', '左翼', '右翼']);
const join = (...values) => values.filter(Boolean).join(' · ');

function publicModel(id) {
  const model = vehicleName(id);
  return model.zh ? model.zh + (model.base ? '（基础型号）' : '') : '';
}

function publicPlace(f) {
  return (indexedPlace(f.区域) || indexedPlace(f.地点原名 || f.地点))?.zh || '';
}

// 所在区域能说明型号，不等于找到了对应的解体事件。不要补造实体 ID 或击毁者。
function deathLocation(f) {
  if (!f.区域 || indexedPlace(f.区域) || !/^[a-z\d]+_[\w-]+$/i.test(f.区域)) return '';
  if ((f.原区域ID || /_\d+$/.test(f.区域)) && !deathVehicle(f)) return '';
  return publicModel(f.区域);
}

function shareStep(e, c) {
  const f = e.f;
  if (e.kind === 'fatal') {
    const part = knownParts.has(f.撞击部位) && f.撞击部位;
    const speed = /^\d{1,6}\.\d\d m\/s$/.test(f.相对速率) && `相对速率 ${f.相对速率}`;
    const other = publicModel(f.撞击实体原名 || f.撞击实体);
    return join(publicPlace(f), part ? `${part}发生致命碰撞` : '致命碰撞', speed,
      other ? `撞击对象：${other}` : f.撞击实体 === '未知' && '撞击对象未知');
  }
  if (e.kind === 'death') {
    const weapon = itemName(f.原始武器 || f.武器)?.zh;
    const damage = damageTypes.get(f.伤害类型);
    return join(isMyDeath(e, c) ? '本人角色死亡' : '角色死亡', damage && `伤害类型：${damage}`,
      weapon && `武器：${weapon}`, f.所在载具 ? `所在载具：${f.所在载具}` : publicPlace(f));
  }
  if (e.kind === 'destroy') {
    const source = f.来源类型 === 'AI' && (kinds.includes(f.来源名称) ? f.来源名称 : 'AI 控制实体');
    const state = states.includes(f.损毁状态) ? f.损毁状态 : '载具损毁';
    const reason = reasons.includes(f.原因说明) && f.原因说明;
    return join(publicPlace(f), source, reason, state);
  }
  const text = label(e);
  return labels.has(text) ? text : '';
}

function render(root, members, hint, c, sessionStart) {
  const { f, kind } = root;
  const facts = [];
  const unknown = [];
  const deaths = members.filter(({ e }) => e.kind === 'death');
  const impacts = members.filter(({ e }) => e.kind === 'fatal');
  if (kind === 'destroy') {
    facts.push([f.损毁状态, f.原因说明, `日志归属：${f.来源名称}`].filter(Boolean).join(' · '));
    if (deaths.length) facts.push(`同一载具实体关联 ${deaths.length} 条角色死亡记录。`);
    if (f.原因 === 'Combat') unknown.push('具体攻击武器、实际承受伤害');
    if (f.后等级 === '2' && !deaths.length) unknown.push('关联角色死亡记录');
  } else if (kind === 'death') {
    const ship = deathLocation(f);
    if (ship) {
      f.所在载具 = ship;
      root.text = join(f.受害者, `所在载具：${ship}`, f.凶手 && `来源：${f.凶手}`, f.武器);
    }
    facts.push(shareStep(root, c));
    if (f.凶手) facts.push(`日志来源：${f.凶手}`);
    if (!f.凶手 && !f.伤害类型) unknown.push('角色直接死因');
  }
  facts.push(...collisionFacts(impacts));
  if (impacts.some(({ e }) => e.f.撞击实体 === '未记录') || (!impacts.length && f.原因 === 'Collision'))
    unknown.push('具体撞击对象');
  if (members.some(({ weak }) => weak)) facts.push('同型碰撞缺少实体 ID，仅为时间相邻的线索。');
  const links = members.sort((a, b) => compare(a.e, b.e)).map(({ e, weak, context }) => ({
    id: e.id, ms: e.t - root.t, label: label(e), share: shareStep(e, c),
    level: weak || context ? '相邻线索' : e === root ? '明确记录' : '关联分析',
  }));
  const incident = { anchor: root.id, facts, links, hint, unknown: unknown.length ? `未记录：${unknown.join('、')}` : undefined };
  incident.model = publicModel(f.载具);
  incident.elapsed = sessionStart && root.t >= sessionStart ? root.t - sessionStart : null;
  if (kind === 'destroy') {
    if (validId(c.pid)) {
      incident.relation = f.驾驶员ID === c.pid ? '本人驾驶' : f.所有者ID === c.pid ? '本人所有'
        : f.责任人ID === c.pid ? '来源为本人' : undefined;
    }
    const soft = members.find(({ e }) => e !== root && e.kind === 'destroy' && e.f.后等级 === '1')?.e;
    if (soft && f.后等级 === '2') {
      const interval = root.t - soft.t;
      const mins = Math.floor(interval / 60000);
      const duration = interval < 1000 ? `${interval} ms` :
        `${mins ? mins + ' 分 ' : ''}${interval % 60000 / 1000} 秒`;
      incident.interval = interval ? `瘫痪 ${duration}后解体` : '瘫痪与解体记录在同一毫秒';
    }
  }
  const category = kind === 'fatal' ? '致命碰撞' : kind === 'death' ? '角色死亡'
    : isSecurity(root) && f.后等级 === '2' ? '安防击毁'
    : [f.原因说明, f.损毁状态].filter(Boolean).join(' · ');
  for (const { e, weak } of members) {
    if (!['fatal', 'death', 'destroy'].includes(e.kind)) continue;
    e.incident = incident;
    e.f.事故类型 = weak ? '致命碰撞' : category;
  }
}

// 同源损毁组和同一实体的事故是两种关系。组内死亡只归到与其直接关联的载具。
function linkDamageGroups(rows) {
  const batches = new Map();
  for (const e of rows) if (e.kind === 'destroy' && e.group !== e.id) add(batches, e.group, e);
  for (const events of batches.values()) {
    if (events.length < 2) continue;
    const counts = new Map(), outcomes = new Map(), deaths = [];
    const start = events[0].t;
    for (const e of events) {
      const model = publicModel(e.f.载具) || '未知型号';
      const state = states.includes(e.f.损毁状态) ? e.f.损毁状态 : '载具损毁';
      counts.set(model, (counts.get(model) || 0) + 1);
      outcomes.set(state, (outcomes.get(state) || 0) + 1);
      if (e.incident.anchor !== e.id) continue;
      for (const link of e.incident.links) {
        if (link.label !== '角色死亡' || link.level !== '关联分析') continue;
        const delta = link.ms === 0 ? '的同一毫秒' : `${link.ms > 0 ? '后' : '前'} ${Math.abs(link.ms)} ms`;
        deaths.push({ id: link.id, anchor: e.id, text: `${model} 解体${delta}，${link.share}` });
      }
    }
    const duration = events.at(-1).t - start;
    const total = events.length;
    const status = outcomes.size === 1 ? `全部${outcomes.keys().next().value.replace(/^载具/, '')}`
      : '中，' + [...outcomes].map(([state, count]) => `${count} 辆${state.replace(/^载具/, '')}`).join('，');
    const types = counts.size - Number(counts.has('未知型号'));
    const models = [...counts].sort((a, b) => b[1] - a[1])
      .map(([name, count]) => count === 1 ? name : `${name} ×${count}`).join('、');
    const timing = duration ? `${duration} ms 内` : '同一毫秒内';
    const overview = `${timing}，${total} 辆载具${status}，损毁来源相同。`;
    const group = { total, duration, overview, models, types, deaths };
    for (const e of events) {
      if (e.incident.anchor === e.id) e.incident.batch = group;
      else e.batch = group;
    }
  }
}

// 组的跨度取自同源损毁记录；时间线的零点始终属于本船，不是同组第一辆。
export function damageBatch(e) {
  const report = e.incident;
  const group = e.batch || report.batch;
  if (!group || !report.interval) return group;
  const phase = e.batch ? '瘫痪' : '解体';
  return { ...group, overview: `${phase}时同组：${group.overview}` };
}

function segment(rows, c, names, sessionStart) {
  const ships = new Map(), models = new Map(), soft = new Map(), groups = new Map(), law = [];
  rows.sort(compare);
  for (const e of rows) {
    if (isLaw(e)) law.push(e);
    if (e.kind !== 'destroy') continue;
    groups.set(e, [{ e }]);
    const id = e.f.实体ID;
    if (!validId(id) || !e.t) continue;
    if (e.f.后等级 === '1') soft.set(id, e);
    if (e.f.后等级 !== '2') continue;
    add(ships, id, e);
    if (e.f.原因 === 'Collision') add(models, e.f.载具?.toLowerCase(), e);
    const prev = soft.get(id);
    if (e.f.前等级 === '1' && prev && prev.f.载具 === e.f.载具) {
      groups.get(e).push({ e: prev });
      groups.delete(prev);
    }
    soft.delete(id);
  }
  for (const e of rows) {
    if (!['fatal', 'control', 'death'].includes(e.kind)) continue;
    const match = attachCandidate(e, ships, models, names);
    if (match) groups.get(match.anchor).push({ e, weak: match.weak });
    else if (e.kind !== 'control') groups.set(e, [{ e }]);
  }
  // 只把本人的死亡/解体当作执法通知的分界。先完成同船关联，不截断同船的其他乘员。
  const local = rows.filter((e) => groups.has(e) && (isMyDeath(e, c) ||
    (e.kind === 'destroy' && e.f.后等级 === '2' && localOccupant(e, groups.get(e), c))));
  const claimed = new Set(), hints = new Map();
  let previous;
  for (const [i, root] of local.entries()) {
    const members = groups.get(root);
    if (root.kind === 'destroy') {
      const context = lawContext(root, law, previous, local[i + 1], claimed);
      hints.set(root, context.hint);
      for (const e of context.related) {
        members.push({ e, context: true });
        claimed.add(e);
      }
      for (const { e, weak } of members) if (e.kind === 'fatal' && !weak) e.mine = true;
    }
    previous = root;
    for (const { e } of members) if (isMyDeath(e, c) && compare(e, previous) > 0) previous = e;
  }
  for (const [root, members] of groups) render(root, members, hints.get(root), c, sessionStart);
  linkDamageGroups(rows);
}

// 生成、改装和飞行日志共用载具实体号。终端号、理赔权益号、时间相邻的航线都不是载具实体。
const shipEvents = new Set(['spawn', 'loadout', 'control', 'route', 'arrive', 'abort', 'qtdata',
  'fatal', 'destroy', 'death', 'dock']);

function fleetHistory(c) {
  let section = 0;
  const disabled = new Set(), destroyed = new Map(), lost = new Set();
  const hasPilot = validId(c.pid);
  for (const e of c.events) {
    if (isIncidentBoundary(e)) section++;
    if (!shipEvents.has(e.kind)) continue;
    const f = e.f, id = e.kind === 'dock' ? f.预留载具 : f.实体ID;
    if (!validId(id) || f.实例冲突) continue;
    const key = e.vehicleKey = `${e.meta.会话}:${section}:${id}`;
    if (e.kind !== 'destroy') continue;
    const driver = hasPilot && f.驾驶员ID === c.pid;
    if (driver || (hasPilot && f.所有者ID === c.pid)) {
      if (f.后等级 === '2') {
        lost.add(key);
        f.战果 = driver ? '本人驾驶的载具解体' : '本人所有的载具解体';
      }
      continue;
    }
    const mine = hasPilot && validId(f.责任人ID) ? f.责任人ID === c.pid : c.me && f.责任来源 === c.me;
    if (!mine || f.原因 !== 'Combat' || f.来源类型 === 'AI') continue;
    if (f.后等级 === '1') {
      disabled.add(key);
      f.战果 = '本人击瘫';
    } else if (f.后等级 === '2') {
      destroyed.set(key, f.前等级);
      f.战果 = f.前等级 === '0' ? '本人直接击毁' : f.前等级 === '1' ? '本人击毁已瘫痪载具' : '本人击毁';
    }
  }
  const stats = c.events.find(e => e.kind === 'statistics');
  if (!stats || (!c.me && !hasPilot)) return;
  for (const key of destroyed.keys()) disabled.delete(key);
  const states = [...destroyed.values()];
  Object.assign(stats.f, {
    本人击毁载具: String(destroyed.size),
    其中直接击毁: String(states.filter(v => v === '0').length),
    其中瘫痪后击毁: String(states.filter(v => v === '1').length),
    本人仅击瘫: String(disabled.size),
    本人载具损失: hasPilot ? String(lost.size) : '未记录',
  });
}

export function buildIncidents(c, names) {
  let rows = [];
  const sessionStart = c.lines.find((line) => line.stamped)?.t;
  for (const e of c.events) {
    if (isIncidentBoundary(e)) {
      if (rows.length) segment(rows, c, names, sessionStart);
      rows = [];
    } else if (['destroy', 'fatal', 'death', 'control'].includes(e.kind) || isLaw(e)) rows.push(e);
  }
  if (rows.length) segment(rows, c, names, sessionStart);
  fleetHistory(c);
}

function elapsedTime(ms) {
  const sec = Math.floor(ms / 1000);
  const pad = (v, digits = 2) => String(v).padStart(digits, '0');
  return `${pad(Math.floor(sec / 3600))}:${pad(Math.floor(sec / 60) % 60)}:${pad(sec % 60)}.${pad(ms % 1000, 3)}`;
}

// 摘要始终按日志时间排列，不受筛选、倒序、分组展开状态影响。
export function incidentSummary(e) {
  const report = e?.incident;
  if (!report) return '';
  const group = damageBatch(e);
  const anchor = report.links.find((link) => link.id === report.anchor);
  const title = join(report.model, report.relation, report.interval, report.links.length === 1 && anchor?.share);
  const text = [`【事故摘要】${title || '事故经过'}`];
  if (Number.isSafeInteger(report.elapsed)) text.push(`会话开始后 ${elapsedTime(report.elapsed)}${report.interval ? ' 解体' : ''}`);
  if (group) text.push(group.overview);
  const deaths = report.links.filter((link) => link.label === '角色死亡' && link.level === '关联分析').length;
  if (deaths > 1) text.push(`同船关联角色死亡：${deaths} 条`);
  if (report.links.length > 1) {
    for (const link of report.links) {
      if (!Number.isSafeInteger(link.ms) || !link.share) continue;
      const prefix = link.level === '相邻线索' ? '相邻线索：'
        : link.label === '角色死亡' && link.level === '关联分析' ? '同船关联：' : '';
      text.push(`${link.ms > 0 ? '+' : ''}${link.ms} ms  ${prefix}${link.share}`);
    }
  }
  if (report.hint === trespassHint) text.push(`可能原因：${trespassHint}`);
  if (group) {
    for (const death of group.deaths) if (death.anchor !== report.anchor) text.push(`同组关联：${death.text}`);
    text.push(`${group.types ? `已识别 ${group.types} 种型号` : '载具'}：${group.models}`);
  }
  return text.join('\r\n');
}
