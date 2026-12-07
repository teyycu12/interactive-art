/**
 * 今天的紀念卡：「今天的合照」。
 *
 * 參考 AI 拍照亭與活動平台的「帶得走的東西」。原本手機上只有「你認識了 N 個人」
 * 這個數字，活動一結束就什麼都沒留下；而那些人正是這場活動真正的產物。
 * 名單來自 server/encounters.js，伺服器已依關係深淺排好序。
 *
 * 版面像一張像素合照：天空上寫「遇見了 N 個人」（整張最大的字），地上自己站在聚光燈下，
 * 今天遇見的人站在旁邊與後面，每個人頭上一塊名牌；下方一張米色資料卡與 QR。
 * 標題與名牌用像素中文，資料卡的小字用一般清晰字體，英數用 Silkscreen。
 * 曾經上下各一個深藍對話框：像遊戲畫面截圖而不像合照，視線被框搶走（2026-12-03 設計審查）。
 * 前兩版（整面高彩、收藏卡）被評為「不好看、沒有自己的特色」—— 這個作品的特色
 * 就是像素角色，所以卡片的主角是「我和今天遇見的人站在一起」，不是數字。
 *
 * 全部在手機上畫，不經伺服器：不多一個端點，也不必把別人的頭像打包傳來傳去 ——
 * 手機本來就有 SOCIAL_SELF 送來的名單與外觀。
 */

import { avatarPortrait } from '/shared/avatarSprite.js';
import { encounterLabel } from '/shared/encounters.js';
// 卡片是畫在 canvas 上的，DOM 的翻譯層看不到：畫字前在這裡翻（英文模式才有作用）
import { t } from './i18n.js';

/**
 * 兩種尺寸。手機上最常見的去處是 IG／FB 限時動態（9:16），4:5 給貼文用。
 * 限動頂端約 200px 會被 App 的頭像列蓋住，那一段只放天空。
 * s 是場景（角色、名牌）的縮放；head 標題頂端；num／lead 大數字與旁邊「遇見了」的放大倍數；horizon 地平線；
 * back／front 後排與前排的腳；status 資料卡頂端、card 資料卡高度；rows 資料卡最多幾行。
 */
