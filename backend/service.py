"""角色資產生成服務（整合計畫階段 1）。

參與者拍照 → CV + VLM → 生成去背人偶圖 → 切成三張貼圖 → 回傳契約 4 的 JSON。
互動層（server/，Node.js）以 HTTP 呼叫本服務，透過 /api/generate 代理轉發。

與 app.py 的關係：
    app.py 是整合前的 2D 版本，仍保留為備援（見整合計畫「2D 版本不要刪」）。
    本服務不含 Socket.io、不含 swarm —— 座標與群聚由 Node 端的 M2 共治引擎
    負責。這裡只做「一張照片進、三張貼圖出」這一件事。

為什麼分成獨立行程：
    MediaPipe 在 macOS arm64 上若初始化失敗，是 C++ 層的 abort()，
    Python 的 try/except 完全攔不到。整合前那會連投影牆與所有已連線的
    客戶端一起帶走；現在最壞的情況只是這一次生成請求失敗，
    參與者退回捏臉流程照樣能進場。
"""

from __future__ import annotations

import faulthandler
import json
import os
import random
import re
import sys
import threading
import time
import uuid
from concurrent.futures import ThreadPoolExecutor
from typing import Any, Dict, Optional

from flask import Flask, Response, jsonify, request, send_from_directory

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import numpy as np

try:
    import cv2
except ImportError:
    cv2 = None

# config 必須先 import：它負責載入 .env，而 vlm_module 與 garment_gen
# 都在 import 當下就讀環境變數。
from config import config  # noqa: E402  isort:skip
import build_info  # noqa: E402

from avatar_pipeline import build_face_data, build_outfit_data, decode_frame
from circuit_breaker import CircuitBreaker, CallFailed
from cv_module import get_clothing_features
from face_module import get_face_features
from slicer import save_view, slice_character, VIEW_PARTS
from character_export import ExportError, build_bundle, image_png

# 缺金鑰或缺套件時以降級模式啟動，沿用 app.py 的既有作法。
# vlm_module 在缺 GEMINI_API_KEY 時是 import 當下就 raise（vlm_module.py:9），
# 不是呼叫時才失敗，因此一定要包在 try 裡 —— 否則整個服務起不來，
# 連「用預設外觀進場」這條降級路徑都一起沒了。
_DEGRADED: list[str] = []


def _degraded(name: str, err: Exception) -> None:
    _DEGRADED.append(name)
    print(f"[vision] ⚠️  {name} 降級：{err}", file=sys.stderr)


try:
    from vlm_module import analyze_face, analyze_outfit
except Exception as _e:  # 最常見：GEMINI_API_KEY 未設定
    _degraded("vlm_module（VLM 服裝／臉部分類）", _e)
    analyze_outfit = lambda *a, **k: {"ok": False, "error": "vlm_unavailable"}
    analyze_face = lambda *a, **k: {"ok": False, "error": "vlm_unavailable"}

try:
    from garment_gen import generate_full_character_png, style_reference_report, IMAGEGEN_TIMEOUT_S
except Exception as _e:  # 最常見：OPENAI_API_KEY 未設定
    _degraded("garment_gen（AI 角色圖像生成）", _e)
    generate_full_character_png = None
    style_reference_report = lambda: {}
    IMAGEGEN_TIMEOUT_S = 120.0

# 品質關卡。validate_avatar_png 是唯一會觸發重生的檢查，而且它不只判定通過與否：
# correction_for_validation 把失敗原因變成下一次生成的修正指令，
# guidance_for_validation 變成給參與者的重拍理由。這是一個閉環，不是一個檢查。
try:
    from avatar_quality import (
        add_transparent_margin,
        correction_for_issue,
        correction_for_validation,
        guidance_for_validation,
        validate_avatar_png,
    )
except Exception as _e:
    _degraded("avatar_quality（生成結果驗證）", _e)
    add_transparent_margin = lambda png, **k: png
    correction_for_issue = lambda i: ""
    correction_for_validation = lambda v: ""
    guidance_for_validation = lambda v: ""
    validate_avatar_png = lambda *a, **k: {"passed": True, "errors": [], "warnings": []}

# 拍攝閘門的時序判定。單張影格的好壞由 capture_quality 判斷，「可以按快門了」
# 則是跨影格的問題 —— 人要連續數幀不動，身高比例也要連續數幀穩定。
try:
    import capture_session
    from capture_quality import mean_landmark_displacement
    from height_profiles import classify_height
    _PREVIEW = True
except Exception as _e:
    _degraded("capture_session（拍攝站位引導）", _e)
    _PREVIEW = False

try:
    from style_registry import get_event_style_id, get_style, list_styles, resolve_style_id
except Exception as _e:
    _degraded("style_registry（生成風格註冊表）", _e)
    get_event_style_id = lambda: "pixel"
    get_style = lambda style_id: None
    list_styles = lambda: []
    resolve_style_id = lambda requested: "pixel"

# 生成帳本。現場燒掉多少 token、花多少錢、失敗率多少，全靠這個；
# 缺它不影響參與者，因此所有呼叫都經 _history_call 包起來、失敗只印一行。
try:
    from generation_history import (
        finish_run,
        get_run,
        get_summary,
        input_directory,
        list_runs,
        output_directory,
        record_attempt,
        save_input_photo,
        start_run,
    )
    _HISTORY = True
except Exception as _e:
    _degraded("generation_history（生成紀錄與成本）", _e)
    _HISTORY = False
    get_run = lambda *a, **k: None
    get_summary = lambda *a, **k: {}
    list_runs = lambda *a, **k: []
    input_directory = output_directory = lambda: os.path.join(
        os.path.dirname(os.path.abspath(__file__)), "logs"
    )


def _history_call(function, *args, **kwargs):
    """帳本永遠不得讓生成失敗 —— 它是觀測，不是流程的一部分。"""
    if not _HISTORY:
        return None
    if os.environ.get("DEV_HISTORY_ENABLED", "1").strip().lower() in {"0", "false", "no"}:
        return None
    try:
        return function(*args, **kwargs)
    except Exception as exc:
        print(f"[generation_history] {function.__name__} failed: {exc}", file=sys.stderr)
        return None

try:
    from photo_composer import compose_group_photo
except Exception as _e:  # 最常見：Pillow 或 qrcode 未安裝
    _degraded("photo_composer（大合照合成）", _e)
    compose_group_photo = None

# 貼圖落地位置：Node 端以靜態檔案服務 public/，因此寫進 public/assets/gen/
# 之後立刻就能用 /assets/gen/<assetId>/<part>.png 取得（見契約 4）。
REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ASSET_DIR = os.path.join(REPO_ROOT, "public", "assets", "gen")

# 生成全程都在外部 API 或 MediaPipe 上，執行緒池只是讓 CV 與 VLM 能重疊。
# 每個 /generate 會同時用掉 4 個 slot（VLM 兩支 + CV 兩支），因此池子必須
# 容得下數個並行請求 —— 只給 4 個的話，第二個人一按拍照就會排到 CV 逾時。
_executor = ThreadPoolExecutor(max_workers=16)

