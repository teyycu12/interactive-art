/**
 * 手機端雙語（public/controller/i18n*.js）。
 *
 * 翻譯層是「查表」：畫面上的中文查不到對照就原樣顯示，不會報錯 —— 所以漏翻只會在
 * 英文模式下默默露出一句中文。這裡把手機端寫死的中文都拿去查一次，新增文字時忘了補英文會在這裡紅。
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { EN } from '../public/controller/i18n-en.js';
import { makeTranslator } from '../public/controller/i18n-core.js';

const tr = makeTranslator(EN);
const read = (p) => fs.readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const HAN = /[一-鿿]/;

/**
 * 不用單獨翻的：
 * - 語言切換鈕本身（中／語言 Language，在 [data-no-i18n] 裡）
 * - 黏在別的句子裡的片段，整句已經有句型對照：「或」「，差一點」「你：」
 */
const ALLOW = new Set(['中', '語言 Language', '或', '，差一點', '你：']);

/** JS 裡的單引號／雙引號字串（不含 ${} 的樣板），先拿掉註解 */
function jsStrings(src) {
  const noComments = src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:'"`\\])\/\/[^\n]*/g, '$1');
  const out = new Set();
  for (const m of noComments.matchAll(/'((?:[^'\\\n]|\\.)*)'|"((?:[^"\\\n]|\\.)*)"/g)) {
    const s = m[1] ?? m[2];
    if (HAN.test(s)) out.add(s);
  }
  return out;
}

/** HTML 標籤之間的字與 placeholder／aria-label／title／alt（拿掉註解與 script） */
function htmlStrings(src) {
  const clean = src.replace(/<!--[\s\S]*?-->/g, '').replace(/<script[\s\S]*?<\/script>/g, '');
  const out = new Set();
  for (const m of clean.matchAll(/>([^<]+)</g)) {
    const s = m[1].replace(/\s+/g, ' ').trim();
    if (HAN.test(s)) out.add(s);
  }
  for (const m of clean.matchAll(/(?:placeholder|aria-label|title|alt)="([^"]*)"/g)) {
    if (HAN.test(m[1])) out.add(m[1]);
  }
  return out;
}

describe('對照表涵蓋手機端寫死的中文', () => {
  test('index.html 的文字與屬性都有英文', () => {
    const missing = [...htmlStrings(read('public/controller/index.html'))].filter((s) => !ALLOW.has(s) && tr(s) === null);
    assert.deepEqual(missing, []);
  });

  test('app.js 的固定字串都有英文', () => {
    const missing = [...jsStrings(read('public/controller/app.js'))].filter((s) => !ALLOW.has(s) && tr(s) === null);
    assert.deepEqual(missing, []);
  });

  test('任務名稱、動物、顏色、表情都有英文（伺服器會把它們組進手機上的句子）', async () => {
    const { MISSION_TYPES } = await import('../shared/protocol.js');
    const { PERSONA_TYPES } = await import('../shared/persona.js');
    const { COLOR_FAMILIES } = await import('../shared/colorFamily.js');
    const labels = [
      ...Object.values(MISSION_TYPES).flatMap((m) => [m.label, m.desc].filter(Boolean)),
      ...Object.values(PERSONA_TYPES).flatMap((p) => [p.name, p.style]),
      ...COLOR_FAMILIES.map((f) => f.label),
    ].filter((s) => typeof s === 'string' && HAN.test(s));
    assert.deepEqual(labels.filter((s) => tr(s) === null), []);
  });
});

describe('句型', () => {
  test('帶數字的句子', () => {
    assert.equal(tr('排隊中，前面還有 3 人'), 'In line — 3 ahead of you');
    assert.equal(tr('目前 120 分，第 2 名'), '120 pts · rank #2');
  });

  test('話題桌：「你」跟別人的名字用不同的英文文法', () => {
    assert.equal(tr('你的早餐通常吃什麼？'), 'What do you usually have for breakfast?');
    assert.equal(tr('小美的早餐通常吃什麼？'), 'What does 小美 usually have for breakfast?');
  });

  test('變數本身也會翻：任務名稱、動物、顏色', () => {
    assert.equal(tr('找跟你不同類的人配對（依進場人格類型）'), 'Pair with someone of a different type (by personality type)');
    assert.equal(tr('🐯 你是老虎（支配型）'), '🐯 You are a Tiger (Driver)');
    assert.equal(tr('🔴🔵 找身上有紅色或藍色的人'), '🔴🔵 Find someone wearing Red or Blue');
  });

  test('用頓號、「・」接起來的清單拆開各自翻', () => {
    assert.equal(tr('老虎・支配型'), 'Tiger · Driver');
    assert.equal(tr('2 個任務：找特定顏色的人配對・兩人解碼'), '2 missions: Pair with someone wearing a color · Decode in pairs');
  });

  test('進場問卷的結果整句都是英文（不能被解碼的「你是{0}」搶先套成半句中文）', async () => {
    const { PERSONA_RESULTS } = await import('../shared/persona.js');
    for (const r of PERSONA_RESULTS) {
      for (const s of [`你是${r.name}（${r.style}）`, `${r.emoji} 你是${r.name}（${r.style}）`,
        `${r.emoji} 你是${r.name}（${r.style}）：${r.strengths}`, `${r.emoji} ${r.name}`, r.strengths]) {
        const out = tr(s);
        assert.ok(out !== null && !HAN.test(out), `${s} → ${out}`);
      }
    }
    assert.equal(tr('你是變色龍（綜合型）'), 'You are a Chameleon (Adaptive)');
    assert.equal(tr('🐯 老虎'), '🐯 Tiger');
  });

  test('「…的人」只在前半翻得出來時套用，不會剩下半句中文', () => {
    assert.equal(tr('會游泳的人'), 'Can swim');
    assert.equal(tr('某某某的人'), null);
  });

  test('confirm 裡刻意的換行保留', () => {
    assert.equal(tr('把他最近的這則訊息檢舉給主辦方？\n「哈囉」'), 'Report their latest message to the organizers?\n"哈囉"');
  });

  test('查不到的（主持人自己打的題目、名字）回 null，畫面照原文', () => {
    assert.equal(tr('科技系的全名總共有幾個字？'), null);
    assert.equal(tr('Amy'), null);
  });
});
