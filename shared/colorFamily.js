/**
 * 顏色分族（COLOR_HUNT 任務）
 *
 * 任務條件是「找一位身上帶紅色的人」，因此需要把角色的取樣色歸類成
 * 人眼講得出名字的幾個族。三端都要用同一份：
 *   - 主辦端：渲染顏色選單
 *   - 伺服器：驗證配對是否符合條件（不能信任客戶端）
 *   - 手機端：顯示「你要找的是 🔴 紅色」
 * 各自存一份必然漂移，屆時會出現「手機說找紅色、伺服器判定不符」
 * 這種完全無法除錯的現象（與 QUIZ_CHOICES 是同一個理由）。
 *
 * ⚠ 分族走 HSL 的色相角度，而非比對 ACCENT_COLORS 白名單 ——
 *   因為 CV 角色的顏色取樣自真實照片，無法事先列舉（見 avatars.js 的
 *   HEX_RE 說明）。捏臉角色的調色盤色也會落進同一套規則，兩種來源
 *   因此共用一條判定路徑。
 */

/**
 * 色族定義。hueRange 為色相角度區間（0–360，可跨 0 度）。
 *
 * 刻意只留 6 族：現場是隔著幾公尺、在有色燈光下辨認衣服顏色，
 * 分太細（靛/青/洋紅）會讓參與者對「這算不算藍」產生爭議，
 * 而爭議會直接變成客訴。寧可粗一點但人人判斷一致。
 */
export const COLOR_FAMILIES = [
  { id: 'RED',    label: '紅色', glyph: '🔴', swatch: '#E63946', hueRange: [340, 20] },
  { id: 'ORANGE', label: '橘黃', glyph: '🟠', swatch: '#F4A261', hueRange: [20, 65] },
  { id: 'GREEN',  label: '綠色', glyph: '🟢', swatch: '#2A9D8F', hueRange: [65, 175] },
  { id: 'BLUE',   label: '藍色', glyph: '🔵', swatch: '#457B9D', hueRange: [175, 255] },
  { id: 'PURPLE', label: '紫色', glyph: '🟣', swatch: '#8E7CC3', hueRange: [255, 340] },
  /**
   * 無彩色自成一族。純以色相判定會把白襯衫歸進某個隨機顏色 ——
   * 灰階的 hue 在數學上沒有意義（飽和度為 0 時 hue 恆為 0，會全被判成紅），
   * 因此必須在色相之前先攔截。
   */
  { id: 'MONO',   label: '黑白灰', glyph: '⚪', swatch: '#6D6875', hueRange: null },
];

// 沒有原型：拿外部字串查表時 'constructor' 之類不能查到東西（同 avatars.js 的 byId）
export const COLOR_FAMILY_MAP = Object.assign(Object.create(null), Object.fromEntries(
  COLOR_FAMILIES.map((f) => [f.id, f]),
));

/**
 * 飽和度低於此值視為無彩色。
 *
 * 取 0.12 而非更高：調色盤裡的鼠尾草綠 #84A98C 飽和度只有 0.18，
 * 門檻設在 0.18 會讓它被判成「黑白灰」—— 而它在大螢幕上明顯是綠的。
 * 「看起來有顏色卻被判無彩色」是最難跟現場參與者解釋的一種失敗。
 */
const MONO_SATURATION = 0.12;

/**
 * 暗而且不鮮豔的顏色，人看起來就是「黑／深色」，不會說它是紅或橘。
 *
 * 2026-10-19 試玩：黑上衣在暖色燈光下取樣成 #4D2A24（暗咖啡，亮度 0.22、飽和度 0.36），
 * 色相 8° 落在紅色區間 —— 全場沒人穿紅，賓果卻出了「衣服有紅色的人」那格、
 * 顏色任務也會判他符合。暗色只有夠鮮豔（真正的酒紅、深藍）才保留色族：
 * #800000（酒紅，飽和度 1.0）仍是紅，#1F3A93（深藍）仍是藍。
 */
const DARK_LIGHTNESS = 0.3;
const DARK_VIVID_SATURATION = 0.55;

/**
 * 同理，很亮而且很淡的顏色看起來就是白：白褲子在生成圖裡常帶一點冷色陰影（#DCE1EA），
 * 不該被判成藍。粉藍 #BFD9F2（飽和度 0.68）、淺牛仔 #A8C0DD（亮度 0.76）仍保留色族。
 */
