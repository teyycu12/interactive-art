/**
 * PixelAir 通訊協定定義（技術文件 §3）
 *
 * 本檔同時被 Node.js 伺服器與瀏覽器端載入，是協定的單一事實來源。
 * 任何事件名稱或節流頻率的變更只需改這裡，兩端自動同步。
 */

/** WebSocket 事件名稱 */
export const EV = {
  // Phone → Server
  CLIENT_JOIN: 'CLIENT_JOIN',       // 捏臉完成登入
  INPUT_MOVE: 'INPUT_MOVE',         // 搖桿即時向量（節流 20Hz）
  INPUT_ACTION: 'INPUT_ACTION',     // 社交動作
  CLIENT_LEAVE: 'CLIENT_LEAVE',     // 主動退出，角色立即離場
  CLIENT_RETIRE: 'CLIENT_RETIRE',   // 換新角色：憑舊憑證讓斷線中的舊角色立即離場（不必先進場）
  // Screen → Server
  SCREEN_HELLO: 'SCREEN_HELLO',     // 大螢幕註冊為顯示端
  // Server → Phone
  CLIENT_WELCOME: 'CLIENT_WELCOME', // 登入確認，回傳伺服器指派的 userId
  CLIENT_REJECT: 'CLIENT_REJECT',   // 資料驗證失敗
  TOPIC_CARD: 'TOPIC_CARD',         // 話題桌：同一題、各猜同桌的一個人 {round, spot, selfAsk, guessAsk, options, target: {id, name}, withNames, mine?: {self, guess}}（mine 只在重連補送時有）
  TOPIC_ACK: 'TOPIC_ACK',           // 話題桌：作答收到了 {round, kind, ok, reason?}
  TOPIC_REVEAL: 'TOPIC_REVEAL',     // 話題桌：揭曉（猜的人與被猜的人都會收到）{round, role: 'guesser'|'target', otherName, guess, answer, correct}
  TOPIC_EXPIRED: 'TOPIC_EXPIRED',   // 話題桌：這一回合作廢 {round, reason?: 'LEFT'}（過期，或同桌有人主動離場）
  AUDIENCE_WAIT: 'AUDIENCE_WAIT',   // 人滿：已排進候補名單 {ahead}，有空位會由伺服器直接讓他進場（送 CLIENT_WELCOME）
  GREET_INVITE: 'GREET_INVITE',     // 有人跟你揮手（帶 fromId，回揮時當 INPUT_ACTION 的 target）
  GREET_RESULT: 'GREET_RESULT',     // 揮手／乾杯的結果，見 GREET_OUTCOME
  CLIENT_SYNC: 'CLIENT_SYNC',       // 自己與鄰近角色的座標（15Hz，僅送該連線）
  CLIENT_ROSTER: 'CLIENT_ROSTER',   // 場上所有人的 id → 名字（僅在成員變動時送）
  // Server → Screen
  STAGE_META: 'STAGE_META',         // 場域尺寸等靜態資訊（連線時送一次）
  STAGE_ROSTER: 'STAGE_ROSTER',     // 參與者名冊（僅在有人加入/離開時送）
  STAGE_TOPIC: 'STAGE_TOPIC',       // 話題桌發題：{spotId, question}，大螢幕在那張桌子旁顯示題目
  // STAGE_GREET 也用在話題桌猜對（kind: 'TOPIC'）：同一道光束
  STAGE_GREET: 'STAGE_GREET',       // 兩人互相揮手或碰杯成功：{ kind, a, b }，大螢幕在兩人之間畫一道連線
  STAGE_SYNC: 'STAGE_SYNC',         // 空間狀態廣播（30 FPS）
  STAGE_LINKS: 'STAGE_LINKS',       // 社交圖譜的邊（僅在有人配對成功時送）

  // ── 主辦端（規格 v3.0 §05）────────────────────────────
  HOST_AUTH: 'HOST_AUTH',                     // Host → Server：以通行密鑰註冊
  HOST_WELCOME: 'HOST_WELCOME',               // Server → Host：認證通過
  HOST_REJECT: 'HOST_REJECT',                 // Server → Host：認證失敗
  HOST_STATE: 'HOST_STATE',                   // Server → Host：參與者與任務現況
  HOST_PUBLISH_MISSION: 'HOST_PUBLISH_MISSION', // Host → Server：發布任務
  HOST_CLOSE_MISSION: 'HOST_CLOSE_MISSION',   // Host → Server：結算並關閉任務
  HOST_CHECK_MISSION: 'HOST_CHECK_MISSION',   // Host → Server：發布前檢查這個任務現在做不做得完
  HOST_MISSION_CHECK: 'HOST_MISSION_CHECK',   // Server → Host：檢查結果＋可選的條件（場上的標籤、集合地點）
  HOST_KICK: 'HOST_KICK',                     // Host → Server：踢除參與者
  HOST_TAKE_PHOTO: 'HOST_TAKE_PHOTO',         // Host → Server：拍大合照（定位→合成）
  HOST_PHOTO_STATE: 'HOST_PHOTO_STATE',       // Server → Host：合照進度與結果
  SCREEN_CAPTURE_REQ: 'SCREEN_CAPTURE_REQ',   // Server → Screen：請大螢幕交出當下畫面（帶 people 時是另外合成合照）
  SCREEN_PHOTO_QR: 'SCREEN_PHOTO_QR',         // Server → Screen：大合照的下載 QR {qr, visible}，右下角顯示
  HOST_PHOTO_QR: 'HOST_PHOTO_QR',             // Host → Server：大螢幕的下載 QR 顯示／隱藏 {visible}
  SCREEN_CAPTURE: 'SCREEN_CAPTURE',           // Screen → Server：回傳截圖（合照底圖）
  SCREEN_PHOTO_QR_HIDE: 'SCREEN_PHOTO_QR_HIDE', // Screen → Server：大螢幕上按了下載 QR 的 ×（等同主控端按「隱藏」）

  // ── 任務生命週期（規格 v3.0 §03）──────────────────────
  MISSION_ANNOUNCE: 'MISSION_ANNOUNCE',       // Server → All：任務公告
  MISSION_STATE: 'MISSION_STATE',             // Server → All：進度更新
  MISSION_COMPLETE: 'MISSION_COMPLETE',       // Server → All：完成事件，觸發大螢幕回饋
  MISSION_CLOSED: 'MISSION_CLOSED',           // Server → All：任務結束
  MISSION_GATHER: 'MISSION_GATHER',           // Server → All：GATHER 任務集合點目前站了幾個還沒完成的人
  DECODE_ASSIGN: 'DECODE_ASSIGN',             // Server → Phone：解碼任務裡你這一組的狀態 {id, view}（只有自己那一半，不含答案）
  DECODE_GUESS: 'DECODE_GUESS',               // Phone → Server：輸入密碼 {id, code}
  DECODE_RESULT: 'DECODE_RESULT',             // Server → Phone：輸入結果 {id, ok, hits, cooldownMs}
  DECODE_STATE: 'DECODE_STATE',               // Server → Screen/Host：各組與解開的組數 {id, groups, solved}（不含任何符號）
  HOOPS_SELF: 'HOOPS_SELF',                   // Server → Phone：自己的投籃狀態 {active, view: {hasBall, from, assistMs, made, attempts, assists, points}}
  HOOPS_PASS: 'HOOPS_PASS',                   // Phone → Server：傳球 {to}
  HOOPS_SHOOT: 'HOOPS_SHOOT',                 // Phone → Server：投籃手勢 {angle, power}（進不進由伺服器判定）
  HOOPS_RESULT: 'HOOPS_RESULT',               // Server → Phone：{kind: 'pass'|'caught'|'shot'|'assisted', ok, reason?, made?, name?}
  HOOPS_STATE: 'HOOPS_STATE',                 // Server → Screen/Host：{active, holders, totals, top, event?}

  // ── 配對任務 ──────────────────────────────────────────
  PAIR_CODE: 'PAIR_CODE',                     // Server → Phone：下發本輪配對碼
  PAIR_CLAIM: 'PAIR_CLAIM',                   // Phone → Server：提交對方的配對碼
  PAIR_CONFIRM_REQ: 'PAIR_CONFIRM_REQ',       // Server → Phone：推送確認請求
  PAIR_CONFIRM: 'PAIR_CONFIRM',               // Phone → Server：被指定方回應
  PAIR_RESULT: 'PAIR_RESULT',                 // Server → Phone：配對結果

  // ── 即時問答 ──────────────────────────────────────────
  HOST_START_QUIZ: 'HOST_START_QUIZ',         // Host → Server：出題並開始倒數
  HOST_REVEAL_QUIZ: 'HOST_REVEAL_QUIZ',       // Host → Server：提前公布答案
  HOST_END_QUIZ: 'HOST_END_QUIZ',             // Host → Server：收掉本題
  QUIZ_QUESTION: 'QUIZ_QUESTION',             // Server → All：題目與選項（不含正解）
  QUIZ_TALLY: 'QUIZ_TALLY',                   // Server → Screen/Host：作答人數（不含分佈）
  QUIZ_ANSWER: 'QUIZ_ANSWER',                 // Phone → Server：送出選擇
  QUIZ_ACK: 'QUIZ_ACK',                       // Server → Phone：作答已鎖定
  QUIZ_REVEAL: 'QUIZ_REVEAL',                 // Server → All：正解與答案分佈
  QUIZ_RESULT: 'QUIZ_RESULT',                 // Server → Phone：個人對錯與得分
  QUIZ_ENDED: 'QUIZ_ENDED',                   // Server → All：本題收掉

  // ── 積分 ──────────────────────────────────────────────
  SCORE_BOARD: 'SCORE_BOARD',                 // Server → Screen/Host：排行榜
  SCORE_SELF: 'SCORE_SELF',                   // Server → Phone：個人積分與名次

  // ── 社交圖譜 ──────────────────────────────────────────
  SOCIAL_SELF: 'SOCIAL_SELF',                 // Server → Phone：我認識了誰

  // ── 分區（shared/scene.js 的 ZONES）───────────────────
  ZONE_SELF: 'ZONE_SELF',                     // Server → Phone：我進出了某個分區
  ZONE_STATE: 'ZONE_STATE',                   // Server → Screen/Host：各分區目前有幾人

  // ── 文字雲（shared/wordcloud.js、server/wordcloud.js）───
  // 尋寶、採水果、轉場問卷已移除（2026-10），由文字雲取代。
  HOST_START_WORDCLOUD: 'HOST_START_WORDCLOUD', // Host → Server：出一題 {question}
  HOST_CLOSE_WORDCLOUD: 'HOST_CLOSE_WORDCLOUD', // Host → Server：收掉本題
  HOST_HIDE_WORD: 'HOST_HIDE_WORD',             // Host → Server：把某個詞從文字雲隱藏 {word}
  WORDCLOUD_QUESTION: 'WORDCLOUD_QUESTION',     // Server → All：題目（連線時補送）
  WORDCLOUD_ANSWER: 'WORDCLOUD_ANSWER',         // Phone → Server：送一個答案 {text}
  WORDCLOUD_ACK: 'WORDCLOUD_ACK',               // Server → Phone：結果與自己送過的答案 {ok, reason?, mine}
  WORDCLOUD_STATE: 'WORDCLOUD_STATE',           // Server → Screen/Host：目前的詞與票數（節流廣播）
  WORDCLOUD_CLOSED: 'WORDCLOUD_CLOSED',         // Server → All：本題收掉，附最終的詞與票數
  HOST_DISMISS_WORDCLOUD: 'HOST_DISMISS_WORDCLOUD', // Host → Server：收起大螢幕上的文字雲結果
  WORDCLOUD_DISMISS: 'WORDCLOUD_DISMISS',       // Server → Screen：收起文字雲結果

  // 人物賓果（server/bingo.js）。卡片是私人的，只送給本人；大螢幕只看排行
  HOST_SET_TOPICS: 'HOST_SET_TOPICS',         // Host → Server：話題桌開關 {enabled}
  HOST_SET_NPC: 'HOST_SET_NPC',               // Host → Server：NPC 設定 {enabled?, mode?, count?, max?, library?: string[]|null, rescan?}
  HOST_NPC_STATE: 'HOST_NPC_STATE',           // Server → Host：NPC 設定、場上幾個、外型庫與可選的外型
  HOST_AWARDS: 'HOST_AWARDS',                 // Host → Server：頒獎台 {action: 'start'|'finish'|'clear'}
  AWARDS_STATE: 'AWARDS_STATE',               // Server → 全部：{phase: 'off'|'show', winners, crowns}（server/awards.js）
  // 專展自動主持（server/autohost.js）：狀態放在 HOST_STATE 的 autohost 欄位
  HOST_SET_AUTOHOST: 'HOST_SET_AUTOHOST',     // Host → Server：開關 {enabled}
  HOST_AUTOHOST_SKIP: 'HOST_AUTOHOST_SKIP',   // Host → Server：跳過目前這一項（沒在跑就跳過下一項）
  MISSION_COUNTDOWN: 'MISSION_COUNTDOWN',     // Server → All：自動主持的任務快結束了，倒數 {id, title, ms}
  HOST_START_BINGO: 'HOST_START_BINGO',       // Host → Server：開一輪 {durationMs?}
  HOST_END_BINGO: 'HOST_END_BINGO',           // Host → Server：結束本輪
  HOST_BINGO_DEAL: 'HOST_BINGO_DEAL',         // Host → Server：自我介紹不等了，直接發卡
  // 活動列表（server/sessions.js）：可以事先建好好幾場，一次開啟一場
  HOST_LIST_EVENTS: 'HOST_LIST_EVENTS',       // Host → Server：要活動列表
  HOST_EVENTS: 'HOST_EVENTS',                 // Server → Host：{activeId, events: [{id, name, subtitle, theme, createdAt, savedAt, people, onStage?}]}
  HOST_CREATE_EVENT: 'HOST_CREATE_EVENT',     // Host → Server：建立並切換到新活動 {name, subtitle, theme}
  HOST_OPEN_EVENT: 'HOST_OPEN_EVENT',         // Host → Server：切換到這場活動 {id}
  HOST_DELETE_EVENT: 'HOST_DELETE_EVENT',     // Host → Server：刪除一場（不能是開啟中的）{id}
  HOST_PAUSE_EVENT: 'HOST_PAUSE_EVENT',       // Host → Server：暫停／重新開始目前這場 {paused}
  HOST_LIST_PARTICIPANTS: 'HOST_LIST_PARTICIPANTS', // Host → Server：這場活動所有參與過的角色
  HOST_PARTICIPANTS: 'HOST_PARTICIPANTS',     // Server → Host：{eventName, people: [{id, name, avatar, entry, firstAt, lastAt, joins, score, status}]}
  STAGE_PAUSED: 'STAGE_PAUSED',               // Server → Screen：活動暫停中 {paused}（大螢幕蓋上提示）
  BINGO_CARD: 'BINGO_CARD',                   // Server → Phone：自己的卡 {card, remainingMs}
  BINGO_CLAIM: 'BINGO_CLAIM',                 // Phone → Server：填格 {cell, code}（code 是對方的配對碼）
  BINGO_RESULT: 'BINGO_RESULT',               // Server → Phone：填格結果 {ok, reason?, name?, newLines?, full?}
  BINGO_TAGGED: 'BINGO_TAGGED',               // Server → Phone：有人把你填進他的卡 {byName, label, offer: {label}|null}
  BINGO_STATE: 'BINGO_STATE',                 // Server → Screen/Host：進度排行 {round}（null 代表沒有進行中的一輪）
  BINGO_ENDED: 'BINGO_ENDED',                 // Server → All：本輪結束 {winners}
  BINGO_COUNTDOWN: 'BINGO_COUNTDOWN',         // Server → All：開始／結束前的 3、2、1 {kind: 'start'|'end', ms}
  BINGO_ASK: 'BINGO_ASK',                     // Server → Phone：開局先勾自我介紹題 {facts: [{id, text}], remainingMs}
  BINGO_FACTS: 'BINGO_FACTS',                 // Phone → Server：勾了哪幾題 {yes: string[]}
  BINGO_ACCEPT: 'BINGO_ACCEPT',               // Phone → Server：收下「順便填」的邀請（BINGO_TAGGED 的 offer）
  TOPIC_ANSWER: 'TOPIC_ANSWER',               // Phone → Server：話題桌作答 {round, kind: 'self'|'guess', choice}（server/topicGuess.js）

  // ── 場景主題（shared/themes.js）──────────────────────
  HOST_SET_THEME: 'HOST_SET_THEME',           // Host → Server：切換大螢幕的場景主題
  STAGE_THEME: 'STAGE_THEME',                 // Server → Screen/Host：目前主題（連線時補送、切換時廣播）

  // ── 活動設定與大螢幕控制 ─────────────────────────────
  HOST_SETUP_EVENT: 'HOST_SETUP_EVENT',       // Host → Server：選定場景並為活動命名（進入活動編排前必填）
  STAGE_EVENT: 'STAGE_EVENT',                 // Server → Screen/Host/Client：目前的活動名稱 {event: {name, subtitle}|null}（尚未設定時為 null）
  HOST_SCREEN_CMD: 'HOST_SCREEN_CMD',         // Host → Server：操作大螢幕（排行榜、音效、除錯視圖、截圖）
  SCREEN_SETTINGS: 'SCREEN_SETTINGS',         // Server → Screen/Host：大螢幕的持續性設定（除錯視圖、音效）
  SCREEN_CMD: 'SCREEN_CMD',                   // Server → Screen：一次性的動作（目前沒有；清除效果已移除）
  HOST_SCREEN_SHOT: 'HOST_SCREEN_SHOT',       // Server → Host：「儲存畫面」的截圖

  // ── 私訊（點手機畫面上的角色傳文字）──────────────────
  MSG_SEND: 'MSG_SEND',                       // Phone → Server：傳訊息給某位參與者 {to, text}
  MSG_RESULT: 'MSG_RESULT',                   // Server → Phone：送出結果 {ok, to, reason?, ref?}（ref 為 MSG_SEND 帶來的請求編號）
  MSG_RECEIVE: 'MSG_RECEIVE',                 // Server → Phone：收到訊息 {message}
  MSG_BLOCK: 'MSG_BLOCK',                     // Phone → Server：封鎖某人，之後不再收到他的訊息
  MSG_UNBLOCK: 'MSG_UNBLOCK',                 // Phone → Server：解除封鎖
  MSG_BLOCKS: 'MSG_BLOCKS',                   // Server → Phone：自己封鎖了哪些人（進場時補送、變動時更新）
  MSG_REPORT: 'MSG_REPORT',                   // Phone → Server：檢舉一則收到的訊息
  HOST_MSG_REPORTS: 'HOST_MSG_REPORTS',       // Server → Host：被檢舉的訊息清單（連線時補送、變動時廣播）
  HOST_DISMISS_REPORT: 'HOST_DISMISS_REPORT', // Host → Server：處理完一則檢舉，從清單移除

  // ── 進場人格問卷（shared/persona.js）─────────────────
  // 題目本身由手機在進場前以 GET /api/persona-quiz 取得（那時還沒有 WebSocket），
  // 作答隨 CLIENT_JOIN 的 persona 欄位送出。
  HOST_SET_PERSONA_QUIZ: 'HOST_SET_PERSONA_QUIZ', // Host → Server：修改題目（quiz: null 代表恢復預設）
  HOST_PERSONA_QUIZ: 'HOST_PERSONA_QUIZ',         // Server → Host：目前的題目（連線時補送、修改後廣播）
  HOST_SET_BINGO_FACTS: 'HOST_SET_BINGO_FACTS',   // Host → Server：修改賓果自我介紹題（facts: null 代表恢復預設）
  HOST_BINGO_FACTS: 'HOST_BINGO_FACTS',           // Server → Host：目前的自我介紹題 {facts, isDefault}
  HOST_SET_SCORING: 'HOST_SET_SCORING',           // Host → Server：修改配分（scoring: null 代表恢復預設）
  HOST_SCORING: 'HOST_SCORING',                   // Server → Host：目前的配分 {scoring, isDefault}（連線時補送、修改後廣播）

  // ── 活動報告 ─────────────────────────────────────────
  HOST_REQUEST_REPORT: 'HOST_REQUEST_REPORT', // Host → Server：要一份整場的活動報告
  HOST_REPORT: 'HOST_REPORT',                 // Server → Host：參與者與各輪活動的彙整
  // 用手機當遙控器（2026-12-03）：網址的 #key= 帶著密鑰，掃了就登入。只給已登入的主辦端
  HOST_REQUEST_REMOTE: 'HOST_REQUEST_REMOTE', // Host → Server：要遙控器的網址與 QR
  HOST_REMOTE: 'HOST_REMOTE',                 // Server → Host：{url, qr}
};

