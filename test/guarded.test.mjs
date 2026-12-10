/**
 * guarded()：單一訊息處理丟例外時，不能一路丟到 uncaughtException 讓全場斷線。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { guarded } from '../server/guarded.js';

test('處理函式丟例外：不往外丟，記一行含說明與堆疊', () => {
  const lines = [];
  const h = guarded(
    (msg) => { void msg.payload.missing.field; },
    (_e, [msg]) => `type=${msg.type}`,
    { log: (l) => lines.push(l) },
  );
  assert.doesNotThrow(() => h({ type: 'boom', payload: {} }));
  assert.equal(lines.length, 1);
  assert.match(lines[0], /type=boom/);
  assert.match(lines[0], /TypeError/);
});

test('正常的處理函式照常執行、收到全部參數', () => {
  let got = null;
  const h = guarded((a, b) => { got = [a, b]; }, () => '');
  h(1, 2);
  assert.deepEqual(got, [1, 2]);
});

test('同一個錯誤 10 秒內重複：只印第一次的堆疊', () => {
  const lines = [];
  let t = 0;
  const h = guarded(() => { throw new Error('same'); }, () => 'x', { log: (l) => lines.push(l), now: () => t });
  h(); t = 5_000; h(); t = 20_000; h();
  assert.equal(lines.filter((l) => l.includes('Error: same')).length, 2);
  assert.equal(lines.filter((l) => l.includes('重複錯誤')).length, 1);
});

test('說明函式本身壞掉也不能丟出去', () => {
  const h = guarded(() => { throw new Error('a'); }, () => { throw new Error('b'); }, { log: () => {} });
  assert.doesNotThrow(() => h());
});

test('index.js 的 ws message 處理有套上 guarded', () => {
  const src = fs.readFileSync(new URL('../server/index.js', import.meta.url), 'utf8');
  assert.match(src, /ws\.on\('message', guarded\(/);
});
