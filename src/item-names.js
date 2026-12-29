import rows from './items-data.js';

export const itemCount = rows.length;
const byId = new Map();
const captions = new Map();
for (const [ids, zh, en] of rows) {
  const names = { zh, en };
  for (const id of ids.split(' ')) byId.set(id, names);
  if (en) {
    const key = en.toLowerCase();
    captions.set(key, !captions.has(key) || captions.get(key) === zh ? zh : null);
  }
}

export const itemDisplayName = (s) => captions.get(s.trim().toLowerCase());

// 这两个类在当前数据中只有占位键，不借用其他炮型的商品名。
function classLabel(key) {
  const size = key.match(/^vncl_gen2_plasmacannon_s([24])$/)?.[1];
  if (size) return { zh: `剜度 第二代 S${size} 等离子炮（按类名）`, en: `VNCL Gen2 Plasma Cannon S${size}` };
}

export function itemName(id) {
  if (typeof id !== 'string' || !id || id.length > 220) return;
  const key = id.trim().toLowerCase().replace(/^entityclassdefinition\./, '');
  // Long, decimal suffixes are runtime instances. Never strip item variants like _01_03_01.
  const base = key.replace(/_\d{10,}$/, '');
  return byId.get(key) || byId.get('@' + key) || byId.get(base) || classLabel(base);
}

const fields = [
  ['物品', '物品类名'], ['商品', '商品原名'], ['武器', '原始武器'], ['目标物品', '目标物品原名'],
  ['所属武器', '所属武器原名'], ['组件', '组件原名'], ['涂装', '涂装原名'], ['零件', '零件原名'],
];

// Translate only the recognized structured values, never free text, names or raw lines.
// The callback form of replace keeps the translation literal even if it contains a '$'.
function replaceLabels(text, labels) {
  return text.replace(/@?[\w.-]+/g, (token) => labels.get(token) ?? token);
}

export function labelItems(events) {
  for (const e of events) {
    if (e.kind === 'commodity') continue; // 货物按资源 GUID 查表，不以显示名反查物品类。
    const f = e.f;
    if (!f || !(f.物品类名 || f.物品 || f.商品 || f.武器 || f.目标物品 || f.零件 || f.组件 || f.所属武器 || f.涂装)) continue;
    const labels = new Map();
    for (const [field, original] of fields) {
      const raw = f[original] || f[field];
      if (typeof raw !== 'string' || !raw) continue;
      const parts = field === '零件' || field === '物品' ? raw.split(' / ') : [raw];
      const translated = parts.map(itemName);
      if (!translated.some(Boolean)) continue;
      for (const [i, name] of translated.entries()) if (name) labels.set(parts[i], name.zh);
      f[original] = raw;
      f[field] = translated.map((name, i) => name?.zh ?? parts[i]).join(' / ');
      const en = [...new Set(translated.map((name) => name?.en).filter(Boolean))];
      if (en.length) f[field + '英文名'] = en.join(' / ');
    }
    if (!labels.size) continue;
    if (e.text) e.text = replaceLabels(e.text, labels);
    if (e.summary) e.summary = replaceLabels(e.summary, labels);
    for (const step of e.steps ?? []) if (step.text) step.text = replaceLabels(step.text, labels);
  }
}
