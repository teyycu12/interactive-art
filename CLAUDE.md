# 數位轉譯角色空間互動系統 - Claude Code 專案說明

將實體穿著透過視覺識別數位化、轉譯為插畫角色，在公共空間中以群體演算法生成
集體共創視覺圖。已與 PixelAir（Node.js 互動層）整合為單一展場作品。
依 v4.0 計畫書：**PixelAir 為主幹**，CV/VLM/生圖管線退為角色資產生成服務。

**校內實測期限：2026/9/30**

## 系統組成

| 層 | 位置 |
|---|---|
| 互動層 | `server/`（Node.js + ws）——α 仲裁共治、任務、配對、問答、計分、社交圖譜 |
| 前端 | `public/`（controller / screen / host） |
| 生成服務 | `backend/service.py`（Flask，只綁 127.0.0.1:5055） |
| 啟動 | `bash start.sh` |

2D 備援版（`backend/app.py`、`frontend/`、`swarm_logic.py`、`start-2d.sh`）已於
2026-09-10 整套移除，只保留在 git 歷史裡。生成管線（CV／VLM／生圖／切片）不受影響，
它們由 `backend/service.py` 使用。

## 技術架構

| 層級 | 技術 | 職責 |
|------|------|------|
| 感知層 | Python + MediaPipe / OpenCV | 服裝色調、輪廓、姿勢提取 |
| 生成層 | Python + Gemini / 生圖 API | 去背人偶圖生成、切片成三張貼圖 |
| 互動層 | Node.js + ws | α 仲裁共治、任務、配對、問答、計分、社交圖譜 |
| 渲染層 | Three.js 3D 場景 + Canvas2D 角色圖層 | 角色與場景呈現 |
| 輸出層 | Python + Pillow | 大合照生成、QR Code |

## 快速啟動

```bash
npm install && pip install -r requirements.txt requirements-dev.txt
bash start.sh          # 生成服務 :5055 + 互動層 :3000（偵測到 certs/ 自動走 HTTPS）
npm test               # Node 859      npm run test:e2e   # 端對端 347
pytest backend/        # Python 624
```

完整指令（壓測機器人、切片驗證、憑證產生、關閉服務）見
[docs/notes/COMMANDS.md](docs/notes/COMMANDS.md) 與
[docs/notes/LOCAL-PREVIEW.md](docs/notes/LOCAL-PREVIEW.md)。

## 開發規範

- **Python** snake_case，回傳統一 JSON；**JavaScript** 類別用 PascalCase
- **Socket 事件**動詞_名詞（`update_positions`、`new_character`）

## 動手之前：先讀對應的那一份

這個專案有大量「不這樣做會出事，但不會報錯」的耦合與取捨。踩過的坑都記在
`docs/notes/`，**改到相關程式碼之前先讀該檔**，多數條目附了「不這樣做會怎樣」。

| 你要動的東西 | 先讀 |
|---|---|
| 專案佈局、某個檔案放哪 | [STRUCTURE.md](docs/notes/STRUCTURE.md) |
| Boids、M1–M3 里程碑 | [CONVENTIONS.md](docs/notes/CONVENTIONS.md) |
| 風格、VLM、切片、貼圖、手機同步 | [GENERATION.md](docs/notes/GENERATION.md) |
| 場館網路、TLS 憑證、生成耗時、震動 | [FIELD-OPS.md](docs/notes/FIELD-OPS.md) |
| `server/`、測試、`IDLE_MOTION`、人數上限 | [SERVER-AND-TESTS.md](docs/notes/SERVER-AND-TESTS.md) |
| 尋寶、COLOR_HUNT、分區、任何新玩法 | [INTERACTION-DESIGN.md](docs/notes/INTERACTION-DESIGN.md) |
| 顏色、對比、按鈕尺寸、`style.css` | [UI-STYLING.md](docs/notes/UI-STYLING.md) |

其中三條最常被違反、後果也最貴：

1. **切片比例是跨語言耦合** —— `backend/slicer.py` 的 `CUTS` 與
   `shared/avatars.js` 的 `CV_CUTS` 必須完全一致，對不上時角色會脖子錯位或
   腿被壓扁，**而且兩邊都不會報錯**。
2. **前端相依一律由 node_modules 直出，不走 CDN** —— 展場網路不通時整個 3D
   背景會消失，而那是**本機永遠測不出來的故障**。
3. **新增玩法先問：通關路徑上有沒有一步必須跟另一個人講話？** 沒有的話，
   再好玩都會讓現場更安靜（普通尋寶已據此否決，見 INTERACTION-DESIGN）。

**掃描失敗一律降級，不擋人進場**：相機權限被拒、非安全情境、照片不行時停在失敗頁
（重拍、從相簿選、自己換裝）；生成本身掛了（額度、上游）直接帶去**素體換裝**。
舊的 token 捏臉 2026-10-18 依使用者決定從手機拿掉了 —— 換裝靠生成服務組角色，
所以**生成服務一定要開著**（`npm run doctor` 會檢查）；伺服器仍接受 token 外觀（壓測機器人用）。

**主辦端密鑰**：主持電腦本機（`localhost`）開的控制台自動登入（`server/localHost.js`），
其他裝置要密鑰或掃控制台「用手機當遙控器」的 QR（`#key=`）。改 `localHost.js` 前先讀檔頭：
ngrok 的連線也來自 127.0.0.1，只看位址的話外網的人直接進控制台。給主持人的說明在
[docs/主持人操作手冊.md](docs/主持人操作手冊.md)（Windows 雙擊 `啟動 PixelAir.cmd`）。

**手機端雙語**（中／EN，第一頁右上角）：翻譯層 `public/controller/i18n.js` 盯著 DOM 查
`i18n-en.js` 換字，`app.js` 照舊寫中文。**新增手機端的字要補英文**，規則見
[UI-STYLING.md](docs/notes/UI-STYLING.md)「手機端雙語」。

其他文件：[docs/SCENE-CONTRACT.md](docs/SCENE-CONTRACT.md)（外部場景接入角色的約束）、
[docs/INTERFACES.md](docs/INTERFACES.md)（事件與 payload 規格）、
[docs/PRD.md](docs/PRD.md)、[docs/TECHNICAL_ARCHITECTURE.md](docs/TECHNICAL_ARCHITECTURE.md)。
