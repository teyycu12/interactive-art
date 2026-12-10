/**
 * 今天的紀念卡：「新朋友圖鑑」（2026-12-10 改版，照組員設計的 memory-card-dex 版型）。
 *
 * 參考 AI 拍照亭與活動平台的「帶得走的東西」。原本手機上只有「你認識了 N 個人」
 * 這個數字，活動一結束就什麼都沒留下；而那些人正是這場活動真正的產物。
 * 名單來自 server/encounters.js，伺服器已依關係深淺排好序。
 *
 * 版面（直式 9:16，設計稿 360×640，這裡全部 ×3 畫成 1080×1920）：
 *   藍色標頭（活動名稱＋橘色日期牌）→「今日收集的新朋友 N 人」→ 圖鑑格（每格 NO.xx、角色、名字）
 *   → 深藍狀態框（自己的角色、名字、人格、三行互動紀錄）→ 右下角 PIXEL AIR。
 * 圖鑑格依人數排：1–3 人一排、4 人 2×2、5–9 人 3 欄、10 人以上 4 欄；超過 12 人最後一格寫「+N」。
 *
 * 設計稿是 HTML＋html-to-image（CDN 載入），這裡改成直接畫 canvas：
 * 前端相依不走 CDN（展場網路不通就整個壞掉），canvas 也不必處理角色圖的 CORS。
 * 上一版（真的展場房間當合照背景）與連到專題網站的 QR 在這次改版拿掉了。
 *
 * 全部在手機上畫，不經伺服器：手機本來就有 SOCIAL_SELF 送來的名單與外觀。
 */

import { avatarPortrait } from '/shared/avatarSprite.js';
// 卡片是畫在 canvas 上的，DOM 的翻譯層看不到：畫字前在這裡翻（英文模式才有作用）
import { t } from './i18n.js';

/** 限動尺寸（9:16） */
export const KEEPSAKE_SIZE = { W: 1080, H: 1920 };
/** 設計稿是 360×640，所有尺寸 ×3 */
const S = 3;

/** 配色：PixelAir 文宣配色方案 B（夏日冷調），跟設計稿同一組 */
const C = {
  blue: '#4F64A8', lilac: '#A2B2DA', orange: '#FF8C5A',
  navy: '#1A1D33', navy2: '#2B2F4A', ink2: '#4A4E66',
  mist: '#E4E9F6', paper: '#FFFDF8', rose: '#C9B9BC',
};
const ZH = '"PingFang TC", "Noto Sans TC", "Noto Sans CJK TC", "Microsoft JhengHei", sans-serif';
const PX = 'Silkscreen, monospace';
/** 圖鑑最多幾格（含「+N」那格） */
const CAP = 12;

/**
 * 像素小圖。每個字元一格：k 墨線、w 白，其餘字母查 colors；'.' 透明。
 * 手工點的，不用 emoji —— 彩色 emoji 經過像素字的二值化會糊成一團（第一版的人格欄就是）。
 */
const SPRITES = {
  // 怎麼認識的（shared/encounters.js 的 id）：互動紀錄每一行最前面，旁邊有文字說明。
  // 曾經只畫在名牌上，看卡的人不知道杯子、手掌代表什麼，只是讓名牌變擠
  pair: { colors: { f: '#E8475F' }, rows: ['.kk.kk.', 'kffkffk', 'kfffffk', 'kfffffk', '.kfffk.', '..kfk..', '...k...'] },
  wave: { colors: { f: '#F5C79A' }, rows: ['..k.k.k.', '.kfkfkfk', '.kfkfkfk', 'kkfffffk', 'kfkffffk', '.kffffk.', '..kkkk..'] },
  cheers: { colors: { f: '#F2B53A' }, rows: ['kkkkk..', 'kwwwkk.', 'kfffk.k', 'kfffk.k', 'kfffkk.', 'kfffk..', '.kkk...'] },
  message: { colors: {}, rows: ['.kkkkk.', 'kwwwwwk', 'kwkwkwk', 'kwwwwwk', '.kkkkk.', '.kk....', '.k.....'] },
  topic: { colors: { f: '#9FD4F5' }, rows: ['.kkkkk.', 'kfffffk', 'kfkfkfk', 'kfffffk', '.kkkkk.', '....kk.', '.....k.'] },
  decode: { colors: { f: '#F2B53A' }, rows: ['.kkk...', 'kfffk..', 'kf.fkkk', 'kfffkfk', '.kkk.k.', '.......', '.......'] },
  assist: { colors: { f: '#FF7A2F' }, rows: ['..kkk..', '.kfkfk.', 'kffkffk', 'kkkkkkk', 'kffkffk', '.kfkfk.', '..kkk..'] },
  harvest: { colors: { f: '#C08A4A' }, rows: ['..kkk..', '.k...k.', 'kkkkkkk', 'kfkfkfk', 'kfkfkfk', 'kfkfkfk', '.kkkkk.'] },
  bingo: { colors: { f: '#F2B53A' }, rows: ['...k...', '..kfk..', 'kkkfkkk', 'kfffffk', '.kfffk.', 'kfkkkfk', 'kk...kk'] },
  // 人格動物（shared/persona.js 的 id）：互動紀錄標題右邊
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
  const colors = { k: C.navy, w: '#FBF4EC', ...sp.colors };
  sp.rows.forEach((row, r) => [...row].forEach((ch, col) => {
    const color = colors[ch];
    if (!color) return;
    g.fillStyle = color;
    g.fillRect(x + col * u, y + r * u, u, u);
  }));
  return sp.rows[0].length * u;
}

