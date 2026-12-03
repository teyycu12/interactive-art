/**
 * 今天的紀念卡：自己的角色、名字、人格類型，加上今天遇見的人與怎麼遇見的。
 *
 * 參考 AI 拍照亭與活動平台的「帶得走的東西」。原本手機上只有「你認識了 N 個人」
 * 這個數字，活動一結束就什麼都沒留下；而那些人正是這場活動真正的產物。
 * 名單來自 server/encounters.js，伺服器已依關係深淺排好序，這裡取前 8（貼文）或 12（限動）位。
 *
 * 全部在手機上畫，不經伺服器：不多一個端點，也不必把別人的頭像打包傳來傳去 ——
 * 手機本來就有 SOCIAL_SELF 送來的名單與外觀。
 */

import { avatarPortrait } from '/shared/avatarSprite.js';
import { encounterLabel } from '/shared/encounters.js';

/**
 * 兩種尺寸。手機上最常見的去處是 IG／FB 限時動態（9:16），4:5 給貼文用。
 * 限動的上下各有一段會被 App 自己的介面蓋住（頭像列、回覆框）：標題從 safeTop 之下開始排，
 * 底部只放日期（被蓋住也不可惜），外框照樣畫滿整張。
 */
export const KEEPSAKE_FORMATS = {
  story: { W: 1080, H: 1920, safeTop: 210, dateBottom: 120, self: 420, maxPeers: 12, maxFace: 320 },
  post: { W: 1080, H: 1350, safeTop: 0, dateBottom: 60, self: 340, maxPeers: 8, maxFace: 260 },
};
const INK = '#3A2E27';
const SOFT = '#6B5A4E';
const PAPER = '#F7F1E3';
const SAGE = '#6E9B84';
const FONT = 'system-ui, "Noto Sans TC", "PingFang TC", sans-serif';
/** 肖像寬高比（像素角色 20:27、拍照角色 788:1024 都在這附近）：排版時估寬度用 */
const FACE_RATIO = 0.78;

/** 肖像最多等 4 秒（avatarPortrait 自己也有逾時）；拿不到就畫名字首字 */
const portrait = (avatar) => (avatar
  ? Promise.race([avatarPortrait(avatar), new Promise((r) => setTimeout(() => r(null), 4500))]).catch(() => null)
  : Promise.resolve(null));

/**
 * 認識的人排幾欄、頭像多大。
 *
 * 原本固定 4 欄、頭像 130px：只遇見 3 個人時擠在左上，下半張全空，
 * 而手機上看整張卡時 130px 只剩指甲大。改成人少就放大、置中，人多再縮小排滿。
 * 純函式，方便測試。
 *
 * @returns {{cols: number, rows: number, face: number, font: number, rowH: number, cellW: number}}
 */
export function peerGrid(n, areaW, areaH, maxFace) {
  if (n <= 0) return { cols: 0, rows: 0, face: 0, font: 0, rowH: 0, cellW: 0 };
  const cols = n <= 3 ? n : n === 4 ? 2 : n <= 6 ? 3 : 4;
  const rows = Math.ceil(n / cols);
  // 兩人或一人時欄寬不要撐滿整張，否則兩個頭像會被推到左右邊緣
  const cellW = Math.min(areaW / cols, maxFace / FACE_RATIO + 60);
  const fontOf = (face) => Math.max(26, Math.min(44, Math.round(face * 0.16)));
  const textH = (face) => fontOf(face) * 2.6;   // 名字一行＋「怎麼遇見的」一行
  let face = Math.min(maxFace, Math.floor((cellW - 24) / FACE_RATIO));
  while (face > 90 && rows * (face + textH(face) + 24) > areaH) face -= 4;
  const font = fontOf(face);
  return { cols, rows, face, font, rowH: face + textH(face) + 24, cellW };
}

/**
 * @param {{name: string, avatar: object, persona: {emoji: string, name: string}|null,
 *          peers: {name: string, avatar: object|null}[], format?: 'story'|'post'}} me
 * @returns {Promise<HTMLCanvasElement>}
 */
