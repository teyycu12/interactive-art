import { test } from 'node:test';
import assert from 'node:assert/strict';

import { AwardCeremony, AWARD_MAX } from '../server/awards.js';

const row = (id, score, rank) => ({ id, name: id.toUpperCase(), score, rank });

test('同分同名次站在一起：1、1、3 → 兩個人在第 1 名的台子、沒有第 2 名', () => {
  const a = new AwardCeremony();
  const r = a.start([row('a', 30, 1), row('b', 30, 1), row('c', 20, 3), row('d', 10, 4)]);
  assert.ok(r.ok);
  const v = a.view();
  assert.equal(v.phase, 'show');
  assert.deepEqual(v.winners.map((w) => [w.id, w.place, w.rank]), [['a', 1, 1], ['b', 1, 1], ['c', 3, 3]]);
  a.finish();
  assert.deepEqual(a.view().crowns, [{ id: 'a', place: 1 }, { id: 'b', place: 1 }, { id: 'c', place: 3 }]);
});

test('第 3 名同分的也全部上台；台子擠不下時整組不上，第一名那組一定上', () => {
  const a = new AwardCeremony();
  a.start([row('a', 9, 1), row('b', 8, 2), row('c', 7, 3), row('d', 7, 3)]);
  assert.deepEqual(a.view().winners.map((w) => w.id), ['a', 'b', 'c', 'd']);

  const many = (prefix, n, score, rank) => Array.from({ length: n }, (_, i) => row(`${prefix}${i}`, score, rank));
  a.start([row('a', 9, 1), ...many('t', AWARD_MAX, 5, 2)]);
  assert.deepEqual(a.view().winners.map((w) => w.id), ['a'], '第 2 名那組放不下就整組不上，不會一組裡有人上有人沒上');
  a.start(many('x', AWARD_MAX + 2, 5, 1));
  assert.equal(a.view().winners.length, AWARD_MAX + 2);
});

test('沒有人得分不能頒獎；只有兩個人得分就只上兩個人', () => {
  const a = new AwardCeremony();
  assert.equal(a.start([]).ok, false);
  assert.equal(a.start([row('a', 0, 1)]).ok, false);
  assert.equal(a.view().phase, 'off');
  a.start([row('a', 5, 1), row('b', 3, 2), row('z', 0, 3)]);
  assert.deepEqual(a.view().winners.map((w) => w.id), ['a', 'b']);
});

test('結束頒獎：台上的人戴上皇冠；重新頒獎換掉舊的皇冠', () => {
  const a = new AwardCeremony();
  assert.equal(a.finish().ok, false, '沒在頒獎時不能結束');
  a.start([row('a', 9, 1), row('b', 5, 2)]);
  assert.ok(a.finish().ok);
  assert.deepEqual(a.view(), { phase: 'off', winners: [], crowns: [{ id: 'a', place: 1 }, { id: 'b', place: 2 }] });
  // 頒獎進行中，舊皇冠還戴著；結束才換
  a.start([row('c', 12, 1)]);
  assert.equal(a.view().crowns.length, 2);
  a.finish();
  assert.deepEqual(a.view().crowns, [{ id: 'c', place: 1 }]);
});

test('拿掉皇冠；存檔只留皇冠，重開後頒獎台不會又蓋回大螢幕', () => {
  const a = new AwardCeremony();
  a.start([row('a', 9, 1)]);
  a.finish();
  a.start([row('b', 9, 1)]);
  const restored = new AwardCeremony().hydrate(JSON.parse(JSON.stringify(a.export())));
  assert.equal(restored.view().phase, 'off');
  assert.deepEqual(restored.view().crowns, [{ id: 'a', place: 1 }]);
  a.clear();
  assert.deepEqual(a.view(), { phase: 'off', winners: [], crowns: [] });
  // 壞掉的存檔不會讓伺服器起不來
  assert.deepEqual(new AwardCeremony().hydrate({ crowns: [{ id: 1, place: 1 }, { id: 'x', place: 9 }, null] }).crowns, []);
  assert.deepEqual(new AwardCeremony().hydrate(null).crowns, []);
});
