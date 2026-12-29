const read = (s, re) => s.match(re)?.[1]?.trim() || '';
const field = (s, k) => read(s, new RegExp(`\\b${k}\\s*\\[([^\\]]+)\\]`, 'i'));
const join = (...xs) => xs.filter(Boolean).join(' · ');
const valid = (x) => (x && !/^(INVALID|NONE|NULL)$/i.test(x) ? x : '');
const container = (id) =>
  id?.includes(':Location:') ? '地点库存' : id?.includes(':Container:') ? '容器' : id;
const places = {
  NewBabbage: '新巴贝奇',
  Lorville: '洛威尔',
  Area18: '第 18 区',
  Orison: '奥里森',
  PortTressler: '特雷斯勒港',
  GrimHex: '格里姆六角',
};
const location = (id) =>
  Object.entries(places).find(([k]) => id.toLowerCase().includes(k.toLowerCase()))?.[1] || id;
const slots = (port) =>
  port
    .split(':')
    .map(
      (k) =>
        ({
          Body_ItemPort: '',
          Armor_Undersuit: '',
          Armor_Legs: '腿部',
          Armor_Torso: '胸部',
          module_attach: '模块',
          magazine_attach: '弹匣',
        })[k] ?? k.replace(/^utility_attach_/, '工具槽 ').replace(/^magazine_attach_/, '弹匣位 '),
    )
    .filter(Boolean)
    .join(' / ');
const types = {
  QueryInventory: '查询',
  Interaction: '交互',
  Store: '存放',
  Move: '移动',
  Stack: '堆叠',
  Split: '拆分',
  Drop: '丢弃',
};

