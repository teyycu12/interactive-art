"""素體換裝：生圖 API 不能用時，用預先畫好的部件在本機組角色。

幾個不這樣做會出事、但不會報錯的地方：
- 清單加了部件卻沒切圖層：手機選單上看不到它，沒人知道少了一個
- 眉毛、眼珠也是深棕色：跟著髮色換的話，金髮的人眉毛也是金的
- 無袖洋裝底下的 T 恤袖口：沒換成皮膚，肩膀上留兩塊灰
- 裙子底下露出的腿：照素體的膚色畫，要跟著參與者的膚色換
"""

import base64
import io

import cv2
import numpy as np
import pytest
from PIL import Image as PILImage

import service
from backend import dressup
from backend.turnaround import find_figures

dressup_mod = dressup


def _luma(rgb):
    return rgb[..., 0] * 0.299 + rgb[..., 1] * 0.587 + rgb[..., 2] * 0.114


def _labels():
    return np.asarray(PILImage.open(dressup.LAYER_DIR / "_base_labels.png"))


@pytest.mark.parametrize("base_id", [b["id"] for b in dressup.bases()])
def test_every_part_in_the_manifest_has_its_raw_and_layers(base_id):
    """manifest 加了一筆、或加了一個素體，卻沒生成或沒切：catalog 會把它濾掉，手機上就是少一個選項。"""
    missing = []
    for part in dressup.load_manifest()["parts"]:
        if part["category"] in dressup.FACE_CATEGORIES:
            continue   # 臉是格子圖，沒有原圖與圖層
        for path in (dressup.raw_dir(base_id) / f"{part['id']}.png",
                     dressup.layer_dir(base_id) / f"{part['id']}.png",
                     dressup.layer_dir(base_id) / f"{part['id']}_mask.png"):
            if not path.exists():
                missing.append(path.name)
    assert not missing, f"{base_id} 素體缺：{missing}（見 dressup/README.md）"


def test_every_part_uses_a_known_category():
    known = {c["id"] for c in dressup.load_manifest()["categories"]}
    assert {p["category"] for p in dressup.load_manifest()["parts"]} <= known
    assert set(dressup.CATEGORY_CODE) | {"acc"} | set(dressup.FACE_CATEGORIES) == known, \
        "新分類要在 dressup.py 補上代碼與繪製順序"


def test_catalog_has_no_prompts():
    """選單送到手機：生成用的 prompt 沒必要也不該外流。"""
    cat = dressup.catalog()
    assert cat["parts"] and all("prompt" not in p for p in cat["parts"])
    assert {c["id"] for c in cat["categories"]} >= {"hair", "top", "bottom", "acc"}


def test_request_keeps_only_known_parts_and_hex_colors():
    sel, col = dressup.clean_request(
        {"hair": "hair_long", "top": "bottom_skirt", "acc": ["acc_hat", "../etc", "hair_bun"]},
        {"hair": "#123456", "skin": "red", "acc": {"acc_hat": "#ABCDEF", "acc_scarf": "#000000"}},
    )
    assert sel == {"hair": "hair_long", "acc": ["acc_hat"]}, "部件要在清單裡、分類要對得上"
    assert col == {"hair": "#123456", "acc": {"acc_hat": "#ABCDEF"}}


def test_compose_gives_a_three_view_sheet():
    sheet = dressup.compose({"hair": "hair_long", "bottom": "bottom_skirt", "acc": ["acc_backpack"]})
    assert sheet.size == dressup.CANVAS
    assert len(find_figures(sheet)) == 3, "跟生成的三視圖同規格，後面的切圖才接得上"


def test_brows_and_eyes_are_not_hair():
    """素體的頭髮是每個人一整塊；眉毛、眼珠另成小塊的話，金髮的人眉毛也會變金。"""
    import cv2

    count, _ = cv2.connectedComponents((_labels() == dressup.C_HAIR).astype(np.uint8), connectivity=4)
    assert count - 1 == 3, f"頭髮分成 {count - 1} 塊（三個視角各一塊才對）"


