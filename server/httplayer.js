/**
 * HTTP 層：靜態資源服務與生成服務代理
 *
 * 從 index.js 抽出。這一層與 WebSocket / 場域狀態完全無關 ——
 * 它只做兩件事：把檔案送出去，以及把請求轉給 127.0.0.1 的 Python 生成服務。
 *
 * 唯一與互動層的接點是 `/api/screen-capture`：大螢幕把合照底圖 POST 回來，
 * 而等在另一端的是主迴圈裡的 pendingCaptures。那個接點以 `onScreenCapture`
 * 回呼傳入，而不是讓這個模組去 import 場域狀態 —— 方向反過來的話，
 * 這裡就會重新黏回 index.js，抽出來的意義也就沒了。
 */

import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import zlib from 'node:zlib';
import { performance } from 'node:perf_hooks';
import { randomBytes } from 'node:crypto';

import { RateLimiter } from './ratelimit.js';
import { listHistoricalAvatars } from './devAvatars.js';
import { VISION_HOST, VISION_PORT, GEN_MAX_CONCURRENT } from './config.js';
import { GenerateQueue, isValidTicket } from './generateQueue.js';
import { GenerateResults } from './generateResults.js';
import { clientIp } from './clientIp.js';
import { photoPath } from './photos.js';
import { isLocalHostRequest } from './localHost.js';

/**
 * 建立 HTTP 層。依賴以參數注入而非 import，方向才不會繞回 index.js。
 *
 * @param {object} deps
 * @param {string} deps.root          專案根目錄（node_modules 與 shared 由此解析）
 * @param {string} deps.publicDir     靜態站台根目錄
 * @param {(input: string) => boolean} deps.keyMatches  主辦端密鑰比對（歷史代理用）
 * @param {(requestId: string, image: string|null) => boolean} deps.onScreenCapture
 * @param {() => object} [deps.getPersonaQuiz] 進場問卷的題目（手機進場前讀取）
 * @param {string} [deps.photosDir] 大合照存放的目錄（/photos/<id>.png 由這裡送出）
 * @param {string} [deps.buildCommit] 啟動當下的 commit（/api/version，給 scripts/doctor.py 比對）
 * @param {() => string|null} [deps.getHostKey] 主辦端密鑰。只交給主持電腦本機開的主辦端（見 localHost.js）
 *        大螢幕回傳合照底圖。回傳 false 表示 requestId 認不得。
 * @returns {{handleRequest: (req, res) => void, resolveStatic: (p: string) => string|null}}
 */
