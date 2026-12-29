import { places, factions, messages } from './localization-data.js';
import { vehicleName } from './vehicles.js';
import { itemDisplayName } from './item-names.js';

const normalize = (s) => s.trim().replace(/\s+/g, ' ').toLowerCase();
const chinese = /\p{Script=Han}/u;
const lexicon = new Map(messages);
// Generated names are joined by exact entity or localization key. Reverse lookup
// of a display name is allowed only when all matches give the same translation.
function index(rows) {
  const ids = new Map(), captions = new Map();
  for (const [aliases, zh, en] of rows) {
    const pair = { zh, en };
    for (const id of aliases.split(' ')) ids.set(id, pair);
    const title = normalize(en);
    captions.set(title, captions.has(title) && captions.get(title)?.zh !== zh ? null : pair);
  }
  return (value) => {
    if (!value || value.length > 200 || chinese.test(value)) return;
    const k = normalize(value).replace(/^@/, '');
    return ids.get(k) || captions.get(k);
  };
}
const starMap = index(places), faction = index(factions);
const shops = new Map([
  ['SCShop_WeaponsArmor_NyxSocial', '尼克斯武器与护甲商店'],
  ['SCShop_Platinumbay_small', '白金湾（Platinum Bay）'],
  ['SCShop_lt_a_casaba_small_base_a-002', '卡萨巴服装店（Casaba）'],
  ['SCShop_Cargo_Office', '货运办公室'],
  ['SCShop_Admin_lt_base_g', '行政中心大宗货物终端'],
  ['SCShop_CommEx_TDD_NewBabbage', '新巴贝奇贸易与发展部（TDD）'],
  ['SCShop_RestStop_Pharmacy-001', '休息站药房'],
]);
const hangars = new Map([['small', '小型'], ['medium', '中型'], ['large', '大型'], ['extra large', '超大型'], ['xl', '超大型']]);
const knownZones = new Map([
  ['ooc_stanton_1_hurston', 'stanton1'], ['ooc_stanton_2_crusader', 'stanton2'],
  ['ooc_stanton_3_arccorp', 'stanton3'], ['ooc_stanton_4_microtech', 'stanton4'],
  ['ooc_stanton_2a_cellin', 'stanton2a'], ['ooc_stanton_2b_daymar', 'stanton2b'],
  ['ooc_stanton_2c_yela', 'stanton2c'],
]);
// 星区名由 Starchitect_Cluster_Prefix / Suffix 组合。只用内置词条重组，
// 不能把任意括号内容、实体名或日志中的自定义名称当作可分享地点。
const clusterPrefixes = new Set((
  "Amity Big Blackburn Blindman's Bloody Bonito Clear Crystal Dark Deadman's Devil's Dulcet Echo Fair Fiddler's " +
  "Fore Forgotten Free Golden Grand Green Happy Hunter's Keystone Last Liar's Little Lone Lost Lucky Midway " +
  'Monument New Noble Old Outward Over Peaceful Pleasant Port Prosperous Rising Rocky Royal Rusty Scattered ' +
  'Shadow Shady Shattered Shining Sky Sleepy Spinward Splintered Star Steady Stone Stormy Summer Sunny Under ' +
  'Vera Wandering Wild Windward Winter Holdfast'
).split(' '));
const clusterSuffixes = new Set((
  'Acres Bend Borough Branch County Crest Crossings Dale Expanse Fields Ford Gables Gap Hamlet Haven Hold Horizons ' +
  'Junction Landings Lands Mission Park Point Preserve Pride Rest Retreat Ridge Rock Shire Spur Station Territory ' +
  'View Vista Ward Wells Winds Range Tract'
).split(' '));

export function indexedPlace(raw) {
  if (!raw) return;
  const id = raw.match(/^cluster_[\w-]+ \(([^()]+)\)$/i)?.[1] || raw;
  const ref = starMap(knownZones.get(normalize(id)) || id);
  if (ref) return ref;
  if (/^glaciemring_segment_[\w-]+$/i.test(id)) return starMap('Glaciem Ring');
  if (id !== raw) {
    const [prefix, suffix, extra] = id.split(' ');
    if (extra === undefined && clusterPrefixes.has(prefix) && clusterSuffixes.has(suffix))
      return { zh: `${prefix} ${suffix}` };
  }
}

export function placeName(raw) {
  const ref = indexedPlace(raw);
  if (ref) return ref;
  // 未识别的短名仅供本机查看。
  const caption = raw?.match(/^cluster_[\w-]+ \(([^()]+)\)$/i)?.[1];
  if (caption) return { zh: caption };
}

function replace(e, old, value) {
  if (!old || !value || old === value) return;
  for (const k of ['text', 'summary']) if (e[k]) e[k] = e[k].replaceAll(old, () => value);
}