# 生圖呼叫的並行上限。
#
# 上面那個執行緒池管的是 CV 與 VLM 的重疊，**生圖那一次呼叫不經過它** ——
# 在加上這道閘門之前，十個人同時按拍照就是十個生圖請求同時打向 Gemini。
# 那正是最糟的情況：外部 API 一開始回 429，熔斷器只要連續三次失敗就會跳閘
# 20 秒（見 circuit_breaker.py），於是**全場一起失敗**，而不是排隊慢一點。
#
# 上限由 GEN_MAX_CONCURRENT 控制。超出上限的請求會在這裡等，不會被拒絕 ——
# 對參與者而言是「慢一點」，遠好過「大家一起看到生成失敗」。
_gen_semaphore = threading.Semaphore(config.GEN_MAX_CONCURRENT)

# MediaPipe 在 C++ 層 abort() 時（Check failed: 1 == ChannelSize()），
# Python 不會拋例外、也不會印出任何 Python 行號 —— 只有一串 C++ 位址，
# 完全指不到是哪一行程式碼觸發的。faulthandler 會在收到致命訊號時
# 補印當下每個執行緒的 Python 堆疊，把「崩在 MediaPipe 裡」縮小到
# 「崩在 cv_module.py 第幾行」。純診斷用，沒有執行期成本。
faulthandler.enable()

# 沿用既有的熔斷器：外部 API 連續失敗時直接快速失敗，
# 不讓每個參與者都在現場等滿 120 秒的 timeout。
_gemini_breaker = CircuitBreaker(name="gemini")
_imagegen_breaker = CircuitBreaker(name="image_gen")
# 備援模型自己一個熔斷器：它的失敗不該讓主模型被判成掛了，反之亦然
_backup_breaker = CircuitBreaker(name="image_gen_backup")

# 生成失敗時的預設外觀。參與者仍然進得了場，只是「外觀不像本人」——
# 這是整合計畫 §3.5 明確要求的降級行為，不是無法參與。
DEFAULT_COLORS = {"skin": "#F4C08A", "hair": "#4A2C1A", "torso": "#8FA05E", "legs": "#B7A98A"}

app = Flask(__name__)


def _raise_on_failure(fn, *args, **kwargs):
    """熔斷器要求呼叫失敗時拋例外，但底層函式是以 {ok: False} 表達失敗。

    例外帶著原本的結果（CallFailed.result），熔斷器記下失敗後會把它原樣
    回傳 —— 呼叫端看到的是真正的錯誤碼（例如 insufficient_credits），
    不是 fallback 的 circuit_open。
    """
    result = fn(*args, **kwargs)
    if isinstance(result, dict) and result.get("ok") is False:
        raise CallFailed(result.get("error") or "call_failed", result)
    return result


def _open_fallback(breaker):
    """熔斷中的快速失敗結果：說出熔斷的原因。

    額度用完（402）時熔斷器會連續跳開，若一律回 circuit_open，手機寫
    「生成服務暫時過載」—— 現場會以為等一下就好，其實要去儲值。
    """
    def fallback(*_args, **_kwargs):
        if breaker.last_error == "insufficient_credits":
            return {"ok": False, "error": "insufficient_credits"}
        return {"ok": False, "error": "circuit_open"}
    return fallback


# ── 生圖呼叫：哪些失敗要重試、哪些算「上游掛了」 ─────────────────────────
#
# 2026-10-13 回報「三個人同時拍照就生不出來」。用假的生圖上游重現
# （scripts/gen-burst/）：上游健康時排隊沒問題，問題在上游一出狀況時的反應 ——
#   1. 429（同時太多請求）是上游在門口擋下、不收費、等幾秒就會好的拒絕，
#      這裡卻一次都不重試，直接把人打回失敗畫面。
#   2. 熔斷器把每一種失敗都算成「上游掛了」：一個人的三次 429、或三張模型
#      回了文字沒回圖的照片，就讓全場 30 秒一起失敗。
# （原因被蓋成 circuit_open 的那一半，已由 CallFailed／_open_fallback 解決。）
#
# garment_gen 以 SDK 的例外類別名當錯誤碼，這裡換成穩定的 snake_case。
_UPSTREAM_CODES = {
    "RateLimitError": "upstream_rate_limited",
    "InternalServerError": "upstream_error",
    "APIConnectionError": "upstream_unreachable",
    "APITimeoutError": "upstream_timeout",
}
# 自動重試：上游在處理之前就拒絕，不收費，過幾秒多半就好。
# 逾時**不在這裡** —— 那一次上游可能已經生完、已經收錢，自動重來等於付兩次。
_RETRYABLE = {"upstream_rate_limited", "upstream_error", "upstream_unreachable"}
# 算進熔斷器的：上游本身不能用了。429 不算（那是「慢一點」不是「掛了」，算進去的話
# 一個人的重試就能讓全場熔斷）；模型回了文字沒回圖也不算（那是這一張照片的問題）。
# 402 算：額度用完時讓熔斷器快速失敗，_open_fallback 會說出是額度的問題。
_HEALTH_FAILURES = {"upstream_error", "upstream_unreachable", "upstream_timeout",
                    "insufficient_credits"}
# 重試間隔 2、4、8，之後每 10 秒，直到總預算用完。不設固定次數 —— 上游一次只收
# 一個時，第三個人要等前兩個都生完（約 26 秒），固定三次（共 17 秒）的版本
# 實測就在快輪到時放棄了。等待期間不佔生成名額。
_RETRY_BASE_S = 2.0
_RETRY_MAX_S = 10.0
# 一次 /generate 從收到到回應的總預算，必須明顯小於互動層代理的 GENERATE_TIMEOUT_MS
# （210 秒，從送出才開始算，見 server/generateQueue.js）—— 超過的話手機早就收到
# 逾時，這裡卻還在生、還在付錢。
#
# 為什麼要留 50 秒以上的差（2026-12-10）：預算只決定「還要不要開始下一次生圖」，
# 開始了的那一次擋不住 —— SDK 的 timeout 是 httpx 每個階段各算一次，不是整次的總時限，
# 回來之後還有去背、切片。40 人實測就出現過 148 秒（預算 140），那時 Node 是 150 秒，
# 手機收到逾時、圖照樣生完照樣收費。
_NODE_GENERATE_TIMEOUT_S = 210.0
_BUDGET_CEILING_S = _NODE_GENERATE_TIMEOUT_S - 50.0
_GENERATE_BUDGET_S = float(os.environ.get("GENERATE_BUDGET_S") or 140)
# 開始一次生圖前至少要留給它的秒數，與 garment_gen 的 API 逾時對齊（多留 5 秒給前後處理）
_MIN_CALL_BUDGET_S = IMAGEGEN_TIMEOUT_S + 5.0