export function createHttpLayer({
  root, publicDir, keyMatches, onScreenCapture, getPersonaQuiz = () => null, photosDir = null,
  buildCommit = 'unknown', getStarters = () => [],
  // 主辦端密鑰比對（含失敗次數限制，見 keyGuard.js）。沒給就退回單純比對（測試用）
  checkHostKey = (_req, key) => (keyMatches(key) ? 'ok' : 'bad'),
  getHostKey = () => null,
}) {
const ROOT = root;
const PUBLIC_DIR = publicDir;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

/** 值得壓縮的文字類型。圖片本來就壓過，再 gzip 只是白燒 CPU */
const COMPRESSIBLE = new Set(['.html', '.js', '.css', '.svg', '.json']);

/**
 * 壓好的靜態檔：路徑 → { etag, gz }。etag 換了（檔案改過）就重壓。
 *
 * 2026-10 實測手機頁面每次載入約 700 KB、41 個請求，全部沒壓縮、也沒有 ETag ——
 * `no-cache` 要求每次重新驗證，但沒有驗證依據，於是每次重新整理都整包重下。
 * 幾十支手機擠在同一個 Wi-Fi 上同時開頁面時，這就是「進場很卡」。
 */
const gzipCache = new Map();

/**
 * 送出靜態檔：有 ETag（大小＋修改時間）就能回 304，手機支援就送 gzip。
 * 保留 no-cache：git pull 之後手機一定拿到新版，只是沒變的檔案不用重下。
 *
 * ETag 只用到 stat，所以 304 與「gzip 已經壓好」兩種情況完全不讀檔
 * （原本先整個讀進記憶體才比對：幾十支手機同時進場時，three.module.js 之類的大檔
 * 每一次 304 都白讀一次）。只有真的要送內容、而且沒有現成的壓縮快取時才讀。
 *
 * @param {(cb: (err: Error|null, data?: Buffer) => void) => void} readFile 讀檔，只在需要時才呼叫
 * @param {(err: Error) => void} onError 讀檔失敗（stat 之後檔案被刪掉）
 */
function sendStatic(req, res, filePath, stat, onError) {
  const ext = path.extname(filePath);
  const etag = `W/"${stat.size.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}"`;
  const headers = {
    'Content-Type': MIME[ext] ?? 'application/octet-stream',
    'Cache-Control': 'no-cache',
    ETag: etag,
  };
  if (COMPRESSIBLE.has(ext)) headers.Vary = 'Accept-Encoding';
  if (req.headers['if-none-match'] === etag) {
    res.writeHead(304, headers).end();
    return;
  }
  const gzip = COMPRESSIBLE.has(ext) && /\bgzip\b/.test(req.headers['accept-encoding'] ?? '') && stat.size > 1024;
  const respond = (body) => {
    if (gzip) headers['Content-Encoding'] = 'gzip';
    headers['Content-Length'] = body.length;
    res.writeHead(200, headers);
    res.end(req.method === 'HEAD' ? undefined : body);
  };
  const cached = gzip ? gzipCache.get(filePath) : null;
  if (cached?.etag === etag) { respond(cached.gz); return; }
  fs.readFile(filePath, (err, data) => {
    if (err) { onError(err); return; }
    if (!gzip) { respond(data); return; }
    const hit = { etag, gz: zlib.gzipSync(data) };
    gzipCache.set(filePath, hit);
    respond(hit.gz);
  });
}

/**
 * 把 URL 路徑解析成實體檔案路徑。
 * 解析後強制檢查結果仍位於允許的根目錄下，阻斷 ../ 路徑穿越。
 */
function resolveStatic(urlPath) {
  // 前端相依一律由 node_modules 直出，不依賴 CDN —— 現場網路不穩時仍能載入（§6 風險 1）
  if (urlPath === '/vendor/nipplejs.js') {
    return path.join(ROOT, 'node_modules', 'nipplejs', 'dist', 'nipplejs.js');
  }
  if (urlPath === '/vendor/rough.esm.js') {
    return path.join(ROOT, 'node_modules', 'roughjs', 'bundled', 'rough.esm.js');
  }
  if (urlPath === '/vendor/three.module.js') {
    return path.join(ROOT, 'node_modules', 'three', 'build', 'three.module.js');
  }
  // 紀念卡角落的 QR（連到專題介紹網站）：在手機上畫，不走線上 QR 服務
  if (urlPath === '/vendor/qrcode.mjs') {
    return path.join(ROOT, 'node_modules', 'qrcode-generator', 'dist', 'qrcode.mjs');
  }
  // 主辦端頁首「PixelAir」的像素字（Silkscreen 粗體）。只開這一個檔
  if (urlPath === '/vendor/silkscreen-700.woff2') {
    return path.join(ROOT, 'node_modules', '@fontsource', 'silkscreen', 'files', 'silkscreen-latin-700-normal.woff2');
  }

  // 紀念卡對話框與名牌的像素中文（Fusion Pixel 12px，OFL-1.1）。只開這一個檔
  if (urlPath === '/vendor/fusion-pixel-12.woff2') {
    return path.join(ROOT, 'node_modules', '@fontsource', 'fusion-pixel-12px-proportional-tc', 'files', 'fusion-pixel-12px-proportional-tc-latin-400-normal.woff2');
  }

  // NUL 位元組會讓底層 fs 呼叫的路徑在 C 層被截斷，先擋掉
  if (urlPath.includes('\0')) return null;

  let base = PUBLIC_DIR;
  let rel;
  if (urlPath.startsWith('/shared/')) {
    // 根目錄必須是 ROOT/shared 而不是 ROOT。
    // 用 ROOT 當根時，`/shared/..%2f.env` 解碼後是 `/shared/../.env`，
    // 解析結果 ROOT/.env 仍在 ROOT 底下 —— 包含性檢查會放行，
    // 於是 .env 與 data/state.json（內含主辦密鑰與重連憑證）全都讀得到。
    base = path.join(ROOT, 'shared');
    rel = urlPath.slice('/shared/'.length);
  } else {
    rel = urlPath === '/' ? 'index.html' : urlPath.slice(1);
    if (rel.endsWith('/')) rel += 'index.html';
  }

  const full = path.resolve(base, rel);
  if (full !== base && !full.startsWith(base + path.sep)) return null;
  return full;
}

// ─────────────────────────────────────────────────────────────
// 角色資產生成代理（整合計畫階段 4）
//
// 手機端不直接打 Python 服務，而是經由這裡轉發，理由有三：
//   1. 同源 —— 免去 CORS，也免去 HTTPS 頁面打 http 服務的混合內容封鎖
//   2. Python 服務只綁 127.0.0.1，不暴露在場館網路上
//   3. 生成服務掛掉時，這裡能回一個結構化的降級結果，而不是讓手機端看到
//      連線錯誤 —— 對參與者而言那應該是「用預設外觀進場」，不是故障
// ─────────────────────────────────────────────────────────────
// 位址（VISION_HOST / VISION_PORT）定義在 config.js，index.js 的大合照也要用。

/** 手機照片經 base64 後可達數 MB；超過此上限直接拒收，不讓記憶體被灌爆 */
const MAX_PHOTO_BYTES = 12 * 1024 * 1024;

/** 生成走兩次外部 API（VLM + 生圖），比一般請求慢得多 */
const GENERATE_TIMEOUT_MS = 210_000;

const DEFAULT_FALLBACK_COLORS = {
  skin: '#F4C08A', hair: '#4A2C1A', torso: '#8FA05E', legs: '#B7A98A',
};

/**
 * 上傳超過上限：等手機把 body 送完再回 413。
 *
 * 原本是 sendJSON 之後立刻 req.destroy()。手機那時多半還在送剩下的 body，
 * 切線會讓它在讀到回應之前就收到連線重設 —— 手機只看到網路錯誤，拿不到
 * 「太大」的原因，也拿不到 photo_too_large 附的降級顏色。
 *
 * 光是「回應後晚點再切」不夠：Node 在回應送完、請求卻還沒讀完時會自己關線，
 * 客戶端一樣收到 ECONNRESET。所以順序反過來 —— 剩下的 body 讀進來直接丟
 * （不保留，記憶體不會長），讀完才回 413。不能無限期收下去：超過
 * DRAIN_MAX_BYTES 或 DRAIN_MAX_MS 就照舊回應並切線。
 *
 * 實測（對本機連送 2 MB 影格 200 次）：原本 45 次連線錯誤；只延後切線仍有 2–13 次；
 * 讀完再回為 0 次。
 */
const DRAIN_MAX_BYTES = 8 * 1024 * 1024;
const DRAIN_MAX_MS = 5000;

function rejectTooLarge(req, res, body) {
  let replied = false;
  const reply = (thenDestroy) => {
    if (replied) return;
    replied = true;
    clearTimeout(timer);
    sendJSON(res, 413, body);
    if (thenDestroy) req.destroy();
  };
  const timer = setTimeout(() => reply(true), DRAIN_MAX_MS);
  timer.unref();
  req.removeAllListeners('data');
  let drained = 0;
  req.on('data', (chunk) => {
    drained += chunk.length;
    if (drained > DRAIN_MAX_BYTES) reply(true);
  });
  req.on('end', () => reply(false));
}

function sendJSON(res, code, body, extraHeaders = {}) {
  const payload = JSON.stringify(body);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
    ...extraHeaders,
  });
  res.end(payload);
}

