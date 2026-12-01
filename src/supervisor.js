/**
 * supervisor.js — 长跑守护壳
 *
 * 职责：
 *   · 从 progress.json 断点续跑，逐节推进直到整门课任务点清零
 *   · 支持暂停：出现 D:/cxwork/PAUSE 文件就在当前节结束后挂起，删掉就继续
 *   · 每节失败重试，连续失败过多则跳过并记账，不整门卡死
 *   · 心跳写 status.json，随时能看跑到哪
 *
 * 用法: node src/supervisor.js [--course=音乐鉴赏] [--auto]
 */
import fs from 'node:fs';
import { CdpConnection, Page } from './cdp.js';
import { CourseTree } from './course.js';
import { SectionRunner } from './runner.js';
import { store } from './store.js';
import { isOnline } from './net.js';
import { SessionGuard } from './session.js';
import { SectionVerifier } from './verify.js';
import { PATHS } from './paths.js';
import { COURSE, PORT, WINDOW_BOUNDS } from './config.js';

const PAUSE_FILE = PATHS.pause;
const STATUS_FILE = PATHS.status;
const DONE_FILE = PATHS.done;
const BLOCKED_FILE = PATHS.blocked;
const thisAttempts = new Map();
const blocked = [];

const args = process.argv.slice(2);
const courseArg = (args.find((a) => a.startsWith('--course=')) || '').split('=')[1] || '音乐鉴赏';
const courseOverride = (() => {
  const c = (args.find((a) => a.startsWith('--ids=')) || '').split('=')[1];
  if (!c) return null;
  const parts = c.split(':');
  const [courseid, clazzid, cpi, name] = parts;
  return { courseid, clazzid, cpi: cpi || COURSE.cpi, name: name || courseArg || courseid };
})();