export const KEEPSAKE_FORMATS = {
  story: { W: 1080, H: 1920, s: 1, head: 236, num: 12, lead: 6, horizon: 900, back: 1100, front: 1478, status: 1536, card: 264, rows: 3 },
  post: { W: 1080, H: 1350, s: 0.8, head: 40, num: 7, lead: 5, horizon: 540, back: 666, front: 974, status: 1030, card: 228, rows: 2 },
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
const GROUND = ['#F2D8C0', '#E7C5A5'];   // 卡片底的沙色兩階
const GROUND_FAR = '#ECCEB2';             // 遠處格子小於兩格像素時改成平塗，不然會閃成雜訊
const GROUND_EDGE = '#D2A684';

/** 專題介紹網站（showcase/，部署在 Netlify）。卡片右下角的 QR 連到這裡：分享出去，看的人才知道這是什麼 */
export const SHOWCASE_URL = 'https://pixelair-tahrd.netlify.app';

/**
 * 像素小圖。每個字元一格：k 墨線、w 白，其餘字母查 colors；'.' 透明。
 * 手工點的，不用 emoji —— 彩色 emoji 經過像素字的二值化會糊成一團（第一版的人格欄就是）。
 */
const SPRITES = {
  // 怎麼認識的（shared/encounters.js 的 id）：資料卡「最常」那一行。
  // 曾經畫在每個人的名牌上，但看卡的人不知道杯子、手掌代表什麼，只是讓名牌變擠
  bird: { colors: {}, rows: ['kk...kk', '..k.k..', '...k...'] },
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
const ME_H = 400;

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
function pixelText(g, str, x, y, { base = 16, scale = 3, color = INK, align = 'left', font = FONT, weight = 700, maxW = Infinity, shadow = null, outline = null } = {}) {
  str = t(String(str));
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
  // 外框：上下左右斜角各描一次，寬度剛好是字的一格像素。寫在天空上的字靠它跟背景分開
  if (outline) {
    // Silkscreen 的大數字只描細細一圈：描太粗會把 8、0 中間的洞填掉
    const o = font === PIXEL_CJK ? scale : Math.max(3, Math.round(px / 40));
    g.fillStyle = outline;
    for (const dx of [-o, 0, o]) for (const dy of [-o, 0, o]) {
      if (dx || dy) g.fillText(s, Math.round(x) + dx, Math.round(y + px * 0.1) + dy);
    }
  }
  g.fillStyle = color;
  g.fillText(s, Math.round(x), Math.round(y + px * 0.1));
  g.textAlign = 'left';
  return w;
}

/** 量字寬，規則跟 pixelText 一樣（先量才能置中整行） */
function textW(g, str, { base = 16, scale = 3, font = FONT, weight = 700 } = {}) {
  str = t(String(str));
  const w8 = font === PIXEL_CJK ? 400 : font.includes('Silkscreen') ? weight : Math.max(weight, 700);
  g.font = `${w8} ${base * scale}px ${font}`;
  return g.measureText(String(str)).width;
}

/** 像素卡片：深藍外框、四角缺一格，右下一道硬陰影 */
function pixelCard(g, x, y, w, h, { fill = WHITE, line = INK, u = 6 } = {}) {
  const rect = (dx, dy, color) => {
    g.fillStyle = color;
    g.fillRect(x + dx + u, y + dy, w - u * 2, h);
    g.fillRect(x + dx, y + dy + u, w, h - u * 2);
  };
  rect(u * 2, u * 2, line);
  rect(0, 0, line);
  g.fillStyle = fill;
  g.fillRect(x + u, y + u, w - u * 2, h - u * 2);
}

/**
 * @param {{name: string, avatar: object, persona: object|null,
 *          peers: {name: string, avatar: object|null, via?: string[]}[], eventName?: string, minutes?: number|null,
 *          format?: 'story'|'post'}} me
 * @returns {Promise<HTMLCanvasElement>}
 */
export async function makeKeepsake({ name, avatar, persona, peers, minutes = null, eventName = '', format = 'story' }) {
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
  const cx0 = W / 2;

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
  // 限動頂端會被 App 的頭像列蓋住，只放幾隻小鳥，不讓那一段空著
  if (F.head > 200) {
    for (let k = 0; k < 3; k++) {
      drawSprite(g, 'bird', Math.round((120 + k * 300 + rnd() * 160) / U) * U, Math.round((70 + rnd() * 90) / U) * U, U);
    }
  }

  // ── 標題：寫在天空上，不加框。左上角是活動名稱（像海報角落的活動標），
  //    下面置中「誰的今天 → 遇見了 N 個人」（整張最大）。
  //    限動最上面約 200px 會被 IG 的頭像列蓋住，所以名稱放在 head（那條線之下），不貼頂
  const tag = eventName || 'PixelAir';
  const tagOpt = eventName
    ? { base: 12, scale: 4, font: PIXEL_CJK }
    : { base: 12, scale: 4, font: 'Silkscreen, monospace', weight: 700 };
  const tagX = 54;
  const tagW = Math.min(textW(g, tag, tagOpt), W - tagX * 2 - U * 8);
  const tagBw = Math.round((tagW + U * 8) / U) * U;
  const tagBh = U * 12;
  g.fillStyle = INK;
  g.fillRect(tagX + U, F.head, tagBw - U * 2, tagBh);
  g.fillRect(tagX, F.head + U, tagBw, tagBh - U * 2);
  pixelText(g, tag, tagX + U * 4, F.head + U * 2, { ...tagOpt, color: T.accent, maxW: tagW + 1 });

  const nameY = F.head + tagBh + U * 5;
  pixelText(g, `${name} 的今天`, cx0, nameY, { base: 12, scale: 4, color: INK, align: 'center', maxW: W - 160, outline: WHITE, font: PIXEL_CJK });

  const n = named.length;
  const heroY = nameY + 48 + U * 4;
  const numPx = 20 * F.num;
  const lead = { base: 12, scale: F.lead, font: PIXEL_CJK };
  const numOpt = { base: 20, scale: F.num, font: 'Silkscreen, monospace', weight: 700 };
  let heroBottom = heroY + numPx;
  if (n > 0) {
    const gap = U * 4;
    const w1 = textW(g, '遇見了', lead);
    const w2 = textW(g, String(n), numOpt);
    const w3 = textW(g, '個人！', lead);
    let x = cx0 - (w1 + w2 + w3 + gap * 2) / 2;
    // 大數字與旁邊的字底部對齊（Silkscreen 的數字約佔字級的六成高）
    const leadY = heroY + numPx * 0.62 - 12 * F.lead * 0.55;
    pixelText(g, '遇見了', x, leadY, { ...lead, color: INK, outline: WHITE });
    x += w1 + gap;
    pixelText(g, String(n), x, heroY, { ...numOpt, color: T.accent, outline: WHITE });
    x += w2 + gap;
    pixelText(g, '個人！', x, leadY, { ...lead, color: INK, outline: WHITE });
    heroBottom = heroY + numPx * 0.75;
  } else {
    pixelText(g, '今天我來過這裡！', cx0, heroY, { ...lead, color: INK, align: 'center', outline: WHITE });
    heroBottom = heroY + 12 * F.lead;
  }

  // 雲：標題下方到地平線之間，位置由名字決定
  for (let k = 0; k < 3; k++) {
    const u = U * (rnd() < 0.5 ? 3 : 4);
    const top = heroBottom + U * 6;
    const cx = Math.round((rnd() * (W - u * 16)) / U) * U;
    const cy = Math.round((top + rnd() * Math.max(0, F.horizon - top - u * 7)) / U) * U;
    cloud(g, cx, cy, u);
  }

  // ── 地面：真的透視格（往中央消失點收），一列一列畫。太遠、格子小於兩格像素的地方平塗
  const D0 = 200;
  const K = 11500;   // 列的疏密：越大越近處的格子越高
  const CW = 6.8;    // 欄的疏密：越大格子越窄
  for (let y = F.horizon; y < H; y += U) {
    const depth = y - F.horizon + D0;
    if ((depth * depth) / K < U * 2) {
      g.fillStyle = GROUND_FAR;
      g.fillRect(0, y, W, U);
      continue;
    }
    const row = Math.floor(K / depth);
    let runX = 0;
    let runC = null;
    for (let x = 0; x <= W; x += U) {
      const col = Math.floor(((x + U / 2 - cx0) * CW) / depth);
      const color = x === W ? null : GROUND[(row + col) & 1];
      if (color !== runC) {
        if (runC) { g.fillStyle = runC; g.fillRect(runX, y, x - runX, U); }
        runX = x;
        runC = color;
      }
    }
  }
  g.fillStyle = GROUND_EDGE;
  g.fillRect(0, F.horizon, W, U * 2);

  // ── 自己的聚光燈：從天上斜斜打下來的一道光，腳下一圈亮的地磚
  const meY = F.front + 14 * S;
  const meH = ME_H * S * heightBoost(mine);
  const beamTop = heroBottom + U * 4;
  g.fillStyle = 'rgba(251, 244, 236, .28)';
  for (let y = beamTop; y < meY; y += U) {
    const t = (y - beamTop) / (meY - beamTop);
    const half = Math.round((50 + t * meH * 0.42) / U) * U;
    g.fillRect(cx0 - half, y, half * 2, U);
  }
  const spot = meH * 0.62;
  g.fillStyle = WHITE;
  [[0.62, -2], [0.86, -1], [1, 0], [0.86, 1], [0.62, 2]].forEach(([f, r]) => {
    const half = Math.round((spot * f) / 2 / U) * U;
    g.fillRect(cx0 - half, meY + r * U * 2 - U, half * 2, U * 2);
  });

  // ── 角色：後排先畫
  const people = cast.map((p, i) => ({ ...slots[i], p, img: faces[i] }))
    .map((o) => ({
      x: cx0 + o.dx * S, y: F[o.row] + (o.row === 'front' ? -10 : 0), h: o.h * S * heightBoost(o.img),
      img: o.img, label: o.p.name, me: false,
    }));
  people.push({ x: cx0, y: meY, h: meH, img: mine, label: name, me: true });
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
  // 名牌最後畫，才不會被別人擋住。發到 IG 上卡片會縮到手機寬，名牌字至少 36px 才讀得到
  for (const o of people) {
    const sc = o.me ? 4 : 3;
    const base = 12;   // 像素字型的原生字級，只放大整數倍
    // 先量字寬決定名牌寬：用實際要畫的字級量（小字量了再乘倍數會差幾 px，名字就被截成「Y…」）
    // 前排兩人相隔約 170px，別人的名牌最多四個中文字寬，不然會疊在一起
    const tw = Math.ceil(Math.min(textW(g, o.label, { base, scale: sc, font: PIXEL_CJK }), o.me ? 460 : 148));
    const bw = Math.round((tw + U * 6) / U) * U;
    const bh = Math.round((base * 1.3 * sc + U * 2) / U) * U;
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
    pixelText(g, o.label, o.x, by + U, { base, scale: sc, align: 'center', color: INK, maxW: tw + 1, font: PIXEL_CJK });
  }

  // ── 資料卡：米色卡片，標籤靠左、數值靠右；右側是連到專題網站的 QR
  // 分數拿掉了：「120 分」對看卡的人沒有意義（2026-12-03 設計審查）
  const tally = encounterTally(named);
  const rows = [];
  if (persona) rows.push(['人格', `${persona.name}・${persona.style}`, persona.id]);
  if (tally[0]) rows.push(['最常', `${encounterLabel([tally[0].id])} ×${tally[0].count}`, tally[0].id]);
  if (minutes > 0) rows.push(['在場', minutes >= 60 ? `${Math.floor(minutes / 60)} 小時 ${minutes % 60} 分` : `${minutes} 分鐘`]);
  if (!rows.length) rows.push(['狀態', '初次登場']);
  const shown = rows.slice(0, F.rows);
  const bx0 = 54;
  const bw0 = W - bx0 * 2 - U * 2;
  const sh = F.card;
  const tx = bx0 + 48;
  pixelCard(g, bx0, F.status, bw0, sh);
  let valueRight = bx0 + bw0 - 48;
  if (qr) {
    const n = qr.length;
    const quiet = 2;
    const cap = 36;
    const mod = Math.max(3, Math.floor((sh - 48 - cap) / (n + quiet * 2)));
    const side = mod * (n + quiet * 2);
    const qx = bx0 + bw0 - 30 - side;
    const qy = F.status + Math.round((sh - side - cap) / 2);
    g.fillStyle = INK;
    qr.forEach((row, r) => row.forEach((dark, col) => {
      if (dark) g.fillRect(qx + (col + quiet) * mod, qy + (r + quiet) * mod, mod, mod);
    }));
    pixelText(g, '掃我看展', qx + side / 2, qy + side, { base: 12, scale: 2, color: INK, align: 'center', font: PIXEL_CJK });
    // QR 與資料之間一條虛線隔開
    g.fillStyle = 'rgba(26, 29, 51, .25)';
    for (let y = F.status + U * 4; y < F.status + sh - U * 4; y += U * 2) g.fillRect(qx - 30, y, U / 2, U);
    valueRight = qx - 60;
  }
  const rowH = 64;
  const rowsTop = F.status + Math.round((sh - shown.length * rowH) / 2) + 6;
  shown.forEach(([k, v, icon], i) => {
    const ry = rowsTop + i * rowH;
    pixelText(g, k, tx, ry, { base: 14, scale: 3, color: SHADE });
    const vw = pixelText(g, v, valueRight, ry, { base: 14, scale: 3, color: INK, align: 'right', maxW: valueRight - tx - 150 });
    // 數值左邊一個像素小圖（人格動物、互動圖示）
    let left = valueRight - vw;
    if (icon && SPRITES[icon]) {
      const iu = SPRITES[icon].rows[0].length > 8 ? 6 : 7;
      const iw = SPRITES[icon].rows[0].length * iu;
      const ih = SPRITES[icon].rows.length * iu;
      left -= iw + 14;
      drawSprite(g, icon, left, ry + 26 - ih / 2, iu);
    }
    // 標籤與數值之間的點線，像遊戲的狀態表
    g.fillStyle = 'rgba(26, 29, 51, .22)';
    for (let dx = tx + 140; dx < left - 24; dx += U * 3) g.fillRect(dx, ry + 30, U, U);
  });

  // ── 頁尾：作品名與日期，寫在地磚上
  const d = new Date();
  const footY = F.status + sh + U * 2 + 26;
  pixelText(g, 'PIXELAIR', bx0 + 6, footY, { base: 12, scale: 3, color: INK, font: 'Silkscreen, monospace' });
  pixelText(g, `${d.getFullYear()}.${String(d.getMonth() + 1).padStart(2, '0')}.${String(d.getDate()).padStart(2, '0')}`,
    bx0 + bw0 + U * 2 - 6, footY, { base: 12, scale: 3, color: INK, align: 'right', font: 'Silkscreen, monospace' });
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
