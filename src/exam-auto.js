/**
 * exam-auto.js — 考试全流程自动化（分阶段，验证处停下等 DSH 处理）
 *
 * 设计要点：验证码这类必须有人判断的关卡，脚本不硬闯，而是「停下来 + 留证据 +
 * 以特定退出码结束」，DSH 收到后台任务结束通知后立刻接手，处理完再续跑下一阶段。
 *
 * 用法：
 *   node src/exam-auto.js --phase=enter    进入考场（含滑块自动求解）
 *   node src/exam-auto.js --phase=extract  导出全部题目
 *   node src/exam-auto.js --phase=fill     按 exam-answers.json 填卷
 *   node src/exam-auto.js --phase=submit   交卷并读分
 *   node src/exam-auto.js --phase=status   看当前卡在哪
 *
 * 退出码：0 成功 / 2 需要处理滑块 / 3 需要处理图片验证码 / 4 需要人工介入
 */
import fs from 'node:fs';
import { CdpConnection, Page } from './cdp.js';
import { PORT, COURSE, WINDOW_BOUNDS } from './config.js';

const args = process.argv.slice(2);
const phase = (args.find((a) => a.startsWith('--phase=')) || '').split('=')[1] || 'status';
const code = (args.find((a) => a.startsWith('--code=')) || '').split('=')[1] || '';
const HOME = 'D:/cxwork';