def test_hair_color_follows_the_choice_but_brows_do_not():
    labels = _labels()
    light = np.asarray(dressup.compose({}, {"hair": "#E6D3A3"})).astype(float)
    dark = np.asarray(dressup.compose({}, {"hair": "#1E1A1C"})).astype(float)
    hair = labels == dressup.C_HAIR
    assert _luma(light[hair]).mean() > _luma(dark[hair]).mean() + 60
    # 眉毛、眼珠不在頭髮區：換髮色不動它們
    unchanged = (labels == dressup.C_FIXED)
    assert np.array_equal(light[unchanged], dark[unchanged])


def test_sleeveless_dress_leaves_no_grey_sleeves():
    """洋裝蓋掉上衣：素體 T 恤沒被蓋到的袖口要變成手臂，不能留兩塊灰。"""
    labels = _labels()
    out = np.asarray(dressup.compose({"bottom": "bottom_dress"}, {"skin": "#8D5524"})).astype(int)
    tee = out[labels == dressup.C_TOP]
    light_grey = (np.abs(tee - [205, 206, 210]).sum(axis=1) < 30)
    assert light_grey.sum() < len(tee) * 0.001, f"{light_grey.sum()} 格還是 T 恤的淺灰"


def test_bare_legs_under_a_skirt_follow_the_skin_tone():
    labels = _labels()
    legs = labels == dressup.C_BOTTOM   # 素體長褲的位置：裙擺以下這段變成腿
    pale = np.asarray(dressup.compose({"bottom": "bottom_skirt"}, {"skin": "#FFD9B8"})).astype(float)
    deep = np.asarray(dressup.compose({"bottom": "bottom_skirt"}, {"skin": "#5C3A21"})).astype(float)
    changed = np.abs(pale[legs] - deep[legs]).sum(axis=1) > 60
    assert changed.mean() > 0.2, "裙子底下的腿沒有跟著膚色換"


# ── 臉：表情、眉毛、眼珠顏色（格子圖，不是生圖）──────────────────


def _face():
    return dressup.load_manifest()["face"]


def _slot_mask(feature=None):
    """所有五官 slot 的範圍（feature 給了就只算那一種）。"""
    mask = np.zeros((dressup.CANVAS[1], dressup.CANVAS[0]), dtype=bool)
    for slots in _face()["slots"].values():
        for slot in slots.values():
            if feature is None or slot.get("feature") == feature:
                x0, y0, x1, y1 = slot["clear"]
                mask[y0:y1, x0:x1] = True
    return mask


def test_face_stamps_only_use_known_ink_and_slots():
    """格子圖寫錯一個字或 slot 名稱：那一格默默不畫，手機上看起來就是「選了沒反應」。"""
    face = _face()
    names = {n for slots in face["slots"].values() for n in slots}
    names |= {s["pair"] for slots in face["slots"].values() for s in slots.values() if s.get("pair")}
    for part in dressup.load_manifest()["parts"]:
        if part["category"] not in ("expression", "brows"):
            continue
        for view_id, drawn in part["stamp"].items():
            assert view_id in face["slots"], part["id"]
            for slot_id, rows in drawn.items():
                assert slot_id in names, f"{part['id']}：沒有 {slot_id} 這個位置"
                assert set("".join(rows)) <= set(face["ink"]) | {"."}, part["id"]
                # 左右翻的那一邊靠字串反轉：每一列不等長，翻過去就錯位
                assert len({len(r) for r in rows if r}) <= 1, f"{part['id']} {slot_id} 每列要一樣長"


def test_eye_color_changes_only_the_irises():
    base = np.asarray(dressup.compose({})).astype(int)
    blue = np.asarray(dressup.compose({}, {"eyes": "#2E6FB5"})).astype(int)
    changed = np.abs(base - blue).sum(axis=2) > 0
    assert changed.sum() > 200, "換眼珠顏色沒有作用"
    assert not (changed & ~_slot_mask("eyes")).any(), "換眼珠顏色動到眼睛以外的地方"


