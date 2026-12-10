"""送給生圖模型的附件編碼（garment_gen._attachment_data_url）。

四張附件改 WebP 品質 95 是為了上傳量：原本 PNG 一次 2.45 MB，
學校 Wi-Fi 上行擠時光上傳就要十幾秒到一分鐘（見 FIELD-OPS.md）。
這裡守兩件事：真的變小，而且模型看到的圖跟原圖幾乎一樣。
"""

import base64
import io
import os
import sys

import numpy as np
from PIL import Image, ImageFilter

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from garment_gen import (  # noqa: E402
    _attachment_data_url,
    _compose_inputs,
    _pil_to_data_url,
    _reference_data_url,
)


def _decode(url: str) -> Image.Image:
    img = Image.open(io.BytesIO(base64.b64decode(url.split(",", 1)[1])))
    img.load()
    return img


def _psnr(a: Image.Image, b: Image.Image) -> float:
    x = np.asarray(a.convert("RGB"), dtype=float)
    y = np.asarray(b.convert("RGB"), dtype=float)
    return 10 * np.log10(255 ** 2 / max(((x - y) ** 2).mean(), 1e-9))


def _pixel_art(w=256, h=144) -> Image.Image:
    rng = np.random.default_rng(7)
    cells = rng.integers(0, 255, size=(h // 8, w // 8, 3), dtype=np.uint8)
    return Image.fromarray(np.kron(cells, np.ones((8, 8, 1), dtype=np.uint8)), "RGB")


def _photo(size=512) -> Image.Image:
    y, x = np.mgrid[0:size, 0:size]
    rng = np.random.default_rng(3)
    # 像照片：平滑漸層加一點感光雜訊（白雜訊太重的話，任何有損格式都壓不好，不像真的照片）
    arr = np.stack([x / 2, y / 2, (x + y) / 4], -1) + rng.normal(0, 2, (size, size, 3))
    img = Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8), "RGB")
    return img.filter(ImageFilter.GaussianBlur(0.6))


REFERENCE_DIR = os.path.join(
    os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))),
    "docs", "style_reference", "2026q3_pixel_curated")


def test_real_references_survive_compression():
    """真正送出去的像素風參考圖：壓完要跟原圖幾乎一樣（實測 47 dB 以上）。

    人工做的「每格隨機純色」像素圖只有 31 dB —— 有損壓縮的最壞情況。若之後換成
    真正硬邊、顏色很少的像素畫當參考圖，這個測試會擋下來，那時參考圖要改無損。"""
    names = sorted(n for n in os.listdir(REFERENCE_DIR) if n.endswith(".png"))
    assert names
    for name in names:
        img = Image.open(os.path.join(REFERENCE_DIR, name)).convert("RGB")
        out = _decode(_attachment_data_url(img))
        assert out.size == img.size
        assert _psnr(img, out) > 42, name


def test_photo_attachment_is_webp_and_close_to_original():
    img = _photo()
    url = _attachment_data_url(img)
    assert url.startswith("data:image/webp;base64,")
    assert _psnr(img, _decode(url)) > 40


def test_attachment_is_much_smaller_than_png():
    photo = _photo()
    assert len(_attachment_data_url(photo)) < len(_pil_to_data_url(photo)) / 3


def test_reference_cache_reuses_encoding():
    art = _pixel_art(240, 136)
    url = _reference_data_url(art)
    assert url.startswith("data:image/webp;base64,")
    assert _reference_data_url(art) is url  # 同內容走快取，不重新壓


def test_compose_inputs_sends_every_generated_attachment_as_webp():
    urls, _ = _compose_inputs("data:image/webp;base64,AAAA", _photo(256), _pixel_art())
    _person, detail, pose, style = urls
    for url in (detail, pose, style):
        assert url.startswith("data:image/webp;base64,")