/**
 * 活動名稱的長度上限。名稱取代大螢幕左上角的場景名，要隔著整個場地讀得到，
 * 太長會撐破標題卡。主辦端 UI 據此設 maxlength，伺服器據此驗證。
 */
export const EVENT_INFO = { maxNameLength: 20, maxSubtitleLength: 40 };

/**
 * 私訊的格式限制。手機 UI 據此設 maxlength，伺服器據此驗證（不能信任客戶端）。
 * 60 字：夠約人、打招呼、說「我在籃球架旁邊」，又短到不會變成在手機上長聊 ——
 * 這件作品要的是轉頭講話（見 INTERACTION-DESIGN），訊息只是開場。
 */
export const DIRECT_MESSAGE = { maxLength: 60 };

/** 私訊被拒的原因。手機端對照成看得懂的句子 */
export const MSG_ERRORS = {
  EMPTY: 'EMPTY',             // 沒有內容
  TOO_LONG: 'TOO_LONG',       // 超過字數上限
  NOT_FOUND: 'NOT_FOUND',     // 對方不在場上（已離場或被移除）
  OFFLINE: 'OFFLINE',         // 對方的手機目前沒連線
  SELF: 'SELF',               // 傳給自己
  RATE_LIMITED: 'RATE_LIMITED', // 傳太快
  BLOCKED: 'BLOCKED',         // 你封鎖了對方：要先解除封鎖才能傳
  NPC: 'NPC',                 // 對方是 NPC（server/npc.js）：沒有人會回，手機上點 NPC 本來就不會開寫信面板
};