def test_each_eye_has_one_iris():
    """眼角那一格陰影跟眼珠亮部同色：也算進眼珠的話，藍眼的人眼角會發藍。"""
    import cv2

    labels = _labels()
    for slots in _face()["slots"].values():
        for slot in slots.values():
            if slot.get("feature") != "eyes":
                continue
            x0, y0, x1, y1 = slot["clear"]
            count, _ = cv2.connectedComponents((labels[y0:y1, x0:x1] == dressup.C_EYES).astype(np.uint8),
                                               connectivity=4)
            assert count - 1 == 1, f"眼睛 {slot['clear']} 的眼珠分成 {count - 1} 塊"


def test_expressions_and_brows_stay_on_the_face():
    base = np.asarray(dressup.compose({})).astype(int)
    for part in dressup.load_manifest()["parts"]:
        if part["category"] not in ("expression", "brows"):
            continue
        out = np.asarray(dressup.compose({part["category"]: part["id"]})).astype(int)
        changed = np.abs(base - out).sum(axis=2) > 0
        assert changed.any(), f"{part['id']} 畫上去跟素體一樣"
        assert not (changed & ~_slot_mask()).any(), f"{part['id']} 畫到五官以外的地方"


def test_closed_eyes_ignore_the_eye_color():
    """瞇眼笑的正面眼珠被抹掉：選什麼眼珠顏色，正面都一樣。"""
    front = (slice(0, dressup.CANVAS[1]), slice(0, 520))
    a = np.asarray(dressup.compose({"expression": "expr_joy"}, {"eyes": "#2E6FB5"}))[front]
    b = np.asarray(dressup.compose({"expression": "expr_joy"}, {"eyes": "#3E8E4F"}))[front]
    assert np.array_equal(a, b)


def test_brow_color_follows_the_choice_even_with_a_new_shape():
    labels_brow = _slot_mask("brows")
    light = np.asarray(dressup.compose({"brows": "brows_thick"}, {"brows": "#E6D3A3"})).astype(float)
    dark = np.asarray(dressup.compose({"brows": "brows_thick"}, {"brows": "#1E1A1C"})).astype(float)
    assert np.abs(light[labels_brow] - dark[labels_brow]).sum(axis=1).max() > 200


def test_face_request_is_cleaned_like_the_rest():
    sel, col = dressup.clean_request(
        {"expression": "expr_wink", "brows": "expr_joy", "eyes": "anything"},
        {"eyes": "#2E6FB5", "brows": "brown"},
    )
    assert sel == {"expression": "expr_wink", "acc": []}, "眉毛那格放了表情：分類對不上要丟掉"
    assert col == {"eyes": "#2E6FB5"}


def test_catalog_lists_the_face_tabs():
    cat = dressup.catalog()
    palettes = {c["id"]: c["palette"] for c in cat["categories"]}
    assert palettes["expression"] == "none" and palettes["eyes"] == "eye" and palettes["brows"] == "hair"
    assert not [p for p in cat["parts"] if p["category"] == "eyes"], "眼睛只換顏色，沒有款式"
    assert {"expression", "brows"} <= {p["category"] for p in cat["parts"]}


# ── 素體：男生、女生 ─────────────────────────────────────────


def _female():
    return next(b["id"] for b in dressup.bases()[1:])


def test_bases_share_the_face():
    """表情、眉毛、眼珠顏色是一套格子圖兩個素體共用：五官位置差一格，疊上去就歪了。"""
    ref = dressup.base_canvas()
    for b in dressup.bases()[1:]:
        img = dressup.base_canvas(base_id=b["id"])
        for slots in dressup.load_manifest()["face"]["slots"].values():
            for slot in slots.values():
                x0, y0, x1, y1 = slot["clear"]
                diff = np.abs(img[y0:y1, x0:x1].astype(int) - ref[y0:y1, x0:x1].astype(int)).sum(axis=2) > 60
                assert diff.mean() < 0.01, f"{b['id']} 的五官 {slot['clear']} 跟第一個素體差 {diff.mean():.0%}"