const pad = (n) => String(n).padStart(2, '0');
const clock = () => { const d = new Date(); return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`; };
const log = (...a) => { const line = `[${clock()}] ${a.join(' ')}`; console.log(line); };

const course = courseOverride || { ...COURSE, name: courseArg };
const paused = () => { try { return fs.existsSync(PAUSE_FILE); } catch { return false; } };

function status(patch) {
  let cur = {};
  try { cur = JSON.parse(fs.readFileSync(STATUS_FILE, 'utf8')); } catch { /* 首次 */ }
  const next = { ...cur, ...patch, updatedAt: new Date().toISOString() };
  fs.writeFileSync(STATUS_FILE, JSON.stringify(next, null, 1));
  return next;
}

const conn = await CdpConnection.open(PORT);
const page = await Page.attach(conn, /chaoxing/);
await page.enable();
await page.setBounds(WINDOW_BOUNDS.visible);

log(`守护启动：课程 ${course.name} (${course.courseid})`);
let round = 0;
let consecutiveFail = 0;

while (true) {
  // 暂停闸：每轮开头检查
  if (paused()) {
    status({ state: 'paused' });
    log('⏸ 检测到 PAUSE，挂起中（删掉 PAUSE 文件或说「继续」）');
    await new Promise((r) => setTimeout(r, 20000));
    continue;
  }

  // 断网闸：网断了做题和上报都白费，直接挂起等恢复
  if (!(await isOnline())) {
    status({ state: 'offline' });
    log('📴 网络中断，暂停等待恢复（不会消耗学时）');
    await new Promise((r) => setTimeout(r, 30000));
    continue;
  }

  round++;
  let sections;
  try {
    const tree = new CourseTree(page, course);
    await tree.open();
    sections = await tree.sections();
  } catch (e) {
    log('读目录失败，30 秒后重试:', e.message);
    await new Promise((r) => setTimeout(r, 30000));
    continue;
  }

  const pending = sections.filter((s) => {
    const st = store.get(s.chapterId);
    if (st.done) return false;
    if (s.remaining === 0) { store.update(s.chapterId, { done: true }); return false; }
    if (st.blocked) {
      // 被跳过的节不永久放弃：隔 2 小时后自动再试一次
      const blockedAt = st.blockedAt ? new Date(st.blockedAt).getTime() : 0;
      if (Date.now() - blockedAt < 2 * 3600 * 1000) return false;
      log(`  ↻ ${s.index} 之前被跳过，已过 2 小时，重新尝试`);
      store.update(s.chapterId, { blocked: false, blockedReason: '' });
    }
    return true;
  });

  status({
    state: 'running',
    course: course.name,
    round,
    total: sections.length,
    pending: pending.length,
    done: sections.length - pending.length,
  });

  if (!pending.length) {
    log(`✔ 全部 ${sections.length} 节完成，守护退出`);
    fs.writeFileSync(DONE_FILE, `课程 ${course.name} 完成于 ${new Date().toISOString()}\n`);
    status({ state: 'finished' });
    break;
  }

  const sec = pending[0];
  log(`→ 第 ${round} 轮：${sec.index} ${sec.name}（剩 ${pending.length} 节）`);
  const runner = new SectionRunner(page, sec.chapterId, course);

  // 每节最多尝试 3 次；失败就记入 blocked 并跳过，绝不无限循环
  const attempts = (thisAttempts.get(sec.chapterId) || 0) + 1;
  thisAttempts.set(sec.chapterId, attempts);

  let ok = false;
  let lastErr = '';
  try {
    ok = await runner.run({ autoAnswer: true });
  } catch (e) {
    lastErr = e.message;
    log(`  失败: ${e.message.slice(0, 90)}`);
    // 会话失效 → 预热一次再重试
    if (/会话失效|章节未开放/.test(e.message)) {
      log('  尝试预热会话…');
      const guard = new SessionGuard(page, course);
      const st = await guard.warm().catch((err) => ({ ok: false, reason: err.message }));
      log('  预热结果:', JSON.stringify(st).slice(0, 120));

      // 如果确实是被踢下线，就停下来等本人扫码，登录成功后自动继续
      if (!st || !st.ok) {
        const li = await guard.isLoggedIn().catch(() => ({ ok: false }));
        if (!li.ok) {
          status({ state: 'waiting-login', hint: '请在浏览器窗口扫码登录' });
          log('🔒 登录已失效。请在浏览器窗口中扫码/登录，登录成功后我会自动继续（最多等 2 小时）');
          let resumed = false;
          for (let i = 0; i < 720; i++) {
            await new Promise((r) => setTimeout(r, 10000));
            const chk = await guard.isLoggedIn().catch(() => ({ ok: false }));
            if (chk.ok) { resumed = true; break; }
            if (i % 6 === 0) log(`  …仍在等待登录（已等 ${Math.round((i + 1) * 10 / 60)} 分钟）`);
          }
          if (resumed) {
            log('✔ 检测到已重新登录，预热会话后继续');
            await guard.warm().catch(() => {});
            thisAttempts.set(sec.chapterId, 0);
            continue;
          }
          log('✘ 等待登录超时（2 小时），守护停止');
          status({ state: 'login-timeout' });
          break;
        }
      }
    } else {
      await new Promise((r) => setTimeout(r, 8000));
    }
  }

  if (ok) {
    consecutiveFail = 0;
    thisAttempts.delete(sec.chapterId);
    store.update(sec.chapterId, { done: true });
  } else {
    consecutiveFail++;

    // 卡住时先回头：核查上一节的视频/作业/提交三项，确认都可能完成后才继续往下
    const idx = sections.findIndex((x) => x.chapterId === sec.chapterId);
    const prev = idx > 0 ? sections[idx - 1] : null;
    if (prev) {
      const verifier = new SectionVerifier(page, course);
      const vr = await verifier
        .ensureComplete(prev.chapterId, { autoAnswer: true })
        .catch((e) => ({ ok: false, error: e.message }));
      log(`  ↩ 上一节 ${prev.index}：${vr.ok ? '已确认全部完成' : '仍不完整'}`);
      if (vr.ok) {
        // 上一节补齐了，当前节的锁大概率已解 → 重置尝试次数再来一次
        thisAttempts.set(sec.chapterId, 0);
        log('  上一节已补齐，下一轮重新尝试当前节');
        await new Promise((r) => setTimeout(r, 3000));
        continue;
      }
    }

    if (attempts >= 3) {
      blocked.push({ chapterId: sec.chapterId, index: sec.index, name: sec.name, attempts, lastErr: lastErr.slice(0, 120) });
      fs.writeFileSync(BLOCKED_FILE, JSON.stringify(blocked, null, 1));
      log(`  ⛔ ${sec.index} 连续 ${attempts} 次未完成，记入 blocked 并跳过`);
      thisAttempts.delete(sec.chapterId);
      store.update(sec.chapterId, { blocked: true, blockedAt: new Date().toISOString(), blockedReason: lastErr.slice(0, 80) });
      consecutiveFail = 0;   // 跳过不算全局失败
    } else {
      log(`  ✘ ${sec.index} 未完成（第 ${attempts}/3 次），下一轮重试`);
    }
  }

  await new Promise((r) => setTimeout(r, 3000));
}

conn.close();