def _sane_budget(budget: float, min_call: float, ceiling: float = _BUDGET_CEILING_S):
    """把 .env 的總預算夾回能用的範圍，回傳 (預算, 問題說明或 None)。

    兩種設定錯誤都不會報錯，只會讓現場整批失敗：
    - 預算 ≤ 單次生圖要留的時間：每個請求一進來就 queue_timeout，一次 API 都沒打，全場進換裝
    - 預算 > Node 逾時減掉餘裕：又回到「手機逾時、這裡還在付錢」
    """
    if budget > ceiling:
        return ceiling, f"GENERATE_BUDGET_S={budget:g} 超過上限 {ceiling:g}（互動層 {_NODE_GENERATE_TIMEOUT_S:g} 秒就逾時），已改用 {ceiling:g}"
    if min_call >= budget:
        fixed = min(min_call + 10.0, ceiling)
        if min_call >= fixed:
            return budget, (f"IMAGEGEN_TIMEOUT_S 太長（需要 {min_call:g} 秒），總預算最多 {ceiling:g} 秒，"
                            "每個生成請求都會直接 queue_timeout，請調小 IMAGEGEN_TIMEOUT_S")
        return fixed, f"GENERATE_BUDGET_S={budget:g} 不夠一次生圖（需要 {min_call:g} 秒），已改用 {fixed:g}"
    return budget, None


_GENERATE_BUDGET_S, _budget_problem = _sane_budget(_GENERATE_BUDGET_S, _MIN_CALL_BUDGET_S)
if _budget_problem:
    _degraded("生成時限設定（.env）", ValueError(_budget_problem))


def _normalize_gen_error(out: Any) -> Dict[str, Any]:
    if not isinstance(out, dict):
        return {"ok": False, "error": "generation_failed"}
    code = out.get("error")
    if not out.get("ok") and code in _UPSTREAM_CODES:
        out = dict(out)
        out["error"] = _UPSTREAM_CODES[code]
    return out


def _call_imagegen(*args, **kwargs) -> Dict[str, Any]:
    """只有上游健康類的失敗才以 CallFailed 拋給熔斷器計數，其餘原樣回傳。"""
    out = _normalize_gen_error(generate_full_character_png(*args, **kwargs))
    if not out.get("ok") and out.get("error") in _HEALTH_FAILURES:
        raise CallFailed(out["error"], out)
    return out


def _imagegen_once(args: tuple, deadline: float, breaker: CircuitBreaker = _imagegen_breaker,
                   model: Optional[str] = None) -> Dict[str, Any]:
    wait = deadline - time.perf_counter() - _MIN_CALL_BUDGET_S
    # 輪到時剩下的時間已經不夠生一張，就別再打了 —— 打了也送不回手機
    if wait <= 0 or not _gen_semaphore.acquire(timeout=wait):
        return {"ok": False, "error": "queue_timeout"}
    try:
        # 主模型不帶 model_override：用風格與 config 決定的那一個
        return breaker.call(
            _call_imagegen, *args, max_retries=0,
            fallback=_open_fallback(breaker),
            **({"model_override": model} if model else {}),
        )
    finally:
        # 名額的取還在同一個 try/finally：漏掉任何一條路徑，名額就會永久少一個，
        # 症狀是「現場愈跑愈慢，重啟就好」，最難查的一種
        _gen_semaphore.release()


def _imagegen_with_retry(args: tuple, deadline: float, breaker: CircuitBreaker = _imagegen_breaker,
                         give_up_at: Optional[float] = None, model: Optional[str] = None) -> Dict[str, Any]:
    """give_up_at：重試到這個時間點就停（之後的時間留給備援模型）；沒給就用到 deadline。"""
    stop = deadline if give_up_at is None else min(deadline, give_up_at)
    out = _imagegen_once(args, deadline, breaker, model)
    delay = _RETRY_BASE_S
    while not out.get("ok") and out.get("error") in _RETRYABLE:
        # 抖動：三個人同時被 429，若都等整整 2 秒就會再同時撞一次
        pause = delay * (0.75 + 0.5 * random.random())
        delay = min(delay * 2, _RETRY_MAX_S)
        if time.perf_counter() + pause + _MIN_CALL_BUDGET_S > stop:
            break
        print(f"[vision] 生圖被上游拒絕（{out.get('error')}），{pause:.1f} 秒後重試",
              file=sys.stderr)
        time.sleep(pause)
        out = _imagegen_once(args, deadline, breaker, model)
    return out


# ── 備援模型：主模型掛了才用 ───────────────────────────────────────────
#
# 「非不得已」的定義：主模型本身不能用了 —— 上游 5xx、連不上、重試到最後還是 429，
# 或主模型的熔斷器已經跳開（circuit_open：前幾個人剛確認它掛了）。
# 以下**不換**：
#   - 逾時：那一次主模型可能已經生完、已經收錢，換模型等於付兩次（與「逾時不重試」
#     同一個理由）。主模型真的卡死的話，連三個逾時熔斷器就跳開，之後的人直接走備援
#   - 額度用完（insufficient_credits）：兩個模型扣同一個 OpenRouter 餘額，換了也一樣
#   - 模型回了文字沒回圖、驗證沒過：那是這一張照片的問題，不是模型掛了
#   - 排隊逾時：名額滿了，換模型一樣要等名額
_BACKUP_TRIGGERS = {"upstream_error", "upstream_unreachable", "upstream_rate_limited", "circuit_open"}
# 主模型持續 429 時最多重試到這麼晚，剩下的時間留給備援。
# 主模型重試到「總預算 −（一次生圖要留的秒數 + 10）」還不行就換
_BACKUP_RESERVE_S = _MIN_CALL_BUDGET_S + 10.0
_BACKUP_MODEL = config.BACKUP_IMAGE_MODEL


def _imagegen_with_backup(args: tuple, deadline: float) -> Dict[str, Any]:
    backup = _BACKUP_MODEL
    out = _imagegen_with_retry(args, deadline,
                               give_up_at=(deadline - _BACKUP_RESERVE_S) if backup else None)
    if out.get("ok") or not backup or out.get("error") not in _BACKUP_TRIGGERS:
        return out
    print(f"[vision] 主模型不能用（{out.get('error')}），改用備援模型 {backup}", file=sys.stderr)
    second = _imagegen_with_retry(args, deadline, breaker=_backup_breaker, model=backup)
    if second.get("ok"):
        second = dict(second)
        second["backup_model"] = backup
        return second
    # 兩個都不行：回主模型的錯誤碼 —— 手機上的說明、熔斷原因都是照主模型寫的
    return out


def _slim_views(out: Dict[str, Any]) -> None:
    """參與者回報「身體太胖」的重畫：三面再收窄一階。不成功就用原本的，不值得讓重畫失敗。"""
    try:
        from turnaround import TORSO_SLIM, fit_base_body
        views = {"front": out["body_png"]}
        views.update({p: out[f"{p}_png"] for p in VIEW_PARTS if out.get(f"{p}_png")})
        fitted, _ = fit_base_body(views, torso_max=TORSO_SLIM)
        out["body_png"] = fitted.pop("front")
        out.update({f"{part}_png": png for part, png in fitted.items()})
    except Exception as e:
        print(f"[vision] 重畫收窄失敗：{e!r}", file=sys.stderr)