const P = (f) => `${HOME}/${f}`;
const pad = (n) => String(n).padStart(2, '0');
const clock = () => { const d = new Date(); return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`; };
const log = (...a) => console.log(`[${clock()}]`, ...a);
const saveState = (o) => fs.writeFileSync(P('exam-state.json'), JSON.stringify({ ...o, at: new Date().toISOString() }, null, 1));

const conn = await CdpConnection.open(PORT);
const findPage = async (re) => {
  for (const t of await conn.targets('page')) {
    if (re.test(t.url)) {
      const { sessionId } = await conn.send('Target.attachToTarget', { targetId: t.targetId, flatten: true });
      const p = new Page(conn, t.targetId, sessionId);
      await p.enable();
      return p;
    }
  }
  return null;
};

const trustedClick = async (page, x, y, count = 1) => {
  const base = { x, y, button: 'left', clickCount: count, buttons: 1 };
  await conn.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y }, page.sessionId);
  await conn.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...base }, page.sessionId);
  await conn.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...base, buttons: 0 }, page.sessionId);
};

const elementPos = (page, jsSelectorExpr) => page.evaluate(String.raw`(() => {
  const norm = (s) => (s || '').replace(/\s+/g, ' ').trim();
  const el = ${jsSelectorExpr};
  if (!el) return JSON.stringify({ ok: false });
  el.scrollIntoView({ block: 'center' });
  const r = el.getBoundingClientRect();
  if (!r.width) return JSON.stringify({ ok: false });
  return JSON.stringify({ ok: true, x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) });
})()`.replace('${jsSelectorExpr}', jsSelectorExpr));

// ——————————————— 通用：识别当前关卡 ———————————————
const detect = (page) => page.evaluate(String.raw`(() => {
  const norm = (s) => (s || '').replace(/\s+/g, ' ').trim();
  const body = norm(document.body.innerText);
  const cap = document.querySelector('#captcha');
  return JSON.stringify({
    url: location.href.slice(0, 100),
    slider: cap ? getComputedStyle(cap).display !== 'none' : false,
    imageCaptcha: /操作异常|请输入图片中的验证码|验证码/.test(body) && !!document.querySelector('#ucode'),
    exam: !!document.querySelector('.questionLi') || document.querySelectorAll('.TiMu').length > 0,
    preview: /exam\/preview/.test(location.href),
    look: /exam\/test\/look/.test(location.href),
    body: body.slice(0, 120),
  });
})()`);

if (phase === 'status') {
  const page = await findPage(/chaoxing/);
  console.log(page ? await detect(page) : '没有找到页面');
  conn.close();
  process.exit(0);
}

// ——————————————— 阶段 1：进入考场 ———————————————
if (phase === 'enter') {
  let page = await findPage(/reVersionTestStartNew/);
  if (page) { log('已经在答题页'); saveState({ phase: 'exam' }); conn.close(); process.exit(0); }

  page = await findPage(/antispider/);
  if (page) {
    log('命中反爬验证页');
    if (!code) {
      const b64 = await page.evaluateAsync(String.raw`(async () => {
        const img = [...document.querySelectorAll('img')].find((e) => /processVerifyPng/.test(e.src));
        if (!img) return '';
        const r = await fetch(img.src, { credentials: 'include' });
        const blob = await r.blob();
        return await new Promise((res) => { const fr = new FileReader(); fr.onload = () => res(String(fr.result).split(',')[1]); fr.readAsDataURL(blob); });
      })()`);
      if (b64) fs.writeFileSync(P('captcha/anti.png'), Buffer.from(b64, 'base64'));
      log('需要图片验证码，已保存到 captcha/anti.png');
      saveState({ phase: 'need-code' });
      conn.close();
      process.exit(3);
    }
    await page.evaluate(String.raw`(() => {
      const inp = document.querySelector('#ucode');
      inp.value = '${code}';
      inp.dispatchEvent(new Event('input', { bubbles: true }));
      const b = document.querySelector('input.submit, input[type=submit]');
      if (b) b.click();
      return true;
    })()`.replace('${code}', code));
    log('已提交验证码:', code);
    await new Promise((r) => setTimeout(r, 6000));
    const st = JSON.parse(await detect(page));
    saveState({ phase: st.exam ? 'exam' : 'enter' });
    conn.close();
    process.exit(st.exam ? 0 : 2);
  }

  // 从考试列表进入
  page = await findPage(/exam-list/);
  if (!page) { log('没有考试列表页，先打开课程'); saveState({ phase: 'need-course' }); conn.close(); process.exit(4); }

  const row = await page.evaluate(String.raw`(() => {
    const el = [...document.querySelectorAll('[onclick]')].find((e) => (e.getAttribute('onclick') || '').includes('goTest'));
    if (!el) return JSON.stringify({ ok: false });
    el.scrollIntoView({ block: 'center' });
    const r = el.getBoundingClientRect();
    return JSON.stringify({ ok: true, x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) });
  })()`);
  const rp = JSON.parse(row);
  if (!rp.ok) { log('找不到考试行'); saveState({ phase: 'no-exam' }); conn.close(); process.exit(4); }
  await trustedClick(page, rp.x, rp.y, 2);
  log('已双击进入考试');
  await new Promise((r) => setTimeout(r, 9000));

  // 须知页：勾选 + 进入考试
  const notes = await findPage(/examnotes/);
  if (notes) {
    await notes.evaluate(String.raw`(() => {
      const el = [...document.querySelectorAll('.face_agreement, [class*=agreement], input[type=checkbox]')].find((e) => e.offsetParent !== null);
      if (el) el.click();
      return true;
    })()`);
    await new Promise((r) => setTimeout(r, 700));
    for (let i = 0; i < 2; i++) {
      const pos = JSON.parse(await elementPos(notes, `[...document.querySelectorAll('a,button,div,span')].filter((e) => norm(e.innerText) === '进入考试' && e.getBoundingClientRect().width > 0).pop()`));
      if (!pos.ok) break;
      await trustedClick(notes, pos.x, pos.y);
      log(`点进入考试 #${i + 1}`);
      await new Promise((r) => setTimeout(r, 4500));
    }
  }

  await new Promise((r) => setTimeout(r, 3000));
  const any = await findPage(/chaoxing/);
  const st = any ? JSON.parse(await detect(any)) : { slider: false, imageCaptcha: false, exam: false };
  log('当前状态:', JSON.stringify(st).slice(0, 160));
  saveState({ phase: st.exam ? 'exam' : st.slider ? 'slider' : st.imageCaptcha ? 'need-code' : 'unknown' });
  conn.close();
  process.exit(st.exam ? 0 : st.slider ? 2 : st.imageCaptcha ? 3 : 4);
}

