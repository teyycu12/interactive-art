/**
 * 今天的紀念卡：自己的角色、名字、人格類型，加上今天遇見的人與怎麼遇見的。
 *
 * 參考 AI 拍照亭與活動平台的「帶得走的東西」。原本手機上只有「你認識了 N 個人」
 * 這個數字，活動一結束就什麼都沒留下；而那些人正是這場活動真正的產物。
 * 名單來自 server/encounters.js，伺服器已依關係深淺排好序：第一位放大成「今天最有交集的人」。
 * 版面取自年度回顧卡：每種人格一套高飽和配色、像素方塊拼的大數字，一眼認得出是誰的那張。
 *
 * 全部在手機上畫，不經伺服器：不多一個端點，也不必把別人的頭像打包傳來傳去 ——
 * 手機本來就有 SOCIAL_SELF 送來的名單與外觀。
 */

import { avatarPortrait } from '/shared/avatarSprite.js';
import { encounterLabel } from '/shared/encounters.js';

/**
 * 兩種尺寸。手機上最常見的去處是 IG／FB 限時動態（9:16），4:5 給貼文用。
 * 限動頂端約 200px 會被 App 的頭像列蓋住，內容從 top 以下開始排。
 */
export const KEEPSAKE_FORMATS = {
  story: { W: 1080, H: 1920, top: 200, digit: 52, self: 360, peer: 210, row: 6, rowFace: 104, foot: 96 },
  post: { W: 1080, H: 1350, top: 50, digit: 36, self: 280, peer: 160, row: 0, rowFace: 0, foot: 64 },
};
const FONT = 'system-ui, "Noto Sans TC", "PingFang TC", sans-serif';
const PAPER = '#FFF8EC';
const M = 80;   // 左右邊界

/**
 * 每種人格一套顏色。年度回顧類的卡片能被分享，靠的是「一眼認得出是我的那張」：
 * 同一場活動裡每個人的卡長得一樣，就只是一張截圖。
 * bg 底色、pop 大數字與色塊、ink 寫在底色上的字（已確認對 bg 至少 4.5:1）。
 */
const THEMES = {
  tiger: { bg: '#FF7A1A', pop: '#3A0CA3', ink: '#1F1033' },
  peacock: { bg: '#00A6A6', pop: '#FFE14D', ink: '#061E22' },
  koala: { bg: '#B9A7FF', pop: '#1E5E3B', ink: '#1A1530' },
  owl: { bg: '#233D91', pop: '#FFB000', ink: '#FFF6E5' },
  chameleon: { bg: '#9BE15D', pop: '#E5137A', ink: '#10240A' },
  none: { bg: '#FFD23F', pop: '#E4002B', ink: '#1A1A1A' },
};

/** 5×7 像素數字：大數字用方塊拼，跟場上的像素角色同一種語言 */
const DIGITS = {
  0: ['01110', '10001', '10011', '10101', '11001', '10001', '01110'],
  1: ['00100', '01100', '00100', '00100', '00100', '00100', '01110'],
  2: ['01110', '10001', '00001', '00110', '01000', '10000', '11111'],
  3: ['11110', '00001', '00001', '01110', '00001', '00001', '11110'],
  4: ['00010', '00110', '01010', '10010', '11111', '00010', '00010'],
  5: ['11111', '10000', '11110', '00001', '00001', '10001', '01110'],
  6: ['00110', '01000', '10000', '11110', '10001', '10001', '01110'],
  7: ['11111', '00001', '00010', '00100', '01000', '01000', '01000'],
  8: ['01110', '10001', '10001', '01110', '10001', '10001', '01110'],
  9: ['01110', '10001', '10001', '01111', '00001', '00010', '01100'],
};

/** 肖像最多等 4 秒（avatarPortrait 自己也有逾時）；拿不到就畫名字首字 */
const portrait = (avatar) => (avatar
  ? Promise.race([avatarPortrait(avatar), new Promise((r) => setTimeout(() => r(null), 4500))]).catch(() => null)
  : Promise.resolve(null));

/** 今天最常做的互動（跨所有人的 via 加總），沒有就回 null。純函式，方便測試 */
export function topEncounter(peers) {
  const n = new Map();
  for (const p of peers) for (const v of p.via ?? []) n.set(v, (n.get(v) ?? 0) + 1);
  let best = null;
  for (const [id, count] of n) if (!best || count > best.count) best = { id, count };
  return best;
}

/**
 * @param {{name: string, avatar: object, persona: object|null, score?: number,
 *          peers: {name: string, avatar: object|null, via?: string[]}[], format?: 'story'|'post'}} me
 * @returns {Promise<HTMLCanvasElement>}
 */
