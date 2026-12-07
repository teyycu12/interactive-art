# 伺服器結構與測試

> 由 [CLAUDE.md](../../CLAUDE.md) 拆出。這裡是踩過的坑與當初的取捨理由 ——
> 動到相關程式碼之前先讀，多數條目都附了「不這樣做會怎樣」。

### 連線角色不可中途轉換

`CLIENT_JOIN` / `SCREEN_HELLO` / `HOST_AUTH` 三者互斥，已在 `server/index.js`
加上守衛。拿掉任何一個都會讓 agent 的 `disconnectedAt` 永遠是 null，
`AGENT_TTL` 不回收，反覆操作即可耗盡 `MAX_AGENTS` 上限。端對端測試有回歸防護。

### e2e 的三個間歇性失敗（都是測試的錯，不是伺服器）

`scripts/e2e.mjs` 曾約每四次就失敗一次，而三個原因**全都在測試這一側** ——
伺服器行為自始至終是對的。這類「本機偶爾紅、重跑就綠」最容易被當成環境問題
而長期忽略，實際上每一個都指向測試沒把前置條件講清楚。

**1. EPIPE 讓整個行程崩潰（`引導端點擋下過大的影格`）**

伺服器對超過上限的 body 會在讀到一半時 `req.destroy()` 切線（這是對的，
不能為了讓客戶端寫完而先收下 2MB）。但客戶端此時還在寫，那個 write 收到
EPIPE —— 而且是在 **socket** 上觸發，不是 request 物件，`req.on('error')`
接不到，未處理的 'error' 事件直接帶走整個 e2e 行程。

單獨用 curl 連打 20 次全部正確回 `frame_too_large`，所以壞的是客戶端。
`sendPost()` 現在會 `req.on('socket', s => s.on('error', () => {}))`。

**2. 殘留角色搶先找到寶藏（一次四條同時失敗）**

前面的安全性測試留下的角色（實測兇手叫「攻擊者」）**關掉 socket 不等於離場**
—— 賓客關分頁角色仍留 `AGENT_TTL_MS`＝45 秒，遠長於整套 e2e。
而 `treasure.check()` 掃的是場上**所有**非先知角色，不管有沒有連線。
藏寶點隨機落在它附近時，它會在阿賓走到之前就「找到」寶藏。

修法是在開始尋寶前用 `HOST_KICK` 明確清場，**不是**把 TTL 調短或讓尋寶
忽略離線角色 —— 後者會改掉現場真正想要的行為（角色留在場上是刻意設計）。

**3. 走路預算寫死，等於在擲骰子（`未踩中`）**

原本寫死 120 圈 × 40ms＝4.8 秒，而 `MAX_SPEED` 是 190 px/s，最遠只走得了
約 912px；但藏寶點是在整個舞台（2596×1080，對角線約 2810px）裡隨機挑的。
藏寶點落在對角就必然失敗。現在依起始距離估算再乘 3 倍餘裕
（繞道具、α 爬升、對齊誤差都會讓實際路徑長於直線）。

**另外**：`藏寶座標不會外洩給手機` 那條要排除 `TREASURE_FOUND` ——
本輪結束後公布座標是刻意的（見 INTERACTION-DESIGN.md「中止尋寶不公布座標，找到才公布」），
少了排除會在阿賓踩中得夠快時把**正確行為**判成外洩。

改動這一帶時請至少連跑 10 次 `npm run test:e2e` 再下結論，
單次綠燈對這種機率性失敗沒有意義。

## 主辦端的面板狀態只由事件驅動，HOST_STATE 補不了

2026-08-29 修掉現場回報的「尋寶進行中，中止本輪按下去沒反應」。

實際上按鈕**根本不在畫面上**。`hostState()` 不含尋寶，而 `host.js` 的
`renderTreasure()` 只有 `TREASURE_START` / `FOUND` / `ENDED` 三個事件會呼叫。
主辦端中途重整或斷線重連時，只收得到 `HOST_WELCOME` + `HOST_STATE`，
於是 `#treasure-live` 一直是 `hidden`、`#treasure-idle` 一直開著 ——
畫面停在「開始尋寶」，而伺服器那輪其實還在跑。看起來就像按鈕壞了。