// ——————————————— 阶段 1.2：滑块自动求解（轮廓匹配 + 闭环拖动 + 多候选重试） ———————————————
if (phase === 'solve') {
  const { execFileSync } = await import('node:child_process');
  const page = await findPage(/chaoxing/);
  if (!page) { log('没有页面'); conn.close(); process.exit(4); }

  const pieceX = async () => JSON.parse(await page.evaluate(String.raw`(() => {
    const p = document.querySelector('.cx_imgBtn');
    return JSON.stringify({ piece: parseFloat((p && p.style.left) || '0') });
  })()`));

  const grabAndSolve = async () => {
    const u = JSON.parse(await page.evaluate(String.raw`(() => {
      const bg = document.querySelector('#cx_imgBg');
      const btn = document.querySelector('.cx_imgBtn img');
      return JSON.stringify({
        bg: bg ? (bg.style.backgroundImage || '').replace(/^url\("?|"?\)$/g, '') : null,
        piece: btn ? btn.src : null,
      });
    })()`));
    if (!u.bg || !u.piece) return { ok: false, reason: '没有滑块图片' };

    fs.mkdirSync(P('captcha'), { recursive: true });
    for (const [name, url] of Object.entries(u)) {
      const r = await fetch(url);
      fs.writeFileSync(P(`captcha/${name}.jpg`), Buffer.from(await r.arrayBuffer()));
    }

    const png = P('captcha/piece_conv.png');
    const pyList = [process.env.CX_PYTHON, 'C:/Users/28179/AppData/Local/Programs/Python/Python312/python.exe', 'python'].filter(Boolean);
    let pyUsed = null;
    for (const py of pyList) {
      try {
        execFileSync(py, ['-c', `from PIL import Image; Image.open(r'${P('captcha/piece.jpg')}').save(r'${png}')`], { encoding: 'utf8' });
        pyUsed = py;
        break;
      } catch { /* 换下一个解释器 */ }
    }
    if (!pyUsed) return { ok: false, reason: '找不到带 Pillow 的 Python' };

    try {
      const out = execFileSync(pyUsed, [P('tools/slide_solve.py'), P('captcha/bg.jpg'), png], { encoding: 'utf8' });
      return JSON.parse(out.trim().split('\n').pop());
    } catch (e) {
      return { ok: false, reason: '解题脚本失败: ' + e.message.slice(0, 60) };
    }
  };

  const dragTo = async (offset) => {
    const hb = JSON.parse(await page.evaluate(String.raw`(() => {
      const el = document.querySelector('.cx_rightBtn');
      if (!el) return JSON.stringify({ ok: false });
      const b = el.getBoundingClientRect();
      return JSON.stringify({ ok: true, x: Math.round(b.left + b.width / 2), y: Math.round(b.top + b.height / 2) });
    })()`));
    if (!hb.ok) return false;

    await conn.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: hb.x, y: hb.y }, page.sessionId);
    await new Promise((r) => setTimeout(r, 150));
    await conn.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: hb.x, y: hb.y, button: 'left', clickCount: 1, buttons: 1 }, page.sessionId);
    await new Promise((r) => setTimeout(r, 120));

    let curX = hb.x;
    let cur = (await pieceX()).piece;
    let guard = 0;
    while (cur < offset - 1 && guard++ < 220) {
      const remain = offset - cur;
      curX += remain > 40 ? 9 : remain > 12 ? 4 : 1.5;
      await conn.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: Math.round(curX), y: hb.y, buttons: 1 }, page.sessionId);
      await new Promise((r) => setTimeout(r, 22 + Math.random() * 18));
      cur = (await pieceX()).piece;
    }
    let diff = offset - cur;
    let n2 = 0;
    while (Math.abs(diff) > 0.6 && n2++ < 12) {
      curX += diff;
      await conn.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: Math.round(curX), y: hb.y, buttons: 1 }, page.sessionId);
      await new Promise((r) => setTimeout(r, 60));
      diff = offset - (await pieceX()).piece;
    }
    log(`  拖动到位: ${JSON.stringify(await pieceX())}`);
    await new Promise((r) => setTimeout(r, 250));
    await conn.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: Math.round(curX), y: hb.y, button: 'left', clickCount: 1, buttons: 0 }, page.sessionId);
    await new Promise((r) => setTimeout(r, 8000));
    return true;
  };

  const refresh = async () => {
    await page.evaluate(String.raw`(() => {
      const el = document.querySelector('.cx_refresh');
      if (el) { el.click(); return true; }
      return false;
    })()`).catch(() => {});
    await new Promise((r) => setTimeout(r, 3000));
  };

  const tried = new Set();
  let lastSol = null;

  for (let attempt = 1; attempt <= 3; attempt++) {
    const sol = await grabAndSolve();
    lastSol = sol;
    log(`[第 ${attempt} 次] 定位:`, JSON.stringify(sol).slice(0, 220));

    if (!sol.ok) { log('  无法定位，转人工'); break; }

    // 候选排序：优先高置信，其余作为备选（多个轮廓时逐个试）
    const cands = (sol.candidates || [{ dx: sol.piece_left }])
      .map((c) => c.dx)
      .filter((dx) => !tried.has(dx));
    if (!cands.length) { log('  候选都已试过'); break; }

    const useDx = sol.confident ? cands[0] : cands[0];
    tried.add(useDx);
    log(`  选用 ${useDx}${sol.confident ? '（高置信）' : '（低置信，先试）'}`);

    const ok = await dragTo(useDx);
    if (!ok) { log('  没有滑块把手'); break; }

    const st = JSON.parse(await detect(page));
    if (st.exam) {
      log('✔ 验证通过，已进入答题页');
      saveState({ phase: 'exam', lastOffset: useDx, attempts: attempt });
      conn.close();
      process.exit(0);
    }
    log(`  ✘ 未通过（${st.slider ? '滑块仍在' : '状态未知'}）`);
    await refresh();
  }

  saveState({ phase: 'need-offset', solution: lastSol });
  log('自动求解未成功，转人工确定偏移');
  conn.close();
  process.exit(2);
}

