/**
 * 單一事件處理的例外隔離（2026-12-10）。
 *
 * index.js 的 `ws.on('message')` 分派近百種事件，例外沒人接時會一路走到
 * handleCrash → process.exit：**任何一支手機觸發的一個 TypeError，全場 120 支手機
 * 一起斷線**，等 start.sh 重開、讀回快照才恢復。處理函式各自都有驗輸入，但只要
 * 某個新加的分支漏一個 `?.` 就會發生，而且本機一個人測永遠測不出來。
 *
 * 這裡只接住「處理這一則訊息」的例外：記一行、丟掉這則訊息、伺服器繼續跑。
 * 代價是那則訊息可能只做了一半的狀態修改 —— 比全場斷線便宜得多。
 * 主迴圈、計時器等其他路徑仍維持「崩潰就重開」，那些不是單一客戶端能觸發的。
 *
 * 同一個標籤短時間內重複出錯只印一次堆疊，避免惡意客戶端用 log 灌爆磁碟
 * （速率限制已經擋了大部分，這是第二層）。
 */

const REPEAT_WINDOW_MS = 10_000;

/**
 * @template {any[]} A
 * @param {(...args: A) => void} fn 實際的處理函式
 * @param {(err: unknown, args: A) => string} describe 出錯時這則訊息的說明（誰、哪一種事件）
 * @param {{ log?: (line: string) => void, now?: () => number }} [opts]
 * @returns {(...args: A) => void}
 */
export function guarded(fn, describe, { log = console.error, now = Date.now } = {}) {
  const lastStackAt = new Map();
  return (...args) => {
    try {
      fn(...args);
    } catch (err) {
      let what = '';
      try { what = describe(err, args); } catch { /* 說明本身壞掉也不能再丟 */ }
      const key = `${what}|${err?.message ?? err}`;
      const t = now();
      const seen = lastStackAt.get(key);
      if (seen !== undefined && t - seen < REPEAT_WINDOW_MS) {
        log(`[handler] 重複錯誤（已略過堆疊）${what}：${err?.message ?? err}`);
        return;
      }
      if (lastStackAt.size > 200) lastStackAt.clear();
      lastStackAt.set(key, t);
      log(`[handler] 處理訊息時出錯，已丟棄這則訊息、伺服器繼續運作　${what}\n${err?.stack ?? err}`);
    }
  };
}
