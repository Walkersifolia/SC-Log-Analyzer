import { icon, esc, button, fmt, markup, isCritical, criticalCategory } from './ui.js';
import { levelName, responsible } from './vehicles.js';
import { damageBatch } from './incidents.js';
const head = (text, key, extra = '') =>
  `<div class="section-title">${icon(key)}<h2>${text}</h2><span class="grow"></span>${extra}${button('hide', 'x', '', 'class="ghost" title="收起侧栏"')}</div>`;
const block = (name, svg, html, extra = '') =>
  `<div class="segment"><div class="heading"><h3>${icon(svg)}${esc(name)}</h3><span class="grow"></span>${extra}</div>${html}</div>`;
const fold = (key, name, svg, html, open = false) =>
  `<details class="segment fold" data-section="${key}"${open ? ' open' : ''}><summary>${icon(svg)}${esc(name)}<span class="grow"></span>${icon('down')}</summary>${html}</details>`;
const eventBtn = (e, body, attrs = 'class="jump"') =>
  `<button data-act="event" data-id="${esc(e.id)}" ${attrs}>${body}</button>`;
const kv = (key, value, k = '', words = []) =>
  `<div class="kv"><span>${esc(key)}</span>` +
  (k
    ? `<button class="value" data-act="addExact" title="按${esc(k)}精确筛选" data-key="${esc(k)}" data-val="${esc(value)}">${markup(value, words)}</button>`
    : `<span class="value">${markup(value, words)}</span>`) +
  `</div>`;
const metrics = (items) =>
  `<div class="stats">${items.map(([k, v]) => `<div><strong>${esc(v ?? '—')}</strong><small>${esc(k)}</small></div>`).join('')}</div>`;