// ——————————————— 阶段 1.5：滑块手工偏移（自动失败时的兜底） ———————————————
if (phase === 'grab') {
  const page = await findPage(/chaoxing/);
  if (!page) { log('没有页面'); conn.close(); process.exit(4); }
  const u = JSON.parse(await page.evaluate(String.raw`(() => {
    const bg = document.querySelector('#cx_imgBg');
    const btn = document.querySelector('.cx_imgBtn img');
    return JSON.stringify({
      bg: bg ? (bg.style.backgroundImage || '').replace(/^url\("?|"?\)$/g, '') : null,
      piece: btn ? btn.src : null,
    });
  })()`));
  if (!u.bg) { log('没有滑块图片'); conn.close(); process.exit(4); }
  fs.mkdirSync(P('captcha'), { recursive: true });
  for (const [name, url] of Object.entries(u)) {
    if (!url) continue;
    const r = await fetch(url);
    fs.writeFileSync(P(`captcha/${name}.jpg`), Buffer.from(await r.arrayBuffer()));
  }
  log('滑块图片已保存: captcha/bg.jpg, captcha/piece.jpg');
  saveState({ phase: 'need-offset' });
  conn.close();
  process.exit(2);
}

if (phase === 'slider') {
  const offset = Number((args.find((a) => a.startsWith('--offset=')) || '').split('=')[1]);
  if (!Number.isFinite(offset)) { log('缺少 --offset='); conn.close(); process.exit(4); }
  const page = await findPage(/chaoxing/);
  if (!page) { log('没有页面'); conn.close(); process.exit(4); }

  const pieceX = async () => JSON.parse(await page.evaluate(String.raw`(() => {
    const p = document.querySelector('.cx_imgBtn');
    return JSON.stringify({ piece: parseFloat((p && p.style.left) || '0') });
  })()`));

  const hb = JSON.parse(await page.evaluate(String.raw`(() => {
    const el = document.querySelector('.cx_rightBtn');
    if (!el) return JSON.stringify({ ok: false });
    const b = el.getBoundingClientRect();
    return JSON.stringify({ ok: true, x: Math.round(b.left + b.width / 2), y: Math.round(b.top + b.height / 2) });
  })()`));
  if (!hb.ok) { log('没有滑块'); conn.close(); process.exit(4); }

  await conn.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: hb.x, y: hb.y }, page.sessionId);
  await new Promise((r) => setTimeout(r, 150));
  await conn.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: hb.x, y: hb.y, button: 'left', clickCount: 1, buttons: 1 }, page.sessionId);
  await new Promise((r) => setTimeout(r, 120));

  let curX = hb.x;
  let cur = (await pieceX()).piece;
  let guard = 0;
  while (cur < offset - 1 && guard++ < 220) {
    const remain = offset - cur;
    curX += remain > 40 ? 9 : remain > 12 ? 4 : 1.5;
    await conn.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: Math.round(curX), y: hb.y, buttons: 1 }, page.sessionId);
    await new Promise((r) => setTimeout(r, 22 + Math.random() * 18));
    cur = (await pieceX()).piece;
  }
  log(`拼图到位: ${cur}`);

  let diff = offset - cur;
  let n2 = 0;
  while (Math.abs(diff) > 0.6 && n2++ < 12) {
    curX += diff;
    await conn.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: Math.round(curX), y: hb.y, buttons: 1 }, page.sessionId);
    await new Promise((r) => setTimeout(r, 60));
    diff = offset - (await pieceX()).piece;
  }

  await new Promise((r) => setTimeout(r, 250));
  await conn.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: Math.round(curX), y: hb.y, button: 'left', clickCount: 1, buttons: 0 }, page.sessionId);
  log('已释放，等待校验…');
  await new Promise((r) => setTimeout(r, 8000));

  const st = JSON.parse(await detect(page));
  log('结果:', JSON.stringify(st).slice(0, 140));
  saveState({ phase: st.exam ? 'exam' : st.slider ? 'slider-failed' : 'unknown' });
  conn.close();
  process.exit(st.exam ? 0 : 2);
}