**手機端早就有補送**（`sendTreasureCatchUp()`，入場與重連兩條路徑都呼叫），
主辦端沒有，純粹是漏的。修法是在 `HOST_AUTH` 通過後比照補送，
且**要帶座標** —— 主辦端與大螢幕同屬「公開畫面」，不在參與者手上。

推廣一下：**主辦端任何只由事件驅動的面板，都要在 `HOST_AUTH` 補送一次**，
否則重整就會失去對那個功能的控制權。展場上主辦端重整頁面是家常便飯。
e2e 已釘住這條（`主辦端重連後補送進行中的尋寶`）。

## 活動設定與大螢幕控制都由伺服器保存，不放在大螢幕或主辦端的瀏覽器裡

2026-10-08 起，主辦端認證後要先過「活動設定」（選一個場景＋活動名稱）才進得了控制台；
大螢幕右上角的光線／清除效果／儲存畫面按鈕與 `1–3`／`R`／`D` 快捷鍵全部移除，
改由主辦端的「大螢幕」面板送 `HOST_SCREEN_CMD`。

- **活動名稱落地進快照**（`event`）。活動中途重開伺服器時，
  主辦端不能被趕回設定頁，投影的標題也不能自己跳回場景名。
- **主辦端只留「清除效果」與「儲存畫面」**。光線與重置視角已拿掉（光線現場用不到；
  重置視角只對已停用的 3D 客廳有意義）。除錯視圖移到「系統」分頁 —— 打開後全場都看得到，
  和現場常按的按鈕擺在一起太容易誤按。除錯視圖不落地，伺服器重開後自動關閉。
- **主辦端靠 `HOST_AUTH` 補送的 `STAGE_EVENT` 決定先進設定頁還是控制台**，
  所以它必須排在 `STAGE_THEME` 之後送（設定頁要用目前主題預選場景卡）。
  同上一節的原則：只由事件驅動的面板，都要在認證時補送一次。
- **場景與名稱一起驗證、一起生效**。名稱不合格時場景也不能先換過去 ——
  否則主辦端看到錯誤、以為什麼都沒變，大螢幕其實已經換了場景。
- **「儲存畫面」走合照同一條 `/api/screen-capture`**，再把圖回傳給按下按鈕的主辦端下載。
  原本是在投影電腦上直接下載，檔案留在投影機那台電腦裡，主辦者拿不到。
- 節目單不再提供「切換場景」步驟（一場活動一個場景）；`HOST_SET_THEME` 伺服器端仍保留，
  舊節目單裡存著的切換步驟照樣能跑。

e2e 已釘住：未設定時補送 `event: null`、不合格設定整份不生效、重連與重開後接回名稱、已移除的指令不再有作用。

## 活動列表：好幾場活動，一次開啟一場（2026-10-29，`server/sessions.js`）

主持人可以事先建好好幾場活動，每場的參與者、積分、任務、問答、文字雲、身分目錄、配分、
進場問卷各存一份，不會混在一起。主辦端登入後先停在「活動列表」，選好再進控制台。

- **存檔**：`data/sessions/<活動 id>.json`（格式跟原本的 `data/state.json` 一樣）＋
  `data/sessions/active.json`（目前開啟的那場）。原本的 `data/state.json` 第一次啟動時轉成第一場，
  **原檔不刪、伺服器也不再寫它**，留作備份。主辦端密鑰全伺服器一組，切換活動不換。
- **一次只開啟一場**（大螢幕只有一個）。切換時（`switchEvent`）：先把目前這場完整存檔 →
  場上的手機與候補收到 `CLIENT_REJECT`（`kind: 'event_switched'`）回進場畫面，**連線不關、
  也不自動進新的那場**（否則前一場的人會出現在下一場的名單上）→ 每場各自的物件整組換新再套快照 →
  大螢幕與主辦端的連線關掉（4001），讓它們重連拿完整狀態（補送邏輯只有一套）。
