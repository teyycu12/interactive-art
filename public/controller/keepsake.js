/**
 * 今天的紀念卡：「今天的合照」。
 *
 * 參考 AI 拍照亭與活動平台的「帶得走的東西」。原本手機上只有「你認識了 N 個人」
 * 這個數字，活動一結束就什麼都沒留下；而那些人正是這場活動真正的產物。
 * 名單來自 server/encounters.js，伺服器已依關係深淺排好序。
 *
 * 版面像一格像素遊戲畫面：天空、地磚，自己站在中間，今天遇見的人站在旁邊與後面，
 * 每個人頭上一塊名牌；上方是 RPG 對話框（誰的今天、遇見幾個人），下方是狀態欄。
 * 中文也畫成像素字（小字級畫好、去掉半透明邊、整數倍放大），英數用 Silkscreen。
 * 前兩版（整面高彩、收藏卡）被評為「不好看、沒有自己的特色」—— 這個作品的特色
 * 就是像素角色，所以卡片的主角是「我和今天遇見的人站在一起」，不是數字。
 *
 * 全部在手機上畫，不經伺服器：不多一個端點，也不必把別人的頭像打包傳來傳去 ——
 * 手機本來就有 SOCIAL_SELF 送來的名單與外觀。
 */

import { avatarPortrait } from '/shared/avatarSprite.js';
import { encounterLabel } from '/shared/encounters.js';

/**
 * 兩種尺寸。手機上最常見的去處是 IG／FB 限時動態（9:16），4:5 給貼文用。
 * 限動頂端約 200px 會被 App 的頭像列蓋住，那一段只放天空。
 * s 是場景（角色、名牌）的縮放；horizon 地平線；back／front 後排與前排的腳；
 * box 對話框頂端；status 狀態欄頂端。
 */
export const KEEPSAKE_FORMATS = {
  story: { W: 1080, H: 1920, s: 1, box: 220, horizon: 880, back: 1080, front: 1440, status: 1510, rows: 3 },
  post: { W: 1080, H: 1350, s: 0.8, box: 40, horizon: 520, back: 640, front: 940, status: 1010, rows: 2 },
};
const INK = '#141210';
const WHITE = '#FFFDF7';
const FONT = '"PingFang TC", "Noto Sans TC", "Microsoft JhengHei", sans-serif';

/**
 * 每種人格一個重點色（名牌、數字、自己腳下的光圈），天空用它的淺色。
 * sky 由上到下四段，段與段之間用棋盤點陣過渡 —— 老遊戲機沒有漸層，只有抖色。
 */
const THEMES = {
  tiger: { accent: '#FF7A2F', sky: ['#FFD9B8', '#FFE6CF', '#FFF0E0', '#FFF7EE'] },
  peacock: { accent: '#12A89A', sky: ['#9EE3DA', '#BDEDE6', '#D8F5F0', '#EEFBF8'] },
  koala: { accent: '#7D6BF0', sky: ['#C9C1FF', '#DAD4FF', '#E8E4FF', '#F4F2FF'] },
  owl: { accent: '#E89B12', sky: ['#9FB4F2', '#BCCBF6', '#D7E0FA', '#EEF2FD'] },
  chameleon: { accent: '#4FA82E', sky: ['#BFEBA6', '#D3F2C2', '#E5F8DA', '#F3FCEE'] },
  none: { accent: '#F0477A', sky: ['#FFC2D3', '#FFD6E1', '#FFE6EC', '#FFF3F6'] },
};
const GROUND = ['#E8D3A8', '#DDC394'];   // 地磚兩色，跟場上的木地板同一家族
const GROUND_EDGE = '#C9A877';

/**
 * 站位：前後兩排，相對畫面中央的 dx 與身高。最熟的站前排、靠自己最近。
 * 後排的腳要高過前排名牌的頂端 —— 第一次排成交錯的一團，前排名牌整塊蓋在後排人的臉上。
 */
const SLOTS = [
  { row: 'front', dx: -260, h: 280 },
  { row: 'front', dx: 260, h: 280 },
  { row: 'front', dx: -450, h: 270 },
  { row: 'front', dx: 450, h: 270 },
  { row: 'back', dx: -170, h: 230 },
  { row: 'back', dx: 170, h: 230 },
  { row: 'back', dx: -410, h: 225 },
  { row: 'back', dx: 410, h: 225 },
];
const ME_H = 340;

/** 肖像最多等 4 秒（avatarPortrait 自己也有逾時）；拿不到就畫名字首字 */
const portrait = (avatar) => (avatar
  ? Promise.race([avatarPortrait(avatar), new Promise((r) => setTimeout(() => r(null), 4500))]).catch(() => null)
  : Promise.resolve(null));

