import test from 'node:test';
import assert from 'node:assert/strict';
import { autoCheckDue, releaseLines } from '../src/updates.js';

test('自动检查需要明确启用，24 小时内不重复尝试', () => {
  const day = 86400000;
  for (const prefs of [null, {}, { enabled: 'true' }, { enabled: false }])
    assert.equal(autoCheckDue(prefs, day), false);
  assert.equal(autoCheckDue({ enabled: true }, day), true);
  const prefs = { enabled: true, lastAttempt: day };
  assert.equal(autoCheckDue(prefs, 2 * day - 1), false);
  assert.equal(autoCheckDue(prefs, 2 * day), true);
});

test('发布说明只输出文本段落，区分空说明与网络受限，并限制长度', () => {
  const result = releaseLines('## 版本摘要\r\n- **改进** `UI`\n![预览](https://invalid.example/p.png)\n<img src=x>');
  assert.deepEqual(result, [
    { tag: 'h4', text: '版本摘要' }, { tag: 'p', text: '•  改进 UI' },
    { tag: 'p', text: '预览' }, { tag: 'p', text: '<img src=x>' },
  ]);
  assert.match(releaseLines(null)[0].text, /未能加载/);
  assert.match(releaseLines('')[0].text, /未填写/);
  assert.match(releaseLines('x'.repeat(13000)).at(-1).text, /继续阅读/);
});
