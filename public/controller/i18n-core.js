/**
 * 翻譯的查表本體（不碰 DOM、不碰 localStorage）：i18n.js 用它翻畫面，
 * test/i18n.test.mjs 用它檢查對照表有沒有漏。規則說明見 i18n.js 檔頭與 i18n-en.js。
 */

const HAN = /[㐀-鿿]/;
/** 要不要查表：有中日韓字或全形標點才查（純英文、數字直接放過） */
const CJK = /[　-鿿＀-￯]/;
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** 好幾個詞用頓號、「・」、「或」接起來的（任務名稱清單、顏色清單）：拆開各自翻 */
const JOINERS = [['、', ', '], ['・', ' · '], ['或', ' or ']];

/**
 * @param {{exact: Record<string, string>, patterns: Array}} dict
 * @returns {(text: string) => string|null} 查得到回譯文，查不到回 null
 */
export function makeTranslator(dict) {
  const exact = new Map(Object.entries(dict.exact));

  // '前面還有 {0} 人' → /^前面還有 (.+?) 人$/，記下 {n} 的出現順序
  const patterns = dict.patterns.map(([zh, en, enSelf, opts]) => {
    const order = [];
    const src = zh.split(/(\{\d\})/).map((part) => {
      const m = /^\{(\d)\}$/.exec(part);
      if (!m) return escapeRe(part);
      order.push(Number(m[1]));
      return '([\\s\\S]+?)';
    }).join('');
    return { re: new RegExp(`^${src}$`), order, en, enSelf, needArgs: opts?.needArgs === true };
  });

  function core(text, depth) {
    const hit = exact.get(text);
    if (hit !== undefined) return hit;
    if (depth > 3) return null;
    for (const p of patterns) {
      const m = p.re.exec(text);
      if (!m) continue;
      const args = [];
      p.order.forEach((n, i) => { args[n] = m[i + 1]; });
      // needArgs：含中文的變數一定要翻得出來，不然整句不套（數字、名字不算）
      if (p.needArgs && args.some((a) => a !== undefined && HAN.test(a) && core(a.trim(), depth + 1) === null)) continue;
      // 變數是「你」：用第三欄（英文文法不同：What do you… / What does Amy…）
      const tpl = args[0] === '你' && p.enSelf ? p.enSelf : p.en;
      return tpl.replace(/\{(\d)\}/g, (_, n) => {
        const a = (args[Number(n)] ?? '').trim();
        return core(a, depth + 1) ?? a;
      });
    }
    // 開頭或結尾黏著 emoji、符號、數字的（「🐯 老虎」「✓ 已填」）：符號留著，只翻中間的中文
    const edge = /^([^　-鿿＀-￯]*?)([　-鿿＀-￯][\s\S]*[　-鿿＀-￯]|[　-鿿＀-￯])([^　-鿿＀-￯]*)$/.exec(text);
    if (edge && (edge[1] || edge[3])) {
      const mid = core(edge[2], depth + 1);
      if (mid !== null) return edge[1] + mid + edge[3];
    }
    for (const [zh, en] of JOINERS) {
      if (!text.includes(zh)) continue;
      const parts = text.split(zh);
      const out = parts.map((x) => core(x.trim(), depth + 1));
      if (out.some((x) => x !== null)) return parts.map((x, i) => out[i] ?? x.trim()).join(en);
    }
    return null;
  }

  const cache = new Map();
  return function translate(text) {
    if (typeof text !== 'string') return null;
    const raw = text.trim();
    if (!raw || !CJK.test(raw)) return null;
    let out = cache.get(raw);
    if (out === undefined) {
      // 先查原文：confirm() 的訊息裡有刻意的換行。查不到再把 HTML 斷行的換行與縮排
      // 當成一個空格查一次（全形空白「　」是刻意的，不動）
      out = core(raw, 0);
      const flat = raw.replace(/[ \t\r\n]+/g, ' ');
      if (out === null && flat !== raw) out = core(flat, 0);
      if (cache.size > 3000) cache.clear();
      cache.set(raw, out);
    }
    return out;
  };
}