/** Silkscreen 只有英數；載不到就退回系統字，卡照樣做得出來 */
let fontReady = null;
function loadPixelFont() {
  if (!fontReady) {
    fontReady = (async () => {
      const f = new FontFace('Silkscreen', 'url(/vendor/silkscreen-700.woff2)', { weight: '700' });
      document.fonts.add(await f.load());
    })().catch(() => {});
  }
  return Promise.race([fontReady, new Promise((r) => setTimeout(r, 2000))]);
}

/** 今天做過的互動依次數排序（跨所有人的 via 加總）。純函式，方便測試 */
export function encounterTally(peers) {
  const n = new Map();
  for (const p of peers) for (const v of p.via ?? []) n.set(v, (n.get(v) ?? 0) + 1);
  return [...n].map(([id, count]) => ({ id, count })).sort((a, b) => b.count - a.count);
}

/** 由名字算出固定的亂數種子：同一個人每次存的卡雲朵位置一樣 */
function seeded(str) {
  let h = 2166136261;
  for (const ch of str) h = Math.imul(h ^ ch.codePointAt(0), 16777619);
  return () => { h = Math.imul(h ^ (h >>> 15), 2246822507); h ^= h >>> 13; return ((h >>> 0) % 10000) / 10000; };
}

/**
 * 像素字：先用小字級畫在小畫布上，把半透明的邊（反鋸齒）二值化，再整數倍放大、不平滑。
 * 中文沒有現成的像素字型可以離線帶著走，這是讓中文跟角色同一種顆粒的辦法。
 * @returns {number} 實際畫出的寬度
 */
function pixelText(g, str, x, y, { base = 16, scale = 3, color = INK, align = 'left', font = FONT, weight = 700, maxW = Infinity } = {}) {
  const m = document.createElement('canvas').getContext('2d');
  m.font = `${weight} ${base}px ${font}`;
  let s = String(str);
  if (m.measureText(s).width * scale > maxW) s = clip(m, s, maxW / scale);
  const w = Math.ceil(m.measureText(s).width) + 2;
  const h = Math.ceil(base * 1.3);
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const t = c.getContext('2d');
  t.font = m.font;
  t.textBaseline = 'top';
  t.fillStyle = color;
  t.fillText(s, 1, Math.round(base * 0.1));
  const img = t.getImageData(0, 0, w, h);
  for (let i = 3; i < img.data.length; i += 4) img.data[i] = img.data[i] >= 100 ? 255 : 0;
  t.putImageData(img, 0, 0);
  const dw = w * scale;
  const left = align === 'center' ? x - dw / 2 : align === 'right' ? x - dw : x;
  g.imageSmoothingEnabled = false;
  g.drawImage(c, Math.round(left), Math.round(y), dw, h * scale);
  return dw;
}

/** RPG 對話框：黑底、白色內框、四角缺一格（像素圓角） */
function pixelBox(g, x, y, w, h, { fill = INK, line = WHITE, u = 6 } = {}) {
  g.fillStyle = fill;
  g.fillRect(x + u, y, w - u * 2, h);
  g.fillRect(x, y + u, w, h - u * 2);
  g.fillStyle = line;
  g.fillRect(x + u * 3, y + u * 2, w - u * 6, u);
  g.fillRect(x + u * 3, y + h - u * 3, w - u * 6, u);
  g.fillRect(x + u * 2, y + u * 3, u, h - u * 6);
  g.fillRect(x + w - u * 3, y + u * 3, u, h - u * 6);
}

/**
 * @param {{name: string, avatar: object, persona: object|null, score?: number,
 *          peers: {name: string, avatar: object|null, via?: string[]}[], format?: 'story'|'post'}} me
 * @returns {Promise<HTMLCanvasElement>}
 */