def _vlm_result(future, label: str) -> Dict[str, Any]:
    """取一支 VLM 呼叫的結果；關閉或失敗都回同一種形狀。

    `future is None` 代表 FULL_MODE_VLM_ENABLED 是關的，不是出錯 —— 兩者都
    回傳沒有語意欄位的 dict，因為 build_outfit_data / build_face_data 對
    「沒有資料」本來就有正確的退路（改用 CV 量到的顏色）。刻意不回傳寫死的
    預設值：那會讓穿西裝的人被當成 T 恤配牛仔褲，且不會有任何一處報錯。
    """
    if future is None:
        return {"ok": False, "error": "vlm_disabled"}
    try:
        return future.result(timeout=120)
    except Exception as e:
        print(f"[vision] VLM {label}分析失敗：{e!r}", file=sys.stderr)
        return {"ok": False}


def _sampled_colors(cv_result: Dict[str, Any], face_cv: Dict[str, Any]) -> Dict[str, str]:
    """生成失敗時，仍用 CV 量到的真實顏色當替身，比固定預設值貼近本人。"""
    colors = dict(DEFAULT_COLORS)
    for key, src in (("torso", "upper"), ("legs", "lower")):
        node = cv_result.get(src) if isinstance(cv_result, dict) else None
        if isinstance(node, dict) and isinstance(node.get("hex"), str):
            colors[key] = node["hex"]
    if isinstance(face_cv, dict):
        for key, src in (("skin", "skin_tone"), ("hair", "hair_color")):
            if isinstance(face_cv.get(src), str) and face_cv[src].startswith("#"):
                colors[key] = face_cv[src]
    return colors


# 啟動當下的程式版本與參考圖指紋。scripts/doctor.py 拿它和硬碟上的比：
# 對不上就是 git pull 之後沒重開生成服務（見 build_info.py）
_BUILD = {"commit": build_info.git_commit(), "reference": build_info.reference_fingerprint()}


@app.route("/health", methods=["GET"])
def health():
    # 風格參考圖集因授權不可散布而未進版控 —— clone 下來的環境預設就是缺的。
    # 缺它不會讓生成失敗，只是靜靜地少掉「所有角色是同一個物種」的依據，
    # 現場看起來像模型不穩、不像少了檔案。因此列進 degraded，
    # 讓佈署的人在開場前就看得到，而不是靠一行埋在啟動 log 裡的字。
    # 逐風格回報。只報活動預設風格的那一組，會讓另一個風格的參考圖整組
    # 缺席而健康檢查全綠 —— 而那個風格在選單上仍然選得到。
    style_refs = style_reference_report()
    degraded = list(_DEGRADED)
    for style_id, style_ref in style_refs.items():
        if style_ref.get("pending"):
            # 尚未上線的風格本來就還沒有圖。報出來是為了讓佈署的人知道
            # 「它存在、還差什麼」，不是當成故障 —— 它不在手機端選單上，
            # 參與者選不到，所以不會有人拿到沒有 sheet 撐著的角色。
            degraded.append(
                f"style_reference（'{style_id}' 尚未上線：參考圖集 "
                f"'{style_ref.get('set_id')}' 還沒備齊，該風格不會出現在選單上）"
            )
            continue
        if not style_ref.get("available"):
            degraded.append(
                f"style_reference（'{style_id}' 的風格參考圖集 "
                f"'{style_ref.get('set_id')}'：{style_ref.get('reason')}，"
                f"該風格角色間的物種一致性會下降）"
            )
        elif style_ref.get("overridden"):
            # 有圖可用，所以上面那條不會觸發 —— 但用的是別的風格的圖。
            degraded.append(
                f"style_reference（'{style_id}' 被 STYLE_REFERENCE_SET 覆寫成 "
                f"'{style_ref.get('set_id')}'，該風格的 prompt 會與自己的參考圖矛盾）"
            )
    return jsonify({
        "ok": True,
        "opencv": cv2 is not None,
        "gemini_key": bool(config.GEMINI_API_KEY),
        "imagegen_key": bool(config.OPENAI_API_KEY),
        "asset_dir": ASSET_DIR,
        "styles": list_styles(),
        "default_style": get_event_style_id(),
        # 關閉是預設值也是刻意的取捨，但「關著」與「開著卻一直失敗」在現場
        # 完全長得一樣（兩者都是 prompt 少掉語意欄位），所以要報出來。
        "vlm_enabled": config.FULL_MODE_VLM_ENABLED,
        "vlm_model": config.VLM_MODEL,
        "style_reference": style_refs,
        "degraded": degraded,
        "build": _BUILD,
        "full_character_model": config.FULL_CHARACTER_MODEL,
        "backup_image_model": config.BACKUP_IMAGE_MODEL,
    })


_sessions = capture_session.SessionStore() if _PREVIEW else None


@app.route("/preview", methods=["POST"])
def preview():
    """站位引導：一張預覽影格進、可拍攝狀態出。

    只跑 CV，不呼叫任何付費 API —— 這條路每秒會被打數次，成本必須是零。

    回傳刻意與 app.py 的 clothing_features 同形狀，讓兩個入口共用同一套引導
    文案與判準；差別只在傳輸方式（那邊 Socket.io、這邊 HTTP）。

    不回傳 landmarks：那是可辨識的人體座標，而且每幀來回會把現場的行動網路
    吃掉。位移量在伺服器端算完就丟，只送出結果。
    """
    if not _PREVIEW:
        return jsonify({"ok": False, "error": "preview_unavailable"})
    session_id = None
    try:
        payload = request.get_json(silent=True) or {}
        img_str = payload.get("image")
        if not img_str:
            return jsonify({"ok": False, "error": "no_image"})

        session_id = payload.get("sessionId")
        if not isinstance(session_id, str) or not re.fullmatch(r"[0-9a-f]{32}", session_id):
            session_id = _sessions.new_id()
        live = _sessions.get(session_id)

        frame, decode_err = decode_frame(img_str)
        if frame is None:
            return jsonify({"ok": False, "error": f"decode_failed: {decode_err}",
                            "sessionId": session_id})

        features = get_clothing_features(
            frame, max_width=360, previous_landmarks=live.get("landmarks"), guidance_only=True
        )
        if not features.get("ok"):
            _sessions.put(session_id, live)
            return jsonify({"ok": False, "error": features.get("error", "no_person"),
                            "guidance_reason": features.get("guidance_reason", "person_not_detected"),
                            "sessionId": session_id})

        current = features.get("landmarks") or []
        displacement = mean_landmark_displacement(current, live.get("landmarks"))
        capture_session.update(live, features, displacement, classify_height=classify_height)
        live["landmarks"] = current
        _sessions.put(session_id, live)

        # landmarks、cloth_grid、stencil 等大欄位一律不外送：引導只需要判定結果。
        for heavy in ("landmarks", "cloth_grid", "lower_grid", "stencil", "roi",
                      "body_poly", "upper_poly", "lower_poly", "regions"):
            features.pop(heavy, None)
        features["sessionId"] = session_id
        return jsonify(features)
    except Exception as e:
        print(f"[vision] /preview 未預期失敗：{e!r}", file=sys.stderr)
        # 錯誤路徑同樣要帶回 id。其餘每個 return 都帶了，唯獨這裡漏掉 ——
        # 於是感知層整條掛掉時（CI 上缺 libGLESv2 讓 MediaPipe 建圖失敗就是一例），
        # 客戶端每一幀都拿不到 id，每幀開一個新 session，穩定度計數永遠累積不起來；
        # 而表面症狀是 KeyError: 'sessionId'，看起來像 session 邏輯壞了，
        # 完全指不到真正的原因。
        return jsonify({"ok": False, "error": "internal_error",
                        "sessionId": session_id or _sessions.new_id()})