function battle(f) {
  if (!Number(f.载具损毁) || f.本人击毁载具 == null) return '';
  return block('本人战果', 'target', metrics([
    ['击毁', f.本人击毁载具], ['仅击瘫', f.本人仅击瘫], ['载具损失', f.本人载具损失],
  ]) + `<details class="raw-fields" data-section="combat"><summary>战果明细</summary>
    ${kv('直接击毁', f.其中直接击毁)}${kv('瘫痪后击毁', f.其中瘫痪后击毁)}
    ${kv('角色击杀', f.击杀)}
    <p class="subtle">按载具去重。战果只计明确归属本人的战斗损毁；损失计本人驾驶或拥有的载具解体。角色击杀另计。</p></details>`);
}
function overview({ index, when, time }) {
  const { events, lines } = index;
  const stats = events.findLast((e) => e.kind === 'statistics');
  if (!stats) return head('会话概览', 'chart');
  const selected = events.filter((e) => e.meta.会话 === stats.meta.会话);
  const find = (kind) => selected.find((e) => e.kind === kind);
  const { f, begin, finish } = stats,
    show = (t) => time(t).slice(0, 8);
  const crash = find('crash'),
    exit = crash || find('quit');
  const range = Math.max(1, finish - begin + 1),
    bins = Array.from({ length: 48 }, () => []);
  for (const e of selected) {
    if (e.kind === 'statistics') continue;
    const slot = Math.min(47, Math.max(0, Math.floor(((e.t - begin) * 48) / range)));
    if (bins[slot]) bins[slot].push(e);
  }
  const max = Math.max(1, ...bins.map((b) => b.length));
  const bars = bins
    .map((bin) => {
      if (!bin.length) return '<button class="off" disabled></button>';
      const critical = bin.find(isCritical);
      const target = critical || bin[0];
      const color = critical
        ? 'critical'
        : bin.some((e) => e.bad)
          ? 'key'
          : bin.length > max / 3
            ? 'busy'
            : '';
      const hint = `${show(target.t)} · ${bin.length} 项` + (critical ? ` · 定位${critical.title}` : '');
      return eventBtn(
        target,
        '',
        `title="${esc(hint)}" aria-label="${esc(hint)}" style="height:${Math.max(6, Math.sqrt(bin.length / max) * 100)}%" class="${color}"`,
      );
    })
    .join('');
  const profiles = selected.filter((e) => e.kind === 'profile'),
    loads = selected.filter((e) => e.kind === 'load');
  const jump = (e, text) =>
    eventBtn(
      e,
      `<time>${show(e.t)}</time><span class="clip">${esc(text)}</span><span class="grow"></span>${icon('right')}`,
    );
  const overview = head('会话概览', 'chart', eventBtn(stats, '全部统计', 'class="ghost"'));
  const caption = find('start')?.text || '日志时间线';
  const summary = `<div class="segment"><div class="flex"><div class="big">${esc(f.日志覆盖)}</div><span class="grow"></span>${exit ? eventBtn(exit, esc(f.退出状态), `class="pill ${crash ? 'bad' : ''}" style="border:none;min-height:23px"`) : '<span class="subtle">未见退出标记</span>'}</div><div class="subtle">${esc(caption)}</div>
    <div class="plot" title="活动分布 · 点击定位">${bars}</div><div class="axis"><span>${show(begin)}</span><span>${show(finish)}</span></div>
    ${metrics([
      ['进入 PU', f['加入 PU']],
      ['加载', f.加载次数],
      ['截图', f.截图],
    ])}</div>`;
  const shard = selected.filter((e) => e.kind === 'pu').at(-1)?.f.Shard;
  const person = block(
    '角色与位置',
    'user',
    kv('角色', f.角色, f.角色 === '未记录' ? '' : '玩家') +
      kv('登录时间', stats.login ? show(stats.login) : '未记录') +
      kv('最近库存', f.最近库存, f.最近库存 === '未记录' ? '' : '地点') +
      (shard ? kv('分片', shard, 'Shard') : ''),
  );
  const performance = profiles.length
    ? block(
        '关卡性能',
        'health',
        profiles
          .slice(-4)
          .map(
            (e) =>
              `<div class="perf">${eventBtn(e, show(e.t), 'title="查看帧时分布"')}<span>${esc(e.f['整帧 FPS'] || '—')} FPS<b style="width:${Math.min(100, ((+e.f['整帧 FPS'] || 0) / Math.max(1, ...profiles.map((p) => +p.f['整帧 FPS'] || 0))) * 100)}%"></b></span><span>${esc(e.f.GPU耗时 || '—')}<b style="background:var(--plot-alt);width:${Math.min(100, (parseFloat(e.f.GPU耗时) || 0) * 2)}%"></b></span></div>`,
          )
          .join(''),
        '<small class="subtle">整帧 / GPU</small>',
      )
    : '';
  const jumps = block(
    '加载记录',
    'clock',
    loads.map((e) => jump(e, `${e.f.模式} · ${e.f.耗时}`)).join('') || '<small class="subtle">未记录</small>',
  );
  const hw = find('hardware');
  return (
    overview +
    summary +
    person +
    battle(f) +
    performance +
    jumps +
    (hw
      ? block(
          '运行环境',
          'cpu',
          kv('CPU', hw.f.CPU || '未记录') +
            kv('GPU', hw.f.GPU || '未记录') +
            kv('内存', hw.f.物理内存 || '未记录'),
          eventBtn(hw, '查看', 'class="ghost"'),
        )
      : '')
  );
}
function source(l, words) {
  const bad = l.badBytes.length ? `<p class="danger">异常字节位置：${l.badBytes.join('、')}</p>` : '';
  return `<div class="rawcopy"><button data-act="locate" data-n="${l.n}" title="跳至原文">L${l.n}　+${l.offset} B　↗</button>${bad}${markup(l.raw, words)}</div>`;
}
function hist(e) {
  if (!e.series) return '';
  return block(
    '帧时分布',
    'chart',
    Object.entries(e.series)
      .map(
        ([name, vals]) =>
          `<details ${name === '整帧' ? 'open' : ''}><summary>${name} · ${esc(e.f[name])}</summary>` +
          vals
            .map(
              ([k, v]) =>
                `<div class="bars"><span>${esc(k)}</span><i><b style="width:${Math.max(0, Math.min(100, v || 0))}%"></b></i><span>${v}%</span></div>`,
            )
            .join('') +
          '</details>',
      )
      .join(''),
  );
}
function historyRows(events, selected, time, count, describe) {
  const earlier = events.length - count;
  return (earlier > 0 ? button('more', 'up', `查看更早的 ${earlier} 条`, 'class="ghost"') : '') +
    events.slice(-count).map(x => {
      const current = x === selected, label = describe(x);
      const target = current ? `data-act="locate" data-n="${x.n}"` : `data-act="event" data-id="${esc(x.id)}"`;
      return `<button ${target} class="jump trail${current ? ' on' : ''}" title="${current ? '查看当前事件原文' : esc(label)}">
        <time>${time(x.t).slice(0, 8)}</time><span>${esc(label)}</span>${icon(current ? 'code' : 'right')}</button>`;
    }).join('');
}

