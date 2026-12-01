/**
 * mute-watch.js — 静音守卫（独立小循环）
 * 超星播放器和浏览器都会在某些时机把 muted 重置，这里每 20 秒压一次。
 * 用法: node src/mute-watch.js [分钟数]
 */
import { CdpConnection, Page } from './cdp.js';
import { PORT } from './config.js';

const minutes = Number(process.argv[2] || 60);
const pad = (n) => String(n).padStart(2, '0');
const clock = () => { const d = new Date(); return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`; };

const conn = await CdpConnection.open(PORT);
const page = await Page.attach(conn, /chaoxing/);
await page.enable();

const deadline = Date.now() + minutes * 60000;
let fixes = 0, checks = 0;

while (Date.now() < deadline) {
  try {
    const raw = await page.evaluate(`(() => {
      let doc = document, g = 0;
      while (!doc.querySelector('video') && g++ < 5) {
        const f = [...doc.querySelectorAll('iframe')].find((x) => (x.src || '').includes('ananas/modules/video')) || doc.querySelector('iframe');
        if (!f) break;
        doc = f.contentDocument || doc;
      }
      const v = doc.querySelector('video');
      if (!v) return JSON.stringify({ video: false });
      const was = v.muted && v.volume === 0;
      v.muted = true;
      v.volume = 0;
      return JSON.stringify({ video: true, wasMuted: was, nowMuted: v.muted, cur: +v.currentTime.toFixed(0), dur: +v.duration.toFixed(0), paused: v.paused });
    })()`);
    const s = JSON.parse(raw);
    checks++;
    if (s.video && !s.wasMuted) {
      fixes++;
      console.log(`[${clock()}] 已重新静音（第 ${fixes} 次）`);
    }
    if (s.video && s.dur > 0 && s.cur >= s.dur - 2) {
      console.log(`[${clock()}] 视频已播完，静音守卫退出`);
      break;
    }
  } catch (e) {
    console.log(`[${clock()}] 检查失败: ${String(e.message).slice(0, 60)}`);
  }
  await new Promise((r) => setTimeout(r, 20000));
}
console.log(`[${clock()}] 静音守卫结束：检查 ${checks} 次，补设静音 ${fixes} 次`);
conn.close();