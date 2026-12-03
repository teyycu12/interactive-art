/**
 * 「這個請求是不是從跑伺服器的那台電腦本機開的」（2026-12-03）。
 *
 * 主辦端密鑰擋的是「同一個 Wi-Fi 上的參與者打開 /host/」。坐在主持電腦前的人
 * 本來就能看到終端機、能關掉伺服器，再要他抄 6 碼只是添麻煩 —— 架設與主持的人
 * 多半不會程式，找不到終端機裡的那一行。所以本機開的主辦端直接把密鑰交給它。
 *
 * 判斷要四個條件同時成立，少一個就當作不是本機：
 *
 * 1. **連線本身來自 loopback。** 區網手機的 remoteAddress 是它自己的位址，偽造不了。
 * 2. **沒有任何代理標頭。** ngrok 是本機程式，經它進來的外網連線 remoteAddress
 *    也是 127.0.0.1 —— 只看第 1 條的話，任何拿到 ngrok 網址的人都直接進控制台。
 *    ngrok 一定會加 X-Forwarded-For（clientIp.js 正是靠它）。
 * 3. **Host 標頭是 localhost／127.0.0.1／[::1]。** 擋 DNS rebinding：惡意網頁把
 *    自己的網域解析到 127.0.0.1，主持電腦上的瀏覽器就會以「本機連線」打過來，
 *    但那時 Host 標頭是惡意網域，不是 localhost。也順便擋掉 ngrok 沒加標頭的設定。
 * 4. **有 Origin 的話也要是本機。** 跨站的 fetch 讀不到回應（沒有 CORS 標頭），
 *    WebSocket 卻不受同源政策限制 —— 這一條是給之後若有人把它接到 WS 上用的。
 */

const LOOPBACK_ADDR = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
const PROXY_HEADERS = ['x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto', 'x-real-ip', 'forwarded', 'via'];

/** hostname 是不是本機（不含 port；IPv6 帶不帶中括號都接受） */
function isLoopbackHostname(hostname) {
  const h = String(hostname ?? '').toLowerCase().replace(/^\[|\]$/g, '');
  return h === 'localhost' || h === '::1' || /^127(\.\d{1,3}){3}$/.test(h);
}

/** Host 標頭（`localhost:3000`、`[::1]:3000`）拆出 hostname */
function hostnameOfHostHeader(host) {
  if (typeof host !== 'string' || !host) return '';
  if (host.startsWith('[')) return host.slice(0, host.indexOf(']') + 1);
  return host.split(':')[0];
}

/** @param {import('node:http').IncomingMessage} req */
export function isLocalHostRequest(req) {
  if (!LOOPBACK_ADDR.has(req?.socket?.remoteAddress)) return false;
  const headers = req.headers ?? {};
  if (PROXY_HEADERS.some((h) => headers[h] !== undefined)) return false;
  if (!isLoopbackHostname(hostnameOfHostHeader(headers.host))) return false;
  if (headers.origin !== undefined) {
    try {
      if (!isLoopbackHostname(new URL(headers.origin).hostname)) return false;
    } catch { return false; }
  }
  return true;
}
