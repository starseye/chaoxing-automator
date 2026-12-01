/**
 * queue.js — 多课程按顺序刷（每门课交给守护进程跑，自带断网/断点/回退/登录等待）
 *
 * 用法：
 *   node src/queue.js --names=音乐鉴赏,大学语文
 *   node src/queue.js --file=courses.txt        # 每行一门：课程名 或 courseid:clazzid:cpi:名称
 *   node src/queue.js --list                    # 只列课程
 *   node src/queue.js --names=... --no-exam     # 不自动考试
 */
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CdpConnection, Page } from './cdp.js';
import { CourseList } from './courses.js';
import { ExamRunner } from './exam.js';
import { COURSE, PORT, WINDOW_BOUNDS } from './config.js';
import { CX_HOME } from './paths.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const namesArg = (args.find((a) => a.startsWith('--names=')) || '').split('=')[1] || '';
const fileArg = (args.find((a) => a.startsWith('--file=')) || '').split('=')[1] || '';
const listOnly = args.includes('--list');
const noExam = args.includes('--no-exam');

const pad = (n) => String(n).padStart(2, '0');
const clock = () => { const d = new Date(); return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`; };
const log = (...a) => console.log(`[${clock()}]`, ...a);

const conn = await CdpConnection.open(PORT);
const page = await Page.attach(conn, /chaoxing/);
await page.enable();
await page.setBounds(WINDOW_BOUNDS.visible);

const all = await CourseList.fetch(page);
log(`账号下共 ${all.length} 门课程`);

if (listOnly) {
  for (const c of all) {
    const prog = c.total ? `${c.done}/${c.total}` : '未开始';
    console.log(`  ${String(c.name).padEnd(24)} ${prog.padEnd(10)} courseid=${c.courseid} clazzid=${c.clazzid} cpi=${c.cpi || COURSE.cpi}`);
  }
  conn.close();
  process.exit(0);
}

// 解析要刷的课程
let wanted = [];
if (fileArg) {
  for (const line of fs.readFileSync(fileArg, 'utf8').split(/\r?\n/).map((s) => s.trim()).filter(Boolean)) {
    if (line.includes(':')) {
      const [courseid, clazzid, cpi, name] = line.split(':');
      wanted.push({ courseid, clazzid, cpi: cpi || COURSE.cpi, name: name || courseid, direct: true });
    } else {
      wanted.push({ name: line });
    }
  }
} else if (namesArg) {
  wanted = namesArg.split(',').map((s) => s.trim()).filter(Boolean).map((name) => ({ name }));
}

if (!wanted.length) { log('未指定课程。用 --names=课程A,课程B 或 --file=courses.txt'); conn.close(); process.exit(0); }

const plan = [];
for (const w of wanted) {
  if (w.direct) { plan.push(w); continue; }
  const hit = all.find((c) => c.name.includes(w.name));
  if (!hit) { log(`⚠ 没找到课程「${w.name}」，跳过`); continue; }
  plan.push({ courseid: hit.courseid, clazzid: hit.clazzid, cpi: hit.cpi || COURSE.cpi, name: hit.name });
}

log(`将按顺序处理 ${plan.length} 门：${plan.map((c) => c.name).join(' → ')}`);
conn.close();

const report = [];
for (let i = 0; i < plan.length; i++) {
  const c = plan[i];
  log('');
  log(`######## 第 ${i + 1}/${plan.length} 门：${c.name} ########`);

  // 1) 章节：交给守护进程（自带断网暂停、断点续播、卡住回退、登录等待）
  const ids = `${c.courseid}:${c.clazzid}:${c.cpi}:${c.name}`;
  const r = spawnSync(process.execPath, [join(__dirname, 'supervisor.js'), `--ids=${ids}`], { stdio: 'inherit' });
  const secOk = r.status === 0;
  log(`  ${secOk ? '✔' : '✘'} ${c.name} 章节阶段结束（退出码 ${r.status}）`);

  // 2) 考试
  let examResult = 'skipped';
  if (!noExam) {
    log(`  → 进入 ${c.name} 期末考试（遇人脸识别则放弃该课考试）`);
    const c2 = await CdpConnection.open(PORT);
    const p2 = await Page.attach(c2, /chaoxing/);
    await p2.enable();
    const er = new ExamRunner(p2, { course: c });
    try {
      const out = await er.autoAnswerPaper({ submit: true });
      examResult = out && out.ok ? 'submitted' : 'failed';
      log(`  ${out && out.ok ? '✔ 考试已提交' : '⚠ 考试未完成'}`);
    } catch (e) {
      if (e.code === 'FACE_REQUIRED') {
        examResult = 'face-required';
        log('  ⏭ 该课考试需要人脸识别，已放弃并进入下一门');
      } else {
        examResult = 'error';
        log('  ⚠ 考试出错:', e.message.slice(0, 80));
      }
    }
    c2.close();
  }

  report.push({ name: c.name, sections: secOk ? 'ok' : 'incomplete', exam: examResult });
  fs.writeFileSync(`${CX_HOME}/queue-report.json`, JSON.stringify(report, null, 1));
}

log('');
log('######## 全部结束 ########');
for (const r of report) {
  const e = r.exam === 'submitted' ? '考试已提交'
    : r.exam === 'face-required' ? '考试因需人脸识别未完成'
    : r.exam === 'failed' ? '考试未完成' : r.exam === 'error' ? '考试出错' : '未考';
  console.log(`  ${r.name}：章节 ${r.sections === 'ok' ? '完成' : '未完成'} | ${e}`);
}
const faceSkipped = report.filter((r) => r.exam === 'face-required');
for (const r of faceSkipped) log(`您的「${r.name}」课程最终考试因为需要人脸识别，未能完成。`);