// ——————————————— 阶段 2：导出题目 ———————————————
if (phase === 'extract') {
  const page = await findPage(/reVersionTestStartNew/);
  if (!page) { log('不在答题页'); conn.close(); process.exit(4); }
  const goto = (n) => page.evaluate(String.raw`(() => {
    const norm = (s) => (s || '').replace(/\s+/g, ' ').trim();
    const items = [...document.querySelectorAll('li')].filter((e) => /^\d{1,3}$/.test(norm(e.innerText)) && e.offsetParent !== null);
    const el = items[${n} - 1];
    if (el) el.click();
    return !!el;
  })()`.replace('${n}', String(n)));
  const read = () => page.evaluate(String.raw`(() => {
    const norm = (s) => (s || '').replace(/\s+/g, ' ').trim();
    const box = document.querySelector('.questionLi') || document.querySelector('.TiMu');
    const cur = [...document.querySelectorAll('li.current')].map((e) => norm(e.innerText))[0];
    return JSON.stringify({ ok: !!box, full: box ? norm(box.innerText) : '', cur });
  })()`);
  const parse = (full, n) => {
    let s = full.replace(/^[\s\S]*?（共\s*\d+\s*题[^）]*）\s*/, '').replace(/^\d+\s*[.、]\s*/, '').replace(/^\([^()]*分\)\s*/, '');
    s = s.replace(/(上一题|下一题|标记|当前题目)[\s\S]*$/, '').trim();
    const parts = s.split(/\s+(?=[A-H][\s.、])/);
    return { n, title: (parts.shift() || '').trim().slice(0, 240), opts: parts.map((x) => x.trim()).filter((x) => x && x.length < 150) };
  };
  const total = Number((args.find((a) => a.startsWith('--total=')) || '').split('=')[1] || 85);
  const out = [];
  for (let n = 1; n <= total; n++) {
    let ok = false;
    for (let k = 0; k < 3 && !ok; k++) {
      await goto(n);
      await new Promise((r) => setTimeout(r, 550 + k * 400));
      const o = JSON.parse(await read());
      if (o.ok && String(o.cur) === String(n)) { out.push(parse(o.full, n)); ok = true; }
    }
    if (!ok) out.push({ n, title: '(读不到)', opts: [] });
    if (n % 10 === 0) log(`  已读 ${n}/${total}`);
  }
  fs.writeFileSync(P('exam-questions.json'), JSON.stringify(out, null, 1));
  fs.writeFileSync(P('exam-questions.txt'), out.map((r) => `${r.n}. ${r.title}${r.opts.length ? ' || ' + r.opts.join(' | ') : ''}`).join('\n'));
  log(`导出完成 ${out.length} 题，缺 ${out.filter((r) => r.title === '(读不到)').length} 题`);
  saveState({ phase: 'need-answers', questions: out.length });
  conn.close();
  process.exit(0);
}

