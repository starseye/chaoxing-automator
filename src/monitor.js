/**
 * monitor.js — 单节视频看守器（面向对象入口）
 * 用法:
 *   node src/monitor.js <knowledgeid>              # 重新打开视频卡片并看守
 *   node src/monitor.js <knowledgeid> --attach     # 接管当前已打开的视频页（不重新导航，进度不归零）
 *   node src/monitor.js <knowledgeid> --hide       # 窗口放屏幕外（需浏览器带遮挡关闭参数）
 */
import { CdpConnection, Page } from './cdp.js';
import { VideoPlayer } from './player.js';
import { CARD, cardsUrl, WINDOW_BOUNDS, PORT } from './config.js';
import { store } from './store.js';

const pad = (n) => String(n).padStart(2, '0');
const clock = () => {
  const d = new Date();
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
};
const log = (...a) => console.log(`[${clock()}]`, ...a);
const mmss = (s) => `${Math.floor(s / 60)}m${pad(Math.round(s % 60))}s`;

class MonitorApp {
  constructor({ knowledgeid, num = CARD.VIDEO, hide = false, attach = false }) {
    this.knowledgeid = knowledgeid;
    this.num = num;
    this.hide = hide;
    this.attach = attach;
    this.conn = null;
    this.page = null;
    this.player = null;
  }

  async boot() {
    this.conn = await CdpConnection.open(PORT);
    log('已连接:', this.conn.browserVersion);
    this.page = await Page.attach(this.conn, /chaoxing/);
    await this.page.enable();
    await this.page.setBounds(this.hide ? WINDOW_BOUNDS.hidden : WINDOW_BOUNDS.visible);
    log('窗口位置:', this.hide ? '屏幕外' : '副屏');
    return this;
  }

  async openVideoCard() {
    const url = cardsUrl(this.knowledgeid, this.num);
    log('打开视频卡片 num=' + this.num);
    await this.page.navigate(url, 10000);
    this.page.invalidate();
    return this;
  }

  async watch() {
    const saved = store.get(this.knowledgeid);
    log(`断点: 已看 ${saved.videoMax}s / ${saved.videoDur || '?'}s  视频完成=${saved.videoDone}`);

    this.player = new VideoPlayer(this.page, { store, sectionId: this.knowledgeid });
    await this.player.locate();

    let first;
    if (this.attach) {
      first = (await this.player.resumeIfPaused()).st;   // 接管模式不 load，避免进度归零
      log('接管状态:', JSON.stringify(first));
    } else {
      first = await this.player.start();
      log('起播状态:', JSON.stringify(first));
      // 页面从 0 重新开始时，往回拨到「上次看到的位置 - 30 秒」
      if (saved.videoMax > 10 && first && first.cur < saved.videoMax) {
        const back = Math.max(0, saved.videoMax - 30);
        const r = await this.player.seekTo(back).catch((e) => ({ seeked: false, reason: e.message }));
        log('断点续播:', JSON.stringify(r.seeked ? { to: back, state: r.state } : r));
      }
    }

    return this.player.watchFinished({
      tickMs: 15000,
      maxMinutes: 90,
      onTick: (st) => {
        const pct = st.dur ? ((st.cur / st.dur) * 100).toFixed(0) : '?';
        log(`进度 ${mmss(st.cur)}/${mmss(st.dur)} ${pct}% paused=${st.paused} rs=${st.rs} muted=${st.muted}`);
      },
      onPauseRecovered: (r) => log(r.resumed ? `↩ 暂停已恢复（${r.via}）` : '⚠ 暂停且恢复失败'),
    });
  }

  async run() {
    await this.boot();
    if (this.attach) log('接管模式：不重新打开卡片，直接看守当前视频');
    else await this.openVideoCard();
    const result = await this.watch();
    log('看守结束:', result.reason);
    return result;
  }
}

const args = process.argv.slice(2);
const knowledgeid = args.find((a) => !a.startsWith('--')) || '916003673';
const numArg = args.find((a) => a.startsWith('--num='));
const app = new MonitorApp({
  knowledgeid,
  num: numArg ? numArg.split('=')[1] : CARD.VIDEO,
  hide: args.includes('--hide'),
  attach: args.includes('--attach'),
});

app
  .run()
  .then((r) => { log('完成:', JSON.stringify(r && r.reason || r)); process.exit(0); })
  .catch((e) => { log('失败:', e.message); process.exit(1); });