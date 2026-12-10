"""
Image-to-image garment regeneration via OpenRouter chat completions.

OpenRouter doesn't expose OpenAI's /v1/images/edits endpoint; image-output
multimodal models (e.g. google/gemini-2.5-flash-image-preview,
openai/gpt-image-*) are invoked through /v1/chat/completions with
modalities=["image","text"]. Given the original webcam frame and the
pose-derived upper/lower polygons, crop the garment region, pad to a square,
send it to the chat model with a flat-illustration prompt, and return the
generated PNG as base64. The frontend overlays this on the lego character.
"""

from __future__ import annotations

import base64
import hashlib
import io
import os
import time
import traceback
from typing import Any, Dict, List, Optional, Tuple

from pathlib import Path

import cv2
import numpy as np
from PIL import Image as PILImage, ImageDraw

try:
    from backend.style_registry import (  # type: ignore
        GenerationStyle, get_style, list_all_styles, list_styles, register_style,
    )
except Exception:
    from style_registry import (  # type: ignore
        GenerationStyle, get_style, list_all_styles, list_styles, register_style,
    )

try:
    from backend.turnaround import (back_shows_face, face_right, fit_base_body,  # type: ignore
                                    fix_backward_feet, skin_tone, split_turnaround)
except Exception:  # pragma: no cover - 直接以 backend/ 為工作目錄時
    from turnaround import (back_shows_face, face_right, fit_base_body,  # type: ignore
                            fix_backward_feet, skin_tone, split_turnaround)

try:
    from openai import OpenAI  # type: ignore
    _HAS_OPENAI = True
except ImportError:
    _HAS_OPENAI = False


_client: Optional["OpenAI"] = None


# 模型名稱一律由 config 決定。此檔原本自行讀 os.environ 並各自寫死一組
# 後備值，與 config.py 的預設不一致 —— 實際發生過的後果是三條生成路徑
# 全都落到 google/gemini-2.5-flash-image-preview（該 ID 不存在，
# OpenRouter 回 404），而熔斷器只會回報 circuit_open，看不出真正原因。
try:
    from backend.config import config as _config  # type: ignore
except Exception:  # pragma: no cover - 直接以 backend/ 為工作目錄時
    from config import config as _config  # type: ignore


def _resolve_model(*candidates: Optional[str]) -> str:
    """取第一個非空的模型名，全空時退回 OUTFIT_GEN_MODEL。"""
    for c in candidates:
        if c and c.strip():
            return c.strip()
    return _config.OUTFIT_GEN_MODEL


# 生圖 API 一次最多等多久。原本 45 秒：單人生成中位 25 秒、九成在 33 秒內，夠用。
# 但 30 人同時送出時上游不拒絕、而是每張都變慢（實測 67–72 秒），45 秒把 28/30
# 都切成 upstream_timeout —— 圖可能已經在生、已經收費（2026-10-19 壓測）。
# 同時 40 人時每張 82–148 秒，所以預設 120（見 docs/notes/FIELD-OPS.md）。
# service.py 的 _MIN_CALL_BUDGET_S 跟著這個值算，總預算 _GENERATE_BUDGET_S 要容得下它。
IMAGEGEN_TIMEOUT_S = float(os.environ.get("IMAGEGEN_TIMEOUT_S") or 120)


def _get_client() -> Optional["OpenAI"]:
    """Build an OpenAI-SDK client. Auto-detects OpenRouter from key prefix."""
    global _client
    if _client is not None:
        return _client
    if not _HAS_OPENAI:
        print("[garment_gen] openai package not installed")
        return None
    api_key = os.environ.get("OPENAI_API_KEY", "").strip()
    if not api_key:
        print("[garment_gen] OPENAI_API_KEY not set")
        return None

    base_url = os.environ.get("OPENAI_BASE_URL", "").strip()
    if not base_url:
        # Auto-detect: OpenRouter keys start with sk-or-
        if api_key.startswith("sk-or-"):
            base_url = "https://openrouter.ai/api/v1"
            print(f"[garment_gen] detected OpenRouter key, using base_url={base_url}")

    client_options = {"api_key": api_key, "timeout": IMAGEGEN_TIMEOUT_S, "max_retries": 0}
    if base_url:
        client_options["base_url"] = base_url
    _client = OpenAI(**client_options)
    print(f"[garment_gen] client ready (base_url={base_url or 'openai-default'})")
    return _client