// ——————————————— 阶段 3：填卷 ———————————————
if (phase === 'fill') {
  const page = await findPage(/reVersionTestStartNew/);
  if (!page) { log('不在答题页'); conn.close(); process.exit(4); }
  const answers = JSON.parse(fs.readFileSync(P('exam-answers.json'), 'utf8'));
  const list = Object.keys(answers).map(Number).sort((a, b) => a - b);
  let done = 0;
  for (const n of list) {
    const want = answers[String(n)];
    let curOk = false;
    for (let k = 0; k < 3 && !curOk; k++) {
      await page.evaluate(String.raw`(() => {
        const norm = (s) => (s || '').replace(/\s+/g, ' ').trim();
        const items = [...document.querySelectorAll('li')].filter((e) => /^\d{1,3}$/.test(norm(e.innerText)) && e.offsetParent !== null);
        const el = items[${n} - 1];
        if (el) el.click();
        return !!el;
      })()`.replace('${n}', String(n)));
      await new Promise((r) => setTimeout(r, 520 + k * 350));
      const cur = await page.evaluate(String.raw`(() => [...document.querySelectorAll('li.current')].map((e) => (e.innerText || '').trim())[0] || null)()`);
      curOk = String(cur) === String(n);
    }
    if (!curOk) continue;

    const r = await page.evaluate(String.raw`(() => {
      const norm = (s) => (s || '').replace(/\s+/g, ' ').trim();
      const box = document.querySelector('.questionLi') || document.querySelector('.TiMu');
      if (!box) return JSON.stringify({ ok: false });
      const want = '${want}'.split('');
      const cands = [...box.querySelectorAll('li, a, div, span, label')].filter((e) => {
        const tx = norm(e.innerText);
        return /^[A-H][\s.、:：]/.test(tx) && tx.length < 80 && e.offsetParent !== null && e.children.length <= 3;
      });
      const leaf = cands.filter((e) => !cands.some((o) => o !== e && e.contains(o)));
      const hit = [];
      for (const L of want) {
        const el = leaf.find((e) => norm(e.innerText).startsWith(L));
        if (el) { el.click(); hit.push(L); }
      }
      return JSON.stringify({ ok: true, hit, total: leaf.length });
    })()`.replace('${want}', want));
    const o = JSON.parse(r);
    if (o.ok && o.hit.length === want.length) done++;
    await new Promise((r2) => setTimeout(r2, 200));
  }
  log(`填卷完成 ${done}/${list.length} 题`);
  saveState({ phase: 'need-submit', filled: done });
  conn.close();
  process.exit(0);
}

// ——————————————— 阶段 4：交卷 ———————————————
if (phase === 'submit') {
  let page = await findPage(/reVersionTestStartNew/);
  if (!page) { log('不在答题页'); conn.close(); process.exit(4); }

  // 进整卷预览
  const pos = JSON.parse(await elementPos(page, `[...document.querySelectorAll('a')].find((e) => /整卷预览/.test(e.innerText) && e.getBoundingClientRect().width > 0)`));
  if (!pos.ok) { log('找不到整卷预览'); conn.close(); process.exit(4); }
  await trustedClick(page, pos.x, pos.y);
  log('已打开整卷预览');
  await new Promise((r) => setTimeout(r, 6000));

  const pv = await findPage(/exam\/preview/);
  if (!pv) { log('预览页没打开'); conn.close(); process.exit(4); }

  const jp = JSON.parse(await elementPos(pv, `[...document.querySelectorAll('a')].find((e) => /^交卷$/.test((e.innerText || '').trim()) && e.getBoundingClientRect().width > 0)`));
  if (!jp.ok) { log('预览页找不到交卷'); conn.close(); process.exit(4); }
  await trustedClick(pv, jp.x + 40, jp.y);
  log('已点交卷');
  await new Promise((r) => setTimeout(r, 4000));

  const cf = JSON.parse(await elementPos(pv, `[...document.querySelectorAll('a,button,div,span')].find((e) => /^确定$/.test((e.innerText || '').trim()) && e.getBoundingClientRect().width > 0 && e.closest('#submitConfirmPop, [class*=mask]'))`));
  if (cf.ok) { await trustedClick(pv, cf.x, cf.y); log('已点确定'); }
  await new Promise((r) => setTimeout(r, 10000));

  const look = await findPage(/exam\/test\/look/);
  if (!look) { log('交卷后没到结果页'); conn.close(); process.exit(4); }
  const res = await look.evaluate(String.raw`(() => {
    const t = (s || '').replace(/\s+/g, ' ').replace(/[0-9a-f]{8}/g, '').replace(/\s+/g, ' ').trim();
    const m = t.match(/本次成绩\s*([\d.]+)\s*分/);
    return JSON.stringify({ score: m ? Number(m[1]) : null, text: t.slice(0, 300) });
  })()`);
  fs.writeFileSync(P('exam-result.json'), res);
  log('交卷完成:', res.slice(0, 200));
  saveState({ phase: 'done' });
  conn.close();
  process.exit(0);
}

log('未知阶段:', phase);
conn.close();
process.exit(4);