def test_bases_stand_where_the_first_one_stands():
    """三個人的位置、身高要一樣：前端切圖、大螢幕走路都照同一套比例。"""
    ref = find_figures(PILImage.fromarray(dressup.base_canvas()))
    for b in dressup.bases()[1:]:
        figs = find_figures(PILImage.fromarray(dressup.base_canvas(base_id=b["id"])))
        assert len(figs) == 3
        for (ax0, ax1, ay0, ay1), (bx0, bx1, by0, by1) in zip(ref, figs):
            assert abs(ay0 - by0) <= 3 and abs(ay1 - by1) <= 3, f"{b['id']} 身高跟第一個素體不同"


def test_long_hair_below_the_ears_is_hair():
    """女生素體披肩的長髮在正面被耳朵切開：耳朵以下那段也要跟著髮色換，不然金髮配一截棕髮。"""
    rgb = dressup.base_canvas(base_id=_female())
    labels = dressup.base_labels(rgb, dressup.load_manifest()["face"])
    x0, x1, y0, y1 = find_figures(PILImage.fromarray(rgb))[0]
    below_ears = (slice(y0 + int((y1 - y0) * 0.36), y0 + int((y1 - y0) * 0.48)), slice(x0, x1))
    a = rgb[below_ears].astype(int)
    r, g, b = a[..., 0], a[..., 1], a[..., 2]
    # 跟 base_labels 同一條髮色規則（臉的描邊紅多藍少超過 60，不算）
    hairish = (r > g) & (g >= b) & (r - b >= 6) & (r - b < 60) & (_luma(a.astype(float)) < 100)
    assert (labels[below_ears][hairish] == dressup.C_HAIR).mean() > 0.9


def test_tee_sides_are_not_trousers():
    """T 恤兩側那條深灰邊跟長褲同亮度：算成褲子的話，換紅褲子時 T 恤兩側也變紅。"""
    for b in dressup.bases():
        labels = dressup.base_labels(dressup.base_canvas(base_id=b["id"]), dressup.load_manifest()["face"])
        top = labels == dressup.C_TOP
        hem = np.where(top.any(axis=0), top.shape[0] - 1 - np.argmax(top[::-1], axis=0), -1)
        ys, xs = np.nonzero(labels == dressup.C_BOTTOM)
        assert not (ys <= hem[xs]).any(), f"{b['id']}：T 恤下擺以上有格子被算成褲子"


def test_short_hair_on_the_long_haired_base_shows_the_chosen_top():
    """女生素體換短髮：原本長髮蓋住的肩背露出 T 恤，要跟著選的上衣顏色，不能留成灰色。"""
    base_id = _female()
    if not dressup._usable({"id": "hair_short_curly", "category": "hair"}, base_id):
        pytest.skip("女生素體還沒有短捲髮")
    rgb = dressup.base_canvas(base_id=base_id)
    was_hair = dressup._base_label_map(base_id) == dressup.C_HAIR
    t = dressup._figure_rows(rgb.shape, find_figures(PILImage.fromarray(rgb)))
    out = np.asarray(dressup.compose({"hair": "hair_short_curly"}, {"top": "#C94F5C"}, base_id=base_id)).astype(int)
    zone = was_hair & (t >= 0.3) & (t < 0.8)
    px = out[zone]
    grey = (px.max(axis=1) - px.min(axis=1) <= 14) & (_luma(px.astype(float)) >= 150) & (px.min(axis=1) <= 236)
    assert grey.mean() < 0.02, f"肩背上還有 {grey.mean():.1%} 是 T 恤的灰"


