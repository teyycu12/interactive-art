/**
 * 今天的紀念卡：「今天的合照」。
 *
 * 參考 AI 拍照亭與活動平台的「帶得走的東西」。原本手機上只有「你認識了 N 個人」
 * 這個數字，活動一結束就什麼都沒留下；而那些人正是這場活動真正的產物。
 * 名單來自 server/encounters.js，伺服器已依關係深淺排好序。
 *
 * 版面像一格像素遊戲畫面：天空、地磚，自己站在中間，今天遇見的人站在旁邊與後面，
 * 每個人頭上一塊名牌；上方是 RPG 對話框（誰的今天、遇見幾個人），下方是狀態欄。
 * 中文用一般的清晰字體（像素化過，筆畫多的字會糊），英數用 Silkscreen 像素字型。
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
  story: { W: 1080, H: 1920, s: 1, box: 220, horizon: 880, back: 1090, front: 1468, status: 1510, rows: 4 },
  post: { W: 1080, H: 1350, s: 0.8, box: 40, horizon: 520, back: 650, front: 962, status: 1010, rows: 2 },
};
const INK = '#1A1D33';
const WHITE = '#FBF4EC';
/** 黑框裡字的硬陰影：比黑底亮一階才看得到（陰影用黑色，在黑框上等於沒有） */
const SHADE = '#4A4E66';
const FONT = '"PingFang TC", "Noto Sans TC", "Microsoft JhengHei", sans-serif';
/**
 * 像素中文（Fusion Pixel 12px 比例寬，OFL-1.1）：只用在對話框標題與名牌這種短字。
 * 字級一定要是 12 的整數倍（24、36、48、60），不然像素會被內插成半格、糊掉；
 * 只有 400 一種粗細，不能設 700 —— 瀏覽器自己加粗會把每個像素往外抹一圈。
 * 狀態欄這種小字、長字仍用 FONT。載不到時退回 FONT，卡照樣做得出來。
 */
const PIXEL_CJK = `"Fusion Pixel 12", ${FONT}`;

/**
 * 專展色系（Pixel Air 主視覺，方案 A／C）：
 *   夜場深藍 #1A1D33 當框與輪廓、主色橘 #FF8C5A 當重點色、輔色藍紫 #A2B2DA 當天空、
 *   卡片底 #F2D8C0 當地板、背景米白 #FBF4EC 當白字。
 * 人格不再各自換色 —— 卡片要跟海報、三折頁放在一起還看得出是同一個展；
 * 人格靠狀態欄那隻像素動物辨認。
 * sky 由上到下四段，段與段之間用棋盤點陣過渡 —— 老遊戲機沒有漸層，只有抖色。
 */
const BRAND = { accent: '#FF8C5A', sky: ['#8E9FD0', '#A2B2DA', '#C2CDE8', '#DDE3F3'] };
const GROUND = ['#F2D8C0', '#E8C6A6'];   // 卡片底的沙色兩階
const GROUND_EDGE = '#D2A684';

/** 專題介紹網站（showcase/，部署在 Netlify）。卡片右下角的 QR 連到這裡：分享出去，看的人才知道這是什麼 */
export const SHOWCASE_URL = 'https://pixelair-tahrd.netlify.app';

/**
 * 像素小圖。每個字元一格：k 墨線、w 白，其餘字母查 colors；'.' 透明。
 * 手工點的，不用 emoji —— 彩色 emoji 經過像素字的二值化會糊成一團（第一版的人格欄就是）。
 */
