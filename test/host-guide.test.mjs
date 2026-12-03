/**
 * 操作引導（public/host/guide.js）指的按鈕都還在。
 *
 * 引導裡寫的是選擇器字串。有人改了按鈕的 id 或 class，引導不會報錯 ——
 * 那一步只會默默變成「說明框置中、沒有聚光燈」，主持人看著一段話卻找不到它在講哪顆按鈕。
 * 這裡把每個寫死的選擇器拿去對 index.html。函式型的目標（找動態產生的列）在瀏覽器裡才驗得到。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { GUIDES } from '../public/host/guide.js';

const html = fs.readFileSync(new URL('../public/host/index.html', import.meta.url), 'utf8');

/** 選擇器裡最後一段（「.tabs」「#btn-photo」「[data-rs-add="quizrun"]」）在 HTML 裡找不找得到 */
function foundInHtml(selector) {
  const last = selector.trim().split(/\s+/).at(-1);
  if (last.startsWith('#')) return html.includes(`id="${last.slice(1)}"`);
  if (last.startsWith('.')) {
    const cls = last.slice(1);
    return new RegExp(`class="[^"]*\\b${cls}\\b[^"]*"`).test(html);
  }
  const attr = /^\[([\w-]+)="([^"]+)"\]$/.exec(last);
  if (attr) return html.includes(`${attr[1]}="${attr[2]}"`);
  return false;
}

test('每一步寫死的目標都在主辦端頁面裡', () => {
  const missing = [];
  for (const g of GUIDES) {
    for (const s of g.steps) {
      // #guide-fab 是 guide.js 自己建立的，不在 HTML 裡
      if (typeof s.target !== 'string' || s.target === '#guide-fab') continue;
      if (!foundInHtml(s.target)) missing.push(`${g.title}「${s.title}」→ ${s.target}`);
    }
  }
  assert.deepEqual(missing, []);
});

test('要切換的分頁與玩法都存在', () => {
  for (const g of GUIDES) {
    for (const s of g.steps) {
      if (s.tab) assert.ok(html.includes(`id="tab-${s.tab}"`), `${g.title}：沒有分頁 ${s.tab}`);
      if (s.act) assert.ok(html.includes(`data-act="${s.act}"`), `${g.title}：沒有玩法 ${s.act}`);
    }
  }
});

test('每個主題都有標題、說明，且限定在某個畫面', () => {
  const ids = new Set();
  for (const g of GUIDES) {
    assert.ok(!ids.has(g.id), `主題 id 重複：${g.id}`);
    ids.add(g.id);
    assert.ok(['events', 'setup', 'console'].includes(g.screen), `${g.id} 的 screen 不認得`);
    assert.ok(g.steps.length > 0 && g.steps.every((s) => s.title && s.body), `${g.id} 有空白的步驟`);
  }
  // 第一次進控制台的提示會開這一個
  assert.ok(GUIDES.some((g) => g.id === 'tour' && g.screen === 'console'));
});

test('引導文字不用「素體換裝」「自己換裝」這類舊稱', () => {
  const text = GUIDES.flatMap((g) => [g.title, g.desc, ...g.steps.flatMap((s) => [s.title, s.body])]).join('\n');
  assert.doesNotMatch(text, /素體換裝|自己換裝/);
});