PONYTAIL_LOOK = {"hair": "hair_ponytail", "outer": "top_hoodie", "acc": ["acc_backpack", "acc_crossbody"]}


def test_background_shut_in_by_a_ponytail_is_a_hole():
    """長髮換馬尾：馬尾、脖子、背包圍住的那塊背景要挖透明（去背從圖邊清，走不到），眼白不能挖。"""
    for base_id in [b["id"] for b in dressup.bases()]:
        img, holes = dressup.compose(PONYTAIL_LOOK, {}, base_id=base_id, with_holes=True)
        rgb = np.asarray(img)
        base = dressup.base_canvas(base_id=base_id)
        eye_whites = (base.min(axis=2) > dressup.WHITE) & ~dressup._base_outside(base_id)
        # 被圍住的白：連不到圖邊（去背清不到）、又不是眼白。部件本身一兩格的白色高光不算，只看成塊的
        shut_in = (rgb.min(axis=2) > dressup.WHITE) & ~dressup._outside(rgb) & ~eye_whites & ~holes
        _, _, stats, _ = cv2.connectedComponentsWithStats(shut_in.astype(np.uint8), connectivity=4)
        blobs = stats[1:, cv2.CC_STAT_AREA]
        assert (blobs < 60).all(), f"{base_id}：還有 {blobs.max()} 格一塊的白色背景沒挖掉"
        assert not (holes & eye_whites).any(), f"{base_id}：眼白被當成背景"


def test_hoodie_fills_where_the_long_hair_was():
    """女生素體的外套原圖裡肩背被長髮蓋著沒畫到：換馬尾後那裡要是外套的顏色，不能露出白 T 恤。"""
    base_id = _female()
    rgb = dressup.base_canvas(base_id=base_id)
    was_hair = dressup._base_label_map(base_id) == dressup.C_HAIR
    t = dressup._figure_rows(rgb.shape, find_figures(PILImage.fromarray(rgb)))
    img, holes = dressup.compose({"hair": "hair_ponytail", "outer": "top_hoodie"},
                                 {"outer": "#2F6FD0", "top": "#F4F4F4"}, base_id=base_id, with_holes=True)
    px = np.asarray(img).astype(int)[was_hair & ~holes & (t >= 0.3) & (t < 0.8)]
    tee = (px.max(axis=1) - px.min(axis=1) <= 14) & (px.min(axis=1) >= 200)
    assert tee.mean() < 0.02, f"肩背上還有 {tee.mean():.1%} 是白 T 恤"


def test_preview_shows_only_the_front_figure():
    """側面那個人的馬尾、包包伸進正面預覽的框裡：要洗掉，不能在換裝頁右邊留一條。"""
    for base_id in [b["id"] for b in dressup.bases()]:
        img, _ = dressup.compose_front(PONYTAIL_LOOK, {}, base_id=base_id)
        assert len(find_figures(img)) == 1, base_id


def test_unknown_base_falls_back_to_the_first():
    """舊版手機不送 base：照以前用第一個素體（男生）。"""
    assert dressup.clean_base(None) == dressup.default_base()
    assert dressup.clean_base("../etc") == dressup.default_base()
    assert dressup.clean_base(_female()) == _female()


def test_catalog_lists_bases_and_where_each_part_is_drawn():
    cat = dressup.catalog()
    assert [b["id"] for b in cat["bases"]] == [b["id"] for b in dressup.bases()]
    clothes = [p for p in cat["parts"] if p["category"] not in dressup.FACE_CATEGORIES]
    assert clothes and all(p["bases"] for p in clothes)
    faces = [p for p in cat["parts"] if p["category"] in dressup.FACE_CATEGORIES]
    assert all(set(p["bases"]) == {b["id"] for b in dressup.bases()} for p in faces), "臉兩個素體共用"


