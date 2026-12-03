/**
 * 頒獎台（2026-12-03）
 *
 *   主辦端按「開始頒獎」→ 大螢幕蓋上頒獎台，依第 3、2、1 名的順序請角色上台
 *   主辦端按「結束頒獎」→ 頒獎台收起，前三名回到場上，頭上戴著金、銀、銅皇冠
 *
 * 名次取「現在還在場上」的積分排行（跟大螢幕右下角的排行榜同一份）：頒獎台是要人
 * 走到投影前面領獎的，已經離開的人站不上去。皇冠跟著這場活動存檔，伺服器重開、
 * 投影機重連都還戴著，直到主辦端拿掉或重新頒一次。
 *
 * 純邏輯：名次由呼叫端算好傳進來。
 */

export const AWARD_PLACES = 3;

export class AwardCeremony {
  constructor() {
    /** 'off'：沒在頒獎；'show'：頒獎台蓋在大螢幕上 */
    this.phase = 'off';
    /** @type {{id: string, name: string, score: number, rank: number, place: number}[]} 這次上台的人 */
    this.winners = [];
    /** @type {{id: string, place: number}[]} 頭上戴皇冠的人（place 1 金、2 銀、3 銅） */
    this.crowns = [];
  }

  /**
   * 開始頒獎。同分同名次（scores.standings 已算好 rank），但台子只有三個位置：
   * 依排行順序取前三個人，台上寫的是他們真正的名次。
   * @param {{id: string, name: string, score: number, rank: number}[]} standings 排好的名次
   * @returns {{ok: boolean, reason?: string}}
   */
  start(standings) {
    const top = standings.filter((r) => r.score > 0).slice(0, AWARD_PLACES);
    if (!top.length) return { ok: false, reason: '場上還沒有人得分，沒有人可以上台' };
    this.phase = 'show';
    this.winners = top.map((r, i) => ({ id: r.id, name: r.name, score: r.score, rank: r.rank, place: i + 1 }));
    return { ok: true };
  }

  /** 結束頒獎：收起頒獎台，台上的人戴上皇冠（取代上一次的） */
  finish() {
    if (this.phase !== 'show') return { ok: false, reason: '現在沒有在頒獎' };
    this.phase = 'off';
    this.crowns = this.winners.map((w) => ({ id: w.id, place: w.place }));
    return { ok: true };
  }

  /** 拿掉皇冠（頒獎台若還開著也一起收掉，不留皇冠） */
  clear() {
    this.phase = 'off';
    this.winners = [];
    this.crowns = [];
  }

  view() {
    return { phase: this.phase, winners: this.phase === 'show' ? this.winners : [], crowns: this.crowns };
  }

  /** 存檔只留皇冠：頒獎台是現場的一段表演，重開後不該又蓋回大螢幕上 */
  export() {
    return { crowns: this.crowns };
  }

  hydrate(dump) {
    const list = Array.isArray(dump?.crowns) ? dump.crowns : [];
    this.crowns = list
      .filter((c) => typeof c?.id === 'string' && Number.isInteger(c.place) && c.place >= 1 && c.place <= AWARD_PLACES)
      .slice(0, AWARD_PLACES);
    return this;
  }
}