// 管理队列与 IInventoryAPI 是两套编号；只有正在处理的查询能认领底层调用。
function inventory(c) {
  const reqs = new Map(),
    api = new Map(),
    active = new Map(),
    pendingLocations = new Map(),
    byRank = new Map(),
    drops = new Map(),
    locations = new Map();
  const actions = [];
  let grid = 0,
    store,
    process;
  const key = (player, id) => player + '|' + id;
  const attachLocation = (e, id) => {
    if (id) {
      e.f.地点 = location(id);
      e.f.地点原名 = id;
    }
  };
  for (const l of c.lines) {
    if (c.used.has(l.n)) continue;
    const { tag, s, n, t } = l;
    if (!/Inventory|EquipItem|StoreItem|PickUp Request|UnstowPendingEntities/.test(tag)) continue;
    const player = field(s, 'Player') || read(s, /(?:for|by) '([^']+)'/) || c.me;
    const id = field(s, 'Request'),
      k = key(player, id);
    if (tag === 'Show Location Inventory') {
      pendingLocations.set(player, l);
      continue;
    }
    if (tag === 'Update Inventory Location') {
      const match = s.match(/Location \[([^\]]+)\] -> \[([^\]]+)\]/);
      if (match && match[1] !== match[2]) {
        locations.delete(player);
        c.add(
          l,
          'inventoryzone',
          '本地库存',
          '库存区域切换',
          `${match[1]} → ${match[2]}`,
          { 玩家: player, 来源ID: match[1], 地点ID: match[2] },
          { mine: player === c.me },
        );
      }
      continue;
    }
    if (tag === 'Close Inventory Grid') {
      grid++;
      const closing = read(s, /pending moves\s*\[([^\]]+)\]/);
      for (const rid of closing.match(/\d+/g) || []) {
        const e = reqs.get(key(player, rid));
        if (e) {
          c.link(e, l);
          e.f.关窗时 = '仍在等待';
        }
      }
      continue;
    }
    if (tag === 'RequestLocationInventory') {
      const place = field(s, 'Location');
      locations.set(player, place);
      let e = active.get(player);
      if (!e || e.f.操作 !== '查询' || e.f.结果 !== '等待中')
        e = c.add(
          l,
          'location',
          '本地库存',
          '访问库存',
          location(place),
          { 玩家: player },
          { mine: player === c.me },
        );
      c.link(e, l);
      attachLocation(e, place);
      e.f.访问 = '地点库存';
      continue;
    }
    if (tag === 'Query Inventory' || tag === 'Request Personal Inventory Data') {
      if (!id) continue;
      const target = field(s, 'Inventory');
      if (target && process?.f.操作 === '查询' && process.f.结果 === '等待中') {
        api.set(id, process);
        process.f.底层查询编号 = id;
        process.f.查询容器 = target;
      }
      const q = api.get(id);
      if (q && (!player || q.f.玩家 === player || tag === 'Query Inventory')) c.link(q, l);
      if (tag === 'Request Personal Inventory Data' && /completed/.test(s)) api.delete(id);
      continue;
    }
    if (tag === 'Inventory Quick Equip Request') {
      byRank.set(read(s, / at \[([^\]]+)/), l);
      continue;
    }
    if (tag === 'OnInventoryStoreItem') {
      store = l;
      continue;
    }
    if (tag === 'Carryable PickUp Request') {
      const target = read(s, /Take on \[(\d+)/),
        who = read(s, /for user \[(\d+)/),
        action = field(s, 'PostAction');
      c.add(
        l,
        'pickup',
        '物品操作',
        '请求拾取',
        join(action === 'Inspect' ? '检查物体' : action, target),
        { 物品ID: target, 玩家ID: who, 后续动作: action, 目标槽: field(s, 'TargetPort'), 结果: '已请求' },
        { mine: who === c.pid },
      );
      continue;
    }
    if (tag === 'Inventory Drop From Container') {
      const rank = read(s, /at \[([^\]]+)\]/);
      const drop = c.add(
        l,
        'drop',
        '物品操作',
        '尝试丢弃',
        '从容器拖到地面',
        { 玩家: player, 物品ID: read(s, /item \[(\d+)/), 来源格位: rank, 目标: '地面', 结果: '已请求' },
        { mine: player === c.me },
      );
      if (rank) drops.set(key(player, rank), drop);
      continue;
    }
    if (
      !id ||
      !/^(Add Inventory Management Move|Inventory Mgmt Request \w+|Player Inventory Request Complete|Inventory Request Completed|StoreItem|EquipItem|UnstowPendingEntities|Update Inventory)$/.test(
        tag,
      )
    )
      continue;
    const type = field(s, 'Type');
    let e = reqs.get(k);
    if (!e && !/Player\[|for '/.test(s)) {
      const candidates = [...reqs.values()].filter((x) => x.f.请求编号 === id && x.f.结果 === '等待中');
      if (candidates.length === 1) e = candidates[0];
    }
    if (!e || (tag === 'Add Inventory Management Move' && e.f.结果 !== '等待中')) {
      if (!type && tag !== 'EquipItem' && tag !== 'StoreItem') continue;
      const op = Object.hasOwn(types, type)
        ? types[type]
        : type
          ? '物品请求'
          : tag === 'EquipItem'
            ? '交互'
            : '存放';
      const cats = op === '查询' ? ['本地库存'] : op === '交互' ? ['穿戴装备', '物品操作'] : ['物品操作'];
      e = c.add(
        l,
        'inventory',
        cats,
        op,
        '',
        { 玩家: player, 请求编号: id, 操作: op, 请求类型: type, 结果: '等待中' },
        { mine: player === c.me, grid },
      );
      actions.push(e);
      reqs.set(k, e);
      const show = pendingLocations.get(player);
      if (op === '查询' && show && t - show.t < 5000) {
        c.link(e, show);
        attachLocation(e, read(show.s, /location \[([^\]]+)/i));
        pendingLocations.delete(player);
      }
    }
    c.link(e, l);
    const f = e.f;
    f.玩家ID ||= read(s, /(?:for|by) '[^']*'\s*\[(\d+)\]/i);
    if (tag === 'Inventory Mgmt Request Process') {
      active.set(player, e);
      process = e;
    }
    if (tag === 'EquipItem') {
      f.装备槽 = field(s, 'Port');
      f.槽位 = slots(f.装备槽);
      f.物品类名 = field(s, 'Class');
      f.来源容器 ||= valid(field(s, 'Inventory'));
      const rank = field(s, 'Rank'),
        quick = byRank.get(rank);
      f.来源格位 = rank;
      if (quick && t - quick.t < 3000) {
        f.方式 = '快速装备';
        c.link(e, quick);
        byRank.delete(rank);
      }
    }
    if (tag === 'StoreItem') {
      f.物品类名 = field(s, 'Class');
      f.目标格位 = field(s, 'Rank');
      const entity = read(s, /\bstore '([^']+)'/i);
      f.物品ID = read(s, /\bstore '[^']+'\s*\[(\d+)\]/i) || f.物品ID;
      f.目标容器 ||= valid(field(s, 'Inventory'));
      if (store && entity && t - store.t < 2000 && store.s.includes(`Entity[${entity} - Class(`)) {
        c.link(e, store);
        const target = valid(field(store.s, 'Inventory'));
        if (!target.includes(':ClientOnly:')) f.目标容器 ||= target;
        store = null;
      }
    }
    // 存入库存时完成消息经常是 Item[0]，实体号在提交请求的 StoredEntity 里。
    if (tag === 'Add Inventory Management Move' && f.操作 === '存放') {
      const entity = field(s, 'StoredEntity');
      if (entity !== field(s, 'ItemClass')) f.物品ID = read(entity, /_(\d+)$/);
    }
    if (tag === 'UnstowPendingEntities')
      f.物品ID ||= read(s, /finalized spawn of '[^']+'\s*\[(\d+)\]/i);
    if (f.结果 === '等待中') {
      const from = valid(field(s, 'Source ?Inventory')), to = valid(field(s, 'Target ?Inventory'));
      // 存放的预操作可能把目的地写作 SourceInventory，正式入队才给出移动方向。
      if (tag === 'Inventory Mgmt Request Queued') {
        f.来源格位 ||= read(s, /\bSource\[[^\]]*\]\s+amount\[\d+\]\s+rank\[([^\]]+)\]/i);
        f.目标格位 ||= read(s, /\bTarget\[[^\]]*\]\s+amount\[\d+\]\s+rank\[([^\]]+)\]/i);
        if (from || to) {
          f.来源容器 = from;
          f.目标容器 = to;
        }
        if (f.操作 === '丢弃' && f.来源格位) {
          const slot = key(player, f.来源格位);
          const drop = drops.get(slot);
          if (drop?.t === e.t) {
            drop.f.物品类名 = f.物品类名 || field(s, 'Source');
            drop.f.请求编号 = id;
            drop.f.来源容器 = from;
            e.dropLine = drop.n;
            drop.requestLine = e.n;
          }
          drops.delete(slot);
        }
      } else {
        if (f.操作 !== '存放') f.来源容器 ||= from;
        f.目标容器 ||= to;
      }
      // 批量移动的 ItemClass[[A] [B] ] 是一个请求，不是名称为「[A」的单件物品。
      if (!f.物品类名) {
        const batch = s.match(/\bItemClass\s*\[((?:\s*\[[^\[\]]+\])+\s*)\]/i)?.[1];
        const classes = batch && [...batch.matchAll(/\[([^\[\]]+)\]/g)].map((x) => x[1].trim());
        f.物品类名 = classes?.join(' / ') || valid(field(s, 'ItemClass')) || valid(field(s, 'Source'));
      }
      if ((f.来源容器 + ' ' + f.目标容器).includes(':Location:') && !f.地点)
        attachLocation(e, locations.get(player));
      const amounts = s.match(/Source\[[^\]]*\] amount\[(\d+)\].*?Target\[[^\]]*\] amount\[(\d+)\]/);
      if (amounts && f.操作 !== '查询') {
        f.数量 = amounts[1];
        f.目标数量 = amounts[2];
        f.目标物品 = valid(field(s, 'Target'));
      }
    }
    const result = field(s, 'Result');
    if (result) {
      e.resultAt = t;
      e.bad = !/^(succeed|success|ok)$/i.test(result);
      f.结果 = e.bad ? '失败' : '成功';
      f.返回值 = result;
      const item = field(s, 'Item');
      if (item && !/^(?:0+|none|null|invalid)$/i.test(item)) {
        if (f.物品ID && f.物品ID !== item) f.回执物品ID = item;
        else f.物品ID = item;
      }
      const elapsed = field(s, 'Elapsed');
      if (elapsed) f.耗时 = Number(elapsed).toFixed(3) + ' 秒';
    }
  }
  // 只给同一实体补齐名称，不用名称或库存格位反推单件编号。
  const classes = new Map();
  for (const { f } of actions) {
    const id = f.物品ID, name = f.物品类名;
    if (!id || /^0+$/.test(id) || !name || name.includes(' / ')) continue;
    classes.set(id, !classes.has(id) || classes.get(id) === name ? name : null);
  }
  for (const e of c.events) {
    if (e.kind !== 'pickup' && e.kind !== 'drop') continue;
    const name = e.f.物品类名 || classes.get(e.f.物品ID);
    if (name) {
      e.f.物品类名 = e.f.物品 = name;
      e.text = join(name, e.text);
    }
  }
  // Rank 是库存格位，不是永久物品号。仅提示同容器、同格位的前后操作，不合并实体。
  const occupied = new Map();
  for (const e of actions) {
    const f = e.f;
    if (f.操作 === '查询') continue;
    const at = (bag, rank) => bag && rank && `${f.玩家}|${bag}|${rank}`;
    const from = at(f.来源容器, f.来源格位), to = at(f.目标容器, f.目标格位);
    const prior = occupied.get(from);
    // Store 的 Source 是空格位，amount[0] 并不表示没存东西。
    const single = f.物品类名 && !f.物品类名.includes(' / ') &&
      (f.操作 === '存放' || (['移动', '交互', '丢弃'].includes(f.操作) && f.数量 === '1'));
    if (single && prior && prior.resultAt <= e.t && prior.f.物品类名 === f.物品类名) {
      e.fromSlotLine = prior.n;
      prior.toSlotLine = e.n;
    }
    if (f.结果 === '失败') continue;
    if (from) occupied.delete(from);
    if (to) {
      if (single && f.结果 === '成功') occupied.set(to, e);
      else occupied.delete(to);
    }
  }
  let prev;
  for (const e of actions) {
    const f = e.f,
      op = f.操作;
    f.物品 = f.物品类名;
    e.title =
      op === '交互' && f.装备槽 ? f.方式 || '装备' : op === '查询' ? (f.地点 ? '地点库存' : '查询库存') : op;
    const pair = [container(f.来源容器), f.操作 === '丢弃' ? '地面' : container(f.目标容器)].filter(Boolean).join(' → ');
    const desc =
      op === '堆叠'
        ? `来源 ${f.数量 || '—'}，目标 ${f.目标数量 || '—'}`
        : op === '移动'
          ? join(f.数量, pair)
          : op === '查询'
            ? f.地点 || container(f.查询容器) || '个人库存'
            : f.槽位 || pair;
    e.text = join(f.物品, desc, f.结果, f.耗时);
    const label =
      {
        堆叠: '物品整理',
        移动: '物品整理',
        拆分: '物品整理',
        交互: '装备变更',
        存放: '物品存放',
        查询: '库存查询',
      }[op] || op;
    e.label = label;
    e.unit = '项';
    if (
      prev &&
      prev.grid === e.grid &&
      prev.label === label &&
      f.玩家 === prev.f.玩家 &&
      e.t - prev.t <= 30000
    )
      e.group = prev.group ??= `items:${prev.n}`;
    prev = e;
  }
}