/**
 * 任務的時間限制（毫秒）。0 代表不限時、由主辦端手動結算。
 *
 * 用白名單而不是任意數值：主辦端 UI 據此渲染選單，伺服器據此驗證，
 * 兩邊各存一份必然會漂移（理由同 QUIZ）。
 */
export const MISSION_DURATIONS = [0, 3 * 60000, 5 * 60000, 8 * 60000, 10 * 60000];

/**
 * 任務型別目錄。
 * 同時被主辦端 UI（渲染發布表單）與伺服器（驗證參數）使用。
 * v1 僅實作配對任務，另兩型的延後原因見規格 v3.0 §9.1、§9.2。
 */
export const MISSION_TYPES = {
  PAIRING: {
    id: 'PAIRING',
    label: '找一個人配對',
    brief: '找現場的一個人，面對面互相交換配對碼',
    defaultTarget: 2,   // 每人要完成幾次
    maxTarget: 10,
  },
  COLOR_HUNT: {
    id: 'COLOR_HUNT',
    label: '找特定顏色的人配對',
    brief: '找現場一位身上有指定顏色的人，面對面交換配對碼',
    defaultTarget: 2,
    maxTarget: 10,
    /**
     * 需要額外參數（顏色族）。主辦端據此多渲染一個顏色選單，
     * 伺服器據此要求 msg.colorFamily 必填。
     */
    param: 'colorFamily',
  },
  /*
   * 以下三種的條件都取自參與者身上的標籤（目前是進場人格，見 server/traits.js）。
   * 標籤只有本人知道、畫面上看不出來 —— 不開口問就不可能完成，這正是它們存在的理由
   * （見 docs/notes/INTERACTION-DESIGN.md「這個機制需不需要開口講話」）。
   * 驗證模型與 PAIRING 相同（交換配對碼＋對方確認），條件在提交碼時就先檢查，
   * 判定邏輯在 server/missionRules.js。
   */
  TRAIT_HUNT: {
    id: 'TRAIT_HUNT',
    label: '找某一類的人配對',
    brief: '找現場一位屬於指定類型的人，面對面交換配對碼 —— 看不出來，得開口問',
    defaultTarget: 2,
    maxTarget: 10,
    param: 'trait',       // { key, value }：主辦端從場上已有的標籤裡挑
  },
  DIFF_TRAIT: {
    id: 'DIFF_TRAIT',
    label: '找跟你不同類的人配對',
    brief: '找現場一位跟你類型不同的人，面對面交換配對碼 —— 跨出自己的小圈圈',
    defaultTarget: 2,
    maxTarget: 10,
    param: 'traitKey',    // 比哪一題（標籤的鍵）
  },
  SAME_TRAIT: {
    id: 'SAME_TRAIT',
    label: '找跟你同類的人配對',
    brief: '找現場一位跟你類型相同的人，面對面交換配對碼 —— 先找到自己人',
    defaultTarget: 1,
    maxTarget: 10,
    param: 'traitKey',
  },
  /*
   * 湊人數集合：N 個「還沒完成」的人同時站在指定地點才算，每人完成一次。
   * 已完成的人留在原地不會幫後來的人湊數 —— 否則第一組到了之後，之後每個人
   * 走過去就自動完成，不必再找任何人。湊人這件事本身就得開口
   * （「我們還差一個，你要不要過來？」）。
   */
  GATHER: {
    id: 'GATHER',
    label: '湊滿人數到指定地點',
    brief: '找齊指定人數，大家一起操控角色走到大螢幕上標示的集合點',
    defaultTarget: 1,
    maxTarget: 1,
    param: 'spot',        // 目前場景的集合點（shared/themes.js 的 spots）＋ teamSize
    verify: 'gather',
    teamSize: { min: 2, max: 8, default: 3 },
    /** 人數湊齊之後要一起站滿這麼久才算，免得有人只是路過 */
    holdMs: 2000,
    /** 集合點的範圍：道具半徑再加這麼多（世界座標）。伺服器判定與大螢幕畫的圈共用，兩邊才對得上 */
    reachRadius: 45,
  },
  /*
   * 解碼：伺服器把人兩兩分組，一人拿符號、一人拿密碼本，只能用講的對出密碼
   * （規則與理由見 docs/notes/INTERACTION-DESIGN.md「解碼任務」，判定在 server/decode.js）。
   * 解開就換搭檔、交換角色再來一組；每解開一組算一次，做滿目標次數才給分。
   */
  DECODE: {
    id: 'DECODE',
    label: '兩人解碼',
    brief: '跟系統指定的搭檔一起解碼：一人拿符號、一人拿密碼本，只能用講的',
    defaultTarget: 2,
    maxTarget: 10,
    param: 'codeLength',
    verify: 'decode',
    codeLength: { min: 3, max: 6, default: 4 },
  },
};