- **新增「每場一份」的狀態時**：宣告用 `let`、在 `freshEventState()` 換新、在
  `applyEventSnapshot()` 還原、在 `snapshotData()` 存檔。漏了任何一處，切換活動後
  上一場的東西會留在下一場，而且不會報錯。
  話題桌猜對方（`topicGuess`）也是每場一份。**NPC 例外**：設定與外型庫是整台機器的，切換時沿用同一個
  `NpcDirector`，只在 `freshEventState()` 把它的 `stage` 指到新場地；場景主題也要跟著 `setSceneTheme()`
  （在 `applyEventSnapshot()` 裡），否則體育館的避障會沿用上一場的場景。
- **主辦端本機的節目單、題庫、現場動態也分場**：localStorage 的鍵後面加活動 id；
  這一頁載入時屬於哪場記在 sessionStorage，伺服器說開啟中的是別場就重新載入頁面。
  舊版沒分場的鍵，第一次分場時搬給當時開啟的那一場。
- 開啟中的那場不能刪；大合照合成中不能切換。活動 id 只接受固定格式（會拿去組檔名）。
- **暫停／重新開始**（只對開啟中的那場，`HOST_PAUSE_EVENT`）：暫停時場上的手機與候補收到
  `CLIENT_REJECT`（`kind: 'event_paused'`）回進場畫面，之後的進場一律擋下；大螢幕蓋上「活動暫停中」
  （`STAGE_PAUSED`，大螢幕重連時一律補送一次，否則重連前的提示會一直蓋著）。資料都保留，
  重新開始後用原憑證進場接得回來。暫停狀態落地進快照；切換到別場時那場一律是開始狀態。
- 事件紀錄（`data/events/`）仍是同一個檔，但每一筆都帶 `event`（目前開啟的活動 id），
  切換時另寫 `event_close`／`event_open`。分場之前的舊紀錄沒有 `event`，屬於轉換來的那一場（快照標 `legacy: true`）。
- **參與名單（attendance）不再 12 小時過期**：已經分場存，這一份就是「這場參與過的人」。
  主辦端系統分頁的「所有參與過的角色」（`HOST_LIST_PARTICIPANTS`）把事件紀錄的 join、參與名單、
  身分目錄、場上、積分合在一起列；已經從名單過期的人靠事件紀錄找回名字與用的角色。
- **角色來源分拍照與圖庫**（2026-10-29）：手機在 `CLIENT_JOIN.entry` 報 `camera`／`upload`／`dressup`
  （存在 `pixelair.entry`，「回到場上」也報得對），`/api/generate` 帶 `source`，生成紀錄的
  `source_type` 也跟著分。之前的 join 只有 `photo`，分不出來，主辦端標「拍照／圖庫（舊紀錄）」。
  手機那份清單（`ENTRY_ROUTES_CV`）和伺服器的 `CV_ENTRY_ROUTES` 要一致，不認得的值一律記成 `photo`。

e2e 已釘住：建立後手機回進場畫面、主辦端重連、新活動是空的、甲場的憑證在第二場拿到新身分、
切回甲場認得回原本的身分、開啟中的不能刪、別場可以刪。

### AppConfig 的欄位凍結在 import 當下，測試不能用 mock.patch.dict 打它

`backend/config.py` 的 `AppConfig` 是 `@dataclass(frozen=True)`，每個欄位寫成
`X: str = _get_str("X", "預設")` —— 那是 **dataclass 的 field default**，
在 class 定義（即 import config）的當下就求值完畢並凍結。

因此下面這種寫法**測不到它想測的東西**，連 `clear=True` 都救不回來：

```python
with mock.patch.dict(os.environ, {"GENERATION_MODE": ""}, clear=True):
    self.assertEqual(AppConfig().GENERATION_MODE, "full_character")  # 讀到的是 import 當下的值
```