export function assets(c) {
  inventory(c);
  const lists = new Map(),
    spawns = new Map(),
    platforms = new Map();
  let fetching = [],
    batch;
  for (const l of c.lines) {
    if (c.used.has(l.n)) continue;
    const { s, tag, t, n } = l;
    if (
      tag === 'OnRequestFetchVehicles' ||
      tag === 'Vehicle info request sent' ||
      tag === 'VehicleListQuery Future Resolved'
    ) {
      if (s.includes('Fetching player vehicle list')) fetching = [];
      const id = read(s, /vehicle info request \[([^\]]+)/i);
      if (tag === 'Vehicle info request sent' && id) lists.set(id, fetching);
      (lists.get(id) || fetching).push(l);
    } else if (tag === 'VehicleListQuery') {
      const id = read(s, /vehicle info request \[([^\]]+)/i),
        number = s.match(/Retrieved (\d+) entitlements out of (\d+)/i);
      const group = lists.get(id) || fetching,
        all = group.map((r) => r.s).join(' ');
      const count = number ? `${number[1]} / ${number[2]}` : '未记录';
      const e = c.add(
        l,
        'asop',
        '载具终端',
        '载具列表',
        `查询完成 · ${count}`,
        {
          玩家ID: read(s, /player (\d+)/),
          请求ID: id,
          返回: count,
          地点ID: read(all, /at location \[(\d+)/i),
          机库: read(all, /hangar \[([^\]]+)/i),
          结果: '已完成',
        },
        { mine: true },
      );
      for (const row of group) c.link(e, row);
      lists.delete(id);
      fetching = [];
    } else if (tag === 'Claim request sent') {
      const flag = read(s, /Expedited:\s*(\w+)/),
        exp = flag ? (/^(?:1|true)$/i.test(flag) ? '加急' : '非加急') : '未记录';
      c.add(
        l,
        'claim',
        '保险理赔',
        '保险索赔',
        `已申请 · ${exp}`,
        { 目标ID: field(s, 'entitlement'), 请求ID: field(s, 'request'), 加急: exp, 结果: '已申请' },
        { mine: true },
      );
    } else if (/SetVehicleSpawn(ing|ed)Informations/.test(tag)) {
      const id = read(s, /VehicleEntityId: \[(\d+)/) || read(s, /Entity id: (\d+)/),
        area = read(s, /LandingArea:\s*([^\[]+)/),
        done = tag.includes('Spawned');
      let e = spawns.get(id);
      if (!e || t - e.t > 120000 || e.f.状态 === '已生成' || (!done && e.f.有效准备行)) {
        e = c.add(l, 'spawn', '载具终端', '准备生成', '', { 实体ID: id, 状态: '准备中' }, { mine: true });
        spawns.set(id, e);
      }
      if (l.level === 'Error') {
        e.f.准备提示 = '生成位置为空';
        e.bad = true;
      } else e.f.有效准备行 = String(n);
      c.link(e, l);
      if (area) {
        e.f.地点 = area;
        // 英文客户端会将属主和机库类型写在同一时间戳的相邻两行。
        const next = c.lines[n - c.lines[0].n + 1];
        if (/(?:['’]s|的)$/i.test(area) && next?.t === t && !next.tag && !c.used.has(next.n)) {
          const suffix = next.s.match(/^\s*((?:Small|Medium|Large|Extra Large|XL) Hangar|(?:小型|中型|大型|超大型)机库)\s*(?:\[(\d+)\]\s*)?\[Team_GameServices\]\[ASOP\]\s*$/i);
          if (suffix) {
            e.f.地点 += ' ' + suffix[1];
            if (suffix[2]) e.f.机库ID = suffix[2];
            c.link(e, next);
          }
        }
      }
      if (done) {
        e.f.状态 = '已生成';
        e.f.车库号 = read(area, /(?:车库|机库|Garage|Hangar)\s*#?\s*(\d+)\b/i) || read(area, /^(\d+)$/);
        e.title = '载具已生成';
        e.bad = false;
        e.f.停靠ID = read(s, /LandingATCId: \[(\d+)/);
      }
      e.text = e.f.地点 || '尚未确认位置';
    } else if (tag === 'Loadout Save Entries') {
      const id = read(s, /of entity (\d+)/);
      batch = c.add(
        l,
        'loadout',
        '舰船改装',
        '保存改装',
        `实体 ${id}`,
        {
          实体ID: id,
          库存: read(s, /inventory (\S+)/),
          安装数量: read(s, /(\d+) attach/),
          拆卸数量: read(s, /(\d+) detach/),
        },
        { steps: [], mine: true },
      );
    } else if (batch && tag === 'Loadout Save Port Occupancy' && s.includes(batch.f.实体ID)) {
      c.link(batch, l);
      batch.f.核对实体数 = read(s, /returned (\d+)/);
    } else if (batch && /^\s*(Attach|Detach) EntityId\[/.test(s) && t - batch.t < 10000) {
      c.link(batch, l);
      if (s.includes('GraphOccupant')) continue;
      const part = field(s, 'EntityClass'),
        port = field(s, 'Port');
      const what = s.trimStart().startsWith('Attach') ? '安装' : '拆卸';
      batch.steps.push({ n, title: what, text: join(part || field(s, 'EntityId'), port) });
      batch.f.零件 = [batch.f.零件, part].filter(Boolean).join(' / ');
      batch.f.挂点 = [batch.f.挂点, port].filter(Boolean).join(' / ');
      if (/paint/i.test(part)) batch.f.涂装 = part;
      batch.text = batch.steps.map((a) => a.title + ' ' + a.text).join('，');
    } else if (tag.includes('FreightElevatorUIProvider::DumpKioskInformation')) {
      const kiosk = s.match(/\] (\S+?)\[(\d+)\] - Dumping/),
        state = field(s, 'PlatformState');
      c.add(l, 'kiosk', '机库与货梯', '货梯终端', join(state, kiosk?.[1]), {
        平台: kiosk?.[1],
        实体ID: kiosk?.[2],
        平台状态: state,
        终端状态: field(s, 'AuthorityState'),
        外部库存: field(s, 'ExternalInventoryId'),
      });
    } else if (tag.endsWith('AuthorityInitializationUpdate') && s.includes('bad state recovery')) {
      c.add(
        l,
        'recovery',
        ['机库与货梯', '错误与警告'],
        '货梯异常恢复',
        '终端进入恢复流程',
        { 实体ID: read(s, /Kiosk_\w+\[(\d+)/) },
        { bad: true },
      );
    } else if (
      /::(LowerLoadingPlatform|RaiseLoadingPlatform|CloseLoadingGate|OpenLoadingGate|OnLoadingPlatformStateChanged)$/.test(
        tag,
      )
    ) {
      const platform = read(s, /Loading Platform Manager ['\[]([^'\]]+)/),
        id = read(s, /' \[(\d+)\]/),
        state = read(s, /state changed to (\w+)/);
      const title =
        {
          LowerLoadingPlatform: '平台下降',
          RaiseLoadingPlatform: '平台上升',
          CloseLoadingGate: '关闭闸门',
          OpenLoadingGate: '打开闸门',
        }[tag.split('::').pop()] || '平台状态';
      const e = c.add(
        l,
        'platform',
        '机库与货梯',
        title,
        join(state, platform.replace(/^LoadingPlatformManager[_-]?/, '')),
        { 平台: platform, 平台ID: id, 平台状态: state || title },
        { label: '平台记录', unit: '条' },
      );
      const p = platforms.get(platform);
      if (platform && p && t - p.t < 30000 && (!id || !p.f.平台ID || id === p.f.平台ID))
        e.group = p.group ??= `platform:${p.n}`;
      platforms.set(platform, e);
    }
  }
}