const LIGHT_LIGHTNESS = 0.82;
const LIGHT_PALE_SATURATION = 0.4;
/**
 * 米色、卡其、象牙白：暖色相、亮、不太鮮豔。人會說「米色」或「白色」，不會說它是橘的 ——
 * 但飽和度（米白褲 #F1EAD7 是 0.48、卡其褲 #D8CDAD 是 0.37）超過上面「淡到算白」的門檻，
 * 色相又落在橘黃，於是卡其褲被判成橘黃（2026-11-11 檢查最近的拍照角色）。
 * 駝色 #C7A885（亮度 0.65）、芥末黃 #E9C46A（飽和度 0.73）、淺橘 #F4A261 仍是橘黃。
 */
const BEIGE_HUE = [20, 65];
const BEIGE_LIGHTNESS = 0.72;
const BEIGE_SATURATION = 0.55;

/** #RRGGBB → {h: 0–360, s: 0–1, l: 0–1} */
export function hexToHSL(hex) {
  const m = /^#([0-9a-fA-F]{6})$/.exec(String(hex ?? '').trim());
  if (!m) return null;
  const n = parseInt(m[1], 16);
  const r = ((n >> 16) & 255) / 255;
  const g = ((n >> 8) & 255) / 255;
  const b = (n & 255) / 255;

  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const d = max - min;
  if (d === 0) return { h: 0, s: 0, l };

  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h;
  if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) * 60;
  else if (max === g) h = ((b - r) / d + 2) * 60;
  else h = ((r - g) / d + 4) * 60;
  return { h, s, l };
}

/** 色相是否落在區間內（區間可跨越 0 度，如紅色的 345–20） */
function hueIn(h, [lo, hi]) {
  return lo <= hi ? h >= lo && h < hi : h >= lo || h < hi;
}

/**
 * 把任一 #RRGGBB 歸類到色族。
 * @returns {string|null} 色族 id，非法輸入回傳 null
 */
export function familyOf(hex) {
  const hsl = hexToHSL(hex);
  if (!hsl) return null;
  // 極暗、極亮或低飽和一律歸為無彩色。順序不能調到色相判定之後，
  // 理由見 COLOR_FAMILIES 的 MONO 註解。
  if (hsl.s < MONO_SATURATION || hsl.l < 0.12 || hsl.l > 0.92) return 'MONO';
  if (hsl.l < DARK_LIGHTNESS && hsl.s < DARK_VIVID_SATURATION) return 'MONO';
  if (hsl.l > LIGHT_LIGHTNESS && hsl.s < LIGHT_PALE_SATURATION) return 'MONO';
  if (hueIn(hsl.h, BEIGE_HUE) && hsl.l >= BEIGE_LIGHTNESS && hsl.s < BEIGE_SATURATION) return 'MONO';
  for (const f of COLOR_FAMILIES) {
    if (f.hueRange && hueIn(hsl.h, f.hueRange)) return f.id;
  }
  return 'MONO';
}

/**
 * 取出角色「身上的顏色」。
 *
 * 兩種角色來源的欄位不同（見 avatars.js 的 renderAvatarSVG）：
 * CV 角色用取樣回來的 fallbackColors，捏臉角色用調色盤的 accentColor。
 * 這裡與那邊取同一個欄位，因此「大螢幕上看到的顏色」與「任務判定的顏色」
 * 必定一致 —— 不一致的話參與者會覺得系統在騙人。
 *
 * 同時看軀幹與褲子：任務說的是「身上帶這個顏色」，只看上衣會讓
 * 穿紅褲子的人明明符合卻被判不符。
 *
 * @returns {string[]} 該角色涵蓋的色族 id（去重）
 */
export function familiesOfAvatar(avatar) {
  if (!avatar || typeof avatar !== 'object') return [];
  // CV 角色另外帶 outfitColors（身上看得到的每一件衣服，見 avatars.js）：
  // 穿牛仔外套戴米色圍巾的人，torso 只記得圍巾，「身上有藍色」要靠這份清單才找得到
  const hexes = avatar.source === 'CV'
    ? [avatar.fallbackColors?.torso, avatar.fallbackColors?.legs,
      ...(Array.isArray(avatar.outfitColors) ? avatar.outfitColors : [])]
    : [avatar.accentColor];
  const out = new Set();
  for (const hex of hexes) {
    const f = familyOf(hex);
    if (f) out.add(f);
  }
  return [...out];
}

/** 角色是否符合指定色族 */
export function avatarMatchesFamily(avatar, familyId) {
  if (!COLOR_FAMILY_MAP[familyId]) return false;
  return familiesOfAvatar(avatar).includes(familyId);
}
