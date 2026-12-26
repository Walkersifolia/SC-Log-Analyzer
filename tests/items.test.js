import test from 'node:test';
import assert from 'node:assert/strict';
import rows from '../src/items-data.js';
import { itemCount, itemName, labelItems } from '../src/item-names.js';

test('离线物品表只含精确别名与名称，不带描述、路径、实例号或私有文本', () => {
  const seen = new Set();
  assert(itemCount > 9000);
  for (const [keys, zh, en] of rows) {
    assert.match(zh, /\p{Script=Han}/u);
    for (const text of [zh, en]) {
      assert(text.length <= 120);
      assert.doesNotMatch(text, /[\r\n<>@\\]|https?:|^\d{3}\s+[-－]\s+|\d{10,}|\bLOC_(?:EMPTY|PLACEHOLDER)\b/i);
    }
    for (const key of keys.split(' ')) {
      assert.match(key, /^@?[\w-]+$/);
      assert.doesNotMatch(key, /\d{10,}|_(?:short|desc|description)$/);
      assert(!seen.has(key));
      seen.add(key);
    }
  }
});

test('DataCore 关联各型装备、武器、瓶装消耗品、涂装与舰载组件，不猜相似型号', () => {
  assert.deepEqual(itemName('crlf_medgun_vial_01'), { zh: '医护宝药瓶', en: 'ParaMed Refill' });
  assert.deepEqual(itemName('CRLF_Medgun_Vial_01_998877665544'), itemName('@item_Namecrlf_medgun_01_mag'));
  assert.match(itemName('EntityClassDefinition.HRST_LaserBeam_Bespoke').en, /Exodus-10/);
  assert.match(itemName('Paint_Atlas_White_Grey_Camo').zh, /冰暴/);
  assert.match(itemName('BEHR_LaserCannon_SF7E_Barrel_S7').zh, /炮管/);
  assert.match(itemName('JDRV_TARS_S01_Explorer_SCItem').en, /Explorer/);
  assert.equal(itemName('Drink_bottle_cruz_01_lux_a').en, 'CRUZ Lux');
  assert.doesNotMatch(itemName('Drink_bottle_cruz_01_lux_a').zh, /HEI|NDR/);
  for (const id of ['invalid_blue_white', 'crlf_medgun_vial_01_02', 'Any_tractorbeam', 'unknown', '', null])
    assert.equal(itemName(id), undefined);
});

test('物品翻译保留原始字段，支持改装步骤、目标物品、武器、商品及不同名称排序', () => {
  const id = 'crlf_medgun_vial_01', part = 'KLWE_MassDriver_S10';
  const entries = [
    { f: { 物品类名: id, 物品: id, 目标物品: 'volt_rifle_energy_01_mag' }, text: `${id} · 存放` },
    { f: { 商品: id }, text: `商店 · ${id} ×2`, summary: `购买 · ${id}` },
    { f: { 零件: `${part} / Unknown_Foo / ${part}` }, text: `安装 ${part}，拆卸 Unknown_Foo`, steps: [{ title: '安装', text: `${part} · right` }] },
    { f: { 武器: part }, text: `模拟角色 · ${part}` },
    { f: { 玩家: id }, text: `加入 · ${id}` },
  ];
  labelItems(entries);
  const [a, b, c, d, untouched] = entries;
  assert.equal(a.f.物品类名, id);
  assert.equal(a.f.物品, '医护宝药瓶');
  assert.match(a.f.目标物品英文名, /Parallax/);
  assert.equal(a.f.目标物品原名, 'volt_rifle_energy_01_mag');
  assert.equal(b.f.商品原名, id);
  assert.match(b.summary, /医护宝药瓶/);
  assert.match(c.f.零件, /^毁灭者.* \/ Unknown_Foo \/ 毁灭者/);
  assert.equal(c.f.零件原名, `${part} / Unknown_Foo / ${part}`);
  assert.match(c.steps[0].text, /毁灭者/);
  assert.equal(d.f.原始武器, part);
  assert.match(d.text, /毁灭者/);
  assert.equal(untouched.text, `加入 · ${id}`);
  const first = structuredClone(entries);
  labelItems(entries);
  assert.deepEqual(entries, first);
});
