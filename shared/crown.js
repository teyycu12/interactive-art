/**
 * 頒獎後戴在前三名頭上的皇冠（server/awards.js）。大螢幕與手機畫同一頂。
 *
 * 不用 👑 emoji：那只有金色，第二、三名要看得出銀和銅，所以用路徑畫。
 */

/** 名次 → 皇冠（與頒獎台）的顏色：1 金、2 銀、3 銅 */
export const CROWN_COLORS = { 1: '#E9C46A', 2: '#C9CED6', 3: '#D49A6A' };

/**
 * 戴在角色頭上：腳底 pos、角色身高 height（跟 drawCharacter 同一組參數）
 * @param {CanvasRenderingContext2D} ctx
 * @param {{x: number, y: number}} pos 腳底
 * @param {number} height 角色身高
 * @param {number} place 名次 1–3
 * @param {number} now 毫秒，讓皇冠輕輕上下浮
 */
export function drawCrownOn(ctx, pos, height, place, now) {
  drawCrown(ctx, pos.x, pos.y - height * 0.97, height * 0.34, place, now);
}

/**
 * @param {number} x 中心
 * @param {number} baseY 皇冠底邊（貼著頭頂）
 * @param {number} w 寬度
 */
export function drawCrown(ctx, x, baseY, w, place, now) {
  const h = w * 0.62;
  // 輕輕上下浮，在一群走動的角色裡比較顯眼
  const y = baseY + Math.sin(now / 380 + place) * h * 0.06;
  const left = x - w / 2;
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(left, y);
  ctx.lineTo(left + w, y);
  ctx.lineTo(left + w, y - h * 0.35);
  ctx.lineTo(left + w * 0.95, y - h);          // 右尖
  ctx.lineTo(left + w * 0.72, y - h * 0.5);
  ctx.lineTo(left + w * 0.5, y - h * 1.08);    // 中尖（最高）
  ctx.lineTo(left + w * 0.28, y - h * 0.5);
  ctx.lineTo(left + w * 0.05, y - h);          // 左尖
  ctx.lineTo(left, y - h * 0.35);
  ctx.closePath();
  ctx.fillStyle = CROWN_COLORS[place] ?? CROWN_COLORS[1];
  ctx.fill();
  ctx.lineJoin = 'round';
  ctx.lineWidth = Math.max(1.5, w * 0.06);
  ctx.strokeStyle = 'rgba(47,42,38,.9)';
  ctx.stroke();
  // 尖角上的小圓珠＋中間的紅寶石
  ctx.fillStyle = '#FFF8E7';
  for (const [px, py] of [[0.05, 1], [0.5, 1.08], [0.95, 1]]) {
    ctx.beginPath();
    ctx.arc(left + w * px, y - h * py, w * 0.07, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  }
  ctx.beginPath();
  ctx.arc(x, y - h * 0.22, w * 0.09, 0, Math.PI * 2);
  ctx.fillStyle = '#C4453C';
  ctx.fill();
  ctx.lineWidth = Math.max(1, w * 0.035);
  ctx.stroke();
  ctx.restore();
}