@app.route("/compose", methods=["POST"])
def compose():
    """大合照：互動層送來在場名冊與座標，回傳合成好的 PNG。

    互動層（Node）已經把角色定住並全部面向鏡頭，此處只負責繪製。
    排版採「角色在場上的實際座標」而非階梯式重排 —— 這件作品的主題
    是集體共創的當下樣貌，把人重新排成整齊隊形會把那個訊息抹掉。

    與 /generate 一致：任何失敗都回 200 + {ok: false}，讓主辦端顯示
    「合照失敗」而不是看到一個解不出 JSON 的 5xx。
    """
    if compose_group_photo is None:
        return jsonify({"ok": False, "error": "composer_unavailable"})
    try:
        payload = request.get_json(silent=True) or {}
        chars = payload.get("characters")
        if not isinstance(chars, list):
            return jsonify({"ok": False, "error": "characters 必須是陣列"})

        # 貼圖以檔案路徑傳遞（契約 4），此處轉成本機絕對路徑再讀進來 ——
        # 生成服務只綁 127.0.0.1，不該為了讀自己剛寫下的檔案而繞一趟 HTTP。
        for c in chars:
            if isinstance(c, dict):
                c["body_path"] = _asset_path(c.get("fullPng"))

        field = payload.get("field") if isinstance(payload.get("field"), dict) else {}
        fw, fh = field.get("width"), field.get("height")
        res = compose_group_photo(
            chars,
            field=(fw, fh) if all(isinstance(v, (int, float)) and v > 0 for v in (fw, fh)) else None,
            photo_url_base=payload.get("photoUrlBase") or "",
            title=payload.get("title") or "PixelAir 集體記憶",
            backdrop=payload.get("backdrop"),
        )
        if not (isinstance(res, dict) and res.get("ok")):
            return jsonify({"ok": False, "error": "compose_failed"})
        # photo_bytes 是 bytes，不能進 JSON；photo_b64 已含同樣內容
        res.pop("photo_bytes", None)
        return jsonify(res)
    except Exception as e:
        print(f"[vision] /compose 未預期失敗：{e!r}", file=sys.stderr)
        return jsonify({"ok": False, "error": "internal_error"})


def _asset_path(url):
    """把 /assets/gen/<id>/full.webp 轉成本機絕對路徑。

    只接受落在 ASSET_DIR 底下的結果：這個值來自互動層轉發的名冊，
    不做邊界檢查等於讓上游的任意字串決定要讀哪個檔案。
    """
    if not isinstance(url, str) or not url:
        return None
    prefix = "/assets/gen/"
    if not url.startswith(prefix):
        return None
    path = os.path.normpath(os.path.join(ASSET_DIR, url[len(prefix):]))
    if not path.startswith(os.path.realpath(ASSET_DIR) + os.sep) and not path.startswith(ASSET_DIR + os.sep):
        return None
    return path if os.path.isfile(path) else None
def session_name() -> str:
    """場次名稱，與互動層的事件紀錄（server/eventlog.js）同一套規則。

    寫進 generation_runs.experiment_id，工程師測試與正式場次的生成紀錄
    才分得開；事件紀錄的 join.genReq 再對上這裡的 request_id。
    每次呼叫時才讀環境變數，不放進 AppConfig —— 那裡的欄位在 import 時就凍結了
    （見 docs/notes/SERVER-AND-TESTS.md）。
    """
    raw = os.environ.get("PIXELAIR_SESSION", "")
    return re.sub(r"[^A-Za-z0-9_-]", "", raw.strip())[:64] or "dev"


@app.route("/generate", methods=["POST"])
def generate():
    """一張照片進、三張貼圖出。

    任何一步失敗都回 200 + {ok: false, fallbackColors}，而不是 5xx ——
    對現場而言「這個人用預設外觀進場」是正常流程的一支，不是伺服器錯誤。
    """
    try:
        return _generate()
    except Exception as e:
        # 沒有這層，任何未預期的例外（CV 逾時、MediaPipe 拋錯）都會變成
        # Flask 的 HTML 500，手機端解不出 JSON 就只能顯示「連不上」，
        # 而不是照契約退回捏臉。
        print(f"[vision] /generate 未預期失敗：{e!r}", file=sys.stderr)
        return jsonify({"ok": False, "error": "internal_error",
                        "fallbackColors": DEFAULT_COLORS})