/** 靠交換配對碼完成的任務型別（其餘如 GATHER 由伺服器的座標判定） */
export const PAIR_MISSION_IDS = Object.values(MISSION_TYPES)
  .filter((t) => (t.verify ?? 'pair') === 'pair').map((t) => t.id);

/**
 * 即時問答的格式限制。
 *
 * 放在協定層是因為主辦端 UI 要據此擋下不合法的輸入（即時回饋），
 * 伺服器也要據此驗證（不能信任客戶端）。兩邊各存一份必然會漂移。
 */
export const QUIZ = {
  minOptions: 2,
  maxOptions: 4,
  maxQuestionLength: 80,   // 大螢幕一行放得下的長度；超過投影出去就看不清
  maxOptionLength: 24,
  minDurationMs: 5000,
  maxDurationMs: 120000,
  defaultDurationMs: 20000,
  // 討論時間（Kahoot 團隊模式的 team talk）：題目先亮出來、還不能作答，
  // 讓人轉頭跟旁邊的人商量。0 = 不討論，直接作答（原本的行為）。
  maxTalkMs: 30000,
};

/**
 * 選項的顏色與符號。
 *
 * 手機、大螢幕、主辦端三端必須完全一致 —— Kahoot 式問答的前提是
 * 「大螢幕顯示題目與符號，手機只按顏色」，任何一端對不上，
 * 參與者就會按錯。這是共用而非各自定義的唯一理由。
 */
