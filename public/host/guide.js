/**
 * 主辦端的操作引導（2026-12-03）：右下角「?」→ 選一個主題 → 聚光燈逐步導覽。
 *
 * 為什麼做在控制台裡，而不是只寫一份手冊：架設與主持的人多半不會程式，
 * 手冊放在 docs/ 裡他們根本不會打開；需要的是「在畫面上指給我看這顆按鈕在哪」。
 *
 * 參考 Driver.js／Intro.js／Shepherd 的聚光燈導覽，與 Notion、Figma 右下角的說明選單：
 * - 依主題分成短短幾步，不做一條二十步的長導覽 —— 主持人通常只想知道「現在這件事怎麼做」
 * - 選單只列「這個畫面」能看的主題，看過的打勾
 * - 第一次進控制台只在「?」旁邊冒一個小提示問要不要看，不自動把導覽蓋上來
 *
 * 自己寫而不是裝套件：前端相依一律不走 CDN（CLAUDE.md 第 2 條），
 * 而聚光燈導覽的本體就是一個挖洞的遮罩加一個定位的說明框，不值得多一個相依。
 *
 * ⚠ 導覽期間底下的畫面**不能點**（遮罩擋滑鼠、inert 擋鍵盤）。主持人很可能在活動進行中
 *   打開導覽，指到「拍大合照」時手一滑按下去，全場的角色就被拉去排隊了。導覽只負責「指」。
 */

const $ = (s) => document.querySelector(s);
const DONE_KEY = 'pixelair.guide.done';
const INTRO_KEY = 'pixelair.guide.introSeen';

/** 某個 panel（沒有 id 的那種）：從裡面一定有的元素往上找 */
const panelOf = (sel) => () => $(sel)?.closest('.panel') ?? null;