function destination(f) {
  if (f.操作 === '丢弃') return '地面';
  if (f.装备槽) return f.槽位说明 || f.槽位 || f.装备槽;
  const target = f.目标容器;
  if (!target) return '';
  if (target.includes(':Location:')) return f.地点 ? `${f.地点}库存` : '地点库存';
  if (target.includes(':Container:')) return '容器（未记录名称）';
  if (target.includes(':ClientOnly:')) return '';
  return target;
}
function itemHistory(e, index, time, limit) {
  const operation = x => x.kind === 'pickup' || x.kind === 'drop' ||
    (x.kind === 'inventory' && x.f.操作 !== '查询');
  if (!operation(e)) return '';
  const { 物品ID: id, 物品类名: model, 玩家: player } = e.f;
  if (model?.includes(' / ')) return '<div class="segment subtle">批量操作，无法逐件确认去向。</div>';
  const identified = id && !/^0+$/.test(id);
  if (!identified && !model) return '';
  const rows = index.events.filter(x => x.meta.会话 === e.meta.会话 && operation(x));
  const sameItem = x => identified && x.f.物品ID === id && (!model || !x.f.物品类名 || x.f.物品类名 === model);
  const exact = rows.filter(sameItem);
  const linked = new Set(), slots = new Set();
  for (const x of exact.length ? exact : [e]) {
    if (x.dropLine) linked.add(x.dropLine);
    if (x.requestLine) linked.add(x.requestLine);
    if (x.fromSlotLine) slots.add(x.fromSlotLine);
    if (x.toSlotLine) slots.add(x.toSlotLine);
  }
  const rest = rows.filter(x => x !== e && !sameItem(x));
  const sameRequest = rest.filter(x => linked.has(x.n));
  const sameSlot = rest.filter(x => slots.has(x.n) && !linked.has(x.n));
  const similar = model ? rest.filter(x => !slots.has(x.n) && !linked.has(x.n) &&
    model === x.f.物品类名 && (!player || !x.f.玩家 || player === x.f.玩家)) : [];
  const describe = x => {
    const dest = destination(x.f);
    const status = x.f.结果 === '等待中' ? '未见回执' : x.f.结果;
    return [x.title + (dest ? ` → ${dest}` : ''), status].filter(Boolean).join(' · ');
  };
  let result = '';
  if (exact.length) {
    const confirmed = exact.filter(x => x.f.结果 === '成功')
      .sort((a, b) => a.resultAt - b.resultAt).at(-1);
    const latest = exact.at(-1);
    const dest = confirmed && ['交互', '存放', '移动', '丢弃'].includes(confirmed.f.操作) && destination(confirmed.f);
    const summary = dest ? `最后确认：${dest}（${time(confirmed.resultAt).slice(0, 8)}）`
      : confirmed ? `${confirmed.title}成功，未记录单件去向` : '没有可确认的去向';
    const note = latest.f.结果 !== '成功' && !latest.requestLine
      ? `<div class="subtle">最近一次${esc(latest.title)}${latest.f.结果 === '失败' ? '失败' : '未见成功回执'}，不能据此认定丢失。</div>` : '';
    result = fold('item', `物品去向 · ${exact.length} 条`, 'box',
      `<p class="trail-note">${esc(summary)}</p>${note}` + historyRows(exact, e, time, limit, describe), true);
  } else {
    result = '<div class="segment subtle">没有单件编号，不能确认这件物品之后的去向。</div>';
  }
  if (sameRequest.length) result += fold('drop', '同次丢弃操作', 'link',
    '<p class="subtle">按拖出时的库存格位关联，未将两条记录视为同一实体。</p>' +
    historyRows(sameRequest, e, time, limit, describe), true);
  if (sameSlot.length) result += fold('slot', `同格位线索 · ${sameSlot.length} 条`, 'link',
    '<p class="subtle">同一容器和格位、型号相同，但单件编号不一致或缺失，未合并去向。</p>' +
    historyRows(sameSlot, e, time, limit, describe));
  if (similar.length) {
    result += fold('similar', `同型号操作 · ${similar.length} 条`, 'stack',
      '<p class="subtle">仅型号相同，不能认定是同一件物品。</p>' +
      historyRows(similar, e, time, limit, describe), !identified && !sameSlot.length);
  }
  return result;
}

