/**
 * 手機端雙語（2026-12-07）：中文／English，第一頁右上角切換。
 *
 * ── 為什麼是「翻譯層」，不是把每一句改成 t('key') ──────────────────
 * 手機端的字散在 app.js 四千多行、index.html、伺服器送來的任務名稱與賓果格子裡，
 * 而 app.js 是組員最常同時在改的檔案。逐句改寫等於每次合併都撞衝突，也很容易改壞流程。
 *
 * 所以這裡反過來做：畫面照舊用中文寫，這一層盯著 DOM（MutationObserver），
 * 文字一出現就查對照表換成英文。對照表兩種：
 *   - exact：整段文字完全相同才換（按鈕、標題、提示）
 *   - patterns：帶變數的句子（「前面還有 3 人」），{0}{1} 是變數；變數本身若也在對照表裡
 *     （任務名稱、顏色、動物）會一起翻。英文可以給第三欄：變數是「你」時用的句子
 *     （話題桌的「{who}的早餐…」會換成「你」或對方名字，英文文法兩種不一樣）
 *
 * 查不到的字**原樣留著**（多半是主持人自己打的題目、參與者的名字與訊息），不會出錯。
 *
 * ── 會被翻的與不會被翻的 ──────────────────────────────────────────
 *   - 文字節點、placeholder／aria-label／title／alt、document.title、alert／confirm
 *   - [data-no-i18n] 底下一律不碰：參與者的名字、私訊內容、語言切換鈕本身
 *   - canvas 上畫的字（紀念卡）不在 DOM 裡，那邊直接呼叫 t()
 *
 * 新增手機端的字時：在 i18n-en.js 補一句英文。漏了不會壞，只是英文模式會看到中文。
 * test/i18n.test.mjs 會檢查 app.js／index.html 裡寫死的中文是不是都有對照。
 */

import { EN } from './i18n-en.js';
import { makeTranslator } from './i18n-core.js';

const LANG_KEY = 'pixelair.lang';
export const LANGS = ['zh', 'en'];
/**
 * 在瀏覽器以外（node 的單元測試）也能 import：avatarRenderer → sceneBackdrop 會用 t() 翻桌號牌，
 * 而 test/pov-renderer.test.mjs 在 node 裡載入 avatarRenderer。沒有 DOM 時一律中文、不掛任何監聽
 */
const HAS_DOM = typeof document !== 'undefined' && typeof MutationObserver !== 'undefined';

function initialLang() {
  try {
    const saved = localStorage.getItem(LANG_KEY);
    if (LANGS.includes(saved)) return saved;
  } catch { /* 隱私模式 */ }
  // 第一次來：手機系統語言不是中文的人（外國訪客）直接看英文
  if (!HAS_DOM) return 'zh';
  const nav = (globalThis.navigator?.languages?.[0] ?? globalThis.navigator?.language ?? 'zh').toLowerCase();
  return nav.startsWith('zh') ? 'zh' : 'en';
}

let lang = initialLang();
export const getLang = () => lang;

const translate = makeTranslator(EN);

/**
 * 翻一段字。中文模式原樣回傳；英文模式查不到也原樣回傳。
 * 前後的空白保留（「幫 」這種跟旁邊元素黏在一起的片段）。
 */
export function t(text) {
  if (typeof text !== 'string' || lang !== 'en') return text;
  const out = translate(text);
  if (out === null) return text;
  const trimmed = text.trim();
  const at = text.indexOf(trimmed);
  return text.slice(0, at) + out + text.slice(at + trimmed.length);
}

// ─────────────────────────────────────────────────────────────
// 套到畫面上
// ─────────────────────────────────────────────────────────────
const ATTRS = ['placeholder', 'aria-label', 'title', 'alt'];
/** 這些元素裡的文字不是畫面上的字（textarea 的文字是使用者打的）。屬性（placeholder）照翻 */
const TEXT_SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'TEXTAREA', 'NOSCRIPT']);

/** 文字節點 → { zh: 原文, en: 我們放上去的譯文 }。app.js 之後改了字，看到的不是 en 就當作新的原文 */
const textState = new WeakMap();
/** 元素 → { 屬性名: { zh, en } } */
const attrState = new WeakMap();

const optedOut = (el) => !el || !!el.closest?.('[data-no-i18n]');