// ─────────────────────────────────────────────────────────────
// 引導內容
//
// 每一步：target（選擇器或回傳元素的函式；找不到或看不見時說明框置中顯示）、
// title、body，以及進這一步前要切到哪：tab（控制台分頁）、act（活動選單裡的玩法）。
// 用詞照畫面上的按鈕原文寫，主持人才對得起來。
// ─────────────────────────────────────────────────────────────
export const GUIDES = [
  {
    id: 'events', screen: 'events', title: '開始一場活動', desc: '建立活動、切換、暫停',
    steps: [
      { target: '#btn-new-event', title: '建立新的一場', body: '每場活動的參與者、積分、節目單都分開存。按這裡取名字、選場景，就會建好並切換過去。' },
      { target: () => $('#events-list .event-row.active') ?? $('#events-list'), title: '現在開著的是這一場', body: '大螢幕和大家的手機連的都是標著「開啟中」的這一場。按「進入控制台」開始帶活動。' },
      { target: () => $('#events-list .event-row.active .event-actions') ?? $('#events-list'), title: '中場休息：暫停', body: '按「暫停」，手機會暫時進不來、大螢幕顯示「活動暫停中」。按「重新開始」恢復，資料都還在。' },
      { target: '.events-howto', title: '活動中不要切換場次', body: '切到別場時，場上的人會被請出去。刪除活動後無法復原，刪之前先確認。' },
    ],
  },
  {
    id: 'setup', screen: 'setup', title: '設定這場活動', desc: '選場景、取名字',
    steps: [
      { target: '#setup-themes', title: '1. 選一個場景', body: '大螢幕的背景。一場活動只用一個場景，之後可以在控制台上方的「修改活動設定」換。' },
      { target: '#event-name', title: '2. 取一個名字', body: '名稱會顯示在大螢幕左上角，例如「新生交流夜」。副標可以不填。' },
      { target: '#btn-setup', title: '3. 進入活動編排', body: '按下去就進控制台了。' },
    ],
  },
  {
    id: 'tour', screen: 'console', title: '認識控制台', desc: '第一次用先看這個，約 1 分鐘', intro: true,
    steps: [
      { target: '.tabs', title: '四個分頁', body: '「節目單」是活動進行中主要看的頁面；「活動選單」設定各種玩法；「參與者」看名單和處理狀況；「系統」平常用不到。' },
      { tab: 'plan', target: '.runsheet', title: '節目單：現場只要按「下一項」', body: '活動前先把流程排好（可以從下面的範本開始），現場照順序一項一項按「下一項」就好。' },
      { tab: 'plan', target: '.autohost-panel', title: '不想自己按？打開自動主持', body: '打開後，場上有 2 人以上系統就會自己輪流出任務、問答、文字雲，最後頒獎。進行中會顯示剩幾秒、幾個人完成；不想玩這一項就按「跳過這一項」。' },
      { tab: 'play', target: '.act-picker', title: '活動選單：四種玩法', body: '任務、文字雲、人物賓果、即時問答。點一下切換，每種玩法都可以直接開始，或「加入節目單」排到流程裡。' },
      { target: '#sp-frame', title: '大螢幕預覽', body: '投影幕上現在的樣子。背對投影幕的時候看這裡就知道大家在看什麼。' },
      { target: '#btn-join-qr', title: '讓大家進場', body: '按這顆，大螢幕會出現 QR Code，大家用手機掃描就能進場。人到齊了再按一次收起來。' },
      { target: panelOf('#ranks'), title: '積分排行與現場動態', body: '誰得了分、誰完成了任務，都會即時出現在右側。' },
      { target: '#guide-fab', title: '忘了怎麼用，隨時按這裡', body: '每一件事都有一段短短的引導：讓大家進場、帶活動、處理狀況、收尾。' },
    ],
  },
  {
    id: 'join', screen: 'console', title: '讓大家進場', desc: '進場 QR、投影大螢幕',
    steps: [
      { target: '.sp-open', title: '先把大螢幕投出去', body: '如果大螢幕還沒開，按「新分頁開啟」，把那個分頁拖到投影機上，按 F11 全螢幕。' },
      { target: '#btn-join-qr', title: '打開進場 QR', body: '大螢幕會出現 QR Code。請大家用手機相機掃描，拍照或選「自訂角色」、取名字後就會出現在大螢幕上。' },
      { target: '#tab-btn-people', title: '看有幾個人進來了', body: '分頁上的數字就是現在場上的人數。手機要跟這台電腦連同一個 Wi-Fi 才進得來。' },
      { target: '#btn-join-qr', title: '人到齊了就收起來', body: '再按一次就會收起 QR。晚到的人進不來時，再打開就好。' },
    ],
  },
  {
    id: 'run', screen: 'console', title: '帶活動', desc: '問答、賓果、文字雲、節目單',
    steps: [
      { tab: 'play', act: 'quiz', target: '.act-picker', title: '先選一種玩法', body: '以「即時問答」為例。其他玩法的操作方式差不多：設定好、按開始。' },
      { tab: 'play', act: 'quiz', target: '#quiz-add', title: '準備題目', body: '在這裡新增題目、點選正確答案。題目會存在這台電腦裡，下次還在。' },
      { tab: 'play', act: 'quiz', target: '#btn-quiz-run', title: '現在就開始', body: '按「開始問答」，大家的手機會跳出題目。公布答案後按「下一題」，整份題庫問完就結束。' },
      { tab: 'play', act: 'quiz', target: '[data-rs-add="quizrun"]', title: '或是排進節目單', body: '按「加入節目單」，輪到這一項時才開始。' },
      { tab: 'plan', target: '.live-control', title: '進行中的活動在這裡控制', body: '下一題、收題、結束賓果……正在跑的玩法的按鈕都會出現在這一格，不用切來切去。' },
      { tab: 'plan', target: () => ($('#btn-rs-next')?.hidden === false ? $('#btn-rs-next') : $('.runsheet')), title: '照節目單往下走', body: '一項結束後按「下一項」，系統會照你排的順序開始下一個活動。' },
    ],
  },
  {
    id: 'trouble', screen: 'console', title: '現場狀況處理', desc: '亂傳訊息、人太少、要休息',
    steps: [
      { tab: 'people', target: panelOf('#people'), title: '有人搗亂：移除', body: '名單每一列最右邊有「移除」，按了那個人會被請出場。有人檢舉私訊時，上方會多一格「被檢舉的訊息」。' },
      { tab: 'people', target: '#npc-panel', title: '人太少、場面太冷', body: '打開 NPC，系統會放幾個電腦角色在場上走動熱場。它們不佔名額、不參加計分。' },
      { target: '#btn-screen-ranks', title: '不想讓大家比分數', body: '把大螢幕右下角的排行榜隱藏起來。分數照樣在算。' },
      { target: '.sp-toggles', title: '角色亂跑、畫面太亂', body: '「閒置漫遊」關掉，沒人操控的角色就停在原地；「配對連線」是配對過的人之間的線，人多時建議關著。' },
      { target: '#btn-screen-sound', title: '台上有人在講話', body: '一鍵關掉大螢幕的音效。' },
      { target: '#btn-events', title: '要休息：到活動列表按「暫停」', body: '暫停期間手機進不來、大螢幕顯示「活動暫停中」，按「重新開始」恢復，資料都在。' },
    ],
  },
  {
    id: 'wrap', screen: 'console', title: '收尾', desc: '頒獎、拍大合照、下載紀錄',
    steps: [
      { target: '#btn-awards', title: '頒獎', body: '按「🏆 開始頒獎」，大螢幕會升起頒獎台，依第 3、2、1 名的順序請前三名上台。再按一次結束，前三名會戴上皇冠。' },
      { target: '#photo-arrange', title: '選合照站位', body: '「原地拍」是大家站在哪就拍在哪；「依互動排位」會把互動最多的人排在中間。' },
      { target: '#btn-photo', title: '拍大合照', body: '所有角色會轉向鏡頭、排好隊形後自動拍。拍完大螢幕會出現下載 QR，大家可以用手機存。' },
      { tab: 'people', target: panelOf('#btn-report-people'), title: '下載活動紀錄', body: '參與者名單和活動紀錄都可以用 Excel 打開。' },
      { target: null, title: '關掉系統', body: '關掉那個黑色的「PixelAir」視窗，系統就停了。下次再雙擊「啟動 PixelAir」，這一場的資料都還在。' },
    ],
  },
  {
    id: 'remote', screen: 'console', title: '用手機當遙控器', desc: '拿著手機邊走邊控',
    steps: [
      { tab: 'system', target: panelOf('#btn-remote-qr'), title: '在這裡顯示 QR', body: '按「顯示遙控器 QR」，用你自己的手機掃描（要連同一個 Wi-Fi），就會直接進控制台，不用輸入密鑰。' },
      { tab: 'system', target: '#btn-remote-qr', title: '⚠ 這個 QR 等於控制台的鑰匙', body: '掃到的人可以移除參與者、出題。不要投影出來、不要給參與者，掃完記得收起來。' },
    ],
  },
];