def test_part_missing_on_a_base_is_ignored(monkeypatch):
    """某個素體還沒畫好的部件：手機送來也不能拿另一個素體的圖層硬疊（位置、身形都不同）。"""
    base_id = _female()
    real = dressup._usable
    monkeypatch.setattr(dressup, "_usable",
                        lambda part, b=None: False if part["id"] == "hair_bun" and b == base_id else real(part, b))
    sel, _ = dressup.clean_request({"hair": "hair_bun"}, {}, base_id)
    assert "hair" not in sel
    plain = np.asarray(dressup.compose({}, base_id=base_id))
    assert np.array_equal(np.asarray(dressup.compose({"hair": "hair_bun"}, base_id=base_id)), plain)


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setattr(service, "ASSET_DIR", str(tmp_path))
    return service.app.test_client()


def test_catalog_endpoint(client):
    body = client.get("/dressup/catalog").get_json()
    assert body["ok"] and body["parts"]


def test_preview_is_just_the_front(client):
    body = client.post("/dressup", json={"preview": True, "selection": {"hair": "hair_bun"}}).get_json()
    assert body["ok"]
    img = PILImage.open(io.BytesIO(base64.b64decode(body["previewPng"].split(",", 1)[1])))
    assert img.height == service._DRESSUP_PREVIEW_HEIGHT
    assert img.width < img.height, "只有正面一個人"


def test_final_character_has_all_three_views(client):
    body = client.post("/dressup", json={
        "selection": {"hair": "hair_ponytail", "bottom": "bottom_shorts", "acc": ["acc_glasses"]},
        "colors": {"hair": "#B07A3E", "bottom": "#2F4C7A"},
    }).get_json()
    assert body["ok"] and body["source"] == "dressup"
    assert {"full", "side", "back"} <= set(body["textures"]), "走路、轉身要三面都有"


def test_final_female_character(client):
    body = client.post("/dressup", json={"base": _female(), "selection": {"hair": "hair_bun"}}).get_json()
    assert body["ok"] and {"full", "side", "back"} <= set(body["textures"])


def test_garbage_request_still_makes_a_character(client):
    """手機送壞資料：不認得的全部忽略，照樣組出素體，不擋人進場。"""
    body = client.post("/dressup", json={"selection": "nope", "colors": [1, 2]}).get_json()
    assert body["ok"]


# ── 走路擺手的手臂範圍 ─────────────────────────────────────────────

def _arms_of(client, payload, tmp_path):
    body = client.post("/dressup", json=payload).get_json()
    assert body["ok"]
    asset = body["textures"]["side"].split("/")[-2]
    path = tmp_path / asset / "arms.json"
    assert path.exists(), "換裝角色要寫 arms.json，大螢幕擺手才不必從圖上猜"
    import json
    return json.loads(path.read_text(encoding="utf-8"))


@pytest.mark.parametrize("base_id", [b["id"] for b in dressup.bases()])
def test_every_base_has_arm_maps(base_id):
    """素體與長袖外套都要有手臂標記圖（scripts/dressup_arms.py）。少了的話那個素體的換裝角色擺手又回去用猜的"""
    assert (dressup.layer_dir(base_id) / "_arms.png").exists()
    assert (dressup.layer_dir(base_id) / "top_hoodie_arms.png").exists()


def test_arms_cover_every_view_even_with_a_crossbody_bag(client, tmp_path):
    """斜背包擋住手與身體之間的縫：從圖上找，正面背面都找不到手（實測）。給了範圍就不必找"""
    arms = _arms_of(client, {"selection": {"outer": "top_hoodie", "acc": ["acc_crossbody"]}}, tmp_path)
    assert [a["name"] for a in arms["front"]] == ["armL", "armR"]
    assert [a["name"] for a in arms["back"]] == ["armL", "armR"]
    side = arms["side"]
    assert [a["name"] for a in side] == ["arm"] and side[0].get("small") is True, "整條袖子只小幅擺"