/*
 * ink 是壓在 color 上的文字顏色，逐一挑對比較高的那個（test/readable-fills.test.mjs 驗證）。
 * 原本一律白字：C 的黃底只有 1.67:1，四個答案裡有一個在現場燈光下幾乎讀不出來，
 * 手機全螢幕問答與大螢幕投影都是。不改底色是因為「黃色那格」本身就是參與者
 * 認選項的依據，大螢幕與口頭說明都靠它。
 */
export const QUIZ_CHOICES = [
  { glyph: '▲', color: '#E76F51', ink: '#2F2A26', label: 'A' },
  { glyph: '◆', color: '#457B9D', ink: '#FFFFFF', label: 'B' },
  { glyph: '●', color: '#E9C46A', ink: '#2F2A26', label: 'C' },
  { glyph: '■', color: '#2A8C80', ink: '#FFFFFF', label: 'D' },
];

/** 問答階段。ASKING 期間正解絕不離開伺服器。 */
export const QUIZ_PHASE = { DISCUSS: 'DISCUSS', ASKING: 'ASKING', REVEALED: 'REVEALED' };

/** 問答失敗原因 */
export const QUIZ_ERRORS = {
  NO_QUIZ: 'NO_QUIZ',
  CLOSED: 'CLOSED',
  ALREADY_ANSWERED: 'ALREADY_ANSWERED',
  BAD_CHOICE: 'BAD_CHOICE',
  NOT_YET: 'NOT_YET',          // 還在討論時間，不能作答
};