/** Silkscreen（英數像素字，由 node_modules 直出）。載不到就退回系統字，卡照樣做得出來 */
let fontReady = null;
function loadPixelFont() {
  if (!fontReady) {
    fontReady = (async () => {
      const f = new FontFace('Silkscreen', 'url(/vendor/silkscreen-700.woff2)', { weight: '700' });
      document.fonts.add(await f.load());
    })().catch(() => {});
  }
  return Promise.race([fontReady, new Promise((r) => setTimeout(r, 4000))]);
}

/** 肖像最多等 4.5 秒（avatarPortrait 自己也有逾時）；拿不到就畫名字首字 */
const portrait = (avatar) => (avatar
  ? Promise.race([avatarPortrait(avatar), new Promise((r) => setTimeout(() => r(null), 4500))])
    .then((img) => (img ? trimAlpha(img) : null)).catch(() => null)
  : Promise.resolve(null));

/**
 * 圖鑑格的排法：依格數決定欄數與每格高度（設計稿單位，畫的時候再 ×3）。純函式，方便測試。
 * @param {number} total 要畫的格數（含「+N」那格）
 * @param {number} area 圖鑑區可用的高度
 */
export function dexLayout(total, area) {
  const cols = total <= 3 ? Math.max(total, 1) : total === 4 ? 2 : total <= 9 ? 3 : 4;
  const rows = Math.ceil(total / cols);
  const slotH = Math.min(total <= 3 ? 190 : 150, Math.floor((area - (rows - 1) * 9) / rows));
  return { cols, rows, slotH };
}

/** 寫字（尺寸用設計稿單位）。回傳實際寬度（卡片 px） */
function text(g, str, x, y, { size = 12, weight = 700, color = C.navy, font = ZH, align = 'left', maxW = Infinity, spacing = 0 } = {}) {
  const s0 = t(String(str));
  g.font = `${weight} ${size * S}px ${font}`;
  g.textAlign = align;
  g.textBaseline = 'alphabetic';
  if ('letterSpacing' in g) g.letterSpacing = `${spacing * S}px`;
  const s = clip(g, s0, maxW);
  const w = g.measureText(s).width;
  g.fillStyle = color;
  g.fillText(s, Math.round(x), Math.round(y));
  if ('letterSpacing' in g) g.letterSpacing = '0px';
  g.textAlign = 'left';
  return w;
}

function textWidth(g, str, { size = 12, weight = 700, font = ZH, spacing = 0 } = {}) {
  g.font = `${weight} ${size * S}px ${font}`;
  if ('letterSpacing' in g) g.letterSpacing = `${spacing * S}px`;
  const w = g.measureText(t(String(str))).width;
  if ('letterSpacing' in g) g.letterSpacing = '0px';
  return w;
}

/** 像素階梯外框（設計稿的 .mc-pxbox）：框畫在盒子外面一圈、四角缺一格 */
function pxBox(g, x, y, w, h, fill, border, b = 3 * S) {
  g.fillStyle = border;
  g.fillRect(x, y - b, w, h + b * 2);
  g.fillRect(x - b, y, w + b * 2, h);
  g.fillStyle = fill;
  g.fillRect(x, y, w, h);
}