// ─────────────────────────────────────────────────────────────
// 進度：看過哪些主題（存在這台電腦的瀏覽器；隱私模式下讀寫都可能失敗，失敗就當沒看過）
// ─────────────────────────────────────────────────────────────
function readDone() {
  try { return new Set(JSON.parse(localStorage.getItem(DONE_KEY) ?? '[]')); } catch { return new Set(); }
}
function markDone(id) {
  const done = readDone();
  done.add(id);
  try { localStorage.setItem(DONE_KEY, JSON.stringify([...done])); } catch { /* 略 */ }
}
const introSeen = () => { try { return localStorage.getItem(INTRO_KEY) === '1'; } catch { return true; } };
const setIntroSeen = () => { try { localStorage.setItem(INTRO_KEY, '1'); } catch { /* 略 */ } };

const reducedMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

/** 元素真的看得到嗎（hidden、display:none、在收起來的 details 裡都算看不到） */
function visible(el) {
  if (!el || !el.isConnected) return false;
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.height > 0;
}

const el = (tag, props = {}, ...children) => {
  const n = Object.assign(document.createElement(tag), props);
  n.append(...children);
  return n;
};

/**
 * @param {object} host 控制台提供的操作
 * @param {(id: string) => void} host.selectTab
 * @param {() => string} host.getTab
 * @param {(act: string) => void} host.selectActivity
 * @param {() => string|undefined} host.getActivity
 */