// 生成是整套系統唯一會花錢的路徑：每次要兩支 Gemini 加一次生圖。
// WebSocket 那端有 token bucket，這個 HTTP 端點原本什麼都沒有 ——
// 場館 Wi-Fi 上任何一台裝置寫個迴圈就能把 API 額度燒光，也會讓
// Python 服務的執行緒池被塞滿而排擠正在報到的人。
const GENERATE_RATE = { capacity: 3, refillPerSec: 1 / 30, violationLimit: Infinity };

/**
 * 生成排隊（見 generateQueue.js）。同時送出的人數與生成服務共用
 * GEN_MAX_CONCURRENT；Python 端每個請求在 CV 階段要 4 個 worker（共 16 個），
 * 調到 4 以上時那段會短暫排隊，但只佔幾百毫秒，不是瓶頸。
 *
 * 排隊上限 60：一場 40 人（MAX_AGENTS）全部同時按，再加上一輪驗證失敗重拍
 * 也排得下。再多就回 too_busy，那種量代表場上有東西在狂送請求。
 */
const MAX_QUEUED_GENERATES = 60;
const generateQueue = new GenerateQueue({
  maxActive: GEN_MAX_CONCURRENT, maxQueued: MAX_QUEUED_GENERATES,
});

/** 生成結果依號碼牌留著，斷線的手機回來後用 /api/generate/result 領（見 generateResults.js） */
const generateResults = new GenerateResults();

/**
 * 每張號碼牌最後一次有消息的時間（送出照片、或輪詢排第幾）。
 *
 * 排隊中連線斷掉，不一定是人走了 —— iOS 切出去幾秒就會斷，切回來手機還在
 * 輪詢。所以斷線先不讓位，等 SEEN_GRACE_MS 都沒消息才算真的走了；輪到時
 * 連線已斷、又超過 SEEN_ALIVE_MS 沒消息的，就不送去生成（還沒花錢）。
 */
const generateSeen = new Map();
const SEEN_GRACE_MS = 45_000;
const SEEN_ALIVE_MS = 30_000;
const seenRecently = (ticket, ms) => Date.now() - (generateSeen.get(ticket) ?? 0) <= ms;

/** @type {Map<string, {limiter: RateLimiter, seenAt: number}>} 依來源位址計費 */
const generateLimiters = new Map();
const LIMITER_TTL_MS = 10 * 60 * 1000;

/**
 * 取得該來源的限流器，並順手清掉久未出現的條目。
 * 少了清理，這個 Map 會隨著到訪過的位址無限成長 —— 修掉一個資源耗盡問題
 * 卻換來另一個並不划算。
 */
function limiterFor(ip, now) {
  if (generateLimiters.size > 256) {
    for (const [key, entry] of generateLimiters) {
      if (now - entry.seenAt > LIMITER_TTL_MS) generateLimiters.delete(key);
    }
  }
  let entry = generateLimiters.get(ip);
  if (!entry) {
    entry = { limiter: new RateLimiter(GENERATE_RATE, performance.now()), seenAt: now };
    generateLimiters.set(ip, entry);
  }
  entry.seenAt = now;
  return entry.limiter;
}

// ── 站位引導的代理 ──────────────────────────────────────────
//
// 預覽每秒會被打數次，不能沿用生成那條 3 次 / 30 秒的限流；但也不能沒有限流，
// 否則場館裡任何一台裝置寫個迴圈就能把 Python 端的執行緒池塞滿，排擠正在
// 報到的人。預覽只跑 CV、不呼叫任何付費 API，因此額度可以放寬得多。
const PREVIEW_RATE = { capacity: 12, refillPerSec: 8, violationLimit: Infinity };

/** 預覽影格是縮圖，不該有生成那種數 MB 的尺寸 */
const MAX_PREVIEW_BYTES = 1024 * 1024;

/** 預覽逾時要短：慢到這個程度的引導已經沒有意義，不如讓下一幀補上 */
const PREVIEW_TIMEOUT_MS = 4000;

/** 同時進行中的預覽上限。超過就直接丟棄，引導少一幀不影響體驗 */
const MAX_CONCURRENT_PREVIEWS = 6;
let inFlightPreviews = 0;

/** @type {Map<string, {limiter: RateLimiter, seenAt: number}>} 預覽獨立計費 */
const previewLimiters = new Map();

function previewLimiterFor(ip, now) {
  if (previewLimiters.size > 256) {
    for (const [key, entry] of previewLimiters) {
      if (now - entry.seenAt > LIMITER_TTL_MS) previewLimiters.delete(key);
    }
  }
  let entry = previewLimiters.get(ip);
  if (!entry) {
    entry = { limiter: new RateLimiter(PREVIEW_RATE, performance.now()), seenAt: now };
    previewLimiters.set(ip, entry);
  }
  entry.seenAt = now;
  return entry.limiter;
}