function shipHistory(e, index, time, limit) {
  if (!e.vehicleKey) return '';
  const rows = index.events.filter(x => x.vehicleKey === e.vehicleKey);
  if (rows.length < 2) return '';
  const describe = x => {
    const f = x.f;
    if (x.kind === 'destroy') return [f.损毁状态, f.原因说明].filter(Boolean).join(' · ');
    if (x.kind === 'death') return '同船角色死亡';
    if (x.kind === 'control') return (x.mine ? '本人' : '') + x.title;
    if (x.kind === 'arrive') return [x.title, f.归属].filter(Boolean).join(' · ');
    if (x.kind === 'loadout') return [x.title, f.安装数量 && `安装 ${f.安装数量}`, f.拆卸数量 && `拆卸 ${f.拆卸数量}`].filter(Boolean).join(' · ');
    return [x.title, f.目标 || f.地点 || f.原因说明 || f.量子状态].filter(Boolean).join(' · ');
  };
  const model = rows.find(x => x.f.名称)?.f.名称;
  return fold('ship', `载具历程 · ${rows.length} 条`, 'ship',
    (model ? `<p class="subtle">${esc(model)}</p>` : '') + historyRows(rows, e, time, limit, describe));
}

function cargoInfo(f) {
  return block('大宗货物', 'box',
    kv('交易结果', '已发出请求，未确认成交') +
    (f.数量 ? kv('请求数量', `${f.数量} ${f.单位 || '（单位未注明）'}`) : '') +
    (f.每SCU报价 ? kv('每 SCU 报价', f.每SCU报价) : '') +
    (f.货箱规格 ? kv('货箱规格', f.货箱规格) : '') +
    (f.自动装卸 ? kv('自动装卸', f.自动装卸) : ''));
}
function damageInfo(e, words, when) {
  const f = e.f,
    who = responsible(f);
  const title = f.名称 || f.英文名 || f.载具 || '未知载具';
  const english = f.名称 && f.英文名 ? `<span class="vehicle-en">${markup(f.英文名, words)}</span>` : '';
  const top = `<div class="flex"><span class="state">${markup(f.损毁状态, words)}</span><time class="subtle">${when(e.t)}</time></div>
    <div class="ship-title"><h2>${markup(title, words)}</h2>${english}</div>
    <p class="impact">${markup(f.损毁说明, words)}</p>`;
  const level = (k, v) =>
    v
      ? `<div class="kv"><span>${k}</span><button class="value" data-act="addExact" data-key="${k}" data-val="${esc(v)}">${levelName(v)}（${esc(v)}）</button></div>`
      : '';
  const facts =
    kv('损毁原因', f.原因说明 || '未记录', f.原因说明 ? '原因' : '', words) +
    kv(f.原因 === 'Collision' ? '日志归属' : '击毁来源', f.来源名称 || who || '未记录', f.来源名称 ? '来源名称' : who ? '责任来源' : '', words) +
    (f.来源类型 && f.来源类型 !== '未记录' ? kv('来源类型', f.来源类型, '来源类型', words) : '') +
    (f.事故类型 ? kv('事故类型', f.事故类型, '事故类型', words) : '') +
    (f.名称匹配 ? kv('名称匹配', f.名称匹配) : '') +
    (f.区域名称 ? kv('所在区域', f.区域名称, '区域名称', words) : '');
  const technical =
    (f.载具 ? kv('型号 ID', f.载具, '载具', words) : '') +
    (f.实体ID ? kv('实体 ID', f.实体ID, '实体ID', words) : '') +
    (f.区域 ? kv('原始区域', f.区域, '区域', words) : '') +
    (who ? kv('原始来源', who, '责任来源', words) : '') +
    level('前等级', f.前等级) +
    level('后等级', f.后等级) +
    ['原因', '所有者ID', '驾驶员ID', '责任人ID', '标志', '权限']
      .map((k) => (f[k] ? kv(k === '原因' ? '原因代码' : k, f[k], k, words) : ''))
      .join('') +
    kv('会话', e.meta.会话, '会话') +
    kv('行号', String(e.n), '行号');
  return {
    top,
    fields: block(
      '损毁详情',
      'list',
      facts + `<details class="raw-fields"><summary>日志字段</summary>${technical}</details>`,
    ),
  };
}
function incidentBlock(e, index, words, limit) {
  const report = e.incident;
  if (!report) return '';
  const batch = damageBatch(e);
  const outcome = e.f.战果 || index.byId.get(report.anchor)?.f.战果;
  const otherDeaths = batch?.deaths.filter((d) => d.anchor !== report.anchor) || [];
  const groupInfo = !batch ? '' : `<div class="damage-batch">
    <p>${esc(batch.overview)}</p>
    ${otherDeaths.slice(0, limit).map((d) => eventBtn(index.byId.get(d.id),
      `<span>同组关联：${esc(d.text)}</span>${icon('right')}`, 'class="batch-link" title="查看关联死亡记录"')).join('')}
    ${otherDeaths.length > limit ? button('more', 'down', `另有 ${otherDeaths.length - limit} 条关联记录`, 'class="ghost"') : ''}
    <details><summary>同组型号${batch.types ? ` · ${batch.types} 种` : ''}</summary><p>${esc(batch.models)}</p></details>
  </div>`;
  const links = report.links.slice(0, limit);
  const steps = links.map(({ id, ms, label, level }) => {
    const item = index.byId.get(id);
    if (!item) return '';
    const delta = (ms > 0 ? '+' : ms < 0 ? '−' : '') + (Math.abs(ms) / 1000).toFixed(3) + ' s';
    const anchor = id === report.anchor;
    return `<li class="${anchor ? 'origin' : ''}">
      <button data-act="incidentEvent" data-id="${esc(id)}" class="evidence" ${item === e ? 'aria-current="true" title="查看当前事件原文"' : 'title="跳转到该事件"'}>
        <time>${delta}</time><span>${markup(label, words)}<small>${esc(level)}${anchor ? ' · 时间基准' : ''}${item === e ? ' · 查看原文' : ''}</small></span>
      </button>
      ${button('locate', '', `L${item.n}`, `class="line-ref ghost" data-n="${item.n}" title="查看第 ${item.n} 行原文"`)}
    </li>`;
  }).join('');
  const more = report.links.length - links.length;
  return block('事故复盘', 'clock',
    `<div class="incident">${report.facts.map((v) => `<p>${markup(v, words)}</p>`).join('')}
      ${outcome ? `<p>${esc(outcome)}</p>` : ''}
      ${report.interval ? `<p>${esc(report.interval)}</p>` : ''}${groupInfo}
      ${report.hint ? `<p class="hypothesis"><b>可能原因</b>　${esc(report.hint)}</p>` : ''}
      <ol aria-label="事故经过">${steps}</ol>
      ${more > 0 ? button('more', 'down', `另有 ${more} 条记录`, 'class="ghost"') : ''}
    </div>`,
    button('incidentCopy', 'copy', '复制事故摘要', `title="${batch ? '复制本次事故和同组统计（已脱敏）' : '复制本次事故经过（已脱敏）'}"`),
  );
}
export function showDetails(el, info) {
  const { index, chosen: e, raw, words, when, time, limit, send, inContext, selectedGroup } = info;
  el.classList.toggle('critical', raw ? !!index.sources.get(raw.n)?.some(isCritical) : isCritical(e));
  const overviewBtn = button('overview', 'chart', '', 'class="ghost" title="会话概览"');
  if (raw) {
    const links = index.sources.get(raw.n) || [];
    el.innerHTML =
      head('原始日志', 'code', overviewBtn) +
      block(
        `行 ${raw.n}`,
        'file',
        source(raw, words) +
          `<div class="actrow">${button('copyRaw', 'copy', '复制原文', `data-n="${raw.n}"`)}${links.length ? button('source', 'link', '定位事件', `data-n="${raw.n}"`) : ''}</div>`,
      ) +
      block(
        '行信息',
        'list',
        kv('时间', when(raw.t)) +
          kv('字节偏移', raw.offset) +
          kv('时间戳', raw.stamped ? '原行' : '沿用上条时间') +
          kv('事件标签', raw.tag || '无'),
      );
    return;
  }
  if (!e) {
    el.innerHTML = overview(info);
    return;
  }
  const group = index.groups.get(e.group);
  const damage = e.kind === 'destroy' ? damageInfo(e, words, when) : null;
  const intro =
    damage?.top ||
    `<div class="flex"><h2 class="event-title${e.bad ? ' danger' : ''}">${markup(e.title, words)}</h2></div><time class="subtle">${when(e.t)}</time><p class="bodycopy">${markup(e.text, words)}</p>`;
  const caption = `<div class="segment">${damage ? '' : `<div class="tagline">${e.cats.map((cat) => button('cat', '', cat, `data-cat="${esc(cat)}"${criticalCategory(cat) ? ' class="critical"' : ''}`)).join('')}</div>`}${intro}
    <div class="actrow">${inContext ? button('return', 'back', '返回事件') : button('context', 'clock', '看上下文')}${button('locate', 'code', '原文', `data-n="${e.n}"`)}${button('copyOne', 'copy', '复制', 'title="复制当前事件"')}</div></div>`;
  const relatedLimit = Math.ceil(limit / 2);
  let extra = e.kind === 'commodity' ? cargoInfo(e.f) : itemHistory(e, index, time, relatedLimit);
  if (e.kind === 'shot') {
    extra = '<div id="preview">正在查找图片…</div>';
    send('image', { action: 'preview', path: e.f.路径 });
  }
  if (e.kind === 'statistics') {
    extra = battle(e.f) + block(
      '会话区间',
      'clock',
      kv('开始', when(e.begin)) +
        kv('结束', when(e.finish)) +
        kv('登录', when(e.login)) +
        e.periods
          .map(([s, t, closed], i) =>
            kv(`PU ${i + 1}`, `${time(s)} — ${time(t)}` + (closed ? '' : '（至末行）')),
          )
          .join(''),
    );
  }
  const fields = damage
    ? ''
    : Object.entries(e.f)
        .filter(([k]) => !k.endsWith('帧时') && !(k === '区域名称' && e.f.所在载具))
        .map(([k, v]) => kv(k, v, k, words))
        .join('');
  const data =
    damage?.fields ||
    fold('fields', '详细字段', 'list', fields + kv('会话', e.meta.会话, '会话') + kv('行号', String(e.n), '行号'));
  const jump = (x, why = '') =>
    eventBtn(
      x,
      `<time>${time(x.t).slice(0, x.kind === 'destroy' ? 12 : 8)}</time><span class="clip">${esc(x.kind === 'destroy' ? `${x.f.名称 || x.f.英文名 || x.f.载具 || '未知载具'} · ${x.f.损毁状态}` : x.title + ' · ' + x.text)}</span>${why ? `<small style="flex:none">${why}</small>` : ''}`,
      `class="jump${isCritical(x) ? ' critical' : ''}${x === e ? ' on' : ''}" title="${x === e ? '查看当前事件原文' : esc(x.text)}"`,
    );
  const stages =
    e.kind === 'load' && e.steps?.length
      ? block(
          '加载阶段 · 不累加',
          'clock',
          e.steps
            .slice(0, limit)
            .map(
              (s) =>
                `<button data-act="locate" data-n="${s.n}" class="jump" title="${esc(s.title)}"><span class="clip">${markup(s.displayTitle || s.title, words)}</span><span class="grow"></span><small style="flex:none">${esc(s.text)}</small></button>`,
            )
            .join('') + (e.steps.length > limit ? button('more', 'down', '显示更多', 'class="ghost"') : ''),
        )
      : '';
  const related =
    group.length > 1
      ? fold('related',
          `同组记录 · ${group.length}`,
          'stack',
          group
            .slice(0, relatedLimit)
            .map((x) => jump(x))
            .join('') + (group.length > relatedLimit ? button('more', 'down', '显示更多', 'class="ghost"') : ''),
          selectedGroup,
        )
      : '';
  const others = !e.vehicleKey && e.f.实体ID ? index.events
    .filter(
      (x) => x.group !== e.group && x.meta.会话 === e.meta.会话 && e.f.实体ID && x.f.实体ID === e.f.实体ID,
    )
    .sort((a, b) => Math.abs(e.t - a.t) - Math.abs(e.t - b.t)) : [];
  const entity = others.length
    ? block(
        '同一实体',
        'link',
        others
          .slice(0, 8)
          .map((x) => jump(x))
          .join(''),
      )
    : '';
  const lines = e.lines.map((n) => index.lines[n - 1]);
  if (words.length)
    lines.sort(
      (a, b) =>
        Number(words.some((w) => b.raw.toLowerCase().includes(w.toLowerCase()))) -
        Number(words.some((w) => a.raw.toLowerCase().includes(w.toLowerCase()))),
    );
  const rawBlock = fold('source',
    `来源原文 · ${fmt(lines.length)} 行`,
    'code',
    lines
      .slice(0, limit)
      .map((l) => source(l, words))
      .join('') + (lines.length > limit ? button('more', 'down', '显示更多', 'class="ghost"') : ''),
  );
  el.innerHTML =
    head(damage ? '载具损毁' : '事件详情', damage ? 'burst' : 'file', overviewBtn) +
    caption +
    incidentBlock(e, index, words, limit) +
    extra +
    shipHistory(e, index, time, relatedLimit) +
    hist(e) +
    stages +
    related +
    entity +
    data +
    rawBlock;
}
