/**
 * guide.js — 新手引导用的几个自检/操作命令（给朋友的 DSH 逐步调用）
 *
 *   node src/guide.js --step=env        检查环境（Node / Python / Pillow）
 *   node src/guide.js --step=login      检查登录态
 *   node src/guide.js --step=courses    列出账号下的课程
 *   node src/guide.js --step=show       把浏览器窗口搬到屏幕上（扫码用）
 *   node src/guide.js --step=hide       把窗口收回屏幕外
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { join } from 'node:path';
import { CdpConnection, Page } from './cdp.js';
import { CourseList } from './courses.js';
import { SessionGuard } from './session.js';
import { PORT, COURSE, WINDOW_BOUNDS } from './config.js';
import { CX_HOME } from './paths.js';

const BOUNDS_FILE = join(CX_HOME, 'window-bounds.json');
const saveBounds = (b) => { try { fs.writeFileSync(BOUNDS_FILE, JSON.stringify(b)); } catch { /* 忽略 */ } };
const readSavedBounds = () => { try { return JSON.parse(fs.readFileSync(BOUNDS_FILE, 'utf8')); } catch { return null; } };

const step = (process.argv.slice(2).find((a) => a.startsWith('--step=')) || '').split('=')[1] || 'env';

const PY_LIST = [
  process.env.CX_PYTHON,
  'C:/Users/28179/AppData/Local/Programs/Python/Python312/python.exe',
  'python',
  'py',
].filter(Boolean);

const findPython = () => {
  for (const py of PY_LIST) {
    try {
      execFileSync(py, ['-c', 'from PIL import Image; print("ok")'], { encoding: 'utf8' });
      return py;
    } catch { /* 换下一个 */ }
  }
  return null;
};

if (step === 'env') {
  const nodeOk = process.versions.node;
  const py = findPython();
  console.log(JSON.stringify({
    node: nodeOk,
    nodeOk: true,
    python: py || null,
    pythonWithPillow: !!py,
    note: py ? '环境就绪' : '缺 Python + Pillow：滑块验证无法全自动，会退化为人工拖动（不影响刷课，只影响考试）',
  }, null, 1));
  process.exit(0);
}

const conn = await CdpConnection.open(PORT).catch((e) => {
  console.log(JSON.stringify({ ok: false, reason: '浏览器没开或调试端口没起: ' + e.message.slice(0, 60) }));
  process.exit(2);
});
// 用独立标签页，避免打扰正在运行的刷课进程
let page = null;
let ownTarget = null;
try {
  const created = await conn.send('Target.createTarget', { url: 'about:blank' });
  ownTarget = created.targetId;
  const att = await conn.send('Target.attachToTarget', { targetId: ownTarget, flatten: true });
  page = new Page(conn, ownTarget, att.sessionId);
  await page.enable();
} catch {
  page = await Page.attach(conn, /chaoxing|about:blank|edge/).catch(() => null);
  if (page) await page.enable();
}
if (!page) {
  console.log(JSON.stringify({ ok: false, reason: '找不到浏览器页面' }));
  closeAll();
  process.exit(2);
}
const closeAll = async () => {
  if (ownTarget) await conn.send('Target.closeTarget', { targetId: ownTarget }).catch(() => {});
  conn.close();
};

if (step === 'login') {
  const guard = new SessionGuard(page, COURSE);
  const st = await guard.isLoggedIn();
  console.log(JSON.stringify(st, null, 1));
  closeAll();
  process.exit(st.ok ? 0 : 3);
}

// 屏幕尺寸（按实际分辨率算，不写死坐标）
const screenSize = async () => {
  const raw = await page.evaluate('JSON.stringify({ w: screen.availWidth, h: screen.availHeight, dpr: window.devicePixelRatio })').catch(() => '{"w":1280,"h":800}');
  return JSON.parse(raw);
};

// 枚举显示器（跟主用户那台一样的摆法：放副屏、整屏高度）
const listScreens = () => {
  try {
    const ps = 'Add-Type -AssemblyName System.Windows.Forms; ' +
      '[System.Windows.Forms.Screen]::AllScreens | ForEach-Object { "$($_.DeviceName)|$($_.Primary)|$($_.Bounds.X)|$($_.Bounds.Y)|$($_.Bounds.Width)|$($_.Bounds.Height)" }';
    const out = execFileSync('powershell', ['-NoProfile', '-Command', ps], { encoding: 'utf8' });
    return out.trim().split(/\r?\n/).filter(Boolean).map((line) => {
      const [device, primary, x, y, w, h] = line.split('|');
      return { device, primary: primary === 'True', x: +x, y: +y, width: +w, height: +h };
    });
  } catch {
    return [];
  }
};

