/**
 * all.js — 跨课程连跑
 *
 * 用法:
 *   node src/all.js --list                     只列课程
 *   node src/all.js --names=音乐鉴赏,大学语文    指定课程（按顺序）
 *   node src/all.js --limit=2                  按列表顺序跑前 2 门
 *   node src/all.js --names=音乐鉴赏 --dry      只跑节规划，不实际播放
 */
import { CdpConnection, Page } from './cdp.js';
import { CourseList } from './courses.js';
import { CourseRunner } from './runner.js';
import { COURSE, PORT, WINDOW_BOUNDS } from './config.js';
import { store } from './store.js';

const args = process.argv.slice(2);
const namesArg = (args.find((a) => a.startsWith('--names=')) || '').split('=')[1] || '';
const onlyNames = namesArg ? namesArg.split(',').map((s) => s.trim()).filter(Boolean) : null;
const limit = Number((args.find((a) => a.startsWith('--limit=')) || '').split('=')[1] || 0);
const listOnly = args.includes('--list');
const dry = args.includes('--dry');

const pad = (n) => String(n).padStart(2, '0');
const clock = () => { const d = new Date(); return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`; };
const log = (...a) => console.log(`[${clock()}]`, ...a);

const conn = await CdpConnection.open(PORT);
const page = await Page.attach(conn, /chaoxing/);
await page.enable();
await page.setBounds(WINDOW_BOUNDS.visible);

const all = await CourseList.fetch(page);
log(`课程总数 ${all.length}`);

let picked = all.filter((c) => !c.ended);
if (onlyNames) picked = picked.filter((c) => onlyNames.some((n) => c.name.includes(n)));
if (limit > 0) picked = picked.slice(0, limit);

if (listOnly) {
  for (const c of picked) {
    const p = c.total ? `${c.done}/${c.total}` : '?';
    console.log(`  ${c.name.padEnd(20)} ${p.padEnd(10)} courseid=${c.courseid}`);
  }
  conn.close();
  process.exit(0);
}

log(`本次要跑 ${picked.length} 门: ${picked.map((c) => c.name).join(' / ')}`);

const report = [];
for (const c of picked) {
  const course = { name: c.name, courseid: c.courseid, clazzid: c.clazzid, cpi: COURSE.cpi, userId: 425575748 };
  log(`\n=== 开始课程：${course.name} (${course.courseid}) ===`);
  const runner = new CourseRunner(page, course);
  const sections = await runner.sections().catch((e) => { log('读目录失败:', e.message); return []; });
  log(`  共 ${sections.length} 节`);

  const pending = sections.filter((s) => {
    const st = store.get(s.chapterId);
    return !(st.done && s.remaining === 0);
  });
  log(`  待完成 ${pending.length} 节`);

  if (dry) {
    report.push({ course: course.name, sections: sections.length, pending: pending.length, mode: 'dry' });
    continue;
  }

  const r = await runner.run().catch((e) => ({ ok: false, error: e.message }));
  report.push({ course: course.name, sections: sections.length, pending: pending.length, result: r });
  log(`  课程结束: ${JSON.stringify(r)}`);

  if (r && r.ok === false) {
    log('  该课程中断，停止后续课程以免连锁失败');
    break;
  }
}

log('\n===== 总报告 =====');
for (const r of report) console.log(' ', JSON.stringify(r));
conn.close();