export function initGuide(host) {
  const SCREENS = ['events', 'setup', 'console'];
  /** 目前在哪個畫面；還在輸入密鑰（auth）時是 null */
  const currentScreen = () => SCREENS.find((s) => $(`#${s}`)?.hidden === false) ?? null;

  // ── 右下角的「?」 ──
  const fab = el('button', { id: 'guide-fab', className: 'guide-fab', type: 'button', textContent: '?', title: '操作引導' });
  fab.setAttribute('aria-label', '操作引導');
  fab.setAttribute('aria-haspopup', 'dialog');
  fab.setAttribute('aria-expanded', 'false');
  fab.hidden = true;

  const menuList = el('ul', { className: 'guide-list' });
  const menu = el('div', { id: 'guide-menu', className: 'guide-menu', hidden: true },
    el('div', { className: 'guide-menu-head' },
      el('h2', { id: 'guide-menu-title', textContent: '操作引導' }),
      el('button', { type: 'button', className: 'guide-x', textContent: '×', ariaLabel: '關閉' })),
    el('p', { className: 'guide-menu-sub', textContent: '選一件你現在要做的事，畫面會一步一步指給你看。' }),
    menuList,
    el('p', { className: 'guide-menu-foot', textContent: '導覽中按 Esc 結束，← → 換步。' }));
  menu.setAttribute('role', 'dialog');
  menu.setAttribute('aria-labelledby', 'guide-menu-title');

  // 第一次進控制台的小提示：不是導覽，只是問一聲
  const nudge = el('div', { className: 'guide-nudge', hidden: true },
    el('p', {}, el('b', { textContent: '第一次使用嗎？' }), el('span', { textContent: '用 1 分鐘認識控制台。' })),
    el('div', { className: 'guide-nudge-actions' },
      el('button', { type: 'button', className: 'btn-ghost', textContent: '不用了' }),
      el('button', { type: 'button', className: 'btn-primary', textContent: '開始導覽' })));
  nudge.setAttribute('role', 'status');

  document.body.append(fab, menu, nudge);

  // ── 選單 ──
  function renderMenu() {
    const screen = currentScreen();
    const done = readDone();
    const items = GUIDES.filter((g) => g.screen === screen);
    menuList.replaceChildren(...items.map((g) => {
      const b = el('button', { type: 'button', className: 'guide-item' },
        el('span', { className: 'guide-item-text' },
          el('b', { textContent: g.title }),
          el('span', { textContent: `${g.desc}・${g.steps.length} 步` })),
        el('span', { className: 'guide-check', textContent: done.has(g.id) ? '✓ 看過' : '' }));
      b.addEventListener('click', () => { closeMenu(false); start(g.id); });
      return el('li', {}, b);
    }));
    if (!items.length) menuList.replaceChildren(el('li', { className: 'guide-empty', textContent: '這個畫面沒有引導。' }));
  }

  function openMenu() {
    hideNudge();
    renderMenu();
    menu.hidden = false;
    fab.setAttribute('aria-expanded', 'true');
    menu.querySelector('.guide-item, .guide-x')?.focus();
  }
  function closeMenu(returnFocus = true) {
    if (menu.hidden) return;
    menu.hidden = true;
    fab.setAttribute('aria-expanded', 'false');
    if (returnFocus) fab.focus();
  }
  fab.addEventListener('click', () => (menu.hidden ? openMenu() : closeMenu()));
  menu.querySelector('.guide-x').addEventListener('click', () => closeMenu());
  menu.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); closeMenu(); } });
  // 點選單以外的地方收起（「?」本身由它自己的 click 處理）
  document.addEventListener('pointerdown', (e) => {
    if (!menu.hidden && !menu.contains(e.target) && e.target !== fab) closeMenu(false);
  });

  // ── 第一次進控制台的提示 ──
  function hideNudge() { nudge.hidden = true; }
  const [nudgeNo, nudgeYes] = nudge.querySelectorAll('button');
  nudgeNo.addEventListener('click', () => { setIntroSeen(); hideNudge(); fab.focus(); });
  nudgeYes.addEventListener('click', () => { setIntroSeen(); hideNudge(); start('tour'); });

  // 「?」跟著畫面出現／消失；第一次看到控制台時冒提示
  function syncScreen() {
    const screen = currentScreen();
    fab.hidden = screen === null;
    if (screen === null) { closeMenu(false); hideNudge(); }
    if (screen === 'console' && !introSeen() && !tour) nudge.hidden = false;
    if (screen !== 'console') hideNudge();
  }
  const watcher = new MutationObserver(syncScreen);
  for (const s of ['auth', ...SCREENS]) {
    const node = $(`#${s}`);
    if (node) watcher.observe(node, { attributes: true, attributeFilter: ['hidden'] });
  }
  syncScreen();

  // ─────────────────────────────────────────────────────────────
  // 聚光燈導覽
  // ─────────────────────────────────────────────────────────────
  /** @type {{guide: object, index: number, restore: {tab: string, act: string|undefined}, inerted: Element[]}|null} */
  let tour = null;

  // 透明的擋板（吃掉所有點擊）＋ 挖洞的聚光燈（用一圈超大的 box-shadow 把洞以外壓暗）＋ 說明框
  const blocker = el('div', { className: 'guide-blocker', hidden: true });
  const spot = el('div', { className: 'guide-spot', hidden: true });
  const pop = el('div', { className: 'guide-pop', hidden: true });
  pop.setAttribute('role', 'dialog');
  pop.setAttribute('aria-modal', 'true');
  pop.setAttribute('aria-labelledby', 'guide-pop-title');
  pop.setAttribute('aria-describedby', 'guide-pop-body');
  const popCount = el('span', { className: 'guide-count' });
  const popTitle = el('h3', { id: 'guide-pop-title' });
  const popBody = el('p', { id: 'guide-pop-body' });
  const popDots = el('span', { className: 'guide-dots' });
  const btnClose = el('button', { type: 'button', className: 'guide-x', textContent: '×', ariaLabel: '結束導覽' });
  const btnPrev = el('button', { type: 'button', className: 'btn-ghost', textContent: '上一步' });
  const btnNext = el('button', { type: 'button', className: 'btn-primary', textContent: '下一步' });
  pop.append(
    el('div', { className: 'guide-pop-head' }, popCount, btnClose),
    popTitle, popBody,
    el('div', { className: 'guide-pop-foot' }, popDots, el('div', { className: 'guide-pop-btns' }, btnPrev, btnNext)),
  );
  document.body.append(blocker, spot, pop);

  btnClose.addEventListener('click', () => end(false));
  btnPrev.addEventListener('click', () => go(tour.index - 1));
  btnNext.addEventListener('click', () => (tour.index >= tour.guide.steps.length - 1 ? end(true) : go(tour.index + 1)));
  // 點遮罩不關：主持人點錯地方就整段重來太挫折。關閉一律走 × 或 Esc
  blocker.addEventListener('click', (e) => e.preventDefault());

  function start(id) {
    const guide = GUIDES.find((g) => g.id === id);
    if (!guide || tour) return;
    // 底下的畫面退出鍵盤與輔助技術（同控制器的 pushOverlay，見 UI-STYLING「覆蓋層擋得住視線，擋不住鍵盤」）
    const inerted = SCREENS.map((s) => $(`#${s}`)).filter((n) => n && !n.inert);
    for (const n of inerted) n.inert = true;
    fab.inert = true;
    tour = { guide, index: 0, restore: { tab: host.getTab(), act: host.getActivity() }, inerted };
    blocker.hidden = false;
    pop.hidden = false;
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    document.addEventListener('keydown', onKey, true);
    go(0);
  }

  function end(completed) {
    if (!tour) return;
    const { guide, restore, inerted } = tour;
    tour = null;
    if (completed) markDone(guide.id);
    if (guide.id === 'tour') setIntroSeen();
    for (const n of inerted) n.inert = false;
    fab.inert = false;
    blocker.hidden = true;
    spot.hidden = true;
    pop.hidden = true;
    window.removeEventListener('resize', place);
    window.removeEventListener('scroll', place, true);
    document.removeEventListener('keydown', onKey, true);
    // 導覽切過的分頁、玩法換回原本那一頁：主持人看完引導，不該發現自己被帶到別的地方
    if (guide.screen === 'console') {
      if (restore.act) host.selectActivity(restore.act);
      if (restore.tab) host.selectTab(restore.tab);
    }
    fab.focus();
  }

  function onKey(e) {
    if (!tour) return;
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); end(false); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); btnNext.click(); }
    else if (e.key === 'ArrowLeft' && tour.index > 0) { e.preventDefault(); btnPrev.click(); }
    else if (e.key === 'Tab') {
      // 焦點留在說明框裡（底下已經 inert，但「?」以外的 body 子節點仍可能吃到焦點）
      const items = [...pop.querySelectorAll('button')].filter((b) => !b.hidden);
      const i = items.indexOf(document.activeElement);
      if (i === -1 || (e.shiftKey && i === 0) || (!e.shiftKey && i === items.length - 1)) {
        e.preventDefault();
        items[e.shiftKey ? items.length - 1 : 0].focus();
      }
    }
  }

  let currentTarget = null;

  function resolveTarget(step) {
    if (!step.target) return null;
    const t = typeof step.target === 'function' ? step.target() : $(step.target);
    return visible(t) ? t : null;
  }

  function go(index) {
    if (!tour) return;
    const steps = tour.guide.steps;
    tour.index = Math.max(0, Math.min(index, steps.length - 1));
    const step = steps[tour.index];
    if (step.tab) host.selectTab(step.tab);
    if (step.act) host.selectActivity(step.act);

    currentTarget = resolveTarget(step);
    const last = tour.index === steps.length - 1;
    popCount.textContent = `${tour.guide.title}・第 ${tour.index + 1} 步，共 ${steps.length} 步`;
    popTitle.textContent = step.title;
    popBody.textContent = step.body;
    popDots.replaceChildren(...steps.map((_, i) => el('i', { className: i === tour.index ? 'on' : '' })));
    btnPrev.hidden = tour.index === 0;
    btnNext.textContent = last ? '完成' : '下一步';

    if (currentTarget) {
      // 先捲到看得到再定位：平滑捲動的過程中 scroll 事件會一路重新定位，聚光燈跟著走
      const r = currentTarget.getBoundingClientRect();
      const offscreen = r.top < 0 || r.bottom > window.innerHeight || r.left < 0 || r.right > window.innerWidth;
      if (offscreen) currentTarget.scrollIntoView({ block: 'center', inline: 'nearest', behavior: reducedMotion() ? 'auto' : 'smooth' });
    }
    place();
    btnNext.focus();
  }

  const PAD = 6;
  const GAP = 12;
  const MARGIN = 16;

  /** 聚光燈框住目標，說明框放在旁邊放得下的那一側（下 → 上 → 右 → 左），都放不下就壓在畫面下緣 */
  function place() {
    if (!tour) return;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const pw = pop.offsetWidth;
    const ph = pop.offsetHeight;
    const t = currentTarget && visible(currentTarget) ? currentTarget.getBoundingClientRect() : null;

    if (!t) {
      // 沒有目標（或目標看不見）：整片壓暗，說明框置中
      spot.hidden = false;
      Object.assign(spot.style, { left: `${vw / 2}px`, top: `${vh / 2}px`, width: '0px', height: '0px' });
      spot.classList.add('no-target');
      Object.assign(pop.style, { left: `${Math.max(MARGIN, (vw - pw) / 2)}px`, top: `${Math.max(MARGIN, (vh - ph) / 2)}px` });
      return;
    }

    spot.classList.remove('no-target');
    spot.hidden = false;
    const s = {
      left: Math.max(4, t.left - PAD), top: Math.max(4, t.top - PAD),
      right: Math.min(vw - 4, t.right + PAD), bottom: Math.min(vh - 4, t.bottom + PAD),
    };
    Object.assign(spot.style, {
      left: `${s.left}px`, top: `${s.top}px`, width: `${s.right - s.left}px`, height: `${s.bottom - s.top}px`,
    });

    const clampX = (x) => Math.min(Math.max(MARGIN, x), vw - pw - MARGIN);
    const clampY = (y) => Math.min(Math.max(MARGIN, y), vh - ph - MARGIN);
    const centerX = (s.left + s.right) / 2 - pw / 2;
    const centerY = (s.top + s.bottom) / 2 - ph / 2;
    const options = [
      { fits: s.bottom + GAP + ph <= vh - MARGIN, x: clampX(centerX), y: s.bottom + GAP },
      { fits: s.top - GAP - ph >= MARGIN, x: clampX(centerX), y: s.top - GAP - ph },
      { fits: s.right + GAP + pw <= vw - MARGIN, x: s.right + GAP, y: clampY(centerY) },
      { fits: s.left - GAP - pw >= MARGIN, x: s.left - GAP - pw, y: clampY(centerY) },
    ];
    const pick = options.find((o) => o.fits) ?? { x: clampX(centerX), y: vh - ph - MARGIN };
    Object.assign(pop.style, { left: `${pick.x}px`, top: `${pick.y}px` });
  }

  return { start, openMenu };
}