而 `config.py` 在 import 時就 `load_dotenv()`，所以它實際釘的是
**跑測試那台機器的 `.env`**。這支測試曾因本機 `.env` 留著已退役的
`GENERATION_MODE=body_sprite` 而失敗，CI 上因為沒有 `.env`、剛好落在
預設值，所以一直是綠的 —— 「本機紅、CI 綠」是這個坑的特徵。

要驗預設值請直接測 `_get_str()`（純函式，不受凍結影響），
預設值本身是否合法則另寫一支讀原始碼的測試。兩者都在
`backend/tests/test_config.py`，拿掉任一支就會漏掉一半。

**順帶**：`GENERATION_MODE` 的預設值必須是還在線上的模式。
`body_sprite` 與 `brick_ai_texture` 已退役，生成服務會在付費呼叫前
直接以 `mode_retired` 拒絕 —— 預設值落在那上面，等於沒設這個環境變數的人
一啟動就全部生成失敗，而錯誤訊息只會說「此生成模式已退役」。

### HTTP 層抽在 httplayer.js，依賴用注入的不要用 import

`server/index.js` 曾經是 2032 行，一個檔案同時管靜態資源、生成服務代理、
WebSocket 生命週期與 30Hz 主迴圈。靜態服務與代理那 540 行與場域狀態完全無關，
已抽到 `server/httplayer.js`（index.js 降到 1490 行）。

**`createHttpLayer()` 的依賴是參數注入，不是 import。** 這一點是刻意的：
若 httplayer.js 反過來 `import { stage } from './index.js'`，兩個檔案就成了
循環相依，抽出來的意義也沒了 —— 它之所以能獨立測試與閱讀，正是因為
方向是單向的（index.js → httplayer.js）。

唯一與互動層的接點是 `/api/screen-capture`（大螢幕把合照底圖 POST 回來），
以 `onScreenCapture` 回呼傳入，回傳 false 代表 requestId 認不得。

**踩過的坑**：`pendingCaptures` 必須定義在 `createHttpLayer()` 呼叫之前。
它原本跟 `requestScreenCapture()` 放在檔案後段，而 `const` 沒有變數提升 ——
放在後面的話啟動當下就 ReferenceError，且因為是模組載入期，
整個伺服器根本起不來。

### 閒置時角色漫遊（IDLE_MOTION，預設 'wander'）

沒有人操控時角色交給 Boids，**在場上漫遊**。由 `server/config.js` 的
`IDLE_MOTION` 控制，可用環境變數覆寫：

```bash
PIXELAIR_IDLE_MOTION=still npm start    # 放手就停在原地
```

**主持人也可以在現場切換**（2026-12-03）：主辦端「大螢幕 → 閒置漫遊：開／關」，存進快照。
環境變數只決定開機的預設值；`arbiter.js` 與 `boids.js` 每一拍讀的是 `config.js` 的 `idleMotion.mode`，
**不要再直接讀 `IDLE_MOTION` 常數**，不然按了開關也不會生效。中途切換不用額外處理：
關掉時餘弦煞停從當下速度慢慢停住；打開時 Boids 影子速度一直有在整合，直接接手。

| 值 | 行為 |
|---|---|
| `wander`（預設） | 原始設計：Boids 三力 + 漫遊擾動 |
| `still` | 完全靜止，只播 IDLE 待機 |
| `flock` | 保留三力但關掉漫遊擾動：有鄰居才動，孤身一人時停下 |

原始設計刻意讓閒置角色漫遊（`boids.js` 的 `wanderForce` 就是為此存在），
理由是「有人掛機時畫面不要死寂」；代價是參與者分不清畫面上的移動是自己
造成的還是系統自己在動。2026-10 曾為此改成 `still`，2026-12-03 依使用者決定
改回 `wander`。兩種取捨都成立，所以保留成參數而非寫死。