function proxyPreview(req, res) {
  if (req.method !== 'POST') {
    sendJSON(res, 405, { ok: false, error: 'method_not_allowed' });
    return;
  }
  const ip = clientIp(req);
  // 引導丟一幀沒有代價，下一幀就補上了 —— 因此逾量、滿載、逾時一律安靜丟棄，
  // 不回降級外觀（那是生成才需要的東西）。
  if (previewLimiterFor(ip, Date.now()).check() !== 'ok') {
    sendJSON(res, 200, { ok: false, error: 'rate_limited' });
    return;
  }
  if (inFlightPreviews >= MAX_CONCURRENT_PREVIEWS) {
    sendJSON(res, 200, { ok: false, error: 'too_busy' });
    return;
  }

  const chunks = [];
  let size = 0;
  let aborted = false;
  req.on('data', (chunk) => {
    if (aborted) return;
    size += chunk.length;
    if (size > MAX_PREVIEW_BYTES) {
      aborted = true;
      rejectTooLarge(req, res, { ok: false, error: 'frame_too_large' });
      return;
    }
    chunks.push(chunk);
  });

  req.on('end', () => {
    if (aborted) return;
    const body = Buffer.concat(chunks);
    inFlightPreviews += 1;
    let settled = false;
    const release = () => { if (settled) return; settled = true; inFlightPreviews -= 1; };

    const upstream = http.request({
      host: VISION_HOST, port: VISION_PORT, path: '/preview', method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': body.length },
      timeout: PREVIEW_TIMEOUT_MS,
    }, (up) => {
      const out = [];
      up.on('data', (c) => out.push(c));
      up.on('end', () => {
        release();
        res.writeHead(up.statusCode ?? 200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(Buffer.concat(out));
      });
      // 回應送到一半上游斷線（生成服務崩潰／重開）：只會有 aborted＋close，沒有 end 也沒有 error。
      // 不在這裡收尾，名額永遠少一個、手機的 fetch 永遠掛著（2026-12-10，見 forwardGenerate 同一道防護）
      up.on('close', () => { if (!up.complete) degrade('vision_service_unavailable'); });
    });

    const degrade = (error) => {
      release();
      if (res.headersSent) return;
      sendJSON(res, 200, { ok: false, error });
    };
    upstream.on('timeout', () => { upstream.destroy(); degrade('preview_timeout'); });
    upstream.on('error', () => degrade('vision_service_unavailable'));
    res.on('close', release);
    upstream.end(body);
  });
}

// 風格清單。手機端的選單不寫死，否則某個風格的參考圖集沒放進去時，
// 選項照樣出現在畫面上，選了就靜默退回預設 —— 參與者只會覺得沒作用。
let stylesCache = null;
let stylesCacheAt = 0;
const STYLES_TTL_MS = 60_000;

function proxyStyles(req, res) {
  if (req.method !== 'GET') {
    sendJSON(res, 405, { ok: false, error: 'method_not_allowed' });
    return;
  }
  if (stylesCache && Date.now() - stylesCacheAt < STYLES_TTL_MS) {
    sendJSON(res, 200, stylesCache);
    return;
  }

  const upstream = http.request({
    host: VISION_HOST,
    port: VISION_PORT,
    path: '/health',
    method: 'GET',
    timeout: 3000,
  }, (up) => {
    const out = [];
    up.on('data', (c) => out.push(c));
    up.on('end', () => {
      let body = null;
      try { body = JSON.parse(Buffer.concat(out).toString('utf8')); } catch { /* 見下 */ }
      const payload = {
        ok: true,
        styles: Array.isArray(body?.styles) ? body.styles : [],
        defaultStyle: typeof body?.default_style === 'string' ? body.default_style : null,
      };
      stylesCache = payload;
      stylesCacheAt = Date.now();
      sendJSON(res, 200, payload);
    });
    up.on('close', () => { if (!up.complete) degrade(); });
  });

  // 生成服務還沒起來時**不要快取空清單** —— 佈場時先開手機、後開生成服務
  // 是常態，快取下去就要等 TTL 過了選單才會出現。
  const degrade = () => {
    if (!res.headersSent) sendJSON(res, 200, { ok: false, styles: [], defaultStyle: null });
  };
  upstream.on('timeout', () => { upstream.destroy(); degrade(); });
  upstream.on('error', degrade);
  upstream.end();
}

// ── 素體換裝代理 ──────────────────────────────────────────
//
// 生圖 API 不能用時的退路（backend/dressup.py）：手機選髮型、衣服、顏色，
// 生成服務在本機組角色。預覽每點一下就送一次，所以跟站位預覽共用同一個限流；
// 請求只帶選項與色碼，上限設得很小。
const DRESSUP_MAX_BYTES = 16 * 1024;
const DRESSUP_TIMEOUT_MS = 15_000;
const MAX_CONCURRENT_DRESSUPS = 6;
let inFlightDressups = 0;

function proxyDressup(req, res, upstreamPath) {
  const isCatalog = upstreamPath === '/dressup/catalog';
  if (req.method !== (isCatalog ? 'GET' : 'POST')) {
    sendJSON(res, 405, { ok: false, error: 'method_not_allowed' });
    return;
  }
  if (!isCatalog && previewLimiterFor(clientIp(req), Date.now()).check() !== 'ok') {
    sendJSON(res, 200, { ok: false, error: 'rate_limited' });
    return;
  }
  if (inFlightDressups >= MAX_CONCURRENT_DRESSUPS) {
    sendJSON(res, 200, { ok: false, error: 'too_busy' });
    return;
  }
  const chunks = [];
  let size = 0;
  let aborted = false;
  req.on('data', (chunk) => {
    if (aborted) return;
    size += chunk.length;
    if (size > DRESSUP_MAX_BYTES) {
      aborted = true;
      rejectTooLarge(req, res, { ok: false, error: 'request_too_large' });
      return;
    }
    chunks.push(chunk);
  });
  req.on('end', () => {
    if (aborted) return;
    const body = Buffer.concat(chunks);
    inFlightDressups++;
    let released = false;
    const release = () => { if (!released) { released = true; inFlightDressups--; } };
    const upstream = http.request({
      host: VISION_HOST, port: VISION_PORT, path: upstreamPath, method: req.method,
      headers: isCatalog ? {} : { 'Content-Type': 'application/json', 'Content-Length': body.length },
      timeout: DRESSUP_TIMEOUT_MS,
    }, (up) => {
      const out = [];
      up.on('data', (c) => out.push(c));
      up.on('end', () => {
        release();
        let parsed = null;
        try { parsed = JSON.parse(Buffer.concat(out).toString('utf8')); } catch { /* 見下 */ }
        sendJSON(res, 200, parsed ?? { ok: false, error: 'bad_response' });
      });
      // 回應送到一半上游斷線（生成服務崩潰／重開）：只會有 aborted＋close，沒有 end 也沒有 error。
      // 不在這裡收尾，名額永遠少一個、手機的 fetch 永遠掛著（2026-12-10，見 forwardGenerate 同一道防護）
      up.on('close', () => { if (!up.complete) degrade(); });
    });
    // 生成服務沒開：換裝也不通，手機端會退回捏臉
    const degrade = () => {
      release();
      if (!res.headersSent) sendJSON(res, 200, { ok: false, error: 'vision_service_unavailable' });
    };
    upstream.on('timeout', () => { upstream.destroy(); degrade(); });
    upstream.on('error', degrade);
    // 手機先走掉也要讓出名額
    res.on('close', release);
    upstream.end(isCatalog ? undefined : body);
  });
}

// ── 主辦端生成歷史代理 ──────────────────────────────────────
//
// 原始照片、生成結果、token、花費、使用模型都已經由生成服務記在
// backend/logs/generation_history.sqlite3，這裡只是開一條讀取路徑給主辦端
// 控制台。資料含參與者照片與花費，比一般靜態頁面敏感，因此比照 HOST_AUTH
// 的理由（同一區網、路徑可被掃出，不能只靠「網址沒人知道」）比對通行密鑰，
// 而不是直接開放讀取。
const HISTORY_TIMEOUT_MS = 8000;

function proxyHostHistory(req, res, upstreamPath, isBinary) {
  const upstream = http.request({
    host: VISION_HOST, port: VISION_PORT, path: upstreamPath, method: 'GET',
    timeout: HISTORY_TIMEOUT_MS,
  }, (up) => {
    if (isBinary) {
      const headers = {
        'Content-Type': up.headers['content-type'] ?? 'application/octet-stream',
      };
      // 匯出角色時由生成服務決定下載檔名
      if (up.headers['content-disposition']) headers['Content-Disposition'] = up.headers['content-disposition'];
      res.writeHead(up.statusCode ?? 200, headers);
      up.pipe(res);
      // 傳到一半上游斷線：pipe 不會替我們結束 res，主辦端的下載會一直轉圈
      up.on('close', () => { if (!up.complete) res.destroy(); });
      return;
    }
    const out = [];
    up.on('data', (c) => out.push(c));
    up.on('end', () => {
      res.writeHead(up.statusCode ?? 200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(Buffer.concat(out));
    });
    up.on('close', () => { if (!up.complete) degrade(); });
  });

  const degrade = () => {
    if (res.headersSent) return;
    if (isBinary) { res.writeHead(502).end(); return; }
    sendJSON(res, 200, { ok: false, error: 'vision_service_unavailable' });
  };
  upstream.on('timeout', () => { upstream.destroy(); degrade(); });
  upstream.on('error', degrade);
  upstream.end();
}

/** 落地檔名一律是 generation_history 自己 sanitize 過的 [A-Za-z0-9_.-]，見這裡防禦性再擋一次 */
const SAFE_FILENAME = /^[A-Za-z0-9_.-]+$/;
/** request_id 是 uuid4().hex，只會有小寫十六進位 */
const SAFE_REQUEST_ID = /^[A-Za-z0-9_-]+$/;

/** 主辦端密鑰檢查。不通過就已經回應了，呼叫端直接 return */
function authorizeHost(req, res, searchParams) {
  const verdict = checkHostKey(req, searchParams.get('key'));
  if (verdict === 'ok') return true;
  if (verdict === 'locked') sendJSON(res, 429, { ok: false, error: 'too_many_attempts' });
  else sendJSON(res, 403, { ok: false, error: 'invalid_key' });
  return false;
}

function handleHostHistory(req, res, urlPath, searchParams) {
  if (req.method !== 'GET') {
    sendJSON(res, 405, { ok: false, error: 'method_not_allowed' });
    return;
  }
  if (!authorizeHost(req, res, searchParams)) return;

  const suffix = urlPath.slice('/api/host/history'.length);
  if (suffix === '' || suffix === '/') {
    // limit／offset 原樣轉給生成服務（offset：主辦端翻頁，2026-12-10）
    const qs = new URLSearchParams();
    for (const k of ['limit', 'offset']) {
      const v = searchParams.get(k);
      if (v && /^\d{1,6}$/.test(v)) qs.set(k, v);
    }
    const q = qs.toString() ? `?${qs}` : '';
    proxyHostHistory(req, res, `/api/dev/generations${q}`, false);
    return;
  }
  if (suffix === '/summary') {
    proxyHostHistory(req, res, '/api/dev/summary', false);
    return;
  }
  if (suffix.startsWith('/outputs/')) {
    const filename = suffix.slice('/outputs/'.length);
    if (!SAFE_FILENAME.test(filename)) { res.writeHead(400).end('Bad Request'); return; }
    proxyHostHistory(req, res, `/api/dev/outputs/${filename}`, true);
    return;
  }
  if (suffix.startsWith('/inputs/')) {
    const filename = suffix.slice('/inputs/'.length);
    if (!SAFE_FILENAME.test(filename)) { res.writeHead(400).end('Bad Request'); return; }
    proxyHostHistory(req, res, `/api/dev/inputs/${filename}`, true);
    return;
  }
  // 匯出角色：/<request_id>/image（PNG）與 /<request_id>/bundle（角色檔 JSON）。
  // 角色檔內嵌整組貼圖的 base64，等同把參與者的照片轉譯結果帶走，所以同樣要密鑰。
  const exportMatch = /^\/([0-9a-f]{32})\/(image|bundle)$/.exec(suffix);
  if (exportMatch) {
    proxyHostHistory(req, res, `/api/dev/characters/${exportMatch[1]}/${exportMatch[2]}`, true);
    return;
  }
  const requestId = suffix.slice(1);
  if (!SAFE_REQUEST_ID.test(requestId)) { res.writeHead(400).end('Bad Request'); return; }
  proxyHostHistory(req, res, `/api/dev/generations/${requestId}`, false);
}

/**
 * 開發用的歷史角色清單。
 *
 * 與 /api/host/history 同樣帶主辦端密鑰：它會曝光過去所有生成角色的貼圖路徑，
 * 而那些貼圖是參與者的照片轉譯出來的，不該是任何人連上來就讀得到的東西。
 *
 * 不經 Python 服務：清單來自 public/assets/gen 這個 Node 自己就在服務的目錄，
 * 轉一手只會讓匯入台在只起 Node 的開發情境下無法使用。
 */
function handleHostAvatars(req, res, searchParams) {
  if (req.method !== 'GET') {
    sendJSON(res, 405, { ok: false, error: 'method_not_allowed' });
    return;
  }
  if (!authorizeHost(req, res, searchParams)) return;
  listHistoricalAvatars(PUBLIC_DIR).then(
    (avatars) => sendJSON(res, 200, { ok: true, avatars }),
    () => sendJSON(res, 200, { ok: false, error: 'asset_scan_failed' }),
  );
}

function proxyGenerate(req, res) {
  if (req.method !== 'POST') {
    sendJSON(res, 405, { ok: false, error: 'method_not_allowed' });
    return;
  }

  // 逾量與滿載都回降級結果而非 429/503：對手機端而言這兩種情況與
  // 「生成失敗」沒有差別，都應該安靜地退回捏臉，不是彈出錯誤。
  const ip = clientIp(req);
  if (limiterFor(ip, Date.now()).check() !== 'ok') {
    sendJSON(res, 200, { ok: false, error: 'rate_limited', fallbackColors: DEFAULT_FALLBACK_COLORS });
    return;
  }
  // 隊伍滿了就不收照片 —— 先擋再讀，免得把數 MB 的上傳讀完才拒絕。
  // 這裡只是預檢，真正的判定在 enqueue()。
  if (generateQueue.size.waiting >= MAX_QUEUED_GENERATES) {
    sendJSON(res, 200, { ok: false, error: 'too_busy', fallbackColors: DEFAULT_FALLBACK_COLORS });
    return;
  }

  // 號碼牌由手機產生，用來輪詢 /api/generate/status。舊版手機沒帶就自己發一張，
  // 照樣排隊，只是看不到自己排第幾。
  const headerTicket = req.headers['x-gen-ticket'];
  const ticket = isValidTicket(headerTicket) ? headerTicket : randomBytes(16).toString('hex');

  const chunks = [];
  let size = 0;
  let aborted = false;

  req.on('data', (chunk) => {
    if (aborted) return;
    size += chunk.length;
    if (size > MAX_PHOTO_BYTES) {
      aborted = true;
      rejectTooLarge(req, res, { ok: false, error: 'photo_too_large', fallbackColors: DEFAULT_FALLBACK_COLORS });
      return;
    }
    chunks.push(chunk);
  });

  req.on('end', () => {
    if (aborted) return;
    const body = Buffer.concat(chunks);

    generateSeen.set(ticket, Date.now());
    const outcome = generateQueue.enqueue(ticket, (done) => forwardGenerate(ticket, body, res, done));
    if (outcome === 'full' || outcome === 'duplicate') {
      if (outcome === 'full') generateSeen.delete(ticket);
      sendJSON(res, 200, { ok: false, error: 'too_busy', fallbackColors: DEFAULT_FALLBACK_COLORS });
      return;
    }
    // 排隊中斷線（關分頁、App 被系統收掉）要讓出位子，否則後面的人
    // 會白等一個永遠不會送出的請求。但切出去幾秒也會斷，所以寬限一段時間，
    // 期間手機還在輪詢就不讓。已經在生成的由 forwardGenerate 自己處理。
    res.on('close', () => {
      setTimeout(() => {
        if (!seenRecently(ticket, SEEN_GRACE_MS) && generateQueue.cancel(ticket)) {
          generateSeen.delete(ticket);
        }
      }, SEEN_GRACE_MS).unref();
    });
  });
}

/**
 * 輪到了：把照片送去生成服務。done() 歸還排隊名額，必須在每一條結束路徑上呼叫。
 *
 * GENERATE_TIMEOUT_MS 從這裡才開始算 —— 排隊的時間不算在內。
 *
 * 結果一律存進 generateResults，連線還在的話也直接回給手機。
 */
function forwardGenerate(ticket, body, res, done) {
  // 排隊期間手機已經走了：不送。這是唯一還沒花錢就能省下來的時機。
  // 連線斷了但手機還在輪詢（切出去又切回來），照樣送，結果讓它用號碼牌領。
  if ((res.destroyed || res.writableEnded) && !seenRecently(ticket, SEEN_ALIVE_MS)) {
    generateSeen.delete(ticket);
    done();
    return;
  }

  // 名額只在生成服務回覆（或逾時、連不上）時歸還，手機斷線不算。
  //
  // 原本手機一斷線就歸還，但那時 Python 還在生成 —— 這裡立刻放下一個人
  // 進去，實際並發就超過 GEN_MAX_CONCURRENT，多出來的在 Python 的信號量上
  // 隱形排隊。GENERATE_TIMEOUT_MS 保證每一條路徑最後都會走到 done()。
  //
  // 同一次失敗可能同時觸發好幾個事件（回應中斷時 up 的 error/close 與
  // upstream 的 error 都可能來），所以收尾只做一次。
  let settled = false;
  const finish = () => {
    if (settled) return false;
    settled = true;
    done();
    return true;
  };

  // 生成服務沒開、逾時、或回到一半斷掉，都回降級結果讓參與者仍能進場（整合計畫 §3.5）。
  // 「回到一半斷掉」原本只歸還名額、不回手機 —— 手機的 fetch 沒有逾時，
  // 會永遠停在 92%，也不會退回捏臉。
  const degrade = (error) => {
    if (!finish()) return;
    const payload = { ok: false, error, fallbackColors: DEFAULT_FALLBACK_COLORS };
    keepResult(200, Buffer.from(JSON.stringify(payload)));
    if (res.destroyed || res.headersSent) return;
    sendJSON(res, 200, payload);
  };

  const keepResult = (statusCode, buf) => {
    generateSeen.delete(ticket);
    generateResults.put(ticket, statusCode, buf);
  };

  const upstream = http.request({
    host: VISION_HOST,
    port: VISION_PORT,
    path: '/generate',
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Content-Length': body.length },
    timeout: GENERATE_TIMEOUT_MS,
  }, (up) => {
    const out = [];
    up.on('data', (c) => out.push(c));
    up.on('end', () => {
      if (!finish()) return;
      const buf = Buffer.concat(out);
      keepResult(up.statusCode ?? 200, buf);
      if (res.destroyed || res.headersSent) return;   // 手機斷線了，等它回來領
      res.writeHead(up.statusCode ?? 200, {
        'Content-Type': 'application/json; charset=utf-8',
      });
      res.end(buf);
    });
    up.on('error', () => degrade('vision_service_unavailable'));
    // 沒有 error、也沒有 end 就關掉（連線被重設）也要收尾
    up.on('close', () => { if (!up.complete) degrade('vision_service_unavailable'); });
  });

  upstream.on('timeout', () => { upstream.destroy(); degrade('generation_timeout'); });
  upstream.on('error', () => degrade('vision_service_unavailable'));

  upstream.end(body);
}

/**
 * 手機輪詢自己排第幾。回應刻意很小、不限流 —— 它每 2 秒才問一次，
 * 而且不碰生成服務。
 *
 * state 為 done 代表結果已經好了、在 generateResults 裡等著領。
 * 輪詢同時也是「手機還在」的訊號（見 generateSeen）。
 */
function generateStatus(req, res) {
  const ticket = new URL(req.url, 'http://localhost').searchParams.get('ticket');
  if (isValidTicket(ticket) && generateResults.has(ticket)) {
    sendJSON(res, 200, { ok: true, state: 'done' });
    return;
  }
  const status = isValidTicket(ticket) ? generateQueue.status(ticket) : null;
  if (status) generateSeen.set(ticket, Date.now());
  if (!status) {
    sendJSON(res, 200, { ok: false });
    return;
  }
  sendJSON(res, 200, {
    ok: true,
    state: status.state,
    ...(status.state === 'queued' && {
      ahead: status.ahead,
      etaSec: Math.round(status.etaMs / 1000),
    }),
  });
}

/**
 * 斷線的手機用號碼牌領回生成結果，內容與 /api/generate 原本會回的一模一樣。
 * 領過就沒了；沒有這筆（過期、沒生成過、已領走）回 ok:false。
 */
function generateResult(req, res) {
  const ticket = new URL(req.url, 'http://localhost').searchParams.get('ticket');
  const entry = isValidTicket(ticket) ? generateResults.take(ticket) : null;
  if (!entry) {
    sendJSON(res, 200, { ok: false, error: 'result_not_found' });
    return;
  }
  res.writeHead(entry.statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': entry.body.length,
  });
  res.end(entry.body);
}


function handleRequest(req, res) {
  // decodeURIComponent 對不完整的百分比編碼（如 /%E0%A4%A）會同步拋 URIError。
  // 這個例外會從 request handler 冒出去成為 uncaughtException，直接終止行程 ——
  // 現場任何一支手機送出一個壞掉的網址，整個裝置就下線了。
  let urlPath;
  try {
    urlPath = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
  } catch {
    res.writeHead(400).end('Bad Request');
    return;
  }

  // 解碼後的路徑會被放進 302 的 Location 標頭。含 CR/LF 時 writeHead 會丟
  // ERR_INVALID_CHAR，而那是在 fs.readFile 的非同步回呼裡拋出的 ——
  // 沒有任何 try 接得到，整個 Gateway 直接結束。
  // 控制字元對合法的靜態資源路徑一律無用，在入口擋掉最乾淨。
  if (/[\u0000-\u001f\u007f]/.test(urlPath)) {
    res.writeHead(400).end('Bad Request');
    return;
  }

  // 大螢幕上傳合照底圖。走 HTTP 而非 WebSocket：一張 1080p 截圖遠大於
  // MAX_MESSAGE_BYTES(4KB)，而那個上限是擋惡意客戶端灌爆記憶體用的，
  // 不該為了單一功能對所有連線放寬。
  if (urlPath === '/api/screen-capture' && req.method === 'POST') {
    const chunks = [];
    let size = 0;
    let aborted = false;
    req.on('data', (chunk) => {
      if (aborted) return;
      size += chunk.length;
      if (size > MAX_PHOTO_BYTES) {
        aborted = true;
        rejectTooLarge(req, res, { ok: false, error: 'capture_too_large' });
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (aborted) return;
      let msg;
      try { msg = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
      catch { sendJSON(res, 400, { ok: false, error: 'bad_json' }); return; }

      // requestId 認不得就丟掉：它是伺服器剛剛才發出去的隨機值，
      // 猜不中等於這不是我們要的那張截圖。回呼回傳 false 即代表認不得。
      const accepted = onScreenCapture(
        msg?.requestId,
        typeof msg?.image === 'string' ? msg.image : null,
      );
      if (!accepted) { sendJSON(res, 200, { ok: false, error: 'unknown_request' }); return; }
      sendJSON(res, 200, { ok: true });
    });
    return;
  }

  if (urlPath === '/api/generate') {
    proxyGenerate(req, res);
    return;
  }

  if (urlPath === '/api/generate/status') {
    generateStatus(req, res);
    return;
  }

  if (urlPath === '/api/generate/result') {
    generateResult(req, res);
    return;
  }

  if (urlPath === '/api/preview') {
    proxyPreview(req, res);
    return;
  }

  // 進場問卷的題目。手機在生成角色的等待時間作答，那時還沒有 WebSocket，所以走 HTTP。
  // 公開讀取：題目本來就是要給每個參與者看的，裡面沒有任何人的資料。
  if (urlPath === '/api/persona-quiz') {
    if (req.method !== 'GET') { sendJSON(res, 405, { ok: false, error: 'method_not_allowed' }); return; }
    const view = getPersonaQuiz();
    sendJSON(res, 200, view ? { ok: true, ...view } : { ok: false });
    return;
  }

  // 這個行程是用哪個 commit 啟動的。git pull 之後沒重開的話，跟硬碟上的會不一樣
  if (urlPath === '/api/version') {
    sendJSON(res, 200, { ok: true, commit: buildCommit });
    return;
  }

  // 預設角色：生成服務掛了、換裝進不去時，手機改讓參與者從這幾個裡選一個先進場。
  // 公開讀取：沒有任何人的資料（不是照片生成的），而且不能靠生成服務
  if (urlPath === '/api/starters') {
    if (req.method !== 'GET') { sendJSON(res, 405, { ok: false, error: 'method_not_allowed' }); return; }
    sendJSON(res, 200, { ok: true, starters: getStarters() });
    return;
  }

  if (urlPath === '/api/dressup' || urlPath === '/api/dressup/catalog') {
    proxyDressup(req, res, urlPath === '/api/dressup' ? '/dressup' : '/dressup/catalog');
    return;
  }

  if (urlPath === '/api/styles') {
    proxyStyles(req, res);
    return;
  }

  // 主持電腦本機開的主辦端免輸入密鑰：直接把密鑰交給它（判斷條件與理由見 localHost.js）。
  // 不是本機一律 403，回應長得跟「沒有這個功能」一樣，不透露密鑰存不存在。
  // no-store：密鑰不能留在任何快取裡
  if (urlPath === '/api/host/local-key') {
    if (req.method !== 'GET') { sendJSON(res, 405, { ok: false, error: 'method_not_allowed' }); return; }
    const key = isLocalHostRequest(req) ? getHostKey() : null;
    if (!key) { sendJSON(res, 403, { ok: false, error: 'not_local' }, { 'Cache-Control': 'no-store' }); return; }
    sendJSON(res, 200, { ok: true, key }, { 'Cache-Control': 'no-store' });
    return;
  }

  if (urlPath === '/api/host/avatars') {
    handleHostAvatars(req, res, new URL(req.url, 'http://localhost').searchParams);
    return;
  }

  if (urlPath === '/api/host/history' || urlPath.startsWith('/api/host/history/')) {
    handleHostHistory(req, res, urlPath, new URL(req.url, 'http://localhost').searchParams);
    return;
  }

  // 大合照下載：QR Code 指向這裡（見 server/photos.js）。只收合照檔名的形狀，
  // 其餘一律 404，data/ 底下的其他檔案（state.json 有主辦密鑰）碰不到
  if (urlPath.startsWith('/photos/')) {
    const file = photosDir && photoPath(photosDir, urlPath);
    if (!file) { res.writeHead(404).end('Not Found'); return; }
    fs.readFile(file, (err, data) => {
      if (err) { res.writeHead(404).end('Not Found'); return; }
      res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-cache' });
      res.end(data);
    });
    return;
  }

  const filePath = resolveStatic(urlPath);

  if (!filePath) {
    res.writeHead(403).end('Forbidden');
    return;
  }

  const notFound = (err) => {
    // 目錄請求少了尾斜線時，補上再試一次（/controller → /controller/）
    if (err.code === 'EISDIR' || (err.code === 'ENOENT' && !path.extname(filePath))) {
      res.writeHead(302, { Location: encodeURI(`${urlPath.replace(/\/$/, '')}/`) }).end();
      return;
    }
    res.writeHead(404).end('Not Found');
  };
  fs.stat(filePath, (statErr, stat) => {
    if (statErr) { notFound(statErr); return; }
    if (stat.isDirectory()) { notFound({ code: 'EISDIR' }); return; }
    sendStatic(req, res, filePath, stat, notFound);
  });
}

  return { handleRequest, resolveStatic };
}