def _generate():
    started = time.perf_counter()
    payload = request.get_json(silent=True) or {}
    img_str = payload.get("image")
    # 一個 id 同時當帳本的 request_id 與貼圖目錄名，之後要從大螢幕上的某個
    # 角色回頭查它花了多少 token、重試過幾次，不必再對照兩張表。
    request_id = uuid.uuid4().hex
    if not img_str:
        return jsonify({"ok": False, "error": "no_image", "fallbackColors": DEFAULT_COLORS})
    if cv2 is None:
        return jsonify({"ok": False, "error": "opencv_missing", "fallbackColors": DEFAULT_COLORS})

    # 先確認影像解得開，再送外部 API。
    # 反過來做的話，任何解不開的圖都會先排入兩個 VLM 呼叫，然後函式立刻回傳，
    # 留下兩個沒人收割的工作佔住 executor（只有四個 worker）——
    # 幾個壞掉的請求就足以讓正常的生成排隊到逾時，還要付外部 API 的錢。
    frame, decode_err = decode_frame(img_str)
    if frame is None:
        return jsonify({"ok": False, "error": f"decode_failed: {decode_err}",
                        "fallbackColors": DEFAULT_COLORS})

    # VLM 預設關閉（FULL_MODE_VLM_ENABLED）。生圖模型本來就收到原始照片，
    # 這兩次呼叫是重複的視覺分析 —— 而 Gemini 免費方案是「每個模型每天 20 次
    # 請求」，一位參與者就吃掉 2 次，等於一天只夠 10 個人，之後全數降級。
    #
    # 開著的時候 VLM 不需要等 CV，兩邊同時發車。
    if config.FULL_MODE_VLM_ENABLED:
        fut_outfit = _executor.submit(
            _gemini_breaker.call, _raise_on_failure, analyze_outfit, img_str,
            fallback={"ok": False, "error": "circuit_open"},
        )
        fut_face_vlm = _executor.submit(
            _gemini_breaker.call, _raise_on_failure, analyze_face, img_str,
            fallback={"ok": False, "error": "circuit_open"},
        )
    else:
        fut_outfit = fut_face_vlm = None

    rgb_full = cv2.cvtColor(frame, cv2.COLOR_BGR2RGB)
    fut_cv = _executor.submit(get_clothing_features, frame, max_width=480)
    fut_face_cv = _executor.submit(get_face_features, frame, max_width=480)
    # CV 失敗不該讓整個請求失敗：body_poly 抓不到時下面會退回中央預設框，
    # 顏色抓不到時退回預設色，人仍然進得了場。
    try:
        cv_result = fut_cv.result(timeout=30) or {}
    except Exception as e:
        print(f"[vision] 服裝特徵擷取失敗：{e!r}", file=sys.stderr)
        cv_result = {}
    try:
        face_cv_result = fut_face_cv.result(timeout=30) or {}
    except Exception as e:
        print(f"[vision] 臉部特徵擷取失敗：{e!r}", file=sys.stderr)
        face_cv_result = {}

    cv_ms = int((time.perf_counter() - started) * 1000.0)
    # get_clothing_features 早就把這些算出來了，只是原本全部丟掉。
    # regions 會被送進生成 prompt，其餘進帳本 —— 事後要解釋「為什麼這張很糟」
    # 靠的就是這幾個欄位。
    regions = cv_result.get("regions") if isinstance(cv_result, dict) else None
    height_class = cv_result.get("height_class") if isinstance(cv_result, dict) else None
    height_ratio = cv_result.get("height_ratio") if isinstance(cv_result, dict) else None
    height_valid = cv_result.get("height_measurement_valid") if isinstance(cv_result, dict) else None

    # 預覽期間跨影格量到的身高比單張快門的估計可信得多 —— 那是連續數幀落在
    # 同一範圍才成立的值。拿不到就退回這張影格自己的量測。
    session_id = payload.get("sessionId")
    if _PREVIEW and isinstance(session_id, str) and re.fullmatch(r"[0-9a-f]{32}", session_id):
        live = _sessions.get(session_id)
        if live.get("trusted_height_class"):
            height_class = live["trusted_height_class"]
            height_ratio = live.get("trusted_height_ratio", height_ratio)
            height_valid = True
        _sessions.drop(session_id)   # 拍完就結束，不留著佔記憶體

    # 參與者在拍照頁選的風格優先；沒選、或送來一個沒註冊的字串，就退回活動
    # 層級的 CHARACTER_STYLE。這裡刻意不因為風格字串有問題而讓請求失敗 ——
    # 現場的原則是掃描失敗一律降級，不擋人進場。
    style_id = resolve_style_id(payload.get("styleId"))
    # 拍照還是從圖庫選的：手機會帶 source；沒帶的舊版手機當成拍照
    # 參與者看過角色覺得怪、要求用同一張照片重畫：帶著原因（avatar_quality.REDRAW_CORRECTIONS）
    issue = payload.get("issue")
    issue_note = correction_for_issue(issue)
    source_type = "upload" if payload.get("source") == "upload" else "camera"
    _history_call(start_run, request_id, mode="full_character", style_id=style_id,
                  source_type=source_type, experiment_id=session_name())
    _history_call(save_input_photo, request_id, img_str)

    body_poly: Optional[np.ndarray] = None
    if cv_result.get("ok") and len(cv_result.get("body_poly") or []) >= 3:
        try:
            body_poly = np.array(cv_result["body_poly"], dtype=np.float32)
        except Exception:
            body_poly = None
    if body_poly is None:
        # 人像特寫或半身照常常抓不到骨架。用中央預設框仍能生出可用的人偶，
        # 比直接讓參與者失敗好。
        body_poly = np.array(
            [[0.25, 0.10], [0.75, 0.10], [0.75, 0.90], [0.25, 0.90]], dtype=np.float32
        )

    vlm_outfit = _vlm_result(fut_outfit, "服裝")
    vlm_face = _vlm_result(fut_face_vlm, "臉部")
    outfit_data = build_outfit_data(vlm_outfit, cv_result)
    face_data = build_face_data(face_cv_result, vlm_face)
    fallback_colors = _sampled_colors(cv_result, face_cv_result)

    vlm_ms = int((time.perf_counter() - started) * 1000.0) - cv_ms

    def _fail(error: str, *, stage: str, guidance: str = "",
              validation: Optional[Dict[str, Any]] = None, retries: int = 0,
              generation_ms: Optional[int] = None):
        _history_call(
            finish_run, request_id, status="failed", stage=stage,
            height_class=height_class, duration_ms=int((time.perf_counter() - started) * 1000.0),
            cv_ms=cv_ms, vlm_ms=vlm_ms, generation_ms=generation_ms, retry_count=retries,
            validation=validation, error_code=error, guidance=guidance or None,
            height_ratio=height_ratio, height_measurement_valid=height_valid,
        )
        body = {"ok": False, "error": error, "fallbackColors": fallback_colors}
        # 帶上重拍理由，讓手機端能說明「為什麼」而不是只丟一句生成失敗。
        # 沒有它，參與者唯一能做的就是再拍一張一模一樣的照片。
        if guidance:
            body["guidance"] = guidance
        return jsonify(body)

    if generate_full_character_png is None:
        return _fail("imagegen_unavailable", stage="generation")

    generation_start = time.perf_counter()
    deadline = started + _GENERATE_BUDGET_S

    def _attempt(correction: Optional[str]) -> Dict[str, Any]:
        # 熔斷器的 max_retries=0：它預設會自動重試一次，而這是整套系統唯一會花錢的
        # 呼叫 —— 失敗時多付一次錢，且那次重試不帶修正指令。自動重試只限上游在門口
        # 就拒絕、不收費的那幾種（_RETRYABLE）；要不要重生由下方的驗證結果決定。
        out = _imagegen_with_backup(
            (rgb_full, body_poly, face_data, outfit_data, True, regions, style_id, correction),
            deadline,
        )
        if isinstance(out, dict) and out.get("body_png"):
            out = dict(out)
            if issue_note and issue == "body" and getattr(get_style(style_id), "turnaround", False):
                _slim_views(out)
            out["body_png"] = add_transparent_margin(out["body_png"])
            for part in VIEW_PARTS:
                if out.get(f"{part}_png"):
                    out[f"{part}_png"] = add_transparent_margin(out[f"{part}_png"])
        return out if isinstance(out, dict) else {"ok": False, "error": "generation_failed"}

    def _validate(out: Dict[str, Any]) -> Dict[str, Any]:
        if not out.get("ok"):
            return {"passed": False, "errors": [out.get("error", "generation_failed")], "warnings": []}
        return validate_avatar_png(
            out.get("body_png"),
            max_aspect=getattr(get_style(style_id), "max_aspect", None),
            upper_rgb=(cv_result.get("upper") or {}).get("rgb"),
            lower_rgb=(cv_result.get("lower") or {}).get("rgb"),
        )

    try:
        # VISION_ 前綴：這條政策只屬於整合版。2D 備援版讀的是
        # GENERATION_MAX_RETRIES，且它的測試把「失敗時只花一次生圖錢」
        # 當成成本政策在守，兩者不該互相牽動。
        max_retries = max(0, min(1, int(
            os.environ.get("VISION_GENERATION_MAX_RETRIES")
            or os.environ.get("GENERATION_MAX_RETRIES", "0")
        )))
    except ValueError:
        max_retries = 0

    retries = 0
    gen = _attempt(issue_note or None)
    validation = _validate(gen)
    _history_call(record_attempt, request_id, phase="full_character",
                  attempt_index=0, result=gen, validation=validation)

    if (max_retries and gen.get("ok") and not validation.get("passed")
            and time.perf_counter() + _MIN_CALL_BUDGET_S < deadline):
        # 重生時帶上修正指令 —— 缺腿就要求雙腿雙腳完整，出框就要求置中留白。
        # 不帶指令的重試等於再擲一次同樣的骰子。
        retries = 1
        gen = _attempt(" ".join(filter(None, [issue_note, correction_for_validation(validation)])))
        validation = _validate(gen)
        _history_call(record_attempt, request_id, phase="full_character",
                      attempt_index=1, result=gen, validation=validation)

    generation_ms = int((time.perf_counter() - generation_start) * 1000.0)

    if not (gen.get("ok") and gen.get("body_png")):
        return _fail(gen.get("error", "generation_failed"), stage="generation",
                     validation=validation, retries=retries, generation_ms=generation_ms)

    if not validation.get("passed"):
        return _fail("validation_failed", stage="validation",
                     guidance=guidance_for_validation(validation),
                     validation=validation, retries=retries, generation_ms=generation_ms)

    try:
        result = slice_character(gen["body_png"], ASSET_DIR, request_id)
    except Exception as e:
        return _fail(f"slice_failed: {e}", stage="slice",
                     validation=validation, retries=retries, generation_ms=generation_ms)

    # 三視圖的側面與背面（像素風）。選用：存不成功就少一面，角色照樣進場 ——
    # 大螢幕往側面、背面走時退回正面，不值得為此讓整個人生成失敗。
    for part in VIEW_PARTS:
        png = gen.get(f"{part}_png")
        if not png:
            continue
        try:
            result["textures"][part] = save_view(png, ASSET_DIR, request_id, part)
        except Exception as e:
            print(f"[service] {part} view not saved: {e}")
    if gen.get("turnaround_figures") is not None:
        result["turnaroundFigures"] = gen["turnaround_figures"]

    result["elapsedMs"] = round((time.perf_counter() - started) * 1000.0, 1)
    # 回報實際採用的風格，而不是讓手機端假設它送出去的那個一定成立 ——
    # resolve_style_id 會靜默退回預設，沒有這個欄位就看不出退回發生過。
    result["styleId"] = style_id
    if gen.get("backup_model"):
        # 現場要知道今天有幾個人是備援模型生的：畫風若有落差，是它，不是那台電腦
        result["backupModel"] = gen["backup_model"]
    _history_call(
        finish_run, request_id, status="ok", stage="base",
        height_class=height_class, duration_ms=int((time.perf_counter() - started) * 1000.0),
        cv_ms=cv_ms, vlm_ms=vlm_ms, generation_ms=generation_ms, retry_count=retries,
        validation=validation, output_png=gen["body_png"],
        # 帳本留下「這一張是因為什麼被要求重畫」，事後才知道哪一種問題最多
        guidance=f"redraw:{issue}" if issue_note else None,
        height_ratio=height_ratio, height_measurement_valid=height_valid,
    )
    return jsonify(result)