def _crop_square_padded(
    rgb: np.ndarray,
    poly_norm: np.ndarray,
    pad_ratio: float = 0.10,
    pad_ratio_x: Optional[float] = None,
    size: int = 1024,
) -> Tuple[PILImage.Image, Tuple[int, int, int, int]]:
    """Crop polygon bounding box with padding, pad to white square, resize.

    pad_ratio_x lets the caller widen horizontally without inflating vertical
    padding — needed for upper-body crops so Nano Banana sees the sleeves.
    """
    h, w = rgb.shape[:2]
    px = (poly_norm * np.array([w, h], dtype=np.float32)).astype(np.int32)
    x1, y1 = int(px[:, 0].min()), int(px[:, 1].min())
    x2, y2 = int(px[:, 0].max()), int(px[:, 1].max())

    bw, bh = x2 - x1, y2 - y1
    pad_x = int(bw * (pad_ratio_x if pad_ratio_x is not None else pad_ratio))
    pad_y = int(bh * pad_ratio)
    x1 = max(0, x1 - pad_x)
    y1 = max(0, y1 - pad_y)
    x2 = min(w, x2 + pad_x)
    y2 = min(h, y2 + pad_y)

    crop = rgb[y1:y2, x1:x2]
    pil = PILImage.fromarray(crop.astype(np.uint8), mode="RGB")

    side = max(pil.width, pil.height)
    square = PILImage.new("RGB", (side, side), (255, 255, 255))
    square.paste(pil, ((side - pil.width) // 2, (side - pil.height) // 2))
    square = square.resize((size, size), PILImage.LANCZOS)
    return square, (x1, y1, x2, y2)


def _pil_to_data_url(pil: PILImage.Image) -> str:
    buf = io.BytesIO()
    pil.save(buf, format="PNG")
    b64 = base64.b64encode(buf.getvalue()).decode("utf-8")
    return f"data:image/png;base64,{b64}"


# ── 送給生圖模型的附件：壓小再上傳（2026-12-10） ─────────────────────────
#
# 原本四張附件全部存 PNG，一次生成要上傳約 2.45 MB（照片 0.51、細節拼圖 0.19、
# 姿勢 0.50、風格圖集 1.19）。主機網路快時感覺不到；學校 Wi-Fi 上行擠的時候，
# 光上傳就要十幾二十秒，而且每個人、每次生成都要再傳一次。
# 改完約 1.4 MB，模型看到的內容不變：
#   - 參與者照片、細節拼圖 → JPEG 90。照片在手機上已經壓過 WebP（約 20 KB），
#     存 PNG 不會多出任何細節，只是把壓縮雜訊無損地放大 5 倍
#   - 參考圖（像素風圖集、姿勢圖）→ 無損 WebP：每個像素都跟 PNG 一模一樣。
#     不用有損：像素畫的硬邊被壓糊，模型會照著畫糊
# 計費看的是圖的尺寸，不是檔案大小，所以費用不變。
def _photo_data_url(pil: PILImage.Image) -> str:
    buf = io.BytesIO()
    pil.convert("RGB").save(buf, format="JPEG", quality=90)
    return "data:image/jpeg;base64," + base64.b64encode(buf.getvalue()).decode("ascii")


def _lossless_data_url(pil: PILImage.Image) -> str:
    buf = io.BytesIO()
    if pil.mode not in ("RGB", "RGBA"):
        pil = pil.convert("RGBA" if "A" in pil.getbands() else "RGB")
    pil.save(buf, format="WEBP", lossless=True, method=4)
    return "data:image/webp;base64," + base64.b64encode(buf.getvalue()).decode("ascii")


# 風格參考圖集與姿勢參考圖每一次生成都一樣，但原本每次都重新壓一次 PNG ——
# 2048×1152 的圖集約 0.3 秒 CPU，四人同時生成時還互搶 GIL。以內容為鍵而不是
# 物件身分：樂高／皮克斯的姿勢圖每次呼叫都是新物件，內容卻相同。
# 只給固定的參考圖用；參與者的照片每次不同，快取只會無限長大。
_reference_url_cache: Dict[Tuple[Any, ...], str] = {}
_REFERENCE_URL_CACHE_MAX = 8


def _reference_data_url(pil: PILImage.Image) -> str:
    key = (pil.mode, pil.size, hashlib.blake2b(pil.tobytes(), digest_size=16).digest())
    url = _reference_url_cache.get(key)
    if url is None:
        url = _lossless_data_url(pil)
        if len(_reference_url_cache) >= _REFERENCE_URL_CACHE_MAX:
            _reference_url_cache.clear()
        _reference_url_cache[key] = url
    return url


def _crop_norm_region(rgb: np.ndarray, region: Optional[Dict[str, float]], size: int = 480) -> Optional[PILImage.Image]:
    if not region:
        return None
    h, w = rgb.shape[:2]
    x1 = max(0, min(w - 1, int(region.get("x1", 0) * w)))
    y1 = max(0, min(h - 1, int(region.get("y1", 0) * h)))
    x2 = max(x1 + 1, min(w, int(region.get("x2", 1) * w)))
    y2 = max(y1 + 1, min(h, int(region.get("y2", 1) * h)))
    crop = PILImage.fromarray(rgb[y1:y2, x1:x2].astype(np.uint8), mode="RGB")
    crop.thumbnail((size, size), PILImage.LANCZOS)
    canvas = PILImage.new("RGB", (size, size), "white")
    canvas.paste(crop, ((size - crop.width) // 2, (size - crop.height) // 2))
    return canvas


def _build_detail_sheet(
    rgb: np.ndarray,
    regions: Optional[Dict[str, Any]],
    names: Tuple[str, ...] = ("face", "upper_body", "lower_body", "feet"),
) -> Optional[PILImage.Image]:
    if not regions:
        return None
    sheet = PILImage.new("RGB", (1024, 1024), "white")
    draw = ImageDraw.Draw(sheet)
    placed = 0
    for idx, name in enumerate(names):
        crop = _crop_norm_region(rgb, regions.get(name), size=480)
        if crop is None:
            continue
        x = 16 + (idx % 2) * 504
        y = 16 + (idx // 2) * 504
        sheet.paste(crop, (x, y))
        draw.rectangle((x, y, x + 480, y + 480), outline=(40, 40, 40), width=3)
        draw.rectangle((x, y, x + 150, y + 24), fill="white")
        draw.text((x + 6, y + 5), name.replace("_", " ").upper(), fill=(0, 0, 0))
        placed += 1
    return sheet if placed else None


def _canonical_lego_pose(size: int = 1024) -> PILImage.Image:
    """Neutral reference geometry; appearance is intentionally generic."""
    img = PILImage.new("RGB", (size, size), "white")
    d = ImageDraw.Draw(img)
    outline = (25, 25, 25)
    fill = (190, 190, 190)
    skin = (235, 205, 165)
    # Head, trapezoid torso, arms, separated legs and distinct shoes.
    d.rounded_rectangle((412, 105, 612, 290), radius=32, fill=skin, outline=outline, width=10)
    d.polygon([(405, 305), (619, 305), (660, 600), (364, 600)], fill=fill, outline=outline)
    d.polygon([(395, 325), (330, 350), (270, 590), (340, 610), (440, 360)], fill=fill, outline=outline)
    d.polygon([(629, 325), (694, 350), (754, 590), (684, 610), (584, 360)], fill=fill, outline=outline)
    d.rounded_rectangle((252, 575, 342, 665), radius=24, fill=skin, outline=outline, width=10)
    d.rounded_rectangle((682, 575, 772, 665), radius=24, fill=skin, outline=outline, width=10)
    d.rectangle((380, 600, 500, 875), fill=fill, outline=outline, width=10)
    d.rectangle((524, 600, 644, 875), fill=fill, outline=outline, width=10)
    d.rounded_rectangle((360, 855, 500, 925), radius=14, fill=(55, 55, 55), outline=outline, width=10)
    d.rounded_rectangle((524, 855, 664, 925), radius=14, fill=(55, 55, 55), outline=outline, width=10)
    return img


def _canonical_humanoid_pose(size: int = 1024) -> PILImage.Image:
    """Neutral reference geometry for the non-toy styles.

    Deliberately drawn WITHOUT outlines, unlike ``_canonical_lego_pose``.  The
    pose reference is only supposed to carry stance and body-part count, but a
    figure drawn with a uniform black contour also carries "this species has
    outlines" -- harmless next to a LEGO prompt that never mentions them, actively
    wrong next to a prompt whose art direction is "no outlines of any kind".

    Proportions are ~4.5 heads with the collar near 30% of the figure's height, so
    the geometry agrees with ``slicer.CUTS`` rather than fighting it.
    """
    img = PILImage.new("RGB", (size, size), "white")
    d = ImageDraw.Draw(img)
    body = (188, 190, 196)
    skin = (226, 194, 162)
    shoe = (78, 78, 84)

    d.ellipse((424, 60, 600, 268), fill=skin)                       # head
    d.rectangle((486, 240, 538, 306), fill=skin)                    # neck
    # Torso: shoulders wider than waist, hips squared off for the legs to meet.
    d.polygon([(418, 300), (606, 300), (584, 540), (590, 612), (434, 612), (440, 540)], fill=body)
    # Arms hang ~15 degrees out, hands as separate blobs at the wrists.
    d.polygon([(420, 312), (356, 336), (300, 580), (352, 596), (438, 372)], fill=body)
    d.polygon([(604, 312), (668, 336), (724, 580), (672, 596), (586, 372)], fill=body)
    d.ellipse((288, 570, 364, 646), fill=skin)
    d.ellipse((660, 570, 736, 646), fill=skin)
    # Legs with a clear vertical gap between them -- the single geometric fact the
    # curated sets kept getting wrong, so the pose reference must state it plainly.
    # The gap is drawn deliberately wide: a hairline gap reads as "legs touching"
    # once the sheet is downscaled into the send.
    d.rectangle((440, 604, 494, 918), fill=body)
    d.rectangle((530, 604, 584, 918), fill=body)
    # Shoes sit slightly WIDER than the leg above them, so the silhouette says
    # "these are separate shoes" rather than "the leg is a different colour here".
    d.rounded_rectangle((426, 900, 502, 958), radius=16, fill=shoe)
    d.rounded_rectangle((522, 900, 598, 958), radius=16, fill=shoe)
    return img


_STYLE_REFERENCE_ROOT = Path(__file__).resolve().parents[1] / "docs" / "style_reference"
_STYLE_SHEET_SUFFIXES = {".png", ".webp"}

# 參考圖的兩種形式：(檔名前綴, sheet 寬, 欄數, 每格高 ÷ 寬)。有三視圖就用三視圖。
#
# 單一正面（樂高、皮克斯）：直式 2:3，三欄拼成 1024 寬。
# 三視圖（像素，2026-10-15 起）：每張 16:9、一組「正面｜右側｜背面」，兩欄拼成
# 2048 寬 —— 每組 1024×576，人物約 430px 高。拼成一欄的話整張變成細長條，
# 送進模型前會依長邊縮小，人物反而更小
_STYLE_SHEET_LAYOUTS = (
    ("turnaround_", 2048, 2, 9 / 16),
    ("full_body_", 1024, 3, 1.5),
)

_style_sheet_cache: Dict[str, Optional[PILImage.Image]] = {}


def _build_style_reference_sheet(set_id: str) -> Optional[PILImage.Image]:
    """Pack a curated set's full-body references into one sheet.

    No cell labels are drawn here, unlike ``_build_detail_sheet``.  That sheet
    labels its cells because its crops come from the visitor and the model has to
    know which body part each one is.  This sheet is read holistically as one
    visual language, so a label would buy nothing and cost a great deal: it would
    put readable glyphs into the reference image, which is the single strongest
    copy vector and the exact thing the set is curated to exclude.
    """
    directory = _STYLE_REFERENCE_ROOT / set_id
    if not directory.is_dir():
        return None
    paths: List[Path] = []
    for prefix, sheet_w, max_columns, cell_aspect in _STYLE_SHEET_LAYOUTS:
        paths = sorted(
            path for path in directory.glob(f"{prefix}*")
            if path.suffix.lower() in _STYLE_SHEET_SUFFIXES
        )
        if paths:
            break
    if not paths:
        return None

    columns = min(max_columns, len(paths))
    cell_w = sheet_w // columns
    cell_h = int(cell_w * cell_aspect)
    rows = -(-len(paths) // columns)
    sheet = PILImage.new("RGB", (sheet_w, cell_h * rows), (254, 254, 253))

    for index, path in enumerate(paths):
        try:
            figure = PILImage.open(path).convert("RGB")
        except Exception as exc:
            print(f"[garment_gen] style reference {path.name} unreadable: {exc}")
            continue
        figure.thumbnail((cell_w, cell_h), PILImage.LANCZOS)
        row, column = divmod(index, columns)
        # Centre a short final row rather than leaving it hanging to the left,
        # so no figure reads as more important than the others.
        in_row = min(columns, len(paths) - row * columns)
        left = (sheet_w - in_row * cell_w) // 2 + column * cell_w
        sheet.paste(figure, (left + (cell_w - figure.width) // 2,
                             row * cell_h + (cell_h - figure.height) // 2))
    return sheet


def _resolve_set_id(style_reference_set: str = "") -> str:
    """Which curated set a generation should send.

    The style's own set wins.  ``STYLE_REFERENCE_SET`` stays as a global override
    so a set can still be swapped at the venue without a code change, but it is no
    longer the primary source -- it used to be the only one, which paired every
    registered style with whatever set the environment named.
    """
    override = os.environ.get("STYLE_REFERENCE_SET", "").strip()
    if override:
        return override
    return style_reference_set or "2026q3_owner_curated"


def _style_reference_sheet(style_reference_set: str = "") -> Optional[PILImage.Image]:
    """The active style sheet, or None when the switch is off or the set is absent.

    ``STYLE_REFERENCE_MODE=off`` rolls the send back to the three-image shape for
    a controlled comparison; a missing set degrades to the same thing rather than
    failing the generation.
    """
    if os.environ.get("STYLE_REFERENCE_MODE", "sheet").strip().lower() != "sheet":
        return None
    set_id = _resolve_set_id(style_reference_set)
    if set_id not in _style_sheet_cache:
        sheet = _build_style_reference_sheet(set_id)
        _style_sheet_cache[set_id] = sheet
        detail = f"{sheet.width}x{sheet.height}" if sheet else "not found, sending without it"
        print(f"[garment_gen] style reference set '{set_id}': {detail}")
    return _style_sheet_cache[set_id]


def style_reference_status(style_reference_set: str = "") -> Dict[str, Any]:
    """目前的風格參考狀態，供 /health 回報。

    缺參考圖不會讓生成失敗 —— 它只是靜靜地少掉「所有角色是同一個物種」的
    依據，生出來的角色會各自漂移。那在現場看起來像模型不穩，不像少了檔案，
    而參考圖因授權不可散布並未進版控，clone 下來的環境預設就是這個狀態。
    因此必須讓它出現在健康檢查裡，而不是只有一行埋在啟動 log 中。

    多風格之後這裡要逐風格回報：只回報「目前活動預設風格」的那一組，會讓
    另一個風格的參考圖整組缺席而健康檢查全綠。
    """
    mode = os.environ.get("STYLE_REFERENCE_MODE", "sheet").strip().lower()
    set_id = _resolve_set_id(style_reference_set)
    # 全域覆寫會把所有風格壓到同一組參考圖上 —— 那正是這次重構要消滅的錯誤配對，
    # 而它不會失敗、只會讓 prompt 與自己的參考圖互相矛盾。必須看得見。
    overridden = bool(os.environ.get("STYLE_REFERENCE_SET", "").strip()) and set_id != style_reference_set
    if mode != "sheet":
        return {"mode": mode, "set_id": set_id, "available": False,
                "reason": "disabled", "overridden": overridden}
    sheet = _style_reference_sheet(style_reference_set)
    return {
        "mode": mode,
        "set_id": set_id,
        "available": sheet is not None,
        "reason": None if sheet is not None else "set_not_found",
        "overridden": overridden,
    }


def style_reference_report() -> Dict[str, Any]:
    """每個已註冊風格各自的參考圖集狀態，含尚未上線（``ready=False``）的。

    走 ``list_all_styles()`` 而不是 ``list_styles()``：未備妥的風格若整個
    不出現在健康檢查裡，「圖還沒備」與「這個風格根本沒註冊成功」會長得
    一模一樣 —— 前者是進行中的工作，後者是事故，兩者要分得出來。
    """
    report: Dict[str, Any] = {}
    for style in list_all_styles():
        status = style_reference_status(style["referenceSet"])
        status["pending"] = not style.get("ready", True)
        report[style["id"]] = status
    return report


def _get_shield_mask(
    poly_norm: Optional[np.ndarray],
    crop_box: Tuple[int, int, int, int],
    img_w: int,
    img_h: int,
    target_size: int = 1024,
) -> Optional[np.ndarray]:
    """Create a boolean mask of target_size x target_size where the body polygon is.
    Pixels inside this mask should never be made transparent.
    """
    if poly_norm is None or len(poly_norm) < 3:
        return None

    try:
        mask = np.zeros((target_size, target_size), dtype=bool)
        x1, y1, x2, y2 = crop_box
        cw, ch = x2 - x1, y2 - y1
        side = max(cw, ch)
        if side <= 0:
            return None

        offset_x = (side - cw) // 2
        offset_y = (side - ch) // 2
        scale = target_size / side

        # Map normalized poly coordinates to square coordinates
        px = poly_norm * np.array([img_w, img_h], dtype=np.float32)
        square_pts = []
        for pt in px:
            sx = int(((pt[0] - x1) + offset_x) * scale)
            sy = int(((pt[1] - y1) + offset_y) * scale)
            sx = max(0, min(target_size - 1, sx))
            sy = max(0, min(target_size - 1, sy))
            square_pts.append((sx, sy))

        # Draw polygon using PIL
        img_mask = PILImage.new("L", (target_size, target_size), 0)
        draw = ImageDraw.Draw(img_mask)
        draw.polygon(square_pts, fill=255)

        # Convert to numpy boolean array
        mask = np.array(img_mask) > 128
        return mask
    except Exception as e:
        print(f"[garment_gen] failed to build shield mask: {e}")
        return None


# Sized against what must survive, not against what we want gone. A shoe that
# renders a few pixels clear of the leg above it is roughly 0.5-1.5% of the
# figure, and erasing one would manufacture the very fault
# ``missing_bottom_left`` exists to catch. A painted ground shadow is an order
# of magnitude smaller, so the cutoff sits below the shoe and above the shadow.
ISLAND_KEEP_RATIO = 0.005


def _drop_detached_islands(arr: np.ndarray, keep_ratio: float = ISLAND_KEEP_RATIO) -> np.ndarray:
    """Erase opaque islands too small to be part of the figure.

    The white cut above only reaches *white* reachable from the border, so a
    shadow the model painted beside the feet survives it: the blob is grey, and
    the flood fill has nothing to travel through.  ``validate_avatar_png`` does
    not catch it either -- its ``fragmented_foreground`` gate fires at
    ``main_component_ratio < 0.75``, tuned for a severed limb, while a 2% blob
    leaves the ratio near 0.97 and passes silently.

    Deleting is deliberate, rather than routing this into the retry loop: a
    stray blob is free to erase and expensive to re-roll, and the retry loop
    should stay reserved for faults the model can actually fix from a text note.

    This runs before the tight crop below, because an island out beside the feet
    widens the opaque bounding box and shifts the whole figure off centre.
    """
    opaque = (arr[:, :, 3] > 5).astype(np.uint8)
    count, labels, stats, _ = cv2.connectedComponentsWithStats(opaque, connectivity=8)
    if count <= 2:  # background plus at most one component: nothing detached
        return arr

    areas = stats[1:, cv2.CC_STAT_AREA]
    main = int(np.argmax(areas)) + 1
    cutoff = float(stats[main, cv2.CC_STAT_AREA]) * keep_ratio
    dropped = 0
    for label in range(1, count):
        if label == main or float(stats[label, cv2.CC_STAT_AREA]) >= cutoff:
            continue
        arr[labels == label, 3] = 0
        dropped += 1
    if dropped:
        print(f"[garment_gen] erased {dropped} detached island(s) smaller than "
              f"{keep_ratio:.1%} of the figure")
    return arr


def _remove_white_background(png_b64: str, tolerance: int = 18, shield_mask: Optional[np.ndarray] = None) -> str:
    """Flood-fill from the four corners turning near-white pixels transparent.

    Connected white regions touching any edge become alpha=0; white pixels
    enclosed by the garment (e.g. shirt logo, paper detail) are preserved.
    Tolerance is per-channel max distance from pure white.
    """
    try:
        raw = base64.b64decode(png_b64)
        img = PILImage.open(io.BytesIO(raw)).convert("RGBA")
        arr = np.array(img)
        h, w, _ = arr.shape
        # Mask of "near-white" pixels
        rgb = arr[:, :, :3]
        near_white = np.all(rgb >= (255 - tolerance), axis=-1)

        # Do not subtract ``shield_mask`` here. The generated character is not
        # guaranteed to align with the source-photo polygon, so the old shield
        # could preserve a large white rectangle behind the character. Border
        # connectivity already protects enclosed white garments and shoes.
        # Keep the argument for compatibility with existing generation calls.

        # Treat existing transparency as exterior too. Some stages add a
        # transparent margin before this function runs, which otherwise leaves
        # the old white canvas as an enclosed rectangle.
        transparent = arr[:, :, 3] <= 5
        exterior_candidate = near_white | transparent

        # BFS from the border so logos / interior white stay opaque.
        from collections import deque
        visited = np.zeros((h, w), dtype=bool)
        q: deque = deque()
        for x in range(w):
            for y in (0, h - 1):
                if exterior_candidate[y, x] and not visited[y, x]:
                    visited[y, x] = True
                    q.append((y, x))
        for y in range(h):
            for x in (0, w - 1):
                if exterior_candidate[y, x] and not visited[y, x]:
                    visited[y, x] = True
                    q.append((y, x))
        while q:
            y, x = q.popleft()
            for dy, dx in ((-1, 0), (1, 0), (0, -1), (0, 1)):
                ny, nx = y + dy, x + dx
                if 0 <= ny < h and 0 <= nx < w and not visited[ny, nx] and exterior_candidate[ny, nx]:
                    visited[ny, nx] = True
                    q.append((ny, nx))
        removed = visited & near_white
        arr[removed, 3] = 0  # punch transparency

        arr = _drop_detached_islands(arr)

        # Soft alpha at the boundary: fade the 2-px ring around the cutout
        # so the polygon clip in the frontend doesn't show a hard white line.
        # (Simple Manhattan dilation of the visited mask.)
        boundary = np.zeros_like(removed)
        for dy in range(-2, 3):
            for dx in range(-2, 3):
                if dy == 0 and dx == 0:
                    continue
                shifted = np.roll(np.roll(removed, dy, axis=0), dx, axis=1)
                boundary |= shifted & ~removed
        # For boundary pixels keep colour but halve alpha
        arr[boundary, 3] = (arr[boundary, 3].astype(int) // 2).astype(np.uint8)

        # Tight-crop to the opaque content bounding box so the frontend can
        # place the cardigan flush against the head with no top/bottom margin.
        opaque = arr[:, :, 3] > 5
        if opaque.any():
            ys, xs = np.where(opaque)
            y0, y1 = int(ys.min()), int(ys.max())
            x0, x1 = int(xs.min()), int(xs.max())
            # Small padding so outlines aren't clipped
            pad = 4
            y0 = max(0, y0 - pad); y1 = min(h - 1, y1 + pad)
            x0 = max(0, x0 - pad); x1 = min(w - 1, x1 + pad)
            arr = arr[y0:y1 + 1, x0:x1 + 1]

        out = PILImage.fromarray(arr, mode="RGBA")
        buf = io.BytesIO()
        out.save(buf, format="PNG")
        return base64.b64encode(buf.getvalue()).decode("utf-8")
    except Exception as e:
        print(f"[garment_gen] bg-remove failed (returning original): {e}")
        return png_b64


def _extract_image_b64(message) -> Optional[str]:
    """Pull the base64 PNG out of an OpenRouter chat completion message.
    Tries the common response shapes used by image-output models."""
    # Shape 1: message.images = [{"type":"image_url","image_url":{"url":"data:..."}}, ...]
    images = getattr(message, "images", None)
    if images:
        for item in images:
            url = None
            if isinstance(item, dict):
                url = item.get("image_url", {}).get("url") if isinstance(item.get("image_url"), dict) else item.get("image_url")
            else:
                iu = getattr(item, "image_url", None)
                if iu is not None:
                    url = getattr(iu, "url", None) or (iu.get("url") if isinstance(iu, dict) else None)
            if isinstance(url, str) and url.startswith("data:image"):
                return url.split(",", 1)[1]

    # Shape 2: message.content is a list of parts including image_url
    content = getattr(message, "content", None)
    if isinstance(content, list):
        for part in content:
            if isinstance(part, dict) and part.get("type") == "image_url":
                url = (part.get("image_url") or {}).get("url", "")
                if url.startswith("data:image"):
                    return url.split(",", 1)[1]

    return None


def _provider_message(exc: Exception) -> str:
    """The provider's own sentence, without the SDK wrapper around it.

    ``str(exc)`` on an API error is the whole serialised body -- status line,
    nested metadata, user id -- which hides the part a human needs (how many
    credits short the request was).
    """
    body = getattr(exc, "body", None)
    if isinstance(body, dict):
        inner = body.get("error") if isinstance(body.get("error"), dict) else body
        message = inner.get("message") if isinstance(inner, dict) else None
        if message:
            return str(message)
    return str(exc)


def _call_image_chat_multi(
    image_data_urls: List[str],
    prompt: str,
    model: Optional[str] = None,
    generation_params: Optional[Dict[str, Any]] = None,
    with_metadata: bool = False,
) -> Any:
    """Call chat completions with one OR MORE input images + image-output.

    image_data_urls: list of data: URLs (PNG/JPEG base64). Order matters when
    the prompt refers to "Image 1 / Image 2" etc.
    model: explicit override; falls back to OUTFIT_GEN_MODEL.
    """
    started_at = time.time()
    t_start = time.perf_counter()
    client = _get_client()
    if client is None:
        empty = {
            "image_b64": None,
            "error": "openai_unavailable",
            "api_usage": {"started_at": started_at, "duration_ms": 0, "error_code": "openai_unavailable"},
        }
        return empty if with_metadata else None

    if model is None:
        model = _resolve_model(_config.OUTFIT_GEN_MODEL)

    content: list = [{"type": "text", "text": prompt}]
    for url in image_data_urls:
        content.append({"type": "image_url", "image_url": {"url": url}})

    requested_model = model
    try:
        params = dict(generation_params or {})
        for reserved in ("model", "messages", "modalities"):
            params.pop(reserved, None)
        response = client.chat.completions.create(
            model=model,
            messages=[{"role": "user", "content": content}],
            modalities=["image", "text"],
            **params,
        )
    except Exception as e:
        # 402 is a billing state, not a crash. The provider reserves budget
        # against max_tokens before the call, so the request is refused at the
        # door in under two seconds and no retry can succeed until the balance
        # moves. A stack trace for it buries the one line that says why.
        if getattr(e, "status_code", None) == 402:
            code = "insufficient_credits"
            print(f"[garment_gen] provider refused the call, out of credits: {_provider_message(e)}")
        else:
            code = type(e).__name__
            print(f"[garment_gen] chat call failed (model={model}, n_images={len(image_data_urls)}): {e}")
            traceback.print_exc()
        failure = {
            "image_b64": None,
            "error": code,
            "api_usage": {
                "model": requested_model,
                "started_at": started_at,
                "duration_ms": int((time.perf_counter() - t_start) * 1000),
                "error_code": code,
            },
        }
        return failure if with_metadata else None

    try:
        msg = response.choices[0].message
    except Exception as e:
        print(f"[garment_gen] response shape unexpected: {e}; raw={response}")
        failure = {
            "image_b64": None,
            "error": "unexpected_response",
            "api_usage": {
                "model": requested_model,
                "provider_request_id": getattr(response, "id", None),
                "started_at": started_at,
                "duration_ms": int((time.perf_counter() - t_start) * 1000),
                "error_code": "unexpected_response",
            },
        }
        return failure if with_metadata else None

    b64 = _extract_image_b64(msg)
    if not b64:
        snippet = str(msg)[:400]
        print(f"[garment_gen] no image in response. msg_preview={snippet}")
    usage = getattr(response, "usage", None)
    usage_data = usage.model_dump() if hasattr(usage, "model_dump") else (usage if isinstance(usage, dict) else {})
    usage_data = usage_data or {}
    prompt_details = usage_data.get("prompt_tokens_details") or {}
    completion_details = usage_data.get("completion_tokens_details") or {}
    cost_details = usage_data.get("cost_details") or {}
    api_usage = {
        "model": getattr(response, "model", None) or requested_model,
        "provider_request_id": getattr(response, "id", None),
        "started_at": started_at,
        "duration_ms": int((time.perf_counter() - t_start) * 1000),
        "prompt_tokens": usage_data.get("prompt_tokens"),
        "completion_tokens": usage_data.get("completion_tokens"),
        "total_tokens": usage_data.get("total_tokens"),
        "image_tokens": completion_details.get("image_tokens"),
        "cached_tokens": prompt_details.get("cached_tokens"),
        "cost_usd": usage_data.get("cost"),
        "upstream_cost_usd": cost_details.get("upstream_inference_cost"),
        "error_code": None if b64 else "missing_image",
    }
    result = {"image_b64": b64, "error": None if b64 else "missing_image", "api_usage": api_usage}
    return result if with_metadata else b64


# ─────────────────────────────────────────────────────────────────────────────
#  FULL-CHARACTER MODE — generate the whole LEGO minifigure in one go
# ─────────────────────────────────────────────────────────────────────────────

_FULL_CHARACTER_NEGATIVE = (
    "Strictly NO text, NO labels, NO numbers, NO measurement marks, "
    "NO size tags, NO fabric callouts, NO arrows, NO design-sketch annotations, "
    "NO watermarks, NO signatures. "
    "The subject is a moulded plastic toy, never a real human: NO skin pores, "
    "NO individual hair strands, NO fabric weave, NO cloth folds - every surface "
    "is smooth moulded plastic. Equally, NO flat cel-shaded cartoon styling. "
    "NO side view, NO three-quarter angle, NO sitting pose, NO action pose, "
    "NO twisted torso. Stand strictly straight, facing the viewer. "
    # 「只准一個人形」必須明講。先前只禁了錯誤的「角度」，模型因此照樣交出
    # 一張四視圖角色設定表（正面大圖＋側面＋背面＋背側），每一個視角都合乎
    # 上面每一條規則。而 avatar_quality 的 fragmented_foreground 會把它判為
    # 失敗 —— 該檢查要求最大連通區塊佔前景 75% 以上，四個分離的人形讓最大
    # 那個只剩約 50%。使用者看到的是「這張照片沒能生成角色」，但實際上圖
    # 生得很好，只是多了三個。這是實測抓到的失敗（2026-08-29）。
    "EXACTLY ONE single figure in the entire image. NO turnaround sheet, "
    "NO character model sheet, NO multiple views, NO side/back/rear panels, "
    "NO duplicate or smaller copies of the figure anywhere in the frame. "
    "ABSOLUTELY NO background: NO walls, NO floor, NO scenery, NO patterns, "
    "and NO shadow, contact shadow or reflection cast onto the background - "
    "every pixel outside the figure must be pure solid white #FFFFFF, completely "
    "uniform. Shading ON the figure itself is required; see the art style rules. "
    "ABSOLUTELY NO random patches of differing colour on a garment, "
    "NO plaid/tartan/checkered squares unless the photo clearly shows them, "
    "NO patchwork, NO sewn-on badges, NO pocket stickers, NO logos, "
    "NO mismatched colour blocks within a single garment piece. "
    "NEVER omit shoes — both feet must always wear visible LEGO shoes. "
    "STRICT BODY-PART COUNT: EXACTLY one head, exactly two arms, "
    "EXACTLY TWO hands total (one at the end of each arm, at the wrist), "
    "exactly two legs, exactly two feet/shoes. "
    "NO extra hands, NO duplicate hands, NO floating hands, "
    "NO hands attached to the torso, hip, or legs, "
    "NO hands at the bottom of the legs (those positions are for SHOES, not hands). "
    "NO extra arms, NO duplicate limbs anywhere."
)

_FULL_CHARACTER_PROMPT_TEMPLATE = (
    "Create a complete premium LEGO minifigure product render based on the person in this photograph.\n\n"

    "### DETECTED CHARACTER ATTRIBUTES:\n"
    "{attrs}\n\n"

    "### MANDATORY LEGO DESIGN RULES:\n"
    "1. **Proportions & Pose**: Strict front-facing view, perfectly centered and symmetric. Neutral stance: arms angled ~15 degrees outward at the sides, legs straight and parallel. When the lower body is trousered or bare, leave a clear vertical gap between the legs; a one-piece garment reaching below the hip closes that gap instead.\n"
    "2. **Head & Face**: Smooth cylindrical LEGO-style head in the specified skin tone. Simple clean facial features: two glossy black dot eyes, clean eyebrows, and a pleasant simple mouth. Hair piece must sit cleanly on top of the head in the matching hair style and color.\n"
    "3. **Torso & Outerwear**: Trapezoidal LEGO torso wearing the outfit. Each individual garment piece is one clean uniform colour, but the torso may carry SEVERAL pieces at once - an open jacket over a shirt, a collar, a scarf - and those pieces keep their own separate colours and overlap each other with real visible thickness. Draw clear printed lines for shirts, zippers, buttons, or jacket collars. Hands must be classic C-shaped claw hands attached at the wrist, in the same specified skin tone as the head.\n"
    "4. **Lower Body**: Follow what the person actually wears. Trousers or shorts become two separate rectangular LEGO legs of equal length in that garment's colour. A dress, skirt, robe or long coat instead becomes ONE continuous moulded piece running unbroken from the waist to its hem with no vertical split, and the bare legs continue below that hem in the person's own skin tone. Keep each piece uniform in colour with no patchwork.\n"
    "5. **Shoes & Footwear**: Mandatory distinct shoes at the bottom of each leg. Draw them as clean rectangular slabs (black, grey, or brown) slightly wider than the leg, with a clean horizontal seam line separating the shoe from the leg or trouser above it.\n\n"

    "### ART STYLE GUIDELINES - GLOSSY MOULDED PLASTIC, NOT FLAT VECTOR:\n"
    "- Render the figure as a physical moulded-plastic toy shot in a studio: smooth "
    "surfaces with real material response, soft form shading and specular highlights. "
    "This is a product render, not a flat illustration.\n"
    "- **Lighting**: one large softbox above and IN FRONT of the figure. Brightness "
    "falls off gently from top to bottom on every part. Left and right stay evenly lit "
    "- no side light, no rim light, no coloured light.\n"
    "- **Gloss order** (glossiest first, keep this ranking exactly): hair, with a tight "
    "highlight streak; then printed garment surfaces; then skin, satin with one broad "
    "soft highlight; then shoe rubber, duller; then denim, the most matte of all with "
    "almost no highlight. Two materials must never read as equally shiny.\n"
    "- **Print versus shading**: seams, hems, trim, stitching, wear, text and logos are "
    "printed flat onto the surface and carry no light direction of their own. Every "
    "highlight and shadow comes from the studio light on the plastic form.\n"
    "- Hair plastic is a warm dark grey, never pure black.\n"
    "- Let the plastic form and clean colour separation define edges, rather than a "
    "uniform black cartoon outline drawn around every part.\n"
    "- Center the figure on a pure solid white background (#FFFFFF). The figure is "
    "shaded; the background is not. No text, no border lines.\n\n"
    + _FULL_CHARACTER_NEGATIVE
)


# ─────────────────────────────────────────────────────────────────────────────
#  PIXAR-LIKE STYLE — 3D animated-feature character, not a moulded toy
# ─────────────────────────────────────────────────────────────────────────────

_PIXAR_NEGATIVE = (
    "Strictly NO text, NO labels, NO numbers, NO measurement marks, "
    "NO size tags, NO fabric callouts, NO arrows, NO design-sketch annotations, "
    "NO watermarks, NO signatures. "
    "NO outlines of any kind - no black contour, no ink line, no cel-shaded "
    "cartoon styling, no flat vector look, no 2D illustration, no anime. "
    "Equally NOT photoreal and NOT a live-action person: no skin pores, no "
    "realistic wrinkles, no individual rendered hair strands. "
    "NOT a moulded plastic toy, NOT a LEGO minifigure, NOT a vinyl figure - "
    "cloth must read as cloth with real thickness, never as smooth plastic. "
    "NO side view, NO three-quarter angle, NO sitting pose, NO action pose, "
    "NO twisted torso. Stand strictly straight, facing the viewer. "
    # 「只准一個人形」必須明講。先前只禁了錯誤的「角度」，模型因此照樣交出
    # 一張四視圖角色設定表（正面大圖＋側面＋背面＋背側），每一個視角都合乎
    # 上面每一條規則。而 avatar_quality 的 fragmented_foreground 會把它判為
    # 失敗 —— 該檢查要求最大連通區塊佔前景 75% 以上，四個分離的人形讓最大
    # 那個只剩約 50%。使用者看到的是「這張照片沒能生成角色」，但實際上圖
    # 生得很好，只是多了三個。這是實測抓到的失敗（2026-08-29）。
    "EXACTLY ONE single figure in the entire image. NO turnaround sheet, "
    "NO character model sheet, NO multiple views, NO side/back/rear panels, "
    "NO duplicate or smaller copies of the figure anywhere in the frame. "
    "ABSOLUTELY NO background: NO walls, NO floor, NO scenery, NO patterns, "
    "and NO shadow, contact shadow or reflection cast onto the background - "
    "every pixel outside the figure must be pure solid white #FFFFFF, completely "
    "uniform. Shading ON the figure itself is required; see the art style rules. "
    "NO plaid/tartan/checkered squares unless the photo clearly shows them, "
    "NO patchwork, NO sewn-on badges, NO pocket stickers, NO logos. "
    "NEVER omit shoes — both feet must always wear visible shoes. "
    "The legs must NEVER merge into one solid column: keep a clear vertical gap "
    "of white background between them, unless a one-piece garment covers them. "
    "STRICT BODY-PART COUNT: EXACTLY one head, exactly two arms, "
    "EXACTLY TWO hands total (one at the end of each arm, at the wrist), "
    "exactly two legs, exactly two feet/shoes. "
    "NO extra hands, NO duplicate hands, NO floating hands, "
    "NO hands attached to the torso, hip, or legs, "
    "NO extra arms, NO duplicate limbs anywhere."
)

_PIXAR_PROMPT_TEMPLATE = (
    "Create a single stylized 3D animated-feature character based on the person in "
    "this photograph, rendered as a full-body character turnaround.\n\n"

    "### DETECTED CHARACTER ATTRIBUTES:\n"
    "{attrs}\n\n"

    "### MANDATORY DESIGN RULES:\n"
    "1. **Proportions & Pose**: Strict front-facing view, perfectly centered and "
    "symmetric. Neutral stance: arms relaxed about 15 degrees out from the sides, "
    "hands open and fully visible at the wrists, legs straight and parallel. "
    "About 4.5 heads tall - appealing and stylized, NOT realistic adult "
    "proportions and NOT a chibi. The collar sits near 30% of total height, the "
    "waist near 61%, the top of the shoes near 92%. When the lower body is "
    "trousered or bare, keep a CLEAR VISIBLE VERTICAL GAP between the legs from "
    "hip to ankle; a one-piece garment reaching below the hip closes that gap "
    "instead.\n"
    "2. **Head & Face**: Rounded, softly simplified head in the specified skin "
    "tone. Large expressive eyes with a visible iris and a soft highlight, clean "
    "eyebrows, a warm simple mouth. No pores, no rendered wrinkles. Hair is "
    "sculpted as grouped masses with a soft wide sheen band, never individual "
    "strands, in the specified style and colour.\n"
    "3. **Torso & Outerwear**: The figure wears the person's actual outfit as real "
    "cloth: visible thickness at every hem, collar and cuff, soft rounded folds. "
    "The torso may carry SEVERAL pieces at once - an open jacket over a shirt, a "
    "collar, a scarf - and each piece keeps its own colour and overlaps the one "
    "beneath with real thickness.\n"
    "4. **Lower Body**: Follow what the person actually wears. Trousers or shorts "
    "become two separate legs with a clear gap between them. A dress, skirt, robe "
    "or long coat instead becomes ONE continuous piece falling unbroken from the "
    "waist to its hem with no vertical split, and the bare legs continue below "
    "that hem in the person's own skin tone.\n"
    "5. **Shoes & Footwear**: Mandatory distinct shoes on both feet, fully visible "
    "and fully inside the frame, with a clean separation from the leg or trouser "
    "above them.\n\n"

    "### ART STYLE GUIDELINES - 3D CG FEATURE ANIMATION:\n"
    "- Render the figure as a character from a 3D animated feature film: soft "
    "rounded forms, clean surfaces, appealing stylization. This is a character "
    "render, not a photograph and not a flat illustration.\n"
    "- **Lighting**: one large soft key light above and IN FRONT of the figure, "
    "with gentle falloff from top to bottom and soft even ambient fill on both "
    "sides. No rim light, no side light, no coloured light.\n"
    "- **Material ranking** (shiniest first, keep this order exactly): shoe "
    "leather; then the soft wide sheen band on hair; then skin, matte with a "
    "gentle warm subsurface glow and one broad soft highlight; then cotton; then "
    "denim, the most matte of all. Skin is never glossy, waxy or plastic. Two "
    "materials must never read as equally shiny.\n"
    "- **Print versus shading**: seams, hems, stitching, trim, wear, text and "
    "logos are printed flat onto the fabric and carry no light direction of their "
    "own. Every highlight and shadow comes from the key light on the form.\n"
    "- Let form and clean colour separation define edges. Do NOT draw an outline "
    "around any part.\n"
    "- Center the figure on a pure solid white background (#FFFFFF). The figure is "
    "shaded; the background is not. No text, no border lines.\n\n"
    + _PIXAR_NEGATIVE
)


_ROLE_PERSON = (
    "the source person. This is WHO the figure is: their face, their skin tone, "
    "their hair, their actual garments and their actual colours. "
    # 照片是最強的一張圖，模型會連真人的頭身比一起抄：同一批角色有的 3 頭身、
    # 有的快 5 頭身，站在一起個頭不一（2026-10-15 現場回報）。體型交給姿勢參考
    # 措辭不寫「pose reference」：那是姿勢圖那一行專屬的名字，測試與模型都靠它對到第幾張
    "NOT their real-life body proportions or height: every figure shares the one "
    "build of the neutral pose image, however tall or slim the person is."
)
_ROLE_DETAIL = "close-up crops of that same person. Same authority as Image 1, detail only."
_ROLE_POSE = (
    "a neutral pose reference. Copy its stance, its proportions and its body-part "
    "count: front-facing, arms at the sides, two legs, two shoes. It is drawn in "
    "trousers, so its lower-body silhouette is only correct for a trousered "
    "person - the actual lower-body shape follows the source person's garment. Its "
    "colours and blank surfaces carry no meaning."
)
_ROLE_STYLE = (
    "a style reference sheet of DIFFERENT characters rendered in the target style. "
    "This sheet is the PRIMARY authority on how anything is built and finished: how "
    "the plastic catches light, how tight the specular highlights are, the gloss "
    "ordering between materials, how seams and hems are printed flat with no light "
    "of their own, how edges come from clean colour separation rather than drawn "
    "outlines, the discipline of large uniform colour fields, and how this species "
    "constructs a garment - a one-piece garment moulded as a single unbroken flare "
    "with bare legs below its hem, one layer overlapping another with real "
    "thickness. Where a design rule above and this sheet disagree about surface, "
    "material, finish or garment construction, FOLLOW THE SHEET. Pose, body-part "
    "count and which garments the figure wears are not the sheet's to decide."
)

_ROLE_STYLE_PIXAR = (
    "a style reference sheet of DIFFERENT characters rendered in the target style. "
    "This sheet is the PRIMARY authority on how anything is built and finished: the "
    "degree of stylization and the head-to-body proportion, how soft the key light "
    "falls across a form, how matte skin is and how its subsurface warmth reads, "
    "how hair is sculpted into grouped masses with one soft sheen band, how cloth "
    "carries real thickness at every hem and cuff and folds in soft rounded "
    "shapes, how one layer overlaps another, how edges come from form and clean "
    "colour separation with no outline drawn anywhere, and how this species "
    "constructs a garment - a one-piece garment falling as a single unbroken drape "
    "with bare legs below its hem. Where a design rule above and this sheet "
    "disagree about surface, material, finish or garment construction, FOLLOW THE "
    "SHEET. Pose, body-part count and which garments the figure wears are not the "
    "sheet's to decide."
)

_STYLE_SHEET_FIREWALL = (
    "CRITICAL - the style sheet decides HOW things are made, never WHO the figure is "
    "or WHAT it wears. Not one colour, pattern, print, hairstyle, hair colour, skin "
    "tone, face or accessory from it may appear in the output, and never the specific "
    "garment a sheet character happens to wear. Which garments the figure wears, and "
    "in which colours, comes only from the source person. If the source person wears "
    "a red jacket and every character on the sheet wears blue, the output jacket is "
    "red. Take the construction and the craft from the sheet; take the content from "
    "the person."
)


def _compose_inputs(
    person_url: str,
    detail_sheet: Optional[PILImage.Image],
    style_sheet: Optional[PILImage.Image],
    pose_image: Optional[PILImage.Image] = None,
    role_style_text: str = "",
    role_pose_text: str = "",
) -> Tuple[List[str], str]:
    """Pair every attachment with its role, numbered from what is actually sent.

    Numbering is derived from the list rather than written by hand so the prompt
    can never name an image the model did not receive.  The previous wording
    hard-coded the pose reference as "the final image"; adding the style sheet
    would have silently redirected that sentence onto the style sheet, telling the
    model to copy the reference characters' geometry.
    """
    parts: List[Tuple[str, str]] = [(person_url, _ROLE_PERSON)]
    if detail_sheet is not None:
        parts.append((_photo_data_url(detail_sheet), _ROLE_DETAIL))
    parts.append((_reference_data_url(pose_image or _canonical_lego_pose()), role_pose_text or _ROLE_POSE))
    if style_sheet is not None:
        parts.append((_reference_data_url(style_sheet), role_style_text or _ROLE_STYLE))

    text = "\n\n### HOW TO USE THE INPUT IMAGES\n" + "\n".join(
        f"Image {index}: {role}" for index, (_, role) in enumerate(parts, 1)
    )
    if style_sheet is not None:
        text += "\n\n" + _STYLE_SHEET_FIREWALL
    return [url for url, _ in parts], text


def _attr_lines(face_data: Optional[Dict[str, Any]], outfit_data: Optional[Dict[str, Any]]) -> str:
    """Render the detected face + outfit attributes as bullet text for the prompt."""
    lines: list = []
    f = face_data or {}
    o = outfit_data or {}

    if f.get("skin_tone"):
        lines.append(f"- Skin tone (head + hands): {f['skin_tone']}")
    if f.get("hair_color"):
        lines.append(f"- Hair colour: {f['hair_color']}")
    if f.get("hair_style"):
        lines.append(f"- Hair style: {f['hair_style']}")
    if f.get("eye_color"):
        lines.append(f"- Eye colour: {f['eye_color']}")
    if f.get("has_beard"):
        lines.append(f"- Facial hair: {f.get('beard_style', 'short_beard')}")
    if f.get("smile_score") is not None:
        smiling = "smiling" if float(f.get("smile_score", 0)) > 0.4 else "neutral expression"
        lines.append(f"- Expression: {smiling}")

    if o.get("inner"):
        lines.append(f"- Top garment: {o['inner']}")
    if o.get("inner_color"):
        lines.append(f"- Top colour: {o['inner_color']}")
    if o.get("outer") and o.get("outer") != "none":
        lines.append(f"- Outer garment: {o['outer']}" + (f" ({o['outer_color']})" if o.get('outer_color') else ""))
    if o.get("lower"):
        lines.append(f"- Lower garment: {o['lower']}")
    if o.get("lower_color"):
        lines.append(f"- Lower colour: {o['lower_color']}")
    # 配件寫成清單送進去：三視圖裡背包、斜背包的背帶時有時無（現場回報
    # 「正面背面有背帶，側面沒有」），模型只看照片時不會每一面都記得畫
    accessories = [
        a for a in (o.get("accessories") or [])
        if isinstance(a, dict) and (a.get("kind") or a.get("description"))
    ]
    if accessories:
        items = "; ".join(
            " - ".join(str(a[k]) for k in ("kind", "description") if a.get(k))
            for a in accessories
        )
        lines.append(f"- Accessories (every one appears in EVERY view): {items}")

    return "\n".join(lines) if lines else "- (no extra attributes — infer from the photo)"


def generate_full_character_png(
    rgb: np.ndarray,
    body_poly_norm: Optional[np.ndarray],
    face_data: Optional[Dict[str, Any]] = None,
    outfit_data: Optional[Dict[str, Any]] = None,
    remove_bg: bool = True,
    regions: Optional[Dict[str, Any]] = None,
    style_id: str = "pixel",
    correction: Optional[str] = None,
    model_override: Optional[str] = None,
) -> Dict[str, Any]:
    """Generate ONE complete LEGO-minifigure sprite (head→feet, all-in-one).

    Uses a SEPARATE env var FULL_CHARACTER_MODEL so the user can swap the
    image-gen model independently of the body-only flow. Returns the same
    shape as generate_body_png so the frontend can stay simple.

    remove_bg: when False, returns the raw b64 with white background intact.
    Used by the refine pipeline so the base image still carries the white
    background signal when fed back to the model in pass 2.
    """
    out: Dict[str, Any] = {"ok": False}

    if _get_client() is None:
        out["error"] = "openai_unavailable"
        return out

    if body_poly_norm is None or len(body_poly_norm) < 3:
        out["error"] = "no_body_poly"
        return out

    h, w = rgb.shape[:2]
    style = get_style(style_id)
    # 優先序取本分支（風格註冊表可覆寫模型），但模型名本身改由 config 統一供應：
    # 直接讀 os.environ 會繞過 config 的空字串處理，且預設值散落在程式碼裡，
    # 正是 main 修掉「三條生成路徑全部 404」的原因。
    model = (
        (model_override or "").strip()
        or style.model_overrides.get("full_character", "").strip()
        or _resolve_model(_config.FULL_CHARACTER_MODEL, _config.OUTFIT_GEN_MODEL)
    )
    print(f"[garment_gen] start full-character (frame={w}x{h}, model={model}, remove_bg={remove_bg})")
    t_start = time.perf_counter()

    try:
        # Wide crop so head + arms + feet all sit inside the input frame.
        square, (x1, y1, x2, y2) = _crop_square_padded(
            rgb, body_poly_norm, pad_ratio=0.22, pad_ratio_x=0.30,
        )
        data_url = _photo_data_url(square)

        # 這條路徑刻意不使用護盾。
        #
        # 護盾是依「輸入照片」的人體多邊形畫出來的，但它被套用在「模型新生成
        # 的那張圖」上 —— 兩張圖的構圖、比例、姿勢都不同，多邊形與生成結果
        # 之間沒有任何對應關係。實測預設中央框會蓋住生成圖的 35%（x 192~832、
        # y 224~800），保護的幾乎全是背景而不是衣物，結果就是角色頂著一大片
        # 白色方塊出現在投影牆上。
        #
        # 白色衣物的保護改由連通性負責：背景是「連到畫面邊界」的白色，
        # 衣物上的白是被人偶包住的白，洪水填充本來就不會碰到後者。
        shield_mask = None

        prompt = style.full_prompt_template.format(
            attrs=_attr_lines(face_data, outfit_data)
        )
        if correction:
            prompt += "\n\n### REQUIRED CORRECTION\n" + correction
        input_urls, role_text = _compose_inputs(
            data_url,
            _build_detail_sheet(rgb, regions),
            _style_reference_sheet(style.reference_set),
            pose_image=style.pose_builder() if style.pose_builder else None,
            role_style_text=style.role_style_text,
            role_pose_text=style.role_pose_text,
        )
        prompt += role_text
        api_result = _call_image_chat_multi(
            input_urls, prompt, model=model,
            generation_params=dict(style.generation_params.get("full_character", {})),
            with_metadata=True,
        )
        out["api_usage"] = api_result.get("api_usage")
        b64 = api_result.get("image_b64")
        views: Dict[str, str] = {}
        if b64 and style.turnaround:
            # 先切再去背：去背會丟掉不連在主體上的孤島，三個人並排時另外兩個
            # 就是孤島（見 turnaround.py）。
            split, count = split_turnaround(b64)
            out["turnaround_figures"] = count
            # 整張原圖只留在後端紀錄裡（generation_history 存成 *_sheet.png）
            # 供事後對照；主控臺歷史與角色本身用的是切好、去背的正面
            out["turnaround_sheet_png"] = b64
            if split:
                b64 = split["front"]
                views = {k: v for k, v in split.items() if k != "front"}
            print(f"[garment_gen] turnaround: found {count} figure(s), views={sorted(views)}")
        if b64:
            if remove_bg:
                b64 = _remove_white_background(b64, shield_mask=shield_mask)
                views = {k: _remove_white_background(v, shield_mask=None) for k, v in views.items()}
                skin = skin_tone(b64)
                if "side" in views:
                    # 模型偶爾把側面整個畫成朝左（大螢幕假設朝右，往右走就變倒著走）。
                    # 看臉的位置，膚色用正面量的（淺色頭髮也像膚色）。要先於鞋子：
                    # 整個人朝左時鞋尖也朝左，先翻鞋子就變成頭朝左、腳朝右
                    views["side"], mirrored = face_right(views["side"], skin)
                    if mirrored:
                        print("[garment_gen] turnaround: side view faced left, mirrored")
                    # 模型偶爾把側面的鞋子畫反（人朝右、鞋尖朝左）。要在去背之後：
                    # 判斷靠透明輪廓
                    views["side"], flipped = fix_backward_feet(views["side"])
                    if flipped:
                        print("[garment_gen] turnaround: side-view feet were backwards, flipped")
                if "back" in views and back_shows_face(views["back"], skin):
                    # 背面畫成了側臉（備援模型實測過）：寧可不要背面 —— 大螢幕往上走時
                    # 退回正面，好過一張側臉倒退走（見 turnaround.back_shows_face）
                    del views["back"]
                    out["back_dropped"] = True
                    print("[garment_gen] turnaround: back view shows a face, dropped")
                if style.turnaround:
                    # 模型常照真人照片的比例畫（4 頭身、腿很長）；不重生，直接壓回
                    # 素體的頭身比，每個人同一個物種（見 turnaround.fit_base_body）
                    fitted, scale = fit_base_body({"front": b64, **views}, skin)
                    if scale is not None:
                        b64 = fitted.pop("front")
                        views = fitted
                        out["base_body_scale"] = round(scale, 3)
                        print(f"[garment_gen] turnaround: body fitted to the base body (height below the chin x{scale:.2f})")
            out["body_png"] = b64
            # 側面（朝右）與背面：只有三視圖切出剛好三個人時才有
            for name, png in views.items():
                out[f"{name}_png"] = png
            out["body_bbox"] = [x1 / w, y1 / h, x2 / w, y2 / h]
            out["ok"] = True
            bg_note = "bg removed" if remove_bg else "raw (bg kept)"
            print(f"[garment_gen] full-character OK ({len(b64)} b64 chars, {bg_note})")
        else:
            out["error"] = api_result.get("error") or "generation_failed"
            print("[garment_gen] full-character failed (no image in response)")
    except Exception as e:
        print(f"[garment_gen] full-character error: {e}")
        traceback.print_exc()

    elapsed = time.perf_counter() - t_start
    print(f"[garment_gen] full-character done in {elapsed:.2f}s, ok={out['ok']}")
    return out


# ─────────────────────────────────────────────────────────────────────────────
#  REFINE MODE — pass 2 on top of generate_full_character_png
# ─────────────────────────────────────────────────────────────────────────────


register_style(GenerationStyle(
    style_id="lego",
    display_name="樂高",
    full_prompt_template=_FULL_CHARACTER_PROMPT_TEMPLATE,
    supported_modes=frozenset({"full_character"}),
    reference_set="2026q3_owner_curated",
    role_style_text=_ROLE_STYLE,
    pose_builder=_canonical_lego_pose,
))

register_style(GenerationStyle(
    style_id="pixar",
    display_name="皮克斯",
    full_prompt_template=_PIXAR_PROMPT_TEMPLATE,
    supported_modes=frozenset({"full_character"}),
    reference_set="2026q3_pixar_figma",
    role_style_text=_ROLE_STYLE_PIXAR,
    pose_builder=_canonical_humanoid_pose,
))


# ─────────────────────────────────────────────────────────────────────────────
#  PIXEL-ART STYLE — square pixels on a fixed grid, not a smooth render
#
#  尚未上線（`ready=False`）：程式碼這一側已經接好，缺的是策展參考圖集。
#  要提供什麼圖、規格為何，見 docs/style_reference/2026q3_pixel_curated/INTAKE.md。
# ─────────────────────────────────────────────────────────────────────────────

# 角色在像素網格上的高度（格）。
#
# 75 是**策展參考圖自己的格距**（2026-10-15 換成三視圖那組：角色高約 640~665px、
# 一格約 8.6px），不是挑出來的。前一組單一正面的參考圖是 90 格、3 頭身；新的一組
# 頭更大（約 2.2 頭身），臉的格數反而比 90 格那組多，不會壓成馬賽克。
#
# 先前設 64 是從投影機的可讀性反推的，實際做出來被否決了 —— 64 格把 3 頭身的臉
# 壓成馬賽克，而這件作品的核心是「參與者認得出那是自己」。
#
# 同一個數字必須同時出現在 prompt 與 INTAKE.md（策展圖規格）。對不上時模型會
# 同時收到兩種格距，輸出的格子大小就會每張都不一樣。
PIXEL_ART_GRID_HEIGHT = 75

# 最深階的墨色下限。刻意與 public/screen/scenes/pixelKit.js 的 INK 同一支：
# 角色會站在像素廚房／辦公室前面，兩邊的黑若不同調，角色會像貼上去的。
#
# 注意這**不是**「每個角色都要描一圈黑邊」。策展參考圖是無統一輪廓的畫法，
# 邊緣由各材質自己的最暗階構成；prompt 若要求一圈墨線，就會與 sheet 直接
# 衝突，而 sheet 在 prompt 裡是工藝的最高權威 —— 模型會自己選一邊。
PIXEL_INK = "#302A2D"


# 素體三視圖：姿勢參考圖（Image 3）。
#
# 這張是**畫好的人**，不是灰色方塊：同一個身材、同一個畫風，穿最素的衣服。
# 模型的工作變成「把照片裡的衣服穿到這個身體上」，每個人的身高、頭身比、手腳
# 長度都來自同一個身體 —— 30 個人同時生成、不能重生的場合，個頭要靠它一次就對。
#
# 之前是程式畫的灰色方塊（3 頭身）：沒有臉、沒有畫風，模型把它當抽象提示，
# 真人照片的比例常常贏過它，同一批角色有 3 頭身也有快 5 頭身（2026-10-15 回報）。
#
# 素體是生圖模型照參考圖集畫的，再用 scripts/prepare_turnaround_reference.py 整成
# 與參考圖同一個比例尺（來源見 _original/layout.json 與 INTAKE.md）。
PIXEL_BASE_BODY = _STYLE_REFERENCE_ROOT / "2026q3_pixel_curated" / "pose_turnaround.png"

_pixel_base_body_cache: Dict[str, PILImage.Image] = {}


def _pixel_base_body() -> PILImage.Image:
    """素體三視圖。檔案不在時直接報錯（生成失敗、退回捏臉）：
    退回別的姿勢圖會換成另一套比例，生出來的角色個頭不一，而且不會報錯。"""
    key = str(PIXEL_BASE_BODY)
    if key not in _pixel_base_body_cache:
        with PILImage.open(PIXEL_BASE_BODY) as image:
            _pixel_base_body_cache[key] = image.convert("RGB")
    return _pixel_base_body_cache[key]


_PIXEL_NEGATIVE = (
    "Strictly NO text, NO labels, NO numbers, NO measurement marks, NO arrows, "
    "NO design-sketch annotations, NO watermarks, NO signatures. "
    # 這一段是這個風格的身分，不只是美術偏好。反鋸齒邊緣還會直接傷到下游：
    # garment_gen 的去背與 slicer 的 alpha 邊界都假設邊緣是硬的。
    "NO anti-aliasing, NO soft or feathered edges, NO semi-transparent edge "
    "pixels, NO blur, NO glow, NO gradient fills, NO airbrush or smooth shading, "
    "NO drop shadow. Every edge is a hard step between two flat colours, aligned "
    "to the pixel grid. "
    "NOT a 3D render, NOT a photograph, NOT a smooth vector illustration, NOT "
    "anime cel shading, NOT a moulded plastic toy, NOT a LEGO minifigure. "
    "NO fine dithering, NO 1-pixel checkerboard texture, NO noise, NO grain - "
    "they shimmer and turn to mud once the figure is scaled down on the "
    "projector. "
    "The pixel grid must be UNIFORM: every cell the same size everywhere in the "
    "image, never smaller cells on the face and larger ones on the body. "
    # 「grid」這個字在上面出現很多次，模型會照字面把格子畫出來。實測抓到過
    # 一張整片方格紙背景（2026-10-14）：格線把白底切成封閉小格，去背灌不進去，
    # 角色連同方格紙一起上了大螢幕。
    "The grid is INVISIBLE - it only decides where colour changes. NEVER draw "
    "the grid itself: NO grid lines, NO graph paper, NO lined or squared "
    "background, NO cell borders across the background. "
    "NO realistic adult body proportions, NO 6-head, 7-head or 8-head figure, "
    "NO small head on a long body, NO slender elongated limbs, NO fashion-plate "
    "proportions - the head fills nearly the top half of the figure. "
    # 這裡曾寫著「只能一個人、不准側面、不准三視圖」—— 三視圖上線時漏改，
    # 和 prompt 開頭互相矛盾。模型兩邊都想滿足，結果畫成一張設計稿：三個人
    # 照畫，再鋪滿格線、加黑框（2026-10-14 實測）。
    "NO three-quarter angle, NO sitting pose, NO action pose, NO twisted torso. "
    "Every view stands strictly straight. "
    "EXACTLY THREE figures, the three views above - NO fourth figure, NO "
    "duplicate or smaller copies, NO close-up of the face or details. "
    "This is NOT a design document: NO grid lines, NO cell outlines, NO "
    "graph-paper background, NO frame, NO border, NO black bars, NO panels or "
    "boxes around the figures, NO captions. The pixel grid is only how the "
    "figures are built; it is never drawn. "
    "ABSOLUTELY NO background: NO walls, NO floor, NO scenery, NO ground shadow, "
    "NO contact shadow, NO reflection - every pixel outside the figures must be "
    "pure solid white #FFFFFF, completely uniform, right up to the image edges. "
    "NEVER omit shoes — both feet must always wear visible shoes. "
    "The legs must NEVER merge into one solid column: keep a clear vertical gap "
    "of white background between them, unless a one-piece garment covers them. "
    "STRICT BODY-PART COUNT: EXACTLY one head, exactly two arms, "
    "EXACTLY TWO hands total (one at the end of each arm, at the wrist), "
    "exactly two legs, exactly two feet/shoes. "
    "NO extra hands, NO duplicate hands, NO floating hands, "
    "NO hands attached to the torso, hip, or legs, "
    "NO extra arms, NO duplicate limbs anywhere."
)

_PIXEL_PROMPT_TEMPLATE = (
    "Create a pixel-art character TURNAROUND of the person in this photograph: "
    "the SAME character drawn THREE times side by side in one image, as "
    "full-body standing sprites on one fixed pixel grid.\n\n"

    "### TURNAROUND LAYOUT (MANDATORY):\n"
    "- Exactly THREE figures in one row, left to right: (1) FRONT view, "
    "(2) RIGHT-SIDE PROFILE view, facing toward the RIGHT edge of the image, "
    "(3) BACK view, seen from directly behind.\n"
    "- All three are the same height, at the same scale, standing on the same "
    "baseline: the soles of all three are on one horizontal line.\n"
    "- Leave a wide band of pure white between neighbouring figures, at least "
    "eight cells; no part of one figure may touch or overlap another.\n"
    "- It is ONE character: identical outfit, colours, hair, accessories and "
    "proportions in all three views. Only the viewing angle changes.\n"
    "- PROFILE view: the head, nose and toes point to the right; one eye shows; "
    "the hair covers the back of the head; the body is about as deep as the "
    "front view's torso is wide divided by two; the near arm hangs in front of "
    # 側面兩腿一前一後疊著畫（中間沒有空白），走路分析分不出兩隻，複製出的遠側腿
    # 把兩隻都帶著走，走起來是一團（2026-10-15 回報「腳沒有分成兩隻」）。素體的
    # 側面本來就是一條腿；遠側那隻由走路動畫自己生出來
    "the torso; the far leg is hidden exactly behind the near leg, so the profile "
    "shows ONE straight leg and ONE shoe with the toes pointing right, like the "
    "base body's profile.\n"
    "- BACK view: no face at all - the back of the head is hair (or the "
    "person's head covering); show the back of every garment, with no front "
    "fastenings, prints or pockets that belong to the front.\n"
    # 背帶、背包在三面之間時有時無（2026-10-15 現場回報）：「一致」這種抽象
    # 要求模型不會逐面檢查，要把每一種配件在每一面長什麼樣子講出來
    "- ACCESSORIES stay on in EVERY view, never dropped from one: a crossbody or "
    "shoulder bag shows its strap across the chest in the front view, the strap "
    "over the shoulder and the bag at the hip in the profile, and the strap "
    "across the back in the back view; a backpack shows both shoulder straps in "
    "the front view, the pack behind the back in the profile and the whole pack "
    "in the back view; a hat, cap or scarf keeps the same shape and colour in all "
    "three; glasses show their frame arm to the ear in the profile. An accessory "
    "that is not in the photo appears in no view.\n\n"

    "### DETECTED CHARACTER ATTRIBUTES:\n"
    "{attrs}\n\n"

    "### MANDATORY DESIGN RULES:\n"
    "1. **Grid**: The whole figure is built from identical square cells on ONE "
    "uniform grid. The figure is about " + str(PIXEL_ART_GRID_HEIGHT) + " cells "
    "tall from the top of the hair to the sole of the shoe, so one cell is "
    "roughly 1.3% of the figure's height. Every shape, every edge and every "
    "colour change snaps to a cell boundary. Nothing is ever drawn smaller than "
    "one whole cell.\n"
    "2. **Proportions & Pose**: The FRONT view is strictly front-facing and "
    "symmetric. Neutral stance in every view: arms relaxed about 15 degrees out from the sides, "
    "hands visible as distinct blocks at the wrists, legs straight and parallel.\n"
    # 比例量自參考圖集（2026-10-15 那組三視圖），也是素體的比例。三邊（這裡、
    # 素體、參考圖）對不上時模型會誰都不聽，直接畫成寫實比例
    "   **This is a deliberately cute, big-headed chibi character, about two and "
    "a quarter heads tall - EXACTLY the build of the base body in the pose "
    "image.** The head INCLUDING the hair reaches down to about 45% of total "
    "height and is wider than the shoulders. Below it, the collar sits near 49% "
    "of total height, the waist near 72%, and the top of the shoes near 92%. "
    # 這裡曾寫「limbs are chunky」，等於叫模型把人畫壯（2026-12-07 回報「胖胖的」）。
    # 數字量自素體。不用 slim：會把模型推回高瘦的寫實比例
    "The legs and arms are short and neat. The body is TRIM: across both arms it "
    "spans about 41% of total height, narrower than the head, with a flat "
    "stomach and a clear gap beside each arm. It is never plump, stocky or "
    "bulky, whatever the person's own build, and loose or thick clothes hang on "
    "this same trim body without widening it. This is NOT a realistic adult "
    "figure and NOT a slender 3-to-8-head sprite; a small head on a long body is "
    "the single most common way to get this style wrong. Every participant gets "
    "this same height and build, however tall, short or slim they are in the "
    "photograph.\n"
    "   When the lower body is trousered or bare, keep a CLEAR VISIBLE VERTICAL "
    "GAP of at least two cells between the legs from hip to ankle; a one-piece "
    "garment reaching below the hip closes that gap instead.\n"
    "3. **Head & Face**: The head is about 34 cells tall, so the face carries "
    "real detail: two large eyes each with a visible white and a dark iris, a "
    "nose of one or two cells, a small mouth, and eyebrows when the person has "
    "distinct ones. Keep every one of those marks made of whole cells - large "
    "eyes drawn in clean blocks, never a soft or shaded eye. Hair is a flat "
    "silhouette in the person's own hair colour with two or three steps of "
    "shading inside it, never individual strands.\n"
    "4. **Torso & Outerwear**: The figure wears the person's actual outfit. The "
    "torso may carry SEVERAL pieces at once - an open jacket over a shirt, a "
    "collar, a scarf - and each piece keeps its own colour and is separated from "
    "the one beneath by a single darker cell line, never by a soft edge.\n"
    "5. **Lower Body**: Follow what the person actually wears. Trousers or shorts "
    "become two separate legs with a clear gap between them. A dress, skirt, robe "
    "or long coat instead becomes ONE continuous block falling unbroken from the "
    "waist to its hem with no vertical split, and the bare legs continue below "
    "that hem in the person's own skin tone.\n"
    "6. **Shoes & Footwear**: Mandatory distinct shoes on both feet, at least two "
    "cells tall, one cell wider than the leg above them on each side, fully "
    "visible and fully inside the frame.\n\n"

    "### ART STYLE GUIDELINES - PIXEL ART SPRITE:\n"
    "- This is a hand-placed pixel-art sprite as in a 16-bit game, NOT a "
    "photograph run through a mosaic filter and NOT a smooth drawing scaled down. "
    "Every cell is a deliberate choice: large flat areas of one colour, with "
    "detail spent only where it identifies this particular person.\n"
    "- **Palette**: strictly limited. Each material gets THREE to FIVE values - "
    "a base, one or two shadow steps, one highlight step, and its own darkest "
    "edge tone. Neighbouring garments must differ in value, not only in hue, or "
    "they merge into a single shape at the size this sprite is actually "
    "displayed.\n"
    "- **Edges**: every part of the figure is bounded by a one-cell edge made of "
    "THAT PART'S OWN darkest tone - dark denim around the jeans, dark brown "
    "around brown hair, dark skin tone around a bare arm. Do NOT draw one "
    "uniform black or ink-coloured contour around the whole figure. Whatever the "
    "darkest tone on the figure is, keep it a warm dark grey around " + PIXEL_INK
    + " rather than pure black, so the sprite sits in the same ink family as the "
    "scene behind it. Interior boundaries between garment pieces use the upper "
    "garment's own shadow step.\n"
    "- **Shading**: one light source from the upper front. Shadow is a hard "
    "cell-aligned band of the shadow step along the lower and outer side of each "
    "form - never a gradient, never a soft falloff. At most one highlight step "
    "per material.\n"
    "- Prints, logos and stripes on a garment are drawn as whole cells in a flat "
    "colour. Anything that cannot be said in two or three cells is left out "
    "rather than smeared.\n"
    "- Spread the three figures evenly across a pure solid white background "
    "(#FFFFFF). No text, no labels, no arrows, no grid lines, no border.\n\n"
    + _PIXEL_NEGATIVE
)

_ROLE_STYLE_PIXEL = (
    "a style reference sheet of DIFFERENT characters drawn in the target style, "
    "each one as a three-view turnaround - front, right profile, back - in "
    "EXACTLY the layout to draw. "
    "This sheet is the PRIMARY authority on how anything is built and finished, "
    "**and on how tall the head is relative to the body** - copy that head-to-body "
    "proportion exactly. Beyond proportion it decides: "
    "how coarse the pixel grid is and that it stays uniform across the whole "
    "figure, how few values each material is allowed, how the one-cell outline is "
    "drawn and where it gives way to an interior shadow step, how shadow is "
    "placed as a hard cell-aligned band rather than a gradient, how a face is "
    "reduced to a handful of marks, how hair is one flat silhouette with a single "
    "lighter step, how a hem, cuff or garment edge is stated with one darker "
    "cell line, and how this species constructs a garment - a one-piece garment "
    "as a single unbroken block with bare legs below its hem, one layer over "
    "another separated by one cell. Where a design rule above and this sheet "
    "disagree about grid size, palette discipline, outline or garment "
    "construction, FOLLOW THE SHEET. Pose, body-part count and which garments the "
    "figure wears are not the sheet's to decide. Copy how each view is drawn: "
    "the profile's single eye and nose, the back of the head as hair, how a "
    "garment and an accessory continue around the body from one view to the next."
)

# 素體（Image 3）的說法。_ROLE_POSE 是寫給灰色方塊的（「顏色與空白沒有意義」），
# 素體是一個畫好的人，要明講：身材照抄、衣服髮型膚色換成照片裡的人
_ROLE_POSE_PIXEL = (
    "the BASE BODY: one neutral mannequin character drawn in the target style as "
    "a three-view turnaround, front, right profile and back. Every figure is built "
    "on exactly this body: copy its height on the image, its head size and "
    "head-to-body proportion, its shoulder width, arm and leg length, its stance "
    "in each view and the three-view layout. Then dress it as the source person - "
    "their face, skin tone, hair and garments replace the mannequin's plain grey "
    "clothes, short brown hair and skin; none of those belong to the output. Its "
    "trousers only show where legs go: a skirt or dress follows the person's garment."
)


register_style(GenerationStyle(
    style_id="pixel",
    display_name="像素",
    full_prompt_template=_PIXEL_PROMPT_TEMPLATE,
    supported_modes=frozenset({"full_character"}),
    reference_set="2026q3_pixel_curated",
    role_style_text=_ROLE_STYLE_PIXEL,
    pose_builder=_pixel_base_body,
    role_pose_text=_ROLE_POSE_PIXEL,
    turnaround=True,
    # 切好的正面（寬 ÷ 高）。3 頭身那組：正常 0.35–0.49，多畫半個人那張 0.62，
    # 方格紙背景 1.0。2026-10-15 換成約 2.2 頭身：頭比肩寬，參考圖的正面就有
    # 0.46–0.60（蓬鬆捲髮那張最寬），沿用 0.56 會把正常的角色判成 too_wide 重生。
    # 兩個人黏在一起約 1.0 以上
    max_aspect=0.75,
    # 三個角色並排約需 1.6:1，16:9 剛好；1344x768 時角色高約 650px、
    # 一格約 8.6px，正是策展原圖自己的格距（INTAKE.md）。正方形的話三個人
    # 擠在一起，每個人只剩約 600px 高。
    generation_params={"full_character": {"extra_body": {"image_config": {"aspect_ratio": "16:9"}}}},
))