/**
 * 裁掉肖像四周的透明邊。生成角色的原圖上下左右都留了空，不裁的話
 * 「置中」會看起來偏下、角色也比框小一圈。讀不到像素（跨網域）就原圖照用。
 */
function trimAlpha(img) {
  try {
    const w = img.width;
    const h = img.height;
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const g = c.getContext('2d');
    g.drawImage(img, 0, 0);
    const a = g.getImageData(0, 0, w, h).data;
    let x0 = w; let y0 = h; let x1 = -1; let y1 = -1;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (a[(y * w + x) * 4 + 3] > 8) {
          if (x < x0) x0 = x;
          if (x > x1) x1 = x;
          if (y < y0) y0 = y;
          if (y > y1) y1 = y;
        }
      }
    }
    if (x1 < 0) return img;
    const out = document.createElement('canvas');
    out.width = x1 - x0 + 1;
    out.height = y1 - y0 + 1;
    out.getContext('2d').drawImage(c, x0, y0, out.width, out.height, 0, 0, out.width, out.height);
    return out;
  } catch {
    return img;
  }
}

/** 把肖像貼進方框：等比縮放、水平置中；圖鑑格靠底（腳踩在名字上），自己的框上下置中 */
function drawFit(g, img, x, y, w, h, { center = false } = {}) {
  const k = Math.min(h / img.height, w / img.width);
  const dw = img.width * k;
  const dh = img.height * k;
  const dy = center ? (h - dh) / 2 : h - dh;
  g.drawImage(img, Math.round(x + (w - dw) / 2), Math.round(y + dy), Math.round(dw), Math.round(dh));
}

/** 拿不到肖像時：一個方塊寫名字第一個字 */
function drawInitial(g, label, x, y, w, h) {
  const side = Math.min(w, h) * 0.7;
  g.fillStyle = C.mist;
  g.fillRect(x + (w - side) / 2, y + h - side, side, side);
  text(g, [...(label || '?')][0], x + w / 2, y + h - side * 0.3, { size: side / S * 0.5, align: 'center', color: C.ink2, weight: 900 });
}

/**
 * @param {{name: string, avatar: object, persona: object|null,
 *          peers: {name: string, avatar: object|null, via?: string[]}[], eventName?: string, minutes?: number|null,
 *          theme?: string|null}} me
 * @returns {Promise<HTMLCanvasElement>}
 */
export async function makeKeepsake({ name, avatar, persona, peers, minutes = null, eventName = '' }) {
  const { W, H } = KEEPSAKE_SIZE;
  const named = peers.filter((p) => p.name);
  const n = named.length;
  const shown = named.slice(0, n > CAP ? CAP - 1 : CAP);
  const extra = n - shown.length;
  const [, mine, ...faces] = await Promise.all([
    loadPixelFont(), portrait(avatar), ...shown.map((p) => portrait(p.avatar)),
  ]);

  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const g = c.getContext('2d');
  g.imageSmoothingEnabled = false;
  g.fillStyle = C.mist;
  g.fillRect(0, 0, W, H);

  const headBottom = drawHead(g, eventName);
  const status = drawStatus(g, { name, mine, persona, named, minutes });
  // 「今日收集的新朋友 N 人」
  const barY = headBottom + 6 * S + 16 * S + 18 * S;
  text(g, '今日收集的新朋友', 22 * S, barY, { size: 12, weight: 500, color: C.ink2 });
  const unitW = text(g, '人', W - 22 * S, barY, { size: 12, weight: 500, color: C.ink2, align: 'right' });
  text(g, String(n), W - 22 * S - unitW - 3 * S, barY + S, { size: 18, weight: 900, color: C.blue, align: 'right' });

  // 圖鑑格：夾在「N 人」那一行與狀態框之間，垂直置中
  const top = barY + 10 * S;
  const bottom = status.top - 12 * S;
  drawDex(g, { shown, faces, extra, top, bottom });
  // 右下角品牌字
  text(g, 'PIXEL AIR', W - 16 * S, H - 6 * S, { size: 8, font: PX, color: C.ink2, align: 'right', spacing: 0.5 });
  return c;
}

