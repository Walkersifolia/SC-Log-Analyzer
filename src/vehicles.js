import { vehicles } from './localization-data.js';

// 运行时只使用随程序发布的索引。频道会使用显示名而非类名，重名时不选任一改型。
const catalog = new Map();
const displayNames = new Map();
for (const [ids, zh, en] of vehicles) {
  const entry = { zh, en };
  for (const key of ids.split(' ')) catalog.set(key, entry);
  for (const key of [zh, en].map((name) => name.toLowerCase()))
    displayNames.set(key, displayNames.has(key) ? null : entry);
}

// 日志类名与本地化键不同的已知型号。特殊改型没有独立词条时只标出基础型号，
// 不根据 Stealth / Exec 等内部后缀推断它是哪一个销售或兑换版本。
const aliases = new Map([
  ['anvl_c8r_pisces', 'anvl_c8r_pisces_rescue'],
  ['anvl_c8x_pisces', 'anvl_c8x_pisces_expedition'],
  ['argo_mpuv_1t', 'argo_mpuv_tractor'],
  ['rsi_ursa', 'rsi_ursa_rover'],
]);

export function vehicleName(id, names = catalog) {
  if (!id) return {};
  const key = id.toLowerCase().replace(/^@?vehicle_name|^entityclassdefinition\./, '');
  const get = (k) => names.get(k) || names.get(aliases.get(k));
  const exact = get(key) || (names === catalog && displayNames.get(key));
  if (exact) return exact;
  const base = key.replace(/_\d+$/, '');
  if (get(base)) return get(base);
  const family = base
    .replace(/(?:_gs)?(?:_pu)?_ai(?:_|$).*/, '')
    .replace(/_(?:exec_)?(?:stealth|military)$/, '');
  const result = get(family);
  return result ? { ...result, base: true } : {};
}

// 0 不是满血，1 是失能（soft death），2 是解体。未见的枚举原样留在技术字段。
export function damageState(from, to) {
  if (from === '0' && to === '1') return ['载具瘫痪', '载具已失去行动能力，但主体结构仍在，俗称“软死亡”。'];
  if (from === '0' && to === '2') return ['直接解体', '载具被直接摧毁，结构已解体。'];
  if (from === '1' && to === '2') return ['瘫痪后解体', '载具先失去行动能力，随后彻底解体。'];
  if (to === '1') return ['载具瘫痪', '载具失去行动能力，尚未解体。'];
  if (to === '2') return ['载具解体', '载具已彻底解体。'];
  return ['载具损毁', to ? '日志记录了尚未识别的损毁等级。' : '日志未记录具体损毁等级。'];
}

export function levelName(level) {
  return { 0: '未瘫痪', 1: '已瘫痪', 2: '已解体' }[level] || '未知状态';
}

export function responsible(f) {
  const who = f.责任来源;
  if (!who || /^(?:0+|none|unknown|<unknown>|null|invalid|-1)$/i.test(who)) return '';
  return who;
}

// 只匹配完整的控制器类型；实例号和原始归属仍留在日志字段中。
const defense = new Map([
  ['aimodule_unmanned_pu_securitynetwork', '无人安防系统'],
  ['aimodule_unmanned_pu_securitynetwork_orbitalsentry', '轨道哨戒安防系统'],
]);
export function sourceInfo(raw) {
  const who = responsible({ 责任来源: raw });
  if (!who) return { 来源类型: '未记录', 来源名称: '未记录' };
  if (!/^AIModule_/i.test(who)) return { 来源类型: '具名来源', 来源名称: who };
  const type = who.replace(/_\d+$/, '');
  const name = defense.get(type.toLowerCase());
  return {
    来源类型: 'AI',
    来源名称: name || `AI 控制实体 · ${type}`,
    来源别名: '自动控制模块',
    来源类别: name ? '安防网络' : 'AI 控制实体',
  };
}

export function labelVehicles(events, names) {
  for (const e of events) {
    const f = e.f;
    if (e.kind === 'shop' && f.商品) {
      const ship = vehicleName(f.商品, names);
      if (ship.zh) {
        f.商品原名 = f.商品;
        f.商品英文名 = ship.en;
        e.text = e.text.replace(f.商品, () => ship.zh);
        f.商品 = ship.zh;
      }
    }
    if (!f.载具 && e.kind !== 'destroy' && e.kind !== 'fatal') continue;
    const { zh, en, base } = vehicleName(f.载具, names);
    if (zh) f.名称 = zh;
    if (en) f.英文名 = en;
    if (base) f.名称匹配 = '基础型号';
    const label = [zh, en].filter(Boolean).join(' / ') || f.载具?.replace(/_/g, ' ') || '未知载具';
    if (e.kind === 'destroy') {
      e.text = [label, f.损毁状态, f.原因说明, `来源：${f.来源名称}`].filter(Boolean).join(' · ');
    } else if (e.kind === 'fatal') {
      e.text = [`${label} · 地点：${f.地点 || '未记录'} · 撞击对象：${f.撞击实体}`, f.相对速率].filter(Boolean).join(' · ');
    } else if (e.kind === 'death') {
      e.text = [f.受害者, `关联载具：${label}`, f.凶手 && `来源：${f.凶手}`, f.武器].filter(Boolean).join(' · ');
    } else if (zh || en) {
      if (e.kind === 'control') e.text = label;
      if (e.kind === 'arrive') e.text = [label, f.归属].filter(Boolean).join(' · ');
      if (e.kind === 'route' && !f.起点 && !f.目标ID && !f.目标 && !f.燃料估算) e.text = label;
      if (e.kind === 'channel') e.text = [f.玩家, f.频道.replace(f.载具, () => label)].filter(Boolean).join(' · ');
    }
  }
}