/** 積分來源。主辦端與手機端據此顯示「這分是怎麼來的」 */
export const SCORE_SOURCES = {
  PAIR: 'PAIR',               // 完成一次配對
  MISSION_DONE: 'MISSION_DONE', // 達成該任務的目標次數
  QUIZ: 'QUIZ',               // 答對問答
  // 尋寶與採水果已移除；來源保留，舊存檔裡的積分紀錄才顯示得出是怎麼來的
  TREASURE: 'TREASURE',       // 找到寶藏（已移除的玩法）
  HARVEST: 'HARVEST',         // 採水果接力完成（已移除的玩法）
  BINGO: 'BINGO',             // 人物賓果填格、連線、全滿
  GATHER: 'GATHER',           // GATHER 任務：湊滿人數到集合點
  WORDCLOUD: 'WORDCLOUD',     // 回答文字雲（每送出一個答案）
  TOPIC: 'TOPIC',             // 話題桌猜對（同一對人只有第一次，ref 是被猜的人）
};

/** 積分來源的顯示文案，集中定義避免三端各寫一套 */
export const SCORE_LABELS = {
  PAIR: '完成配對',
  MISSION_DONE: '任務達標',
  GATHER: '集合完成',
  QUIZ: '答對問答',
  TREASURE: '找到寶藏',
  HARVEST: '採收接力',
  BINGO: '人物賓果',
  WORDCLOUD: '回答文字雲',
  TOPIC: '話題桌猜對',
};