export async function makeKeepsake({ name, avatar, persona, peers, score = 0, format = 'story' }) {
  const F = KEEPSAKE_FORMATS[format] ?? KEEPSAKE_FORMATS.story;
  const { W, H } = F;
  const T = THEMES[persona?.id] ?? THEMES.none;
  const named = peers.filter((p) => p.name);
  const best = named[0] ?? null;
  const rest = F.row ? named.slice(1, 1 + F.row) : [];
  const restMore = named.length - 1 - rest.length;
  const [mine, bestFace, ...restFaces] = await Promise.all([
    portrait(avatar), portrait(best?.avatar), ...rest.map((p) => portrait(p.avatar)),
  ]);

  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const g = c.getContext('2d');
  const footY = H - F.foot;
  // 先畫一次量出內容有多高，再把剩下的空間平均分給區塊之間：
  // 人少時不會全擠在上半張，人多時也不會壓到頁尾
  const used = paint(0);
  const gaps = 3 + (best ? 1 : 0) + (rest.length ? 1 : 0);
  const spare = footY - 110 - used;
  if (spare !== 0) paint(Math.max(-30, Math.min(140, spare / gaps)));
  return c;

  function paint(extra) {
  g.textBaseline = 'alphabetic';
  g.fillStyle = T.bg;
  g.fillRect(0, 0, W, H);

  const font = (weight, px) => { g.font = `${weight} ${px}px ${FONT}`; };
  const text = (str, x, y, { color = T.ink, weight = 900, px = 40, align = 'left', maxW } = {}) => {
    font(weight, px);
    g.fillStyle = color;
    g.textAlign = align;
    g.fillText(maxW ? clip(g, str, maxW) : str, x, y);
  };
  const face = (img, x, top, h, fallback) => {
    if (img) {
      const w = (img.width / img.height) * h;
      g.imageSmoothingEnabled = false;
      g.drawImage(img, x - w / 2, top, w, h);
    } else {
      g.fillStyle = PAPER;
      g.beginPath();
      g.arc(x, top + h / 2, h * 0.32, 0, Math.PI * 2);
      g.fill();
      text((fallback || '?').slice(0, 1), x, top + h * 0.6, { color: '#3A2E27', px: Math.round(h * 0.28), align: 'center' });
    }
  };

  // 頁首：誰的今天、日期
  const d = new Date();
  let y = F.top + 60;
  text(`${name} 的今天`, M, y, { px: 48, maxW: W - M * 2 - 260 });
  text(`${d.getFullYear()}.${d.getMonth() + 1}.${d.getDate()}`, W - M, y, { px: 36, weight: 700, align: 'right' });

  // 主角：像素方塊拼的人數。一個人都沒遇見時改放分數；兩個都沒有就只寫一句
  const hero = named.length ? named.length : score > 0 ? score : null;
  const heroCaption = named.length ? '個人，今天跟我有過交集' : score > 0 ? '分，這是我今天的成績' : '今天我來過這裡';
  y += 50 + extra;
  if (hero != null) {
    const digits = [...String(hero)];
    const cell = Math.min(F.digit, Math.floor((W - M * 2) / (digits.length * 6 - 1)));
    const shadow = Math.round(cell * 0.28);
    for (const pass of ['shadow', 'face']) {
      g.fillStyle = pass === 'shadow' ? T.ink : T.pop;
      const off = pass === 'shadow' ? shadow : 0;
      digits.forEach((ch, i) => {
        DIGITS[ch].forEach((rowBits, r) => [...rowBits].forEach((bit, col) => {
          if (bit === '1') g.fillRect(M + (i * 6 + col) * cell + off, y + r * cell + off, cell, cell);
        }));
      });
    }
    // 數字右側的像素閃光：只放在一位數留下的空白，不壓字
    if (digits.length === 1) sparkle(g, M + 6 * cell + (W - M - (M + 6 * cell)) / 2, y + cell * 2.2, Math.round(cell * 0.55), T);
    y += 7 * cell + shadow + 82;
    text(heroCaption, M, y, { px: format === 'story' ? 66 : 54, maxW: W - M * 2 });
  } else {
    y += 120;
    text(heroCaption, M, y, { px: 96, maxW: W - M * 2 });
  }

  y += extra;
  // 自己＋人格貼紙
  y += (format === 'story' ? 60 : 40) + extra;
  const selfTop = y;
  const selfH = named.length ? F.self : Math.round(F.self * 1.35);
  face(mine, M + selfH * 0.39, selfTop, selfH, name);
  if (persona) {
    const sx = M + selfH * 0.78 + 50;
    const sw = W - M - sx;
    const lines = wrap(g, persona.strengths ?? '', sw - 72, `600 34px ${FONT}`).slice(0, 3);
    const sh = 160 + lines.length * 46;
    g.save();
    g.translate(sx + sw / 2, selfTop + selfH / 2);
    g.rotate(-0.06);
    g.fillStyle = T.ink;
    g.fillRect(-sw / 2 + 12, -sh / 2 + 12, sw, sh);
    g.fillStyle = PAPER;
    g.fillRect(-sw / 2, -sh / 2, sw, sh);
    const lx = -sw / 2 + 36;
    let ly = -sh / 2 + 86;
    text(`${persona.emoji} ${persona.name}`, lx, ly, { color: '#1A1A1A', px: 60 });
    ly += 52;
    text(`我是${persona.style}`, lx, ly, { color: '#4A4036', px: 34, weight: 700 });
    for (const line of lines) {
      ly += 46;
      text(line, lx, ly, { color: '#1A1A1A', px: 34, weight: 600 });
    }
    g.restore();
  }
  y = selfTop + selfH;

  // 今天最有交集的人：伺服器排在第一個（配對過的優先）
  if (best) {
    y += (format === 'story' ? 70 : 40) + extra;
    g.fillStyle = T.ink;
    g.fillRect(M, y, W - M * 2, 6);
    y += 66;
    text('今天最有交集的人', M, y, { px: 40 });
    const top = y + 24;
    face(bestFace, M + F.peer * 0.4, top, F.peer, best.name);
    const tx = M + F.peer * 0.8 + 40;
    text(best.name, tx, top + F.peer * 0.42, { px: format === 'story' ? 76 : 60, maxW: W - M - tx });
    // 每一種一起做過的事一個標籤：越多張越像「真的很熟」
    let cx = tx;
    let cy = top + F.peer * 0.42 + 40;
    font(800, 30);
    for (const id of best.via ?? []) {
      const label = encounterLabel([id]);
      if (!label) continue;
      const w = g.measureText(label).width + 40;
      if (cx + w > W - M) { cx = tx; cy += 64; }
      if (cy + 52 > top + F.peer + 20) break;
      g.fillStyle = T.pop;
      g.fillRect(cx, cy, w, 52);
      text(label, cx + 20, cy + 37, { color: readableOn(T.pop), px: 30, weight: 800 });
      cx += w + 14;
    }
    y = top + F.peer;
  }

  // 其他人一排（只有限動放得下）
  if (rest.length) {
    y += 56 + extra;
    const slots = rest.length + (restMore > 0 ? 1 : 0);
    const cellW = (W - M * 2) / Math.max(slots, 4);
    rest.forEach((p, i) => {
      const cx = M + cellW * i + cellW / 2;
      face(restFaces[i], cx, y, F.rowFace, p.name);
      text(p.name, cx, y + F.rowFace + 38, { px: 26, weight: 800, align: 'center', maxW: cellW - 10 });
    });
    if (restMore > 0) {
      const cx = M + cellW * rest.length + cellW / 2;
      text(`+${restMore}`, cx, y + F.rowFace * 0.62, { px: 56, align: 'center' });
    }
    y += F.rowFace + 38;
  }

  // 頁尾數據：最常做的事、分數
  const fav = topEncounter(named);
  const facts = [];
  if (fav && named.length > 1) facts.push(`最常${encounterLabel([fav.id])} ×${fav.count}`);
  if (score > 0 && named.length) facts.push(`拿了 ${score} 分`);
  if (facts.length) text(facts.join('　'), M, footY, { px: 38, weight: 800, maxW: W - M * 2 - 200 });
  text('PixelAir', W - M, footY, { px: 30, weight: 800, align: 'right' });
  return y;
  }
}