function applyText(node) {
  const parent = node.parentElement;
  if (optedOut(parent) || TEXT_SKIP_TAGS.has(parent.tagName)) return;
  const st = textState.get(node);
  const cur = node.data;
  if (st && cur === st.en) {
    // 是我們自己放上去的英文：只有切回中文時要還原
    if (lang === 'zh') { node.data = st.zh; textState.delete(node); }
    return;
  }
  if (lang !== 'en') { textState.delete(node); return; }
  const en = t(cur);
  if (en === cur) { textState.delete(node); return; }
  textState.set(node, { zh: cur, en });
  node.data = en;
}

function applyAttrs(el) {
  if (optedOut(el)) return;
  for (const name of ATTRS) {
    if (!el.hasAttribute(name)) continue;
    const cur = el.getAttribute(name);
    const all = attrState.get(el) ?? {};
    const st = all[name];
    if (st && cur === st.en) {
      if (lang === 'zh') { el.setAttribute(name, st.zh); delete all[name]; }
      continue;
    }
    if (lang !== 'en') { delete all[name]; continue; }
    const en = t(cur);
    if (en === cur) { delete all[name]; continue; }
    all[name] = { zh: cur, en };
    attrState.set(el, all);
    el.setAttribute(name, en);
  }
}

function applyTree(root) {
  if (root.nodeType === Node.TEXT_NODE) { applyText(root); return; }
  if (root.nodeType !== Node.ELEMENT_NODE) return;
  if (optedOut(root)) return;
  applyAttrs(root);
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, {
    acceptNode: (n) => (n.nodeType === Node.ELEMENT_NODE && n.hasAttribute('data-no-i18n') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
  });
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (n.nodeType === Node.TEXT_NODE) applyText(n);
    else applyAttrs(n);
  }
}

/** 分頁標題：跟文字節點同一套（只還原「我們自己放上去的」那個英文） */
let titleState = null;
function applyTitle() {
  const cur = document.title;
  if (titleState && cur === titleState.en) {
    if (lang === 'zh') { const { zh } = titleState; titleState = null; document.title = zh; }
    return;
  }
  if (lang !== 'en') { titleState = null; return; }
  const en = t(cur);
  if (en !== cur) { titleState = { zh: cur, en }; document.title = en; }
}

const observer = HAS_DOM && new MutationObserver((records) => {
  for (const r of records) {
    if (r.type === 'characterData') applyText(r.target);
    else if (r.type === 'attributes') applyAttrs(r.target);
    else for (const n of r.addedNodes) applyTree(n);
  }
});

// alert／confirm 的字也要翻（封鎖、檢舉、離開前的確認）
for (const fn of HAS_DOM ? ['alert', 'confirm'] : []) {
  const orig = window[fn].bind(window);
  window[fn] = (msg) => orig(t(String(msg ?? '')));
}

/** 切換語言：存起來、整頁重套一次，通知 app.js（有些字在下一次 render 才會重寫） */
export function setLang(next) {
  if (!LANGS.includes(next) || next === lang) return;
  lang = next;
  try { localStorage.setItem(LANG_KEY, next); } catch { /* 略 */ }
  document.documentElement.lang = next === 'en' ? 'en' : 'zh-Hant';
  applyTree(document.body);
  applyTitle();
  syncSwitches();
  window.dispatchEvent(new CustomEvent('langchange', { detail: { lang } }));
}

/** 語言切換鈕：[data-lang-switch] 裡的 button[data-lang] */
function syncSwitches() {
  for (const b of document.querySelectorAll('[data-lang-switch] button[data-lang]')) {
    b.setAttribute('aria-pressed', String(b.dataset.lang === lang));
  }
}

if (HAS_DOM) {
  document.addEventListener('click', (e) => {
    const b = e.target.closest?.('[data-lang-switch] button[data-lang]');
    if (b) setLang(b.dataset.lang);
  });
}

function start() {
  document.documentElement.lang = lang === 'en' ? 'en' : 'zh-Hant';
  applyTree(document.body);
  applyTitle();
  syncSwitches();
  observer.observe(document.body, {
    subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ATTRS,
  });
  new MutationObserver(applyTitle).observe(document.querySelector('title'), { childList: true, characterData: true, subtree: true });
}

if (HAS_DOM) {
  if (document.body) start();
  else document.addEventListener('DOMContentLoaded', start, { once: true });
}
