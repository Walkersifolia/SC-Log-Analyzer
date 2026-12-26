import {
  loadTasks, missionFlags, missionStates, noticeTopics, notificationActions, platformStates, slotNames, travelStates,
} from './phrases-data.js';

// 在解析与事件关联之后运行。仅调整可读文案，原始字段仍用于精确筛选、原文定位和取证。
const get = (dict, value) => Object.hasOwn(dict, value) ? dict[value] : undefined;
const join = (...parts) => parts.filter(Boolean).join(' · ');
const replacePart = (text, raw, label) => !raw || !label || !text ? text :
  text.split(' · ').map((part) => part === raw ? label : part).join(' · ');

const reasons = {
  'Lost authority': '失去控制权', 'Lost control': '失去操控', 'control token not granted': '未取得载具控制权',
  'no valid reserved vehicle': '无有效预留载具', 'Player left': '玩家离开', 'Mission Ended': '任务已结束',
  'Mission failed': '任务失败', 'Mission abandoned': '任务已放弃', 'Time expired': '已超时',
  'Player died': '角色死亡', 'Player disconnected': '玩家断线', 'Player abandoned': '玩家放弃',
  'Quit via console command': '通过控制台命令退出', 'User closed the application': '用户关闭程序',
  'Player requested disconnect': '玩家请求断开连接', 'player inactive': '长时间未操作',
  'Server shutdown': '服务器关闭', 'Connection timed out': '连接超时', 'Connection lost': '连接中断',
  'Network timeout': '网络超时', 'Server timeout': '服务器超时', 'Client timeout': '客户端超时',
  DisconnectLight: '轻量断开',
};
const reasonMap = new Map(Object.entries(reasons).map(([k, v]) => [k.toLowerCase(), v]));
const spawnStates = {
  Invalid: '无效状态', Setup: '准备', SpawnVehicle: '生成载具', ReviveInVehicle: '在载具内复活',
  Finished: '完成', Waiting: '等待', WaitingForSpawn: '等待生成', SpawnPlayer: '生成角色',
};
const interactions = { Inspect: '检查物体', Carry: '拿取', Equip: '装备', Store: '存放', Stow: '收起', Drop: '丢弃' };
const results = {
  ok: '成功', succeed: '成功', success: '成功', succeeded: '成功', fail: '失败', failure: '失败', failed: '失败',
  timeout: '超时', pending: '等待中', invalid: '无效', notfound: '未找到', inventoryfull: '库存已满',
  insufficientfunds: '余额不足', outofstock: '缺货', noaccess: '无访问权限',
};
const modes = { EA_FreeFlight: '自由飞行', SC_Frontend: '主菜单', SC_Default: '默认规则', PU: '持续宇宙' };
const carriage = { TraverseSpline: '沿轨道行驶', Idle: '待命', Travelling: '行驶中', Present: '已到站',
  TeleportAndWaitInLimbo: '传送并等待就绪' };