/** 像素十字閃光（中心一格＋四個方向兩格） */
function sparkle(g, cx, cy, u, T) {
  const cells = [[0, 0], [0, -1], [0, -2], [0, 1], [0, 2], [-1, 0], [-2, 0], [1, 0], [2, 0]];
  g.fillStyle = T.ink;
  for (const [dx, dy] of cells) g.fillRect(cx + dx * u - u / 2 + u * 0.25, cy + dy * u - u / 2 + u * 0.25, u, u);
  g.fillStyle = PAPER;
  for (const [dx, dy] of cells) g.fillRect(cx + dx * u - u / 2, cy + dy * u - u / 2, u, u);
}

/** 色塊上寫字：選深字或白字裡較清楚的那個（同 QUIZ_CHOICES 的 ink 規則） */
function readableOn(hex) {
  const lin = (v) => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const L = 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
  return (1.05 / (L + 0.05)) >= ((L + 0.05) / 0.05) ? '#FFFFFF' : '#1A1A1A';
}

/** 依寬度斷行（中文逐字斷） */
function wrap(g, str, maxW, fontSpec) {
  g.font = fontSpec;
  const lines = [];
  let line = '';
  for (const ch of str) {
    if (line && g.measureText(line + ch).width > maxW) { lines.push(line); line = ch === '、' ? '' : ch; }
    else line += ch;
  }
  if (line) lines.push(line);
  // 最後一行只剩一個字很難看（「…感染\n力」）：從上一行挪一個字下來
  const n = lines.length;
  if (n > 1 && [...lines[n - 1]].length === 1) {
    const prev = [...lines[n - 2]];
    lines[n - 1] = prev.pop() + lines[n - 1];
    lines[n - 2] = prev.join('');
  }
  return lines;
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