def test_arm_cells_line_up_with_the_walk_grid(client, tmp_path):
    """手臂要落在身體的中段：外框量錯（例如用去背後被裁小的圖）會整條往下偏、落到腿上"""
    arms = _arms_of(client, {"selection": {"top": "top_shirt"}}, tmp_path)
    for view in ("front", "side", "back"):
        for arm in arms[view]:
            rows = [r for r, _, _ in arm["cells"]]
            assert 35 <= min(rows) and max(rows) <= 75, f"{view} {arm['name']} 在第 {min(rows)}–{max(rows)} 列"
    assert not any(a.get("small") for a in arms["side"]), "短袖照常擺"


def test_long_hair_is_not_part_of_the_arm(client, tmp_path):
    """女生的長髮垂在肩膀前面，找手時會被當成手臂的上半截：頭髮不能跟著手擺"""
    arms = _arms_of(client, {"base": _female(), "selection": {}}, tmp_path)
    male = _arms_of(client, {"selection": {}}, tmp_path)
    top = lambda a: min(r for r, _, _ in a["cells"])
    for view in ("front", "back"):
        for f, m in zip(arms[view], male[view]):
            assert top(f) >= top(m) - 2, f"{view} {f['name']} 從第 {top(f)} 列開始（男生 {top(m)}），包進了頭髮"


# ── 衣服顏色（顏色任務、賓果的判定依據）2026-11-04 ────────────────────
def _hexdist(a, b):
    ra = [int(a[i:i + 2], 16) for i in (1, 3, 5)]
    rb = [int(b[i:i + 2], 16) for i in (1, 3, 5)]
    return sum((x - y) ** 2 for x, y in zip(ra, rb)) ** 0.5


def test_outfit_colors_use_what_was_picked():
    """換裝角色的 fallbackColors 直接用選的顏色：從圖上取樣會把接近膚色的衣服當成皮膚"""
    col = {"top": "#e07a2f", "bottom": "#2f4c7a", "outer": "#4a6fa5", "skin": "#f6d3b3"}
    plain = dressup.outfit_colors({}, col)
    assert plain["torso"] == "#E07A2F" and plain["legs"] == "#2F4C7A" and plain["skin"] == "#F6D3B3"
    # 外套蓋住上衣：上身看外套
    assert dressup.outfit_colors({"outer": "top_hoodie"}, col)["torso"] == "#4A6FA5"
    # 洋裝蓋住上衣（manifest 的 hides）：上身也是洋裝的顏色
    dress = dressup.outfit_colors({"bottom": "bottom_dress", "outer": "top_hoodie"}, {"bottom": "#E9A9B8"})
    assert dress["torso"] == "#E9A9B8" and dress["legs"] == "#E9A9B8"
    # 沒選的顏色用素體原本的
    assert dressup.outfit_colors({}, {})["torso"] == dressup.DEFAULT_COLORS["top"].upper()


@pytest.mark.parametrize("skin, top", [
    ("#F6D3B3", "#F4F1EA"),   # 淺膚色配白上衣：原本整件被當成皮膚，判成橘色
    ("#D4936B", "#E07A2F"),   # 橘上衣：原本被當成皮膚，只剩陰影，判成紅色
])
def test_sampling_keeps_clothes_that_look_like_skin(skin, top):
    """拍照生成的角色只能從圖上取色：先取「一定是衣服」的區塊，接近膚色的衣服不會被排掉"""
    from slicer import decode_png, normalize, sample_fallback_colors, slice_parts
    from avatar_quality import add_transparent_margin
    views, sel, col, _ = service._dressup_views({"colors": {"skin": skin, "top": top}}, only_front=True)
    colors = sample_fallback_colors(slice_parts(normalize(decode_png(add_transparent_margin(views["front"])))))
    assert _hexdist(colors["torso"], top) < 40, colors