/** 配對失敗原因，集中定義以便手機端顯示對應文案 */
export const PAIR_ERRORS = {
  NO_MISSION: 'NO_MISSION',
  NOT_FOUND: 'NOT_FOUND',
  SELF: 'SELF',
  ALREADY_PAIRED: 'ALREADY_PAIRED',
  BUSY: 'BUSY',
  COOLDOWN: 'COOLDOWN',
  DECLINED: 'DECLINED',
  EXPIRED: 'EXPIRED',
  COLOR_MISMATCH: 'COLOR_MISMATCH',  // COLOR_HUNT：對方身上沒有指定的顏色
  TRAIT_MISMATCH: 'TRAIT_MISMATCH',  // TRAIT_HUNT：你們兩個都不是要找的那一類
  NOT_DIFFERENT: 'NOT_DIFFERENT',    // DIFF_TRAIT：對方跟你是同一類
  NOT_SAME: 'NOT_SAME',              // SAME_TRAIT：對方跟你不是同一類
  NO_TRAIT_SELF: 'NO_TRAIT_SELF',    // DIFF／SAME：你自己還沒答過那一題，沒有可以比的
  NO_TRAIT_PEER: 'NO_TRAIT_PEER',    // DIFF／SAME：對方還沒答過那一題
  NOT_PAIR_MISSION: 'NOT_PAIR_MISSION', // 這個任務不是靠交換配對碼完成的（GATHER）
};

/**
 * 表情選單（2026-10-19 試玩回饋「除了揮手跟愛心之外，可以加入自己想表達的表情符號」）。
 * 刻意是固定的一組、不開放自由輸入：投影在全場面前，自由輸入擋不完不雅的字。
 * 順序就是手機選單上的順序。
 */
export const EMOJI_EMOTES = [
  { id: 'HEART', glyph: '💗', label: '愛心' },
  { id: 'LAUGH', glyph: '😂', label: '大笑' },
  { id: 'CLAP', glyph: '👏', label: '拍手' },
  { id: 'LOVE', glyph: '😍', label: '喜歡' },
  { id: 'WOW', glyph: '😮', label: '驚訝' },
  { id: 'THUMB', glyph: '👍', label: '讚' },
  { id: 'PARTY', glyph: '🎉', label: '慶祝' },
  { id: 'THINK', glyph: '🤔', label: '想想' },
  { id: 'SHY', glyph: '🙈', label: '害羞' },
  { id: 'FIRE', glyph: '🔥', label: '燃起來' },
];

/**
 * 角色動作（同一次回饋「角色可以有更多動作」）。沒有頭上的圖示，是角色本身在動：
 * 由 shared/character.js 的 drawCharacter 以位移、旋轉做出來，不需要新的角色圖，
 * 拍照生成、換裝的角色都能做。
 */
export const MOTION_EMOTES = [
  { id: 'JUMP', glyph: '⤴️', label: '跳一下' },
  { id: 'SPIN', glyph: '🌀', label: '轉圈' },
  { id: 'DANCE', glyph: '💃', label: '跳舞' },
];

/** 社交動作白名單（技術文件 M1 §操控輸入發送規格）。揮手另外有「互相揮手」的判定（server/greetings.js） */
// 乾杯已移除（2026-10-17）：EMOTE_GLYPH 與像素角色的碰杯姿勢留著，舊快照裡的動作仍畫得出來
export const ACTIONS = ['WAVE', ...EMOJI_EMOTES.map((e) => e.id), ...MOTION_EMOTES.map((e) => e.id)];

/**
 * 社交動作的頭上圖示。動作類（MOTION_EMOTES）不在這裡：它們不畫圖示，是角色本身在動。
 * 大螢幕與手機端 POV 都要畫，放在協定層避免兩邊各存一份而漂移
 * （與 QUIZ_CHOICES 的顏色符號是同一個理由）。
 */
export const EMOTE_GLYPH = Object.assign(Object.create(null), {
  CHEERS: '🍻', WAVE: '👋',
  ...Object.fromEntries(EMOJI_EMOTES.map((e) => [e.id, e.glyph])),
});

/** 是不是角色動作（不畫頭上圖示） */
export const MOTION_IDS = new Set(MOTION_EMOTES.map((e) => e.id));

/**
 * GREET_RESULT 的 outcome。揮手與乾杯共用（server/greetings.js）。
 * - SENT：揮出去了，等對方回揮（帶 otherName）
 * - MUTUAL：互相揮手成功／CLINK：碰杯成功（帶 otherName）
 * - WAITING：按了乾杯，等身邊的人也按
 * - NOBODY：身邊沒有人
 */
export const GREET_OUTCOME = {
  SENT: 'SENT', MUTUAL: 'MUTUAL', WAITING: 'WAITING', CLINK: 'CLINK', NOBODY: 'NOBODY',
};

/** 搖桿輸入節流頻率：20 Hz = 每 50ms 一次 */
export const INPUT_HZ = 20;
export const INPUT_THROTTLE_MS = 1000 / INPUT_HZ;

/** 大螢幕狀態廣播頻率：30 FPS */
export const SYNC_FPS = 30;