const contractKinds = new Set(['acceptmission', 'contracthud', 'goalhud', 'missionmarker', 'endmission', 'objective', 'sharehud', 'share', 'reward']);
const noticeKinds = new Set(['hud', 'quantumhud', 'hangarhud', 'medical', 'crimestat', 'trespass', 'monitor', 'restriction', 'journal', 'jurisdiction']);
const notices = [
  [/^you have found a harvestable item but you (?:don['’]t|do not) have an? armou?r with an inventory equipped\. you cannot store this item without one[.!]?$/i,
    '你发现了可采集的物品，但还没有穿戴带储物空间的护甲，暂时无法收纳。'],
  [/^you have found a harvestable item\. to harvest it,? simply interact with it[.!]?$/i,
    '你发现了可采集的物品，与它交互即可采集。'],
  [/^your destination is (?:obstructed|blocked)\.?(?: you cannot (?:initiate|engage|start) quantum travel\.?)?$/i,
    '目标被遮挡，无法启动量子航行。'],
  [/^your destination is (?:obstructed|blocked),? (?:you )?cannot (?:initiate|engage|start) quantum travel[.!]?$/i,
    '目标被遮挡，无法启动量子航行。'],
  [/^(?:you (?:are|have been) )?incapacitated[.!]?$/i, '你已丧失行动能力。'],
  [/^(?:you have |you['’]ve )?entered (?:a |an |the )?armistice zone[.!]?$/i, '已进入禁火区'],
  [/^(?:you have |you['’]ve )?(?:left|exited) (?:a |an |the )?armistice zone[.!]?$/i, '已离开禁火区'],
  [/^(?:you have |you['’]ve )?(?:received |earned )?([\d,.]+) (a?UEC|REP)[.!]?$/i,
    (_, value, unit) => `${value} ${unit.toUpperCase() === 'REP' ? '声望' : unit}`],
];

function noticeText(text) {
  if (!text || !/^[a-z]/i.test(text)) return text;
  const body = text.trim().replace(/\s+/g, ' ');
  const topic = body.match(/^([^:：]{1,80})[:：]\s*(.*)$/);
  const key = (topic?.[1] || body).toLowerCase().replace(/\s*[-–—]\s*/g, ' - ');
  const title = get(noticeTopics, key);
  if (topic && !title) return text;
  const content = topic?.[2] ?? body;
  for (const [re, value] of notices) {
    if (re.test(content)) return (topic ? `${title}：` : '') + content.replace(re, value);
  }
  return title ? topic ? `${title}：${content}` : title : text;
}

function hudText(e) {
  const f = e.f;
  if (e.kind === 'crimestat' && /^crime\s*stat/i.test(e.text))
    return e.text.replace(/^crime\s*stat(?:\s*(?:rating|level))?\s*(?:has been|has|was|is)?\s*(?:increased|raised|decreased|lowered|reduced|cleared)\b/i, `犯罪等级${f.犯罪等级变化}`);
  if (e.kind === 'monitor' && /^(?:you (?:have |are )?)?(?:entering|entered|left|leaving|exited|exiting) (?:a |an |the )?(?:un)?monitored (?:zone|space|area)[.!]?$/i.test(e.text))
    return `${f.动作}${f.监管状态 === '受监管' ? '监管区域' : '未监管区域'}`;
  if (e.kind === 'restriction' && /^(?:you (?:have |are )?)?(?:entering|entered|left|leaving|exited|exiting) (?:a |an |the )?(?:private (?:property|area|territory)|restricted (?:area|space|zone)|armistice zone)[.!]?$/i.test(e.text))
    return `${f.动作}${f.区域}`;
  return noticeText(e.text);
}

function missionState(value) {
  const key = value?.toUpperCase().replace(/^MISSION_(?:OBJECTIVE_)?STATE_/, '');
  return get(missionStates, key);
}
function missionCode(code) {
  if (!code) return;
  const training = code.match(/^GillysPilotSchool_Mission(\d+)_\d+$/i);
  if (training) return `飞行学校 · 任务 ${training[1]}`;
  if (/^Eckhart_Nyx_\w+_DefendShip_\d+$/i.test(code)) return '埃克哈特 · 尼克斯飞船护卫';
  if (/^CB_MG_\w+_Hockrow_MissingPerson_Campsite$/i.test(code)) return '营地搜寻失踪人员';
  if (/^CB_MG_\w+_Eckhart_Locate(?:Multi(?:Chain)?)?-KillHVT_\w+$/i.test(code)) return '埃克哈特 · 定位并消灭高价值目标';
  if (/^CB_MG_\w+_Eckhart_KillHVT_\w+$/i.test(code)) return '埃克哈特 · 消灭高价值目标';
  if (/^CB_MG_\w+_Eckhart_AttackOnAllFronts_\w+$/i.test(code)) return '埃克哈特 · 多线进攻';
  const difficulty = code.match(/_(VeryEasy|Easy|Medium|Hard|VeryHard)(?:_Space|_V|_\d+)?$/i)?.[1]?.toLowerCase();
  const level = get({ veryeasy: '极易', easy: '简单', medium: '中等', hard: '困难', veryhard: '极难' }, difficulty);
  if (!level) return;
  if (/^EckhartSecurity_ShipAmbush_Nyx_/i.test(code)) return `埃克哈特安保 · 尼克斯飞船伏击（${level}）`;
  if (/^MG_S_BountyHuntersGuild_Bounty_\w+_Space$/i.test(code)) return `赏金猎人公会 · 太空悬赏（${level}）`;
  if (/^BountyHuntersGuild_Certification_\w+_\d+$/i.test(code)) return `赏金猎人公会 · 资格认证（${level}）`;
  if (/^(?:Adaigo_Stanton\d+_Lawful_Salvage|URW_S_Adagio_SSalvage)_/i.test(code))
    return `Adagio · ${/Lawful/.test(code) ? '合法' : ''}打捞（${level}）`;
}

function mission(e, endings) {
  const f = e.f;
  for (const k of ['结果', '合约状态', '目标状态', '结束类型']) explain(f, k, missionState(f[k]));
  explain(f, '内部代号', missionCode(f.内部代号));
  if (f.标记) {
    const flags = f.标记.split('|').filter(Boolean).map((flag) => get(missionFlags, flag));
    if (flags.length && flags.every(Boolean)) f.标记说明 = flags.join('、');
  }
  // 保留合约名、人物名和其他动态载荷。仅替换固定语法中的状态或任务代号。
  const format = (value, endFields) => {
    if (!value) return value;
    let s = value.replace(/<EM\d+>\s*([\d,.]+)\s+REP\s*<\/EM\d+>/gi, ' · $1 声望');
    if (f.内部代号说明 && (s === f.内部代号 || s.startsWith(f.内部代号 + ' · ')))
      s = f.内部代号说明 + s.slice(f.内部代号.length);
    const parts = s.split(' · ');
    const end = parts.length - (endFields.耗时 && parts.at(-1) === endFields.耗时 ? 2 : 1);
    const part = parts[end];
    if (part !== f.合约名 && part !== f.目标 && (part === endFields.结果 || part === endFields.目标状态))
      parts[end] = missionState(part) || part;
    return parts.join(' · ');
  };
  if (e.kind === 'objective' && f.目标状态说明 && f.阶段 === '目标' + f.目标状态)
    f.阶段说明 = '目标' + f.目标状态说明;
  e.text = format(e.text, f);
  if (e.summary) e.summary = format(e.summary, endings.get(e.group) || f);
  if (['share', 'sharehud', 'contracthud', 'reward'].includes(e.kind)) e.text = noticeText(e.text);
}

const platformTypes = { ShipElevator: '飞船升降机', FreightElevator: '货梯' };
const hangarSizes = { Small: '小型', Medium: '中型', Large: '大型', XL: '超大型' };
function platformName(raw) {
  if (!raw) return;
  const name = raw.replace(/^LoadingPlatformManager[_-]?/, '').replace(/^FreightElevatorKiosk_/, '');
  const match = name.match(/^(ShipElevator|FreightElevator)(?:_(?:HT|Util))?_Hangar(Small|Medium|Large|XL)(Front|Top)?(?:_([A-Za-z0-9]+))?$/);
  if (match) {
    const [, kind, size, side, area] = match;
    return join(`${hangarSizes[size]}机库${side === 'Front' ? '前部' : side === 'Top' ? '顶部' : ''}${platformTypes[kind]}`, area);
  }
  if (/^FreightElevator_(HT|Util)_Outpost$/.test(name)) return '前哨站货梯';
  if (/^LoadingPlatform_FreightElevator_Util_Exterior_Manager_\w+$/.test(name)) return `室外货梯 · ${name.split('_').at(-1)}`;
  if (/^Itembank_Human_(Hightech|Rundown)_\w+(?:-\d+)?$/.test(name)) return '物品存取终端';
  if (/^LoadingPlatformManager-\d+$/.test(raw)) return `升降平台 ${name}`;
}

function routeStep(text) {
  return text
    .replace(/^Player has requested fuel calculation to destination (\d+)$/i, '请求估算前往目标 $1 所需的燃料')
    .replace(/^Player has selected point (\d+) as their destination, routing locally$/i, '已选目标 $1，正在本地规划航线')
    .replace(/^Projected Start Location is (.+?) for route to destination (\d+)$/i, '预计起点：$1 · 目标 $2')
    .replace(/^Successfully calculated route to (\d+) fuel estimate ([\d.]+)$/i, '已规划至目标 $1 · 燃料估算 $2')
    .replace(/^Adding surface location (\d+) to end of route\. New final index (\d+)$/i, '追加地表航点 $1 · 终点序号 $2')
    .replace(/^Found obs(?:t)?ruction while routing from (.+?) to (.+?) (Routing around )?Obstructing Entity (\d+)$/i,
      (_, start, end, around, id) => `${start} → ${end} · ${around ? '绕开' : '发现'}阻挡实体 ${id}`)
    // 引擎可能在双语地点中间断行；只翻译确实存在的部分，不补造目的地、距离或实体。
    .replace(/^Projected Start Location is /i, '预计起点：')
    .replace(/^Found obs(?:t)?ruction while routing from (.+?) to (.+)$/i, '航线遇阻：$1 → $2')
    .replace(/^Found obs(?:t)?ruction while routing from /i, '航线遇阻 · 起点：');
}

function stepText(e) {
  for (const s of e.steps || []) {
    if (e.kind === 'load') {
      const state = s.title.match(/^CGameContext::m_currentState = EGameContextState::eEGS_(\w+)$/)?.[1];
      const title = get(loadTasks, s.title) || get({ NotRunning: '尚未运行', Loading: '加载中', Starting: '启动中', Running: '运行中' }, state);
      if (title) s.displayTitle = title;
    } else if (s.title === '界面更新') s.text = get(notificationActions, s.text) || s.text;
    else if (e.kind === 'route') s.text = routeStep(s.text);
    else if (e.kind === 'station') s.text = s.text.replace(/^\((\w+)\) to \((\w+)\)$/, (_, from, to) =>
      `${get(carriage, from) || from} → ${get(carriage, to) || to}`);
    else if (e.kind === 'profile') s.text = s.text.replace(/\b(Min|Max|Avg):?\s+(?=\d)/g, (_, k) =>
      `${{ Min: '最小', Max: '最大', Avg: '平均' }[k]} `);
  }
}

function explain(f, key, description) {
  if (description && f[key] && f[key] !== description) f[key + '说明'] = description;
}

function slot(value) {
  return value?.split(' / ').map((part) => {
    const [, key, number] = part.match(/^([a-zA-Z_]+)_(\d+)$/) || [];
    return key && get(slotNames, key) ? `${slotNames[key]} ${number}` : get(slotNames, part) || part;
  }).join(' / ');
}

function technical(e, platforms) {
  const f = e.f;
  if (['actor', 'dock', 'undock', 'disconnect', 'popup', 'quit', 'endmission'].includes(e.kind) && f.原因) {
    const reason = f.原因.replace(/^Remote Disconnect\s*-\s*/i, '');
    const detail = reasonMap.get(reason.toLowerCase()) ||
      (/^broadcasting OnShipCanDock \(reserved vehicle \[\d+\]\)$/i.test(reason) ? '已通知预留载具可以对接' : '');
    explain(f, '原因', detail);
    if (detail && !['endmission', 'quit'].includes(e.kind) && e.text?.endsWith(f.原因))
      e.text = e.text.slice(0, -f.原因.length) + detail;
  }
  if (e.kind === 'abort') {
    for (const k of ['原因', '阶段', '前状态', '后状态', '充能状态']) explain(f, k, get(travelStates, f[k]));
    e.text = replacePart(e.text, f.原因, f.原因说明);
  } else if (e.kind === 'respawn') {
    explain(f, '阶段', get(spawnStates, f.阶段));
    e.text = e.text.replace(/( · )(\w+) → (\w+)$/, (_, sep, a, b) => sep + `${get(spawnStates, a) || a} → ${get(spawnStates, b) || b}`);
  } else if (e.kind === 'pickup') {
    explain(f, '后续动作', get(interactions, f.后续动作));
    e.text = replacePart(e.text, f.后续动作, f.后续动作说明);
  } else if (e.kind === 'inventory' && f.槽位) {
    explain(f, '槽位', slot(f.槽位));
    e.text = replacePart(e.text, f.槽位, f.槽位说明);
  } else if (e.kind === 'loadout' && f.挂点) {
    explain(f, '挂点', slot(f.挂点));
    for (const step of e.steps || []) {
      const port = step.text.split(' · ').at(-1);
      if (port && get(slotNames, port)) step.text = replacePart(step.text, port, slotNames[port]);
    }
    if (e.steps?.length) e.text = e.steps.map((s) => `${s.title} ${s.text}`).join('，');
  } else if (e.kind === 'platform' || e.kind === 'kiosk') {
    explain(f, '平台状态', get(platformStates, f.平台状态));
    explain(f, '平台', platformName(f.平台));
    e.text = replacePart(e.text, f.平台状态, f.平台状态说明);
    e.text = replacePart(e.text, f.平台?.replace(/^LoadingPlatformManager[_-]?/, ''), f.平台说明);
    if (e.kind === 'platform' && e.group) {
      if (!platforms.has(e.group)) platforms.set(e.group, e);
      platforms.get(e.group).summary = join(f.平台说明 || f.平台, f.平台状态说明 || f.平台状态);
    }
  } else if (e.kind === 'partyerror' && /^NOT_FOUND\(\d+\)$/.test(f.错误码)) {
    explain(f, '错误码', '未找到记录');
    e.text = replacePart(e.text, f.错误码, `未找到记录（${f.错误码}）`);
  } else if (e.kind === 'login' || e.kind === 'character') {
    explain(f, '状态', get({ STATE_CURRENT: '当前角色', STATE_ACTIVE: '活跃', STATE_INACTIVE: '非活跃' }, f.状态));
  }
  if (['inventory', 'shop', 'shopresponse'].includes(e.kind)) {
    explain(f, '返回值', get(results, f.返回值?.toLowerCase()));
    if (e.kind === 'shopresponse') e.text = replacePart(e.text, f.返回值, f.返回值说明);
  }
  if (e.kind === 'shop' || e.kind === 'kiosk')
    explain(f, '终端状态', get({ BuyRequestProcessing: '处理购买请求中', Idle: '待命' }, f.终端状态));
  if (['pu', 'load', 'arena', 'disconnect', 'popup'].includes(e.kind)) {
    explain(f, '模式', get(modes, f.模式));
    explain(f, '规则', get(modes, f.规则));
  }
}

export function labelEventLanguage(events) {
  const platforms = new Map();
  const endings = new Map();
  for (const e of events) if (e.group && e.kind === 'endmission') endings.set(e.group, e.f);
  for (const e of events) {
    if (noticeKinds.has(e.kind)) {
      e.text = hudText(e);
      if (e.summary) e.summary = noticeText(e.summary);
    } else if (contractKinds.has(e.kind)) mission(e, endings);
    technical(e, platforms);
    if (e.steps?.length) stepText(e);
  }
  return events;
}