const SPRITES = {
  // 怎麼認識的（shared/encounters.js 的 id）：畫在每個人名牌右邊
  pair: { colors: { f: '#E8475F' }, rows: ['.kk.kk.', 'kffkffk', 'kfffffk', 'kfffffk', '.kfffk.', '..kfk..', '...k...'] },
  wave: { colors: { f: '#F5C79A' }, rows: ['..k.k.k.', '.kfkfkfk', '.kfkfkfk', 'kkfffffk', 'kfkffffk', '.kffffk.', '..kkkk..'] },
  cheers: { colors: { f: '#F2B53A' }, rows: ['kkkkk..', 'kwwwkk.', 'kfffk.k', 'kfffk.k', 'kfffkk.', 'kfffk..', '.kkk...'] },
  message: { colors: {}, rows: ['.kkkkk.', 'kwwwwwk', 'kwkwkwk', 'kwwwwwk', '.kkkkk.', '.kk....', '.k.....'] },
  topic: { colors: { f: '#9FD4F5' }, rows: ['.kkkkk.', 'kfffffk', 'kfkfkfk', 'kfffffk', '.kkkkk.', '....kk.', '.....k.'] },
  decode: { colors: { f: '#F2B53A' }, rows: ['.kkk...', 'kfffk..', 'kf.fkkk', 'kfffkfk', '.kkk.k.', '.......', '.......'] },
  assist: { colors: { f: '#FF7A2F' }, rows: ['..kkk..', '.kfkfk.', 'kffkffk', 'kkkkkkk', 'kffkffk', '.kfkfk.', '..kkk..'] },
  harvest: { colors: { f: '#C08A4A' }, rows: ['..kkk..', '.k...k.', 'kkkkkkk', 'kfkfkfk', 'kfkfkfk', 'kfkfkfk', '.kkkkk.'] },
  bingo: { colors: { f: '#F2B53A' }, rows: ['...k...', '..kfk..', 'kkkfkkk', 'kfffffk', '.kfffk.', 'kfkkkfk', 'kk...kk'] },
  // 人格動物（shared/persona.js 的 id）：狀態欄「人格」那一行
  tiger: { colors: { f: '#FF8A2F', p: '#F4A3B5' }, rows: ['..kk...kk..', '.kffk.kffk.', '.kfkfkfkfk.', 'kffffkffffk', 'kfkffffkffk', 'kkffffffffk', 'kffwwwwwffk', '.kfwwpwwfk.', '..kfwwwfk..', '...kkkkk...'] },
  koala: { colors: { f: '#A3ABB5', p: '#F4B6C2' }, rows: ['.kkk...kkk.', 'kpppk.kpppk', 'kppfkkkfppk', '.kfffffffk.', 'kffkfffkffk', 'kfffkkkfffk', 'kffkkkkkffk', '.kffkkkffk.', '..kfffffk..', '...kkkkk...'] },
  owl: { colors: { f: '#8A5A3C', y: '#F2B53A' }, rows: ['k.........k', 'kk.kkkkk.kk', 'kfkfffffkfk', 'kwwwfffwwwk', 'kwkwfffwkwk', 'kwwwfyfwwwk', '.kfffyfffk.', '.kffffffk..', '..kfffffk..', '...kkkkk...'] },
  peacock: { colors: { f: '#1FA89A', c: '#2F5BD8', y: '#F2B53A' }, rows: ['.c.c.c.....', '.k.k.k.....', '..kkkk.....', '.kffffk....', 'kfwkffk....', 'kfwwffyyk..', 'kffffffkk..', '.kfffffk...', '.kfcfcfk...', '.kkkkkkk...'] },
  chameleon: { colors: { f: '#5DBB3A', y: '#F2D13A' }, rows: ['..kkkkk....', '.kfffffk...', 'kffkkkffk..', 'kfkyykfffk.', 'kfkykkffffk', 'kffkkkffffk', '.kffffffffk', '..kfffkkkk.', '..kfk.kfk..', '..kk...kk..'] },
};

/** 畫一張像素小圖，u 是一格的大小。回傳寬度 */
function drawSprite(g, id, x, y, u) {
  const sp = SPRITES[id];
  if (!sp) return 0;
  const colors = { k: INK, w: WHITE, ...sp.colors };
  sp.rows.forEach((row, r) => [...row].forEach((ch, col) => {
    const color = colors[ch];
    if (!color) return;
    g.fillStyle = color;
    g.fillRect(x + col * u, y + r * u, u, u);
  }));
  return sp.rows[0].length * u;
}

/** QR 的格子（true＝深色）。函式庫由 node_modules 直出；載不到就不畫，卡照樣做得出來 */
let qrLib = null;
async function qrModules(text) {
  try {
    qrLib ??= import('/vendor/qrcode.mjs');
    const { default: qrcode } = await qrLib;
    const q = qrcode(0, 'M');
    q.addData(text);
    q.make();
    const n = q.getModuleCount();
    return Array.from({ length: n }, (_, r) => Array.from({ length: n }, (_, c) => q.isDark(r, c)));
  } catch {
    return null;
  }
}