# ── 素體換裝（生圖 API 不能用時的退路） ──────────────────────────────
#
# 不叫任何外部 API：用預先畫好的部件在本機組角色（backend/dressup.py）。
# 組出來的三視圖跟生成的走同一條存檔路徑，場上看起來是同一種角色。
# 生成服務本身也掛了的話這裡也不通 —— 手機端那時退回捏臉。

_DRESSUP_PREVIEW_HEIGHT = 360   # 換裝頁的即時預覽：手機上約一半螢幕高，夠看清楚臉


def _dressup_views(payload: Dict[str, Any], only_front: bool = False):
    import base64
    import io

    import dressup
    from garment_gen import _remove_white_background
    from PIL import Image
    from turnaround import split_turnaround

    # 男生／女生素體。舊版手機不送這個欄位 → 第一個素體（男生），行為跟以前一樣
    base_id = dressup.clean_base(payload.get("base"))
    sel, col = dressup.clean_request(payload.get("selection"), payload.get("colors"), base_id)
    if only_front:
        # 預覽：素體的位置固定，只組正面那一塊，不必切三視圖
        img, holes = dressup.compose_front(sel, col, base_id=base_id)
        rgb = np.asarray(img)
        # 背景（連到圖邊的白）與被圍住、擦掉的地方挖成透明。不用 _remove_white_background：
        # 它會把圖裁到剛好包住內容，預覽就會隨穿搭改變大小與位置。這裡改裁固定的取景框
        alpha = np.where(dressup._outside(rgb) | holes, 0, 255).astype(np.uint8)
        x0, y0, x1, y1 = dressup.preview_frame(base_id)
        rgba = np.dstack([rgb, alpha])[y0:y1, x0:x1]
        buf = io.BytesIO()
        Image.fromarray(rgba, "RGBA").save(buf, "PNG")
        return {"front": base64.b64encode(buf.getvalue()).decode("ascii")}, sel, col, None
    sheet, holes = dressup.compose(sel, col, base_id=base_id, with_holes=True)
    buf = io.BytesIO()
    sheet.save(buf, "PNG")
    lefts: list = []
    views, count = split_turnaround(base64.b64encode(buf.getvalue()).decode("ascii"), holes=holes, lefts=lefts)
    if not views or count != 3:
        raise RuntimeError(f"dressup sheet split into {count} figures")
    out = {name: _remove_white_background(views[name], shield_mask=None) for name in views}
    # 擺手用的手臂範圍要對到每一面的外框（大螢幕把外框切成格子）。外框直接在整張圖上
    # 量：去背會把圖裁小，裁掉多少不知道，換不回整張圖的座標
    boxes = dressup.figure_boxes(sheet, holes, lefts)
    try:
        arms = dressup.arm_cells(sel, base_id, boxes)
    except Exception as e:   # 手臂範圍只是加分：算不出來就讓大螢幕照舊從圖上找
        print(f"[vision] 換裝手臂範圍算不出來：{e!r}", file=sys.stderr)
        arms = None
    return out, sel, col, arms


@app.route("/dressup/catalog", methods=["GET"])
def dressup_catalog():
    try:
        import dressup
        return jsonify({"ok": True, **dressup.catalog()})
    except Exception as e:
        print(f"[vision] 換裝選單讀不到：{e!r}", file=sys.stderr)
        return jsonify({"ok": False, "error": "dressup_unavailable"})