def test_sampling_reads_shorts_close_to_skin():
    """短褲顏色接近膚色、下面露出腿：取腰到大腿那一段，不被上衣下擺或腿帶走"""
    from slicer import decode_png, normalize, sample_fallback_colors, slice_parts
    from avatar_quality import add_transparent_margin
    views, *_ = service._dressup_views(
        {"selection": {"bottom": "bottom_shorts"}, "colors": {"top": "#2B2B30", "bottom": "#D9844A"}},
        only_front=True)
    colors = sample_fallback_colors(slice_parts(normalize(decode_png(add_transparent_margin(views["front"])))))
    # 取到的可能是褲子陰影那一階（比選的暗）：看色相與飽和度是不是橘色，
    # 而不是退回去取到皮膚或上衣下擺（深灰）
    import colorsys
    r, g, b = (int(colors["legs"][i:i + 2], 16) / 255 for i in (1, 3, 5))
    h, l, s = colorsys.rgb_to_hls(r, g, b)
    assert 15 <= h * 360 <= 40 and s > 0.4, colors
    assert colors["legs"] != colors["skin"], colors


def test_outfit_palette_lists_every_visible_garment():
    """換裝角色的衣服顏色清單：外套與裡面的上衣都看得到；洋裝蓋住上衣與外套"""
    col = {"top": "#f4f1ea", "outer": "#4a6fa5", "bottom": "#2b2b30"}
    assert dressup.outfit_palette({"outer": "top_hoodie"}, col) == ["#4A6FA5", "#F4F1EA", "#2B2B30"]
    assert dressup.outfit_palette({}, col) == ["#F4F1EA", "#2B2B30"]
    assert dressup.outfit_palette({"bottom": "bottom_dress", "outer": "top_hoodie"}, {"bottom": "#E9A9B8"}) == ["#E9A9B8"]


def test_skin_outline_follows_skin_tone():
    """皮膚外圍的輪廓線跟著膚色走，而且每一種膚色都比膚色本身深：深膚色時輪廓不能比膚色亮。"""
    base = dressup.base_canvas()
    cat = dressup._base_label_map(None).copy()
    dressup._mark_skin_line(base, cat)
    line = cat == dressup.C_SKIN_LINE
    assert line.sum() > 1000, "素體上找不到皮膚輪廓"

    for skin in ("#FCE8D8", "#D4936B", "#8D5524", "#3E2716"):
        rgb = np.asarray(dressup.compose({}, {"skin": skin})).astype(int)
        edge = float(dressup._luma(rgb)[line].mean())
        skin_l = float(dressup._luma(dressup._hex(skin)))
        assert edge < skin_l, f"{skin} 的輪廓（亮度 {edge:.0f}）沒有比膚色（{skin_l:.0f}）深"


def test_cape_never_covers_the_backpack():
    """配件照點選順序疊，但披風永遠墊底：先選背包再選披風，背包不能消失。"""
    for base in ("male", "female"):
        a = dressup.compose({"acc": ["acc_backpack", "acc_cape"]}, base_id=base)
        b = dressup.compose({"acc": ["acc_cape", "acc_backpack"]}, base_id=base)
        assert a.tobytes() == b.tobytes()


def test_preview_frame_fits_every_hair_and_accessory():
    """換裝預覽的取景框上緣不能切到任何髮型或配件（髮髻、毛帽的毛球最高）。"""
    manifest = dressup.load_manifest()
    for base in ("male", "female"):
        x0, y0, x1, y1 = dressup.preview_frame(base)
        for part in manifest["parts"]:
            if part["category"] not in ("hair", "acc") or not dressup._usable(part, base):
                continue
            sel = {"acc": [part["id"]]} if part["category"] == "acc" else {"hair": part["id"]}
            img, _ = dressup.compose_front(sel, base_id=base)
            rgb = np.asarray(img)[:, x0:x1]
            drawn = np.nonzero((rgb.min(axis=2) < 235).any(axis=1))[0]
            assert drawn[0] > y0, f"{base} {part['id']} 的頂端被取景框切掉"