/**
 * 手機端個人視角同步（CLIENT_SYNC）。
 *
 * 與 STAGE_SYNC 的差別是「一對一」而非廣播：每支手機只收到自己
 * 與半徑內的鄰居，而不是全場名冊。
 *
 * 頻率刻意低於大螢幕的 30Hz：
 * 大螢幕只有一條連線，手機則是每人一條。30Hz × 10 人 = 300 則/秒，
 * 而現場無線網路的餘裕已經被貼圖與 STAGE_SYNC 吃掉大半
 * （見 CLAUDE.md「貼圖走 URL，不走 base64」的同一組取捨）。
 *
 * 取 15 而非 10 有兩個理由：
 *   1. 15 整除 30Hz 主迴圈（每 2 個 tick 送一次），節流不會被
 *      「100ms 落在 33.3ms 格線之間」的問題卡到少送一格。
 *   2. 同步週期是操控延遲的最大單一來源（10Hz 平均要等 50ms，
 *      15Hz 降到 33ms）。實測最差情況（10 人全在半徑內）
 *      15Hz 是 116 KB/s，現場無線網路負擔得起。
 */
export const CLIENT_SYNC_HZ = 15;
export const CLIENT_SYNC_MS = 1000 / CLIENT_SYNC_HZ;

/**
 * 鄰居可見半徑（邏輯單位）。
 *
 * 取 Boids 的 Cohesion 半徑（200）再放寬一些：使用者在手機上該看見的，
 * 正是那些正在影響自己角色運動的鄰居。半徑再大只是多送不會互動的人，
 * 每則訊息都要乘以人數與頻率。
 */
export const CLIENT_SYNC_RADIUS = 320;

/**
 * 閒置逾此時間即交還控制權給 Boids（技術文件 M2：3.0 秒）。
 *
 * 這個值放在協定層而非伺服器設定檔，是因為它同時決定了「伺服器何時收回
 * 控制權」與「手機端何時提示使用者角色即將自主漫遊」。兩邊若各存一份副本
 * 必然會在調校時漂移，導致手機顯示「你正在操控」但角色其實已被接管。
 * server/config.js 直接再匯出本常數，不另行定義。
 */
export const IDLE_THRESHOLD_MS = 3000;

/**
 * 場域邏輯座標系。大螢幕負責把這個座標系縮放到實際解析度。
 *
 * 寬度 2596 不是隨便取的，它就是像素場景那張圖的寬度（`pixelKit.ROOM_W`）。
 * 原本是 1920×1080，剛好等於房間室內地板那一塊 —— 而整張圖是 2596×1460，
 * 於是左右各 338px（菜園／露台、大廳／遊戲間）與上方 270px（牆與吊櫃）
 * **永遠站不上人**：投影機有 45% 的畫素在演一個沒有人能走進去的地方。
 *
 * 現在舞台橫向吃滿整張圖，縱向仍然只有室內地板那一段（上面是牆，
 * 下面是樹籬，兩者本來就不該站人）。可站立面積從 54.7% 提升到 74.0%。
 *
 * 對應關係是**純平移、沒有縮放**（畫面 x = 舞台 x，畫面 y = 舞台 y + 270），
 * 見 `PixelScene` 的 GX/GY。改這個值就要同步改那裡，否則角色會整群浮在房間外，
 * 而畫面上只會看起來像「位置怪怪的」，不會有任何錯誤。
 */
export const STAGE = { width: 2596, height: 1080 };

/**
 * 角色最高移動速度（邏輯單位／秒）。
 *
 * 放在協定層是因為兩端都需要它：伺服器用來限制速度，
 * 大螢幕用來換算程式化步態的步頻（速度越快步伐越急）。
 * server/config.js 直接再匯出本常數，不另行定義。
 */
export const MAX_SPEED = 190;

/**
 * 行走判定門檻（邏輯單位／秒）。低於此速度視為靜止。
 *
 * 與 MAX_SPEED 同樣放在協定層：伺服器用它決定回報 IDLE 或 WALK，
 * shared/character.js 用同一個值把程式化步態淡出到零。兩邊必須一致 ——
 * 對不上時會出現「伺服器說 IDLE、畫面上卻還在擺動」的矛盾，
 * 而且兩邊都不會報錯。server/config.js 直接再匯出本常數，不另行定義。
 */
export const WALK_THRESHOLD = 18;

/** 角色渲染狀態，供 M3 決定是否播放彈跳步態（IDLE 為完全靜止） */
export const AGENT_STATE = { IDLE: 'IDLE', WALK: 'WALK' };

/**
 * 角色朝向觀眾的哪一面：正面、背面、側面。
 *
 * 側面只有一張（朝右），朝左由 facing 鏡像得到。邏輯座標的 +y 是朝鏡頭
 * 走近，所以往 +y 走是正面、往 −y 走是背面。
 *
 * STAGE_SYNC 只在不是正面時才帶這個欄位（絕大多數時間大家都站著看鏡頭），
 * 渲染端讀到 undefined 一律當正面。
 */
export const AGENT_VIEW = { FRONT: 'front', BACK: 'back', SIDE: 'side' };

/**
 * 控制模式。
 * ACTIVE / SWARM 是 M2 的兩個常態端點；
 * STAGED 代表場域被鎖定、角色正被帶往指定位置（合照等情境），
 * 此時使用者的操控與群體動力都不生效。
 */
export const AGENT_MODE = { ACTIVE: 'ACTIVE', SWARM: 'SWARM', STAGED: 'STAGED' };