/**
 * 站位：前後兩排，相對畫面中央的 dx 與身高。最熟的站前排、靠自己最近。
 * 後排的腳要高過前排名牌的頂端 —— 第一次排成交錯的一團，前排名牌整塊蓋在後排人的臉上。
 * 後排一律成對、左右對稱，而且不站正中間：只有一個人時，不管偏一邊（像落單）
 * 還是站自己正後方（頭從自己的名牌上冒出來，像疊羅漢）都很怪。
 * 所以 5、6 人時後排 2 位，7、8 人時後排 4 位，其餘站前排。
 */
const FRONT = [{ dx: -290, h: 285 }, { dx: 290, h: 285 }, { dx: -462, h: 275 }, { dx: 462, h: 275 }];
const BACK = { 2: [-210, 210], 4: [-415, -175, 175, 415] };
const BACK_H = 235;
const ME_H = 380;

/** 站位表：依人數決定前後排各幾位（最熟的在前排） */
export function slotsFor(n) {
  const nb = n <= 4 ? 0 : n <= 6 ? 2 : 4;
  const front = FRONT.slice(0, n - nb).map((o) => ({ ...o, row: 'front' }));
  const back = (BACK[nb] ?? []).map((dx) => ({ dx, h: BACK_H, row: 'back' }));
  return [...front, ...back];
}

/**
 * 細長的角色要畫高一點。拍照生成的角色（寬高比約 0.45）比捏臉的像素角色（0.74）瘦，
 * 同樣的身高看起來小一號、地板空一大片；依寬高比補到最多 1.2 倍。
 */
const heightBoost = (img) => (img ? Math.min(1.2, Math.max(1, 0.74 / (img.width / img.height))) : 1);

/** 肖像最多等 4 秒（avatarPortrait 自己也有逾時）；拿不到就畫名字首字 */
const portrait = (avatar) => (avatar
  ? Promise.race([avatarPortrait(avatar), new Promise((r) => setTimeout(() => r(null), 4500))]).catch(() => null)
  : Promise.resolve(null));

/**
 * Silkscreen（英數）與 Fusion Pixel（中文，約 600KB）。兩個各自載、各自失敗：
 * 載不到的就退回系統字，卡照樣做得出來。只在第一次開紀念卡時才下載。
 */
let fontReady = null;
function loadPixelFont() {
  if (!fontReady) {
    const add = async (family, url, weight) => {
      const f = new FontFace(family, `url(${url})`, { weight });
      document.fonts.add(await f.load());
    };
    fontReady = Promise.allSettled([
      add('Silkscreen', '/vendor/silkscreen-700.woff2', '700'),
      add('Fusion Pixel 12', '/vendor/fusion-pixel-12.woff2', '400'),
    ]);
  }
  return Promise.race([fontReady, new Promise((r) => setTimeout(r, 4000))]);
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
 * 卡片上的字。字級寫成 base × scale（沿用排版時的單位），直接用向量字畫，不做像素化。
 *
 * 曾經把中文也畫成像素字（小字級畫好、二值化、整數倍放大），實際在手機上看
 * 「數、轉、譯」這種筆畫多的字糊成一團、讀不出來（2026-12-03 使用者回饋）。
 * 像素感交給場景、角色、對話框與小圖示；英數用 Silkscreen —— 它本身就是像素字型，放大照樣清楚。
 * @returns {number} 實際畫出的寬度
 */
function pixelText(g, str, x, y, { base = 16, scale = 3, color = INK, align = 'left', font = FONT, weight = 700, maxW = Infinity, shadow = null } = {}) {
  const px = base * scale;
  // 系統字一律粗體才撐得住；像素字型照它自己的粗細（Fusion 只有 400，硬加粗會糊）
  const w8 = font === PIXEL_CJK ? 400 : font.includes('Silkscreen') ? weight : Math.max(weight, 700);
  g.font = `${w8} ${px}px ${font}`;
  let s = String(str);
  if (g.measureText(s).width > maxW) s = clip(g, s, maxW);
  const w = g.measureText(s).width;
  g.textAlign = align;
  g.textBaseline = 'top';
  // 硬陰影：往右下錯開一格、不模糊，像老遊戲對話框裡的字
  if (shadow) {
    const o = font === PIXEL_CJK ? scale : Math.max(3, Math.round(px / 14));   // 像素字：剛好錯開字的一格
    g.fillStyle = shadow;
    g.fillText(s, Math.round(x) + o, Math.round(y + px * 0.1) + o);
  }
  g.fillStyle = color;
  g.fillText(s, Math.round(x), Math.round(y + px * 0.1));
  g.textAlign = 'left';
  return w;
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
 *          peers: {name: string, avatar: object|null, via?: string[]}[], eventName?: string, minutes?: number|null,
 *          format?: 'story'|'post'}} me
 * @returns {Promise<HTMLCanvasElement>}
 */