export function labelLocations(events) {
  for (const e of events) {
    const f = e.f;
    if (f.地点原名 || e.kind === 'fatal') {
      const raw = f.地点原名 || f.地点;
      const place = placeName(raw);
      if (place) {
        replace(e, f.地点, place.zh);
        f.地点原名 = raw;
        f.地点 = place.zh;
        f.地点英文名 = place.en;
      }
    }
    if (e.kind === 'spawn' && f.地点) {
      const room = f.地点.match(/^(.+?)['’]s\s+(Small|Medium|Large|Extra Large|XL) Hangar$/i);
      if (room) {
        f.地点原名 = f.地点;
        f.地点 = e.text = `${room[1]} 的${hangars.get(room[2].toLowerCase())}机库`;
      }
    }
    if ((e.kind === 'jurisdiction' || e.kind === 'journal') && f.管辖方) {
      const raw = f.管辖方;
      const value = /^ungoverned$/i.test(raw) ? '无政府' : /^uee$/i.test(raw) ? '地球联合帝国（UEE）' : faction(raw)?.zh || starMap(raw)?.zh;
      if (value) {
        f.管辖方原名 = raw;
        f.管辖方 = value;
        replace(e, raw, value);
      }
    }
    if (e.kind === 'route') for (const key of ['起点', '目标', '绕行']) {
      const raw = f[key], place = placeName(raw);
      if (!place) continue;
      f[key + '原名'] = raw;
      f[key] = place.zh;
      // Replace only these parts of the route, never e.g. a destination number inside a larger ID.
      e.text = e.text.split(' · ').map((piece) => piece.split(' → ').map((p) =>
        p === raw ? place.zh : p === '经 ' + raw ? '经 ' + place.zh : p).join(' → ')).join(' · ');
    }
    if (e.kind === 'cancelroute') e.text = placeName(e.text)?.zh || e.text;
    if (['route', 'cancelroute'].includes(e.kind) && /^\d+$/.test(e.text)) e.text = `目标 ${e.text}`;
    if ((e.kind === 'shop' || e.kind === 'commodity') && shops.has(f.店铺)) {
      f.店铺名称 = shops.get(f.店铺);
      replace(e, f.店铺.replace(/^SCShop_/, ''), f.店铺名称);
    }
    for (const key of ['区域', '目标区域']) {
      if (!f[key] || !['death', 'destroy'].includes(e.kind)) continue;
      const label = placeName(f[key])?.zh || vehicleName(f[key]).zh;
      if (label) f[key + '名称'] = label;
    }
    if (e.kind === 'fatal' && f.撞击实体) {
      const v = vehicleName(f.撞击实体);
      if (v.zh) {
        f.撞击实体原名 = f.撞击实体;
        f.撞击实体 = v.zh;
      }
    }
  }
}

const fixed = (s) => lexicon.get(normalize(s)) || s;
// 只翻译地名的类型，保留程序生成的专名，不把专名当作实体。
const location = (s) => placeName(s)?.zh || s
  .replace(/^(.+?)'s Extraction Facility$/i, '$1 采掘设施')
  .replace(/^(.+?)'s Construction Site$/i, '$1 施工场地')
  .replace(/^(.+?) Moisture Farm of (.+)$/i, '$1 集水农场（$2）')
  .replace(/^(.+?) Stash of (.+)$/i, '$1 秘藏点（$2）')
  .replace(/^(.+?) Moisture Farm$/i, '$1 集水农场')
  .replace(/^(.+?) Lab$/i, '$1 实验室')
  .replace(/^(.+?) Mine$/i, '$1 矿场')
  .replace(/^Liberated Stronghold (.+)$/i, '已解放的据点 $1');
const missions = new Set(['acceptmission', 'contracthud', 'goalhud', 'missionmarker', 'endmission', 'objective', 'sharehud', 'share', 'reward']);
function missionText(raw) {
  if (!raw || chinese.test(raw) || raw.length > 512) return raw;
  const name = raw.replace(/\s*(?:<EM\d+>)?\[[\d,]+ Rep\](?:\s*\[BP\])?(?:<\/EM\d+>)?\s*$/i, '').trim();
  const suffix = raw.slice(name.length).replace(/<\/?EM\d+>/gi, '')
    .replace(/\[([\d,]+) Rep\]/gi, '[$1 声望]').replace(/\[BP\]/g, '[蓝图]');
  const label = lexicon.get(normalize(name)) || name
    .replace(/^Protect the Ship$/i, '保护飞船')
    .replace(/^Go to (.+)$/i, (_, s) => `前往 ${location(s)}`)
    .replace(/^Return to (.+)$/i, (_, s) => `返回 ${location(s)}`)
    .replace(/^Eliminate Hostiles at (.+)$/i, (_, s) => `消灭 ${location(s)} 的敌人`)
    .replace(/^(.+?) Located at (.+)$/i, (_, p, s) => `${p} 位于 ${location(s)}`)
    .replace(/^Hunt Down (.+)$/i, '追捕 $1')
    .replace(/^Neutralize (.+)$/i, '消灭 $1')
    .replace(/^(.+?) Can't Escape$/i, '别让 $1 逃脱')
    .replace(/~mission\(TargetName\)/gi, '〔目标姓名未填入〕');
  return label + suffix;
}

function hudText(raw) {
  const clean = raw.trim().replace(/[:：]\s*$/, '').trim();
  const direct = lexicon.get(normalize(clean));
  if (direct) return direct;
  const blueprint = clean.match(/^Received Blueprint:\s*(.+)$/i);
  if (blueprint) return `获得蓝图：${itemDisplayName(blueprint[1]) || blueprint[1]}`;
  const injury = clean.match(/^(Minor|Moderate|Severe) Injury Detected - (Torso|Head|Left arm|Right arm|Left leg|Right leg) - Tier ([123]) Treatment Required$/i);
  if (injury) {
    const body = { torso: '躯干', head: '头部', 'left arm': '左臂', 'right arm': '右臂', 'left leg': '左腿', 'right leg': '右腿' };
    return `${body[injury[2].toLowerCase()]}${{minor:'轻伤',moderate:'中伤',severe:'重伤'}[injury[1].toLowerCase()]} · 需要 T${injury[3]} 治疗`;
  }
  const lead = clean.match(/^New Party Leader\s+([\w-]+) is now party leader\.?$/i);
  if (lead) return `新队长：${lead[1]}`;
  const qt = clean.match(/^([\w-]+) has started to QT to your current location\.?$/i);
  if (qt) return `${qt[1]} 已开始量子航行至你的位置`;
  const topic = clean.match(/^([^:：\n]{1,96})[:：]\s*([\s\S]+)$/);
  if (!topic) return;
  const detail = lexicon.get(normalize(topic[2]));
  if (detail) return `${fixed(topic[1])}：${detail}`;
}

export function labelNotices(events) {
  for (const e of events) {
    const f = e.f;
    if (e.kind === 'dock') e.text = e.text
      .replace(/^RSI Constellation GS Rear DockingTubeMerlin\b/i, 'RSI 星座 · 梅林后部对接管')
      .replace(/^RSI Constellation( Mk5)? Rear DockingTube\b/i, (_, mk) => `RSI 星座${mk ? ' Mk V' : ''} · 后部对接管`)
      .replace(/^DRAK Ironclad Command Module DockingTube\b/i, '德雷克 铁甲 · 指挥舱对接管')
      .replace(/^Default · /, '默认对接管 · ');
    if (missions.has(e.kind)) {
      for (const [key, original] of [['合约名','合约原名'], ['目标','目标原名']]) {
        const raw = f[key], label = missionText(raw);
        if (!label || raw === label) continue;
        f[original] = raw;
        f[key] = label;
        replace(e, raw, label);
      }
      if (e.kind === 'contracthud' && !chinese.test(e.text)) e.text = missionText(e.text);
      if (e.kind === 'sharehud' || e.kind === 'share') {
        e.text = e.text.replace(/^(?:合约分享|合约共享|Contract Shared)[:：]\s*([\s\S]+)$/i, (_, title) => `合约分享：${missionText(title)}`);
      }
      for (const key of ['text', 'summary']) if (e[key]) e[key] = e[key]
        .replace(/<EM(\d+)>(\[(?:蓝图|BP)\])<\/EM\1>/gi, '[蓝图]')
        .replace(/~mission\(TargetName\)/gi, '〔目标姓名未填入〕')
        .replace(/~mission\(Ship\)/gi, '〔船名未填入〕')
        .replace(/~mission\(Contractor\|SalvageContractorTitle\)/gi, '〔承包商未填入〕')
        .replace(/(\d[\d,]*)\s+REP\b/gi, '$1 声望');
    }
    if (['hud','medical','quantumhud','hangarhud','restriction','trespass','journal'].includes(e.kind) && f.通知原文) {
      const raw = f.通知原文;
      const translated = hudText(raw);
      if (translated && !/^FPS Harvesting - Collection:/i.test(raw)) e.text = translated;
      e.text = e.text.replace(/~action\(player\|interact_with_scope\)/gi, '「与瞄具交互」键');
      if (e.summary) e.summary = fixed(e.summary);
      if (f.类型 && f.类型 !== fixed(f.类型)) f.类型说明 = fixed(f.类型);
    }
    if (e.kind === 'route') for (const step of e.steps || []) {
      for (const key of ['起点', '目标', '绕行']) {
        const raw = f[key+'原名'];
        if (raw) step.text = step.text.replaceAll(raw, () => f[key]);
      }
    }
  }
}
