import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('手機上的重畫原因與後端的修正指令一致（對不上時重畫不帶原因，等於再擲一次骰子）', () => {
  const phone = [...read('public/controller/index.html').matchAll(/data-issue="(\w+)"/g)].map((m) => m[1]);
  const py = read('backend/avatar_quality.py');
  const block = py.slice(py.indexOf('REDRAW_CORRECTIONS = {'), py.indexOf('def correction_for_issue'));
  const server = [...block.matchAll(/^ {4}"(\w+)":/gm)].map((m) => m[1]);
  assert.ok(server.length > 0, '應該讀得到後端的原因清單');
  assert.deepEqual(phone.sort(), server.sort());
  // 失敗頁那顆按鈕寫死的原因也要在清單裡
  const used = [...read('public/controller/app.js').matchAll(/redrawCharacter\('(\w+)'\)/g)].map((m) => m[1]);
  assert.ok(used.length > 0);
  for (const issue of used) assert.ok(server.includes(issue), issue);
});