**三個踩過的坑**，測試都有回歸防護：

1. **煞停不能只靠 α 衰減。** α 要閒置滿 `IDLE_THRESHOLD_MS` 才開始衰減，
   而 `inputIntensity` 在手指離開搖桿的當下就歸零 —— 那一瞬間 α 還是 1，
   兩者相乘會讓速度從全速直接掉到 0。`wander` 模式看不出來，因為空缺由
   Boids 影子速度補上；自主項一旦歸零，缺口就直接變成畫面上的急煞。
   因此 `arbiter.js` 另外對「上一幀的實際速度」做餘弦煞停。

2. **靜止模式關掉的是「自主意圖」，不是「碰撞處理」。** 把整個自主項乘 0
   會連帶抹掉道具斥力的側向分量，而正面推向圓形道具時，位置修正只消去朝內
   的分量 —— 側向為零就沒有繞行方向，角色會卡在道具正面推不過去。
   故另備 `obstacleAvoidance()` 回傳**切向**速度，且疊加後要正規化回原速率
   （直接相加會超過 `MAX_SPEED`，也會讓煞停曲線彈回去）。

3. **影子速度仍要持續整合**，不要為了省事跳過 `integrateBoids()` ——
   否則現場把參數改回 `wander` 時，第一次交接會從一個過期的速度接手。

`IDLE_MOTION` 在模組載入時就定案，同一個行程內無法切換，所以測試分輪跑：
`npm run test:default` 以預設的 `wander` 跑全套；假設「站著的人真的站著」的
測試（`idle-still`、`npc` 與 `agent-collision` 各一項）以 `skip: IDLE_MOTION !== 'still'`
標記，由 `npm run test:still` 補跑；`npm test` 兩輪都串起來。

⚠ `test:still`／`test:wander` 用 `VAR=值 指令` 帶環境變數，npm 在 Windows 上走 cmd
不認這個寫法 —— 在 Windows 上請從 Git Bash 直接下指令：
`PIXELAIR_IDLE_MOTION=still node --import ./test/helpers/shared-path-hook-register.mjs --test test/idle-still.test.mjs test/npc.test.mjs test/agent-collision.test.mjs`。

手機端的操控提示**不要寫死「放手後角色會漫遊」** —— 手機讀不到伺服器的
`IDLE_MOTION`，寫死其中一種，另一種模式下就成了假訊息。

### 場域人數上限：40（原本 10 → 30）

`MAX_AGENTS = 40`（2026-10-18 為 40 人校內實測由 30 提高）。曾經壓在 10，是「少而精緻」的取捨 —— 3D 客廳要為每個角色跑
即時陰影與後製。預設場景改成 2D 像素場景後那項成本消失，2026-09-23 提高到 30。
實測數據與真正的瓶頸（入場生成佇列，不是互動層）見
[FIELD-OPS.md「人數與延遲」](FIELD-OPS.md)。

**測試不要寫死角色數量**。曾有三處測試硬寫 12 / 50 個角色，上限降到 10 時
`addAgent` 開始回傳 null，整組測試以 `TypeError: Cannot set properties of null`
失敗 —— 而錯誤訊息完全看不出跟人數上限有關。需要「一群角色」時請用
`MAX_AGENTS` 當迴圈上界。

注意這是「同時在場」而非「總參與人數」：賓客關掉分頁後角色仍留在場上，
要等 `AGENT_TTL_MS`（45 秒）才回收，現場輪替速度取決於那個值。

**人滿時排候補，不是拒絕**（2026-10-15）。原本第 31 個人只會看到「現場人數已滿，
請稍候再試」，自己猜什麼時候再試 —— 最容易直接走掉的就是這些人。現在連線排進
`audienceQueue`（`ws.role = 'audience'`，保留原本的 CLIENT_JOIN），手機顯示
「前面還有 N 人」；主迴圈每個 tick 看到空位就替排第一的人跑一次 `handleJoin`。