/** 藍色標頭：小字 kicker、活動名稱、右下橘色日期牌，底下一排像素鋸齒。回傳標頭底部的 y */
function drawHead(g, eventName) {
  const { W } = KEEPSAKE_SIZE;
  const h = 92 * S;
  g.fillStyle = C.blue;
  g.fillRect(0, 0, W, h);
  // 鋸齒：6 寬藍、6 寬空，高 6
  for (let x = 0; x < W; x += 12 * S) g.fillRect(x, h, 6 * S, 6 * S);

  // Silkscreen 沒有「·」（會畫成短橫線），中間的點自己畫一格
  const kw = text(g, 'PIXEL AIR', 20 * S, 30 * S, { size: 10, font: PX, color: C.lilac, spacing: 0.5 });
  g.fillStyle = C.lilac;
  g.fillRect(20 * S + kw + 5 * S, 30 * S - 5 * S, 2 * S, 2 * S);
  text(g, 'FRIEND DEX', 20 * S + kw + 12 * S, 30 * S, { size: 10, font: PX, color: C.lilac, spacing: 0.5 });
  const title = eventName || 'PIXEL AIR';
  // 活動名稱太長就縮一級（設計稿的 .is-long），再長就截斷
  const long = textWidth(g, title, { size: 30, weight: 900, spacing: 3 }) > 200 * S;
  text(g, title, 20 * S, 72 * S, long
    ? { size: 24, weight: 900, color: C.paper, spacing: 1, maxW: 200 * S }
    : { size: 30, weight: 900, color: C.paper, spacing: 3 });

  // 日期牌：右下角，橘底深藍字
  const d = new Date();
  const date = `${d.getFullYear()}.${String(d.getMonth() + 1).padStart(2, '0')}.${String(d.getDate()).padStart(2, '0')}`;
  const dw = textWidth(g, date, { size: 13, weight: 700 });
  const bw = dw + 18 * S;
  const bh = 24 * S;
  const bx = W - 20 * S - bw;
  const by = h - 16 * S - bh;
  pxBox(g, bx, by, bw, bh, C.orange, C.orange);
  text(g, date, bx + bw / 2, by + 17.5 * S, { size: 13, weight: 700, color: C.navy, align: 'center' });
  return h;
}

/** 圖鑑格：每格紙白底、淡紫像素框，左上 NO.xx，中間角色，下面名字 */
function drawDex(g, { shown, faces, extra, top, bottom }) {
  const { W } = KEEPSAKE_SIZE;
  const x0 = 22 * S;
  const gridW = W - x0 * 2;
  if (!shown.length) {
    const mid = (top + bottom) / 2;
    text(g, '今天我來過這裡！', W / 2, mid - 4 * S, { size: 18, weight: 900, align: 'center' });
    text(g, '下次換你認識新朋友', W / 2, mid + 20 * S, { size: 13, weight: 500, color: C.ink2, align: 'center' });
    return;
  }
  const total = shown.length + (extra > 0 ? 1 : 0);
  const { cols, rows, slotH } = dexLayout(total, (bottom - top) / S);
  const gap = 9 * S;
  const sw = (gridW - gap * (cols - 1)) / cols;
  const sh = slotH * S;
  const gridH = rows * sh + (rows - 1) * gap;
  const y0 = top + Math.max(0, ((bottom - top) - gridH) / 2);

  for (let i = 0; i < total; i++) {
    const x = x0 + (i % cols) * (sw + gap);
    const y = y0 + Math.floor(i / cols) * (sh + gap);
    if (i === shown.length) {
      // 「+N」那格：淡紫底
      pxBox(g, x, y, sw, sh, C.lilac, C.lilac);
      text(g, `+${extra}`, x + sw / 2, y + sh / 2 + 5 * S, { size: 15, weight: 900, align: 'center' });
      continue;
    }
    pxBox(g, x, y, sw, sh, C.paper, C.lilac);
    text(g, `NO.${String(i + 1).padStart(2, '0')}`, x + 5 * S, y + 12 * S, { size: 8, font: PX, color: C.lilac, spacing: 0.5 });
    // 名牌只放「・」後面的暱稱：NPC 叫「主廚・阿哲」，整串放進窄格會被截成「主廚・…」
    const label = String(shown[i].name).split('・').filter(Boolean).pop() || shown[i].name;
    const nameSize = 11;
    const nameY = y + sh - 7 * S;
    text(g, label, x + sw / 2, nameY, { size: nameSize, weight: 700, align: 'center', maxW: sw - 6 * S });
    // 角色：NO 那一行之下、名字之上
    const pt = y + 16 * S;
    const pb = nameY - nameSize * S - 2 * S;
    if (faces[i]) drawFit(g, faces[i], x + 3 * S, pt, sw - 6 * S, pb - pt);
    else drawInitial(g, label, x + 3 * S, pt, sw - 6 * S, pb - pt);
  }
}