@app.route("/dressup", methods=["POST"])
def dressup_character():
    """選好的髮型、衣服、顏色進，角色出（與 /generate 同一種回應）。preview=true 時只回正面縮圖。"""
    payload = request.get_json(silent=True) or {}
    started = time.perf_counter()
    try:
        views, sel, col, arms = _dressup_views(payload, only_front=bool(payload.get("preview")))
    except Exception as e:
        print(f"[vision] 換裝組圖失敗：{e!r}", file=sys.stderr)
        return jsonify({"ok": False, "error": "dressup_failed", "fallbackColors": DEFAULT_COLORS})

    if payload.get("preview"):
        import base64
        import io

        from PIL import Image

        front = Image.open(io.BytesIO(base64.b64decode(views["front"]))).convert("RGBA")
        scale = _DRESSUP_PREVIEW_HEIGHT / front.height
        front = front.resize((max(1, round(front.width * scale)), _DRESSUP_PREVIEW_HEIGHT), Image.NEAREST)
        buf = io.BytesIO()
        front.save(buf, "PNG")
        return jsonify({"ok": True, "previewPng": "data:image/png;base64,"
                        + base64.b64encode(buf.getvalue()).decode("ascii")})

    request_id = uuid.uuid4().hex
    _history_call(start_run, request_id, mode="dressup", style_id="pixel",
                  source_type="dressup", experiment_id=session_name())
    try:
        result = slice_character(add_transparent_margin(views["front"]), ASSET_DIR, request_id)
        for part in VIEW_PARTS:
            if views.get(part):
                result["textures"][part] = save_view(add_transparent_margin(views[part]), ASSET_DIR, request_id, part)
        # 衣服顏色直接用選的，不從圖上取樣：接近膚色的衣服會被當成皮膚排掉（見 dressup.outfit_colors）。
        # colors.json 一起蓋掉，匯出與 NPC、匯入台讀到的才是同一組
        import dressup
        result["fallbackColors"] = dressup.outfit_colors(sel, col)
        result["outfitColors"] = dressup.outfit_palette(sel, col)
        with open(os.path.join(ASSET_DIR, request_id, "colors.json"), "w", encoding="utf-8") as f:
            json.dump({**result["fallbackColors"], "outfit": result["outfitColors"]}, f, ensure_ascii=False)
        if arms:
            # 跟貼圖放在同一個資料夾；大螢幕從側面貼圖的網址推得到（不必改傳輸格式）
            with open(os.path.join(ASSET_DIR, request_id, "arms.json"), "w", encoding="utf-8") as f:
                json.dump(arms, f, separators=(",", ":"))
    except Exception as e:
        _history_call(finish_run, request_id, status="failed", stage="slice", height_class=None,
                      duration_ms=int((time.perf_counter() - started) * 1000.0), cv_ms=None, vlm_ms=None,
                      generation_ms=None, retry_count=0, error_code=f"slice_failed: {e}")
        return jsonify({"ok": False, "error": "dressup_failed", "fallbackColors": DEFAULT_COLORS})
    result["styleId"] = "pixel"
    result["source"] = "dressup"
    result["elapsedMs"] = round((time.perf_counter() - started) * 1000.0, 1)
    _history_call(finish_run, request_id, status="ok", stage="base", height_class=None,
                  duration_ms=int((time.perf_counter() - started) * 1000.0), cv_ms=None, vlm_ms=None,
                  generation_ms=None, retry_count=0, output_png=views["front"])
    return jsonify(result)


# ── 主辦端歷史紀錄（原始照片、生成結果、token、花費、使用模型） ──────────
#
# 資料本身早就在寫（generation_history 由上面的 _history_call 每次生成都
# 記一筆），這裡只是把既有的帳本開放讀取。端點形狀刻意與 app.py（2D 備援版）
# 的 /api/dev/* 一致，讓兩套系統共用同一份 generation_history 邏輯與前端寫法，
# 不必為整合版另外發明一套查詢介面。
#
# 這個服務只綁 127.0.0.1，本檔其餘端點也都沒有存取控制 —— 對外的存取控制
# 由 server/index.js 的代理層負責（比對主辦端通行密鑰），不是這裡的責任。
def _with_output_url(item: Dict[str, Any]) -> Dict[str, Any]:
    result = dict(item)
    result["output_url"] = (
        f"/api/dev/outputs/{result['output_path']}" if result.get("output_path") else None
    )
    result["input_url"] = (
        f"/api/dev/inputs/{result['input_path']}" if result.get("input_path") else None
    )
    return result


@app.route("/api/dev/generations", methods=["GET"])
def dev_generation_list():
    limit = request.args.get("limit", 100, type=int)
    offset = request.args.get("offset", 0, type=int)
    return jsonify({"items": [_with_output_url(item) for item in list_runs(limit=limit, offset=offset)]})


@app.route("/api/dev/generations/<request_id>", methods=["GET"])
def dev_generation_detail(request_id):
    item = get_run(request_id)
    if item is None:
        return jsonify({"error": "not_found"}), 404
    for attempt in item.get("attempts") or []:
        attempt["output_url"] = (
            f"/api/dev/outputs/{attempt['output_path']}" if attempt.get("output_path") else None
        )
    return jsonify(_with_output_url(item))


@app.route("/api/dev/summary", methods=["GET"])
def dev_generation_summary():
    return jsonify(get_summary())


# ── 匯出角色（主辦端「角色生成紀錄」的匯出按鈕，見 character_export.py） ──
#
# request_id 就是貼圖目錄名（slice_character 以它當 asset_id），
# 所以生成紀錄的每一筆成功紀錄都對得到 public/assets/gen/<request_id>/。
_EXPORT_STATUS = {"invalid_asset_id": 400, "asset_not_found": 404, "asset_incomplete": 404}


def _export_error(e: ExportError):
    return jsonify({"ok": False, "error": e.code, "message": str(e)}), _EXPORT_STATUS.get(e.code, 500)


@app.route("/api/dev/characters/<request_id>/image", methods=["GET"])
def dev_character_image(request_id):
    try:
        data = image_png(ASSET_DIR, request_id)
    except ExportError as e:
        return _export_error(e)
    return Response(data, mimetype="image/png", headers={
        "Content-Disposition": f'attachment; filename="character-{request_id[:8]}.png"',
    })


@app.route("/api/dev/characters/<request_id>/bundle", methods=["GET"])
def dev_character_bundle(request_id):
    try:
        bundle = build_bundle(ASSET_DIR, request_id, get_run(request_id))
    except ExportError as e:
        return _export_error(e)
    response = jsonify(bundle)
    response.headers["Content-Disposition"] = (
        f'attachment; filename="character-{request_id[:8]}.persona.json"'
    )
    return response


@app.route("/api/dev/outputs/<path:filename>", methods=["GET"])
def dev_generation_output(filename):
    return send_from_directory(str(output_directory()), filename)


@app.route("/api/dev/inputs/<path:filename>", methods=["GET"])
def dev_generation_input(filename):
    return send_from_directory(str(input_directory()), filename)


if __name__ == "__main__":
    os.makedirs(ASSET_DIR, exist_ok=True)
    # 刻意避開 5001：start.sh 會把 2D 備援版的 app.py 起在那個埠，
    # 同時跑兩者時會直接衝突。
    port = int(os.environ.get("VISION_PORT") or 5055)
    # 只綁 127.0.0.1：對外一律由 Node 端統一出口（同源，順帶避開 HTTPS
    # 混合內容），本服務不需要、也不應該直接暴露在場館網路上。
    print(f"[vision] 角色資產生成服務 http://127.0.0.1:{port}  貼圖輸出 → {ASSET_DIR}")
    app.run(host="127.0.0.1", port=port, debug=False, threaded=True)