export async function makeKeepsake({ name, avatar, persona, peers, score = 0, minutes = null, eventName = '', format = 'story' }) {
  const F = KEEPSAKE_FORMATS[format] ?? KEEPSAKE_FORMATS.story;
  const { W, H, s: S } = F;
  const T = BRAND;
  const named = peers.filter((p) => p.name);
  const cast = named.slice(0, 8);
  const slots = slotsFor(cast.length);
  const [, qr, mine, ...faces] = await Promise.all([
    loadPixelFont(), qrModules(SHOWCASE_URL), portrait(avatar), ...cast.map((p) => portrait(p.avatar)),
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
  const people = cast.map((p, i) => ({ ...slots[i], p, img: faces[i] }))
    .map((o) => ({
      x: cx0 + o.dx * S, y: F[o.row] + (o.row === 'front' ? -10 : 0), h: o.h * S * heightBoost(o.img),
      img: o.img, label: o.p.name, via: o.p.via?.[0], me: false,
    }));
  people.push({ x: cx0, y: F.front + 14 * S, h: ME_H * S * heightBoost(mine), img: mine, label: name, me: true });
  people.sort((a, b) => a.y - b.y);
  for (const o of people) {
    // 腳下的影子：扁的像素橢圓（三層方塊疊出來）
    const sw = o.h * 0.5;
    g.fillStyle = o.me ? T.accent : 'rgba(26, 29, 51, .18)';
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
    const base = 12;   // 像素字型的原生字級，只放大整數倍
    // 先量字寬決定名牌寬：用實際要畫的字級量（小字量了再乘倍數會差幾 px，名字就被截成「Y…」）
    g.font = `400 ${base * sc}px ${PIXEL_CJK}`;
    const tw = Math.ceil(Math.min(g.measureText(o.label).width, (o.me ? 420 : 170) * Math.max(S, 0.8)));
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
    pixelText(g, o.label, o.x, by + U * 1.5, { base, scale: sc, align: 'center', color: INK, maxW: tw + 1, font: PIXEL_CJK });
    // 怎麼認識的：名牌右上角一個像素小圖（只放最主要的那一種，伺服器排在第一個）
    if (!o.me && SPRITES[o.via]) {
      const iu = Math.max(5, Math.round(6 * S));
      drawSprite(g, o.via, bx + bw - iu * 3, by - iu * 4, iu);
    }
  }
  // ── 上方對話框：誰的今天、遇見幾個人
  const bx0 = 54;
  const bw0 = W - bx0 * 2;
  const bh0 = Math.round((format === 'story' ? 372 : 330) / U) * U;
  pixelBox(g, bx0, F.box, bw0, bh0);
  const tx = bx0 + 60;
  // 第一行：這場活動的名稱（主辦端設定的）。分享出去時看的人才知道這是什麼場合
  pixelText(g, eventName || 'PixelAir', tx, F.box + 44, eventName
    ? { base: 12, scale: 3, color: T.accent, maxW: bw0 - 120, font: PIXEL_CJK }
    : { base: 12, scale: 3, color: T.accent, font: 'Silkscreen, monospace' });
  pixelText(g, `${name} 的今天`, tx, F.box + 104, { base: 12, scale: 4, color: WHITE, maxW: bw0 - 120, shadow: SHADE, font: PIXEL_CJK });
  const n = named.length;
  if (n > 0) {
    const lead = pixelText(g, '遇見了', tx, F.box + bh0 - 118, { base: 12, scale: 5, color: WHITE, shadow: SHADE, font: PIXEL_CJK });
    const num = pixelText(g, String(n), tx + lead + 18, F.box + bh0 - 156, { base: 20, scale: 6, color: T.accent, font: 'Silkscreen, monospace', shadow: SHADE });
    pixelText(g, '個人！', tx + lead + num + 30, F.box + bh0 - 118, { base: 12, scale: 5, color: WHITE, shadow: SHADE, font: PIXEL_CJK });
  } else {
    pixelText(g, '今天我來過這裡！', tx, F.box + bh0 - 118, { base: 12, scale: 5, color: WHITE, shadow: SHADE, font: PIXEL_CJK });
  }
  // 對話框右下角的「繼續」小三角（RPG 的那個▼）
  g.fillStyle = T.accent;
  const ax = bx0 + bw0 - 60;
  const ay = F.box + bh0 - 54;
  g.fillRect(ax - U * 3, ay, U * 6, U);
  g.fillRect(ax - U * 2, ay + U, U * 4, U);
  g.fillRect(ax - U, ay + U * 2, U * 2, U);

  // ── 下方狀態欄：一行一個數據，標籤靠左、數值靠右；右側是連到專題網站的 QR
  const tally = encounterTally(named);
  const rows = [];
  if (persona) rows.push(['人格', `${persona.name}・${persona.style}`, persona.id]);
  if (tally[0]) rows.push(['最常', `${encounterLabel([tally[0].id])} ×${tally[0].count}`, tally[0].id]);
  if (minutes > 0) rows.push(['在場', minutes >= 60 ? `${Math.floor(minutes / 60)} 小時 ${minutes % 60} 分` : `${minutes} 分鐘`]);
  if (score > 0) rows.push(['分數', `${score}`]);
  if (!rows.length) rows.push(['狀態', '初次登場']);
  const shown = rows.slice(0, F.rows);
  const rowH = shown.length > 3 ? 60 : 72;
  const sh = Math.round((Math.max(shown.length, 2) * rowH + 84) / U) * U;
  pixelBox(g, bx0, F.status, bw0, sh);
  // QR：白底（安靜區 3 格）壓在框的右側，模組本身就是方塊，跟整張卡同一種顆粒
  let valueRight = bx0 + bw0 - 60;
  if (qr) {
    const n = qr.length;
    const quiet = 3;
    const mod = Math.max(3, Math.floor((sh - 60) / (n + quiet * 2)));
    const side = mod * (n + quiet * 2);
    const qx = bx0 + bw0 - 30 - side;
    const qy = F.status + (sh - side) / 2;
    g.fillStyle = WHITE;
    g.fillRect(qx, qy, side, side);
    g.fillStyle = INK;
    qr.forEach((row, r) => row.forEach((dark, col) => {
      if (dark) g.fillRect(qx + (col + quiet) * mod, qy + (r + quiet) * mod, mod, mod);
    }));
    valueRight = qx - 36;
  }
  shown.forEach(([k, v, icon], i) => {
    const ry = F.status + 46 + i * rowH;
    pixelText(g, k, tx, ry, { base: 14, scale: 3, color: T.sky[0] });
    const vw = pixelText(g, v, valueRight, ry, { base: 14, scale: 3, color: WHITE, align: 'right', maxW: valueRight - tx - 150, shadow: SHADE });
    // 數值左邊一個像素小圖（人格動物、互動圖示）
    let left = valueRight - vw;
    if (icon && SPRITES[icon]) {
      const iu = SPRITES[icon].rows[0].length > 8 ? 7 : 8;
      const iw = SPRITES[icon].rows[0].length * iu;
      const ih = SPRITES[icon].rows.length * iu;
      left -= iw + 14;
      drawSprite(g, icon, left, ry + 27 - ih / 2, iu);
    }
    // 標籤與數值之間的點線，像遊戲的狀態表
    g.fillStyle = 'rgba(251,244,236,.35)';
    for (let dx = tx + 150; dx < left - 24; dx += U * 3) g.fillRect(dx, ry + 30, U, U);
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
  g.fillStyle = 'rgba(26,29,51,.08)';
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