export async function makeKeepsake({ name, avatar, persona, peers, score = 0, format = 'story' }) {
  const F = KEEPSAKE_FORMATS[format] ?? KEEPSAKE_FORMATS.story;
  const { W, H, s: S } = F;
  const T = THEMES[persona?.id] ?? THEMES.none;
  const named = peers.filter((p) => p.name);
  const cast = named.slice(0, SLOTS.length);
  const [, mine, ...faces] = await Promise.all([
    loadPixelFont(), portrait(avatar), ...cast.map((p) => portrait(p.avatar)),
  ]);

  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const g = c.getContext('2d');
  g.imageSmoothingEnabled = false;
  const rnd = seeded(name || 'PixelAir');
  const U = 6;   // 一個「像素」= 6px，所有邊框、雲、地磚都對齊這個格

  // ── 天空：四段色，段與段之間兩列棋盤點陣
  const bandH = Math.round(F.horizon / 4 / U) * U;
  T.sky.forEach((col, i) => {
    g.fillStyle = col;
    g.fillRect(0, i * bandH, W, i === 3 ? F.horizon - i * bandH : bandH);
    if (i > 0) {
      g.fillStyle = T.sky[i - 1];
      for (let yy = 0; yy < 2; yy++) {
        for (let xx = (yy % 2); xx * U * 2 < W; xx++) g.fillRect(xx * U * 2 + (yy % 2) * U, i * bandH + yy * U * 2, U * 2, U * 2);
      }
    }
  });
  // 雲：幾團白色方塊，位置由名字決定
  for (let k = 0; k < 4; k++) {
    const cx = Math.round((rnd() * (W - 260)) / U) * U;
    const cy = Math.round((F.box + 360 * S + rnd() * (F.horizon - F.box - 560 * S)) / U) * U;
    cloud(g, cx, cy, U * (rnd() < 0.5 ? 3 : 4));
  }

  // ── 地面：地磚越近越大（假透視），地平線一條深色邊
  for (let yy = F.horizon, row = 0; yy < H; row++) {
    const th = Math.round((24 + (yy - F.horizon) * 0.09) / U) * U;
    const tw = th * 2;
    const shift = 0;
    for (let xx = -shift, k = 0; xx < W; xx += tw, k++) {
      g.fillStyle = GROUND[(k + row) % 2];
      g.fillRect(xx, yy, tw, th);
    }
    yy += th;
  }
  g.fillStyle = GROUND_EDGE;
  g.fillRect(0, F.horizon, W, U * 2);

  // ── 角色：後排先畫
  const cx0 = W / 2;
  const people = cast.map((p, i) => ({ ...SLOTS[i], p, img: faces[i] }))
    .map((o) => ({ x: cx0 + o.dx * S, y: F[o.row] + (o.row === 'front' ? -10 : 0), h: o.h * S, img: o.img, label: o.p.name, me: false }));
  people.push({ x: cx0, y: F.front + 10 * S, h: ME_H * S, img: mine, label: name, me: true });
  people.sort((a, b) => a.y - b.y);
  for (const o of people) {
    // 腳下的影子：扁的像素橢圓（三層方塊疊出來）
    const sw = o.h * 0.5;
    g.fillStyle = o.me ? T.accent : 'rgba(80, 52, 20, .22)';
    g.fillRect(o.x - sw / 2, o.y - U, sw, U * 2);
    g.fillRect(o.x - sw / 2 + U * 2, o.y - U * 2, sw - U * 4, U * 4);
    if (o.img) {
      const w = (o.img.width / o.img.height) * o.h;
      g.drawImage(o.img, Math.round(o.x - w / 2), Math.round(o.y - o.h), Math.round(w), Math.round(o.h));
    } else {
      g.fillStyle = WHITE;
      g.fillRect(o.x - o.h * 0.25, o.y - o.h * 0.75, o.h * 0.5, o.h * 0.5);
      pixelText(g, (o.label || '?').slice(0, 1), o.x, o.y - o.h * 0.68, { base: 16, scale: Math.max(2, Math.round(o.h / 60)), align: 'center' });
    }
  }
  // 名牌最後畫，才不會被別人擋住
  for (const o of people) {
    const sc = o.me ? 3 : 2;
    const base = o.me ? 14 : 13;
    const m = g;   // 先量字寬決定名牌寬
    m.font = `700 ${base}px ${FONT}`;
    const tw = Math.min(m.measureText(o.label).width * sc, (o.me ? 420 : 170) * Math.max(S, 0.8));
    const bw = Math.round((tw + U * 6) / U) * U;
    const bh = Math.round((base * 1.3 * sc + U * 3) / U) * U;
    const bx = Math.round((o.x - bw / 2) / U) * U;
    const by = Math.round((o.y - o.h - bh - U * 3) / U) * U;
    g.fillStyle = INK;
    g.fillRect(bx + U, by, bw - U * 2, bh);
    g.fillRect(bx, by + U, bw, bh - U * 2);
    g.fillStyle = o.me ? T.accent : WHITE;
    g.fillRect(bx + U, by + U, bw - U * 2, bh - U * 2);
    // 名牌下方的小三角，指向頭頂
    g.fillStyle = INK;
    g.fillRect(o.x - U * 2, by + bh, U * 4, U);
    g.fillRect(o.x - U, by + bh + U, U * 2, U);
    pixelText(g, o.label, o.x, by + U * 1.5, { base, scale: sc, align: 'center', color: o.me ? WHITE : INK, maxW: tw });
  }
  // ── 上方對話框：誰的今天、遇見幾個人
  const bx0 = 54;
  const bw0 = W - bx0 * 2;
  const bh0 = Math.round((format === 'story' ? 318 : 262) / U) * U;
  pixelBox(g, bx0, F.box, bw0, bh0);
  const tx = bx0 + 60;
  pixelText(g, `${name} 的今天`, tx, F.box + 50, { base: 16, scale: 3, color: WHITE, maxW: bw0 - 120 });
  const n = named.length;
  if (n > 0) {
    const lead = pixelText(g, '遇見了', tx, F.box + bh0 - 118, { base: 16, scale: 4, color: WHITE });
    const num = pixelText(g, String(n), tx + lead + 18, F.box + bh0 - 156, { base: 20, scale: 6, color: T.accent, font: 'Silkscreen, monospace' });
    pixelText(g, '個人！', tx + lead + num + 30, F.box + bh0 - 118, { base: 16, scale: 4, color: WHITE });
  } else {
    pixelText(g, '今天我來過這裡！', tx, F.box + bh0 - 118, { base: 16, scale: 4, color: WHITE });
  }
  // 對話框右下角的「繼續」小三角（RPG 的那個▼）
  g.fillStyle = T.accent;
  const ax = bx0 + bw0 - 60;
  const ay = F.box + bh0 - 54;
  g.fillRect(ax - U * 3, ay, U * 6, U);
  g.fillRect(ax - U * 2, ay + U, U * 4, U);
  g.fillRect(ax - U, ay + U * 2, U * 2, U);

  // ── 下方狀態欄：一行一個數據，標籤靠左、數值靠右
  const tally = encounterTally(named);
  const rows = [];
  if (persona) rows.push(['人格', `${persona.emoji} ${persona.name}`]);
  if (tally[0]) rows.push(['最常', `${encounterLabel([tally[0].id])} ×${tally[0].count}`]);
  if (score > 0) rows.push(['分數', `${score}`]);
  if (!rows.length) rows.push(['狀態', '初次登場']);
  const shown = rows.slice(0, F.rows);
  const rowH = 66;
  const sh = Math.round((shown.length * rowH + 84) / U) * U;
  pixelBox(g, bx0, F.status, bw0, sh);
  shown.forEach(([k, v], i) => {
    const ry = F.status + 46 + i * rowH;
    pixelText(g, k, tx, ry, { base: 14, scale: 3, color: T.sky[0] });
    // 標籤與數值之間的點線，像遊戲的狀態表
    g.fillStyle = 'rgba(255,253,247,.35)';
    for (let dx = tx + 150; dx < bx0 + bw0 - 360; dx += U * 3) g.fillRect(dx, ry + 30, U, U);
    pixelText(g, v, bx0 + bw0 - 60, ry, { base: 14, scale: 3, color: WHITE, align: 'right', maxW: 520 });
  });

  // ── 頁尾：作品名與日期，寫在地磚上
  const d = new Date();
  const footY = Math.min(H - 70, F.status + sh + 40);
  pixelText(g, 'PIXELAIR', bx0 + 6, footY, { base: 10, scale: 3, color: INK, font: 'Silkscreen, monospace' });
  pixelText(g, `${d.getFullYear()}.${String(d.getMonth() + 1).padStart(2, '0')}.${String(d.getDate()).padStart(2, '0')}`,
    bx0 + bw0 - 6, footY, { base: 10, scale: 3, color: INK, align: 'right', font: 'Silkscreen, monospace' });
  return c;
}