- **在主迴圈裡遞補，不掛在離場路徑上。** 空位的來源有主動離場、被請出場、
  斷線逾時三條，掛在每一條上遲早漏一條。
- **有人在排隊時，新來的人也排到後面**（`mustQueue`）：否則某人離場的那一個
  tick 內剛好送 CLIENT_JOIN 的人會插隊。
- 已知限制：排隊中斷線（Wi-Fi 瞬斷）會失去位置，重連後排到最後。
- e2e 最後一段「候補名單」把場上補滿來測，放在最後是為了不影響前面任何一段。

### 前端相依一律由 node_modules 直出，不走 CDN

`nipplejs`、`roughjs`、`three`、主辦端頁首的 Silkscreen 字型（`@fontsource/silkscreen`）都經由 `/vendor/*` 從本機 `node_modules` 提供
（見 `server/httplayer.js` 的 `resolveStatic`）。**不要為了省事改用 CDN。**

3D 整合初期曾把 three 指向 jsdelivr，本機開發完全正常 —— 因為開發機有網路。
但展場網路不通、或 CDN 被校園防火牆擋下時，大螢幕的整個 3D 背景會直接消失，
而這是**本機永遠測不出來的故障**。HTTPS 模式下（現場要用手機相機就必須開）
還會多一層混合內容風險。

3D 客廳（`RoomScene.js`）與它用的 `/vendor/three-addons/` 目錄映射、`public/assets/models/` 的家具模型
已於 2026-11-11 移除（主辦端不要了）。three 本體仍在：大螢幕的角色圖層（`voxelCharacters.js`）用它。

**這條規則涵蓋的不只函式庫本體，3D 家具模型也算。** 2026-08-28 修掉一個
漏網之魚：`RoomScene.js` 的 `PROP_URLS` 六個 `.glb` 全部指向
`https://static.poly.pizza/`，等於整套家具在展場斷網時都要重載。
症狀比 three 本體消失更陰險 —— `loadProp()` 有程序化後備（`createFallbackProp`），
所以畫面**不會空，只會變成另一個樣子**：你在家調好的沙發、書櫃、盆栽，
現場全變成藍色方塊與球體疊的盆栽，而且每個模型都要先等滿 6 秒 timeout。
模型現已下載至 `public/assets/models/`，隨版本庫走。

同批修掉的還有一個**靜默失效**：`PROP_URLS` 的鍵是 `couch`，但
`shared/scene.js` 的 `PROPS` 用的是 `sofa`。`populateProps()` 寫的是
`PROP_URLS[p.type] || PROP_URLS.plant`，於是兩張沙發一直在載盆栽模型，
再被 `targetH` 拉成沙發高度 —— **不會報錯，也不會走 fallback**。
新增家具型別時，`PROP_URLS` 的鍵必須與 `PROPS.type` 全集對齊
（speaker / table / sofa / lowtable / plant）。


### 顯示名稱過濾（server/nameFilter.js）

名稱會投影在大螢幕上，`handleJoin` 在 `sanitizeName` 之後呼叫 `isBlockedName`，
新入場與同連線改名兩條路徑都擋，回 `CLIENT_REJECT`（手機退回起始頁並跳出提示）。
拒絕訊息刻意**不說是哪個字** —— 說了等於教人怎麼繞。

詞表刻意只擋「明顯的」，兩個方向的錯代價不同：

- **不要加單字「幹」「屌」「靠」**。「幹部」「能幹」「屌打」「靠譜」都是正常用語，
  誤殺一個就是一位參與者進不了場，而且他不會知道為什麼。
- **英文短字（ass、dick、sex…）只比整個字**，放進 `CONTAINS` 會擋掉
  Cassie、Dickson、Essex。`test/name-filter.test.mjs` 兩個方向都有釘。

先比對截斷到 `MAX_NAME_LENGTH` 之後的名稱 —— 擋的是「上螢幕的那幾個字」。
真的鑽過去的，主辦端仍可 `HOST_KICK`；詞表是第一道，不是唯一一道。
