"""送給生圖模型的附件編碼（garment_gen._photo_data_url / _lossless_data_url）。

參考圖必須無損：像素風圖集的硬邊被壓糊，模型會照著畫糊。
照片改 JPEG 是為了上傳量（學校 Wi-Fi 上行擠時，2.45 MB 的 PNG 光上傳就要十幾秒）。
"""

import base64
import io
import os
import sys

import numpy as np
from PIL import Image

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from garment_gen import (  # noqa: E402
    _compose_inputs,
    _lossless_data_url,
    _photo_data_url,
    _pil_to_data_url,
    _reference_data_url,
)


def _decode(url: str) -> Image.Image:
    img = Image.open(io.BytesIO(base64.b64decode(url.split(",", 1)[1])))
    img.load()
    return img


def _pixel_art(w=256, h=144) -> Image.Image:
    rng = np.random.default_rng(7)
    cells = rng.integers(0, 255, size=(h // 8, w // 8, 3), dtype=np.uint8)
    return Image.fromarray(np.kron(cells, np.ones((8, 8, 1), dtype=np.uint8)), "RGB")


def _photo(size=512) -> Image.Image:
    y, x = np.mgrid[0:size, 0:size]
    rng = np.random.default_rng(3)
    arr = np.stack([x % 256, y % 256, (x + y) % 256], -1) + rng.normal(0, 12, (size, size, 3))
    return Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8), "RGB")


def test_reference_is_lossless_webp():
    art = _pixel_art()
    url = _lossless_data_url(art)
    assert url.startswith("data:image/webp;base64,")
    assert np.array_equal(np.asarray(_decode(url).convert("RGB")), np.asarray(art))


def test_reference_cache_uses_lossless_encoding():
    art = _pixel_art(240, 136)
    url = _reference_data_url(art)
    assert url.startswith("data:image/webp;base64,")
    assert _reference_data_url(art) is url  # 同內容走快取，不重新壓


def test_photo_is_jpeg_and_much_smaller_than_png():
    photo = _photo()
    url = _photo_data_url(photo)
    assert url.startswith("data:image/jpeg;base64,")
    assert _decode(url).size == photo.size
    assert len(url) < len(_pil_to_data_url(photo)) / 2


def test_compose_inputs_sends_detail_sheet_as_jpeg_and_references_lossless():
    urls, _ = _compose_inputs("data:image/jpeg;base64,AAAA", _photo(256), _pixel_art())
    person, detail, pose, style = urls
    assert detail.startswith("data:image/jpeg;base64,")
    assert pose.startswith("data:image/webp;base64,")
    assert style.startswith("data:image/webp;base64,")