/** 像素雲：三層方塊疊成的一團 */
function cloud(g, x, y, u) {
  g.fillStyle = WHITE;
  g.fillRect(x + u * 3, y, u * 6, u);
  g.fillRect(x + u, y + u, u * 12, u);
  g.fillRect(x, y + u * 2, u * 16, u * 2);
  g.fillStyle = 'rgba(20,18,16,.08)';
  g.fillRect(x, y + u * 4, u * 16, u);
}

/** canvas 轉成 PNG blob（預覽與分享共用同一份，不重畫） */
export function keepsakeBlob(canvas) {
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('toBlob failed'))), 'image/png'));
}

/** 名字太長就截斷加刪節號，不要擠到隔壁格 */
function clip(g, text, maxW) {
  if (g.measureText(text).width <= maxW) return text;
  const chars = [...text];
  while (chars.length && g.measureText(`${chars.join('')}…`).width > maxW) chars.pop();
  return `${chars.join('')}…`;
}

/**
 * 交給系統分享（iOS／Android 會出現「儲存影像」）；不支援就直接下載。
 * @param {Blob} blob keepsakeBlob() 的結果
 * @returns {Promise<'shared'|'downloaded'|'cancelled'>}
 */
export async function saveKeepsake(blob, filename = 'keepsake.png') {
  const file = new File([blob], filename, { type: 'image/png' });
  if (navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title: '今天的紀念卡' });
      return 'shared';
    } catch (err) {
      if (err?.name === 'AbortError') return 'cancelled';
      // 分享失敗（權限、瀏覽器限制）就退回下載
    }
  }
  const url = URL.createObjectURL(blob);
  const a = Object.assign(document.createElement('a'), { href: url, download: filename });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
  return 'downloaded';
}
