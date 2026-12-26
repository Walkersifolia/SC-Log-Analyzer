import { labelVehicles } from './vehicles.js';

// 只派生关系，不移动原文行、不合并事件，也不修改已有的损毁分组。
export function isIncidentBoundary(e) {
  return ['pu', 'disconnect', 'quit', 'crash', 'arena'].includes(e.kind) ||
    (e.kind === 'load' && ['主菜单', 'PU'].includes(e.f.模式));
}

const compare = (a, b) => a.t - b.t || a.n - b.n;
const validId = (id) => /^\d+$/.test(id) && !/^0+$/.test(id);
const windowMs = 2000;
const trespassHint = '可能与擅闯受保护区域有关，通知时间不代表实际开火时间。';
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

// 时间线使用受控词表。地点、角色名、未知枚举、对象和原始 ID 仅在本地详情中显示。
const states = ['载具瘫痪', '直接解体', '瘫痪后解体', '载具解体', '载具损毁'];
const reasons = ['战斗', '碰撞', '自毁', '越界', '边界', '弹射', '组件严重受损'];
const kinds = ['无人安防系统', '轨道哨戒安防系统', 'AI 控制实体', '具名来源', '来源未记录'];
const labels = new Set([
  ...states, ...reasons, ...kinds, '致命碰撞', '撞击对象未知', '撞击对象未记录', '角色死亡',
  '释放控制权', '取得控制权', '控制权变化', '进入私人领地提示', '非法侵入提示', '进入监狱管辖区',
  '犯罪记录', '擅闯', '擅闯（一级）', '擅闯（二级）', '擅闯（三级）', '犯罪等级上升', '犯罪等级下降', '犯罪等级清除',
]);

function label(e) {
  const f = e.f;
  switch (e.kind) {
    case 'destroy': {
      const source = f.来源类型 === 'AI' ? (kinds.includes(f.来源名称) ? f.来源名称 : 'AI 控制实体')
        : f.来源类型 === '具名来源' ? '具名来源' : '来源未记录';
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

function render(root, members, hint) {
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
    facts.push(f.凶手 ? `角色死亡 · 日志来源：${f.凶手}` : '角色死亡');
    if (!f.凶手 && !f.伤害类型) unknown.push('角色直接死因');
  }
  facts.push(...collisionFacts(impacts));
  if (impacts.some(({ e }) => e.f.撞击实体 === '未记录') || (!impacts.length && f.原因 === 'Collision'))
    unknown.push('具体撞击对象');
  if (members.some(({ weak }) => weak)) facts.push('同型碰撞缺少实体 ID，仅为时间相邻的线索。');
  const links = members.sort((a, b) => compare(a.e, b.e)).map(({ e, weak, context }) => ({
    id: e.id, ms: e.t - root.t, label: label(e),
    level: weak || context ? '相邻线索' : e === root ? '明确记录' : '关联分析',
  }));
  const incident = { anchor: root.id, facts, links, hint, unknown: unknown.length ? `未记录：${unknown.join('、')}` : undefined };
  const category = kind === 'fatal' ? '致命碰撞' : kind === 'death' ? '角色死亡'
    : isSecurity(root) && f.后等级 === '2' ? '安防击毁'
    : [f.原因说明, f.损毁状态].filter(Boolean).join(' · ');
  for (const { e, weak } of members) {
    if (!['fatal', 'death', 'destroy'].includes(e.kind)) continue;
    e.incident = incident;
    e.f.事故类型 = weak ? '致命碰撞' : category;
  }
}

function segment(rows, c, names) {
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
  for (const [root, members] of groups) render(root, members, hints.get(root));
}

export function buildIncidents(c, names) {
  let rows = [];
  for (const e of c.events) {
    if (isIncidentBoundary(e)) {
      if (rows.length) segment(rows, c, names);
      rows = [];
    } else if (['destroy', 'fatal', 'death', 'control'].includes(e.kind) || isLaw(e)) rows.push(e);
  }
  if (rows.length) segment(rows, c, names);
}

// 不拼接本地详情、未知来源、昵称、原始标签、ID 或行号。跨 Worker 克隆后仍可直接复制。
export function incidentSummary(e) {
  const report = e?.incident;
  if (!report) return '';
  const text = ['【SC 日志分析器 · 事故摘要】'];
  const deaths = report.links.filter((link) => link.label === '角色死亡' && link.level === '关联分析').length;
  if (deaths) text.push(`同船关联角色死亡：${deaths} 条`);
  for (const link of report.links) {
    if (!Number.isSafeInteger(link.ms) || !['明确记录', '关联分析', '相邻线索'].includes(link.level)) continue;
    if (!link.label?.split(' · ').every((part) => labels.has(part))) continue;
    text.push(`${link.ms > 0 ? '+' : ''}${link.ms} ms  ${link.level} · ${link.label}`);
  }
  if (report.hint === trespassHint) text.push(`可能原因：${trespassHint}`);
  const missing = ['具体攻击武器、实际承受伤害', '关联角色死亡记录', '角色直接死因', '具体撞击对象']
    .filter((key) => report.unknown?.includes(key));
  if (missing.length) text.push(`未记录：${missing.join('、')}`);
  return text.join('\r\n');
}