// 计算「跟主用户一样」的窗口摆法
const computeLayout = async () => {
  const screens = listScreens();
  if (screens.length >= 2) {
    const sec = screens.find((s) => !s.primary) || screens[1];
    const width = Math.min(1500, sec.width - 40);
    const height = Math.min(sec.height - 60, 980);
    return { bounds: { left: sec.x + 20, top: sec.y + 11, width, height, windowState: 'normal' }, where: `副屏 ${sec.width}x${sec.height}`, screens: screens.length };
  }
  const s = await screenSize();
  const width = Math.max(720, Math.min(1100, Math.round(s.w * 0.72)));
  const height = Math.max(520, Math.min(760, Math.round(s.h * 0.78)));
  return { bounds: { left: Math.max(0, s.w - width - 24), top: 24, width, height, windowState: 'normal' }, where: '单屏，放右侧', screens: screens.length };
};

// 判断保存的位置是否还落在某块屏幕上（换了显示器就不复用）
const savedIsUsable = (b) => {
  if (!b || typeof b.left !== 'number' || b.left < -300) return false;
  const screens = listScreens();
  if (!screens.length) return b.left >= 0;
  return screens.some((s) => b.left + b.width > s.x + 40 && b.left < s.x + s.width - 40 && b.top + b.height > s.y + 40 && b.top < s.y + s.height - 40);
};

const currentBounds = async () => {
  const { bounds } = await conn.send('Browser.getWindowForTarget', { targetId: page.targetId });
  return bounds;
};

const showWindow = async () => {
  const saved = readSavedBounds();
  let layout;
  if (savedIsUsable(saved)) {
    layout = { bounds: { ...saved, windowState: 'normal' }, where: '恢复到上次的位置', screens: listScreens().length };
  } else {
    layout = await computeLayout();
  }
  await page.setBounds(layout.bounds);
  return layout;
};

const hideWindow = async () => {
  const cur = await currentBounds().catch(() => null);
  if (cur && cur.left > -200) saveBounds({ left: cur.left, top: cur.top, width: cur.width, height: cur.height });
  const s = await screenSize();
  const bounds = { left: -(Math.min(1200, s.w) + 100), top: 0, width: Math.min(1000, s.w), height: Math.min(700, s.h), windowState: 'normal' };
  await page.setBounds(bounds);
  return bounds;
};

if (step === 'show' || step === 'default') {
  const layout = await showWindow();
  console.log(JSON.stringify({ ok: true, action: 'shown', ...layout, hint: '窗口已放好，可以一直看着视频播放' }));
  closeAll();
  process.exit(0);
}

// 展示 N 秒再收起（刷新课当天用：让他确认「确实在跑」）
if (step === 'demo') {
  const seconds = Number((process.argv.slice(2).find((a) => a.startsWith('--seconds=')) || '').split('=')[1] || 10);
  const layout = await showWindow();
  await new Promise((r) => setTimeout(r, Math.max(3, seconds) * 1000));
  const hidden = await hideWindow();
  console.log(JSON.stringify({
    ok: true,
    action: 'demo',
    shownFor: seconds,
    shownAt: layout.bounds,
    where: layout.where,
    hiddenAt: hidden,
    hint: `已展示 ${seconds} 秒并收起；下次说「看看」会回到刚才的位置`,
  }));
  closeAll();
  process.exit(0);
}

if (step === 'hide') {
  const bounds = await hideWindow();
  console.log(JSON.stringify({ ok: true, action: 'hidden', bounds, hint: '窗口已移到屏幕外，完全不挡你；说「看看」会回到原来的位置' }));
  closeAll();
  process.exit(0);
}

if (step === 'mini') {
  const s = await screenSize();
  const width = 520;
  const height = 340;
  const bounds = { left: Math.max(0, s.w - width - 12), top: Math.max(0, s.h - height - 60), width, height, windowState: 'normal' };
  await page.setBounds(bounds);
  console.log(JSON.stringify({ ok: true, action: 'mini', bounds, hint: '窗口缩成小窗放在右下角，能看又不挡，播放速度正常' }));
  closeAll();
  process.exit(0);
}
if (step === 'where') {
  const { windowId, bounds } = await conn.send('Browser.getWindowForTarget', { targetId: page.targetId });
  const s = await screenSize();
  const visible = bounds.left > -200;
  console.log(JSON.stringify({ ok: true, windowId, bounds, screen: s, visible }, null, 1));
  closeAll();
  process.exit(0);
}

if (step === 'courses') {
  const guard = new SessionGuard(page, COURSE);
  const st = await guard.isLoggedIn();
  if (!st.ok) {
    console.log(JSON.stringify({ ok: false, reason: '还没登录', detail: st }));
    closeAll();
    process.exit(3);
  }
  const list = await CourseList.fetch(page);
  const rows = list.map((c, i) => ({
    no: i + 1,
    name: c.name,
    progress: c.total ? `${c.done}/${c.total}` : '未开始',
    courseid: c.courseid,
    clazzid: c.clazzid,
    cpi: c.cpi || COURSE.cpi,
    ended: !!c.ended,
  }));
  console.log(JSON.stringify({ ok: true, total: rows.length, courses: rows }, null, 1));
  closeAll();
  process.exit(0);
}

console.log('未知 step:', step);
closeAll();
process.exit(1);