/**
 * 深藍狀態框：左邊自己的角色，右邊名字、人格、三行互動紀錄。
 * 先畫（貼著卡片底），圖鑑格再填它上面剩下的空間。回傳框的頂端 y
 */
function drawStatus(g, { name, mine, persona, named, minutes }) {
  const { W, H } = KEEPSAKE_SIZE;
  // 互相揮手過的人（對方有回揮才算，server/encounters.js 的 wave）
  const waved = named.filter((p) => p.via?.includes('wave')).length;
  const stay = minutes > 0
    ? (minutes >= 60 ? [[String(Math.floor(minutes / 60)), '時'], [String(minutes % 60), '分']] : [[String(minutes), '分']])
    : [['—', '']];
  const recs = [
    ['今天認識', [[String(named.length), '人']]],
    // 曾經是「一起互動 N 次」：那是每個人認識方式的種類數加總，不是次數，會被誤讀（2026-12-10 換掉）。
    // 揮手「次數」伺服器沒記（同一個人揮五次也是一筆），所以放人數
    ['互相揮手', [[String(waved), '人']]],
    ['在場時間', stay],
  ];
  const padT = 12 * S;
  const padB = 10 * S;
  const whoH = 30 * S;
  const recH = 22 * S;
  const h = padT + whoH + 6 * S + recs.length * recH + padB;
  const x = 18 * S;
  const w = W - x * 2;
  const y = H - 18 * S - h;
  pxBox(g, x, y, w, h, C.navy, C.navy);

  // 自己的角色：左欄深一階的底
  const mx = x + 14 * S;
  const mw = 64 * S;
  const my = y + padT;
  const mh = h - padT - padB;
  g.fillStyle = C.navy2;
  g.fillRect(mx, my, mw, mh);
  if (mine) drawFit(g, mine, mx + 6 * S, my + 8 * S, mw - 12 * S, mh - 16 * S, { center: true });
  else drawInitial(g, name, mx + 2 * S, my + 6 * S, mw - 4 * S, mh - 10 * S);

  // 名字＋人格標籤
  const rx = mx + mw + 12 * S;
  const rw = x + w - 14 * S - rx;
  const nameY = my + 24 * S;
  let chipW = 0;
  let chip = '';
  if (persona) {
    chip = `${persona.name}・${persona.style}`;
    chipW = textWidth(g, chip, { size: 11, weight: 700 }) + 14 * S + (SPRITES[persona.id] ? 44 + 3 * S : 0);
  }
  const nw = text(g, name, rx, nameY, { size: 22, weight: 900, color: C.paper, maxW: Math.max(60 * S, rw - chipW - 8 * S) });
  if (persona) {
    const cx = rx + nw + 8 * S;
    const cw = Math.min(chipW, x + w - 14 * S - cx);
    const ch = 19 * S;
    const cy = nameY - 16 * S;
    g.fillStyle = C.lilac;
    g.fillRect(cx, cy, cw, ch);
    let tx = cx + 7 * S;
    // 人格動物：10 格高的像素小圖，一格 4px（40px 高，標籤 57px 高）
    if (SPRITES[persona.id]) tx += drawSprite(g, persona.id, tx, cy + Math.round((ch - 40) / 2), 4) + 3 * S;
    text(g, chip, tx, cy + 14 * S, { size: 11, weight: 700, color: C.navy, maxW: cx + cw - 7 * S - tx });
  }

  // 互動紀錄：▸ 標籤 …… 數值（橘色），每行底下一條淡線
  let ry = nameY + 6 * S;
  for (const [label, parts] of recs) {
    const base = ry + recH - 6 * S;
    text(g, '▸', rx, base, { size: 11, color: C.orange });
    text(g, label, rx + 13 * S, base, { size: 13, weight: 500, color: C.rose });
    // 數值靠右：從右往左畫「單位、數字」
    let vx = x + w - 14 * S;
    for (const [num, unit] of [...parts].reverse()) {
      if (unit) vx -= text(g, unit, vx, base, { size: 13, weight: 900, color: C.orange, align: 'right' }) + 2 * S;
      vx -= text(g, num, vx, base, { size: 15, weight: 900, color: C.orange, align: 'right' }) + 5 * S;
    }
    g.fillStyle = 'rgba(162, 178, 218, .25)';
    g.fillRect(rx, ry + recH, x + w - 14 * S - rx, S);
    ry += recH;
  }
  return { top: y - 3 * S };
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