export async function makeKeepsake({ name, avatar, persona, peers, format = 'story' }) {
  const F = KEEPSAKE_FORMATS[format] ?? KEEPSAKE_FORMATS.story;
  const { W, H } = F;
  const shown = peers.filter((p) => p.name).slice(0, F.maxPeers);
  const [mine, ...theirs] = await Promise.all([portrait(avatar), ...shown.map((p) => portrait(p.avatar))]);

  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const g = c.getContext('2d');
  g.fillStyle = PAPER;
  g.fillRect(0, 0, W, H);
  g.strokeStyle = INK;
  g.lineWidth = 10;
  g.strokeRect(30, 30, W - 60, H - 60);
  g.textAlign = 'center';
  g.textBaseline = 'alphabetic';

  const top = F.safeTop;
  const more = peers.length - shown.length;
  const dateY = H - F.dateBottom;
  // 上半部（標題、自己）的高度；一個人都沒遇見時整塊垂直置中，不要全擠在上面
  const headH = 140 + 40 + F.self + 80 + (persona ? 52 : 0);
  const y0 = shown.length ? top : top + Math.max(0, (dateY - 60 - top - headH) / 2);

  const drawFace = (img, cx, faceTop, size, fallback) => {
    if (img) {
      const h = size;
      const w = (img.width / img.height) * h;
      g.imageSmoothingEnabled = false;
      g.drawImage(img, cx - w / 2, faceTop, w, h);
    } else {
      g.fillStyle = '#E3EADF';
      g.beginPath();
      g.arc(cx, faceTop + size / 2, size * 0.35, 0, Math.PI * 2);
      g.fill();
      g.fillStyle = INK;
      g.font = `800 ${Math.round(size * 0.3)}px ${FONT}`;
      g.fillText((fallback || '?').slice(0, 1), cx, faceTop + size * 0.6);
    }
  };

  // 標題
  g.fillStyle = INK;
  g.font = `900 64px ${FONT}`;
  g.fillText(peers.length ? `今天我遇見了 ${peers.length} 個人` : '今天我來過這裡', W / 2, y0 + 140);

  // 自己：肖像、名字、類型
  const selfTop = y0 + 180;
  drawFace(mine, W / 2, selfTop, F.self, name);
  let y = selfTop + F.self + 80;
  g.fillStyle = INK;
  g.font = `900 56px ${FONT}`;
  g.fillText(clip(g, name, W - 200), W / 2, y);
  if (persona) {
    y += 52;
    g.fillStyle = SAGE;
    g.font = `700 36px ${FONT}`;
    g.fillText(`${persona.emoji} ${persona.name}`, W / 2, y);
  }

  // 認識的人：欄數與頭像大小依人數決定，整塊在剩下的空間裡垂直置中
  if (shown.length) {
    const lineY = y + 48;
    g.strokeStyle = SAGE;
    g.lineWidth = 3;
    g.setLineDash([10, 10]);
    g.beginPath();
    g.moveTo(120, lineY);
    g.lineTo(W - 120, lineY);
    g.stroke();
    g.setLineDash([]);

    const areaTop = lineY + 30;
    const areaBottom = dateY - (more > 0 ? 110 : 60);
    const grid = peerGrid(shown.length, W - 160, areaBottom - areaTop, F.maxFace);
    const gridTop = areaTop + Math.max(0, (areaBottom - areaTop - grid.rows * grid.rowH) / 2);
    shown.forEach((p, i) => {
      const row = Math.floor(i / grid.cols);
      // 最後一列不滿時也置中，不要靠左
      const inRow = Math.min(grid.cols, shown.length - row * grid.cols);
      const rowLeft = (W - inRow * grid.cellW) / 2;
      const cx = rowLeft + grid.cellW * (i % grid.cols) + grid.cellW / 2;
      const faceTop = gridTop + row * grid.rowH;
      drawFace(theirs[i], cx, faceTop, grid.face, p.name);
      g.fillStyle = INK;
      g.font = `700 ${grid.font}px ${FONT}`;
      const nameY = faceTop + grid.face + grid.font * 1.2;
      g.fillText(clip(g, p.name, grid.cellW - 16), cx, nameY);
      // 只寫最主要的那一種（伺服器排在第一個）：格子窄，寫不下一串
      const how = encounterLabel(p.via?.slice(0, 1));
      if (how) {
        g.fillStyle = SOFT;   // 鼠尾草綠當文字對比不足（UI-STYLING）
        g.font = `600 ${Math.round(grid.font * 0.78)}px ${FONT}`;
        g.fillText(clip(g, how, grid.cellW - 16), cx, nameY + grid.font * 1.15);
      }
    });
    if (more > 0) {
      g.fillStyle = SOFT;
      g.font = `600 30px ${FONT}`;
      g.fillText(`還有 ${more} 位`, W / 2, dateY - 70);
    }
  }

  // 日期
  const d = new Date();
  g.fillStyle = SOFT;
  g.font = `600 30px ${FONT}`;
  g.fillText(`${d.getFullYear()} / ${d.getMonth() + 1} / ${d.getDate()}`, W / 2, dateY);
  return c;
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
