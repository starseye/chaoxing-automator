/**
 * fill-exam.js — 按答案填卷
 * 用法: node src/fill-exam.js [--dry] [--from=1] [--to=85]
 */
import fs from 'node:fs';
import { CdpConnection, Page } from './cdp.js';
import { PORT } from './config.js';

const args = process.argv.slice(2);
const dry = args.includes('--dry');
const from = Number((args.find((a) => a.startsWith('--from=')) || '').split('=')[1] || 1);
const to = Number((args.find((a) => a.startsWith('--to=')) || '').split('=')[1] || 85);
const answers = JSON.parse(fs.readFileSync('D:/cxwork/exam-answers.json', 'utf8'));

const conn = await CdpConnection.open(PORT);
const ts = await conn.targets('page');
const t = ts.find((x) => /reVersionTestStartNew/.test(x.url));
if (!t) { console.log('没有答题页'); conn.close(); process.exit(1); }
const { sessionId } = await conn.send('Target.attachToTarget', { targetId: t.targetId, flatten: true });
const page = new Page(conn, t.targetId, sessionId);
await page.enable();

const goto = (n) => page.evaluate(String.raw`(() => {
  const norm = (s) => (s || '').replace(/\s+/g, ' ').trim();
  const items = [...document.querySelectorAll('li')].filter((e) => /^\d{1,3}$/.test(norm(e.innerText)) && e.offsetParent !== null);
  const el = items[${n} - 1];
  if (!el) return false;
  el.click();
  return true;
})()`.replace('${n}', String(n)));

const pick = (letters) => page.evaluate(String.raw`(() => {
  const norm = (s) => (s || '').replace(/\s+/g, ' ').trim();
  const box = document.querySelector('.questionLi') || document.querySelector('.TiMu');
  if (!box) return JSON.stringify({ ok: false, reason: 'no-box' });
  const want = '${letters}'.split('');
  const cands = [...box.querySelectorAll('li, a, div, span, label')].filter((e) => {
    const tx = norm(e.innerText);
    return /^[A-H][\s.、:：]/.test(tx) && tx.length < 80 && e.offsetParent !== null && e.children.length <= 3;
  });
  // 去重：同一选项可能匹配到多层，保留最内层
  const leaf = cands.filter((e) => !cands.some((o) => o !== e && e.contains(o)));
  const done = [];
  for (const L of want) {
    const el = leaf.find((e) => norm(e.innerText).startsWith(L));
    if (el) { el.click(); done.push(L); }
  }
  return JSON.stringify({ ok: true, total: leaf.length, clicked: done, sample: leaf.slice(0, 6).map((e) => norm(e.innerText).slice(0, 10)) });
})()`.replace('${letters}', letters));

const state = () => page.evaluate(String.raw`(() => {
  const norm = (s) => (s || '').replace(/\s+/g, ' ').trim();
  const cur = [...document.querySelectorAll('li.current')].map((e) => norm(e.innerText))[0];
  return cur || null;
})()`);

for (let n = from; n <= to; n++) {
  const ans = answers[String(n)];
  if (!ans) continue;
  let curOk = false;
  for (let attempt = 0; attempt < 3 && !curOk; attempt++) {
    await goto(n);
    await new Promise((r) => setTimeout(r, 500 + attempt * 350));
    curOk = (await state()) === String(n);
  }
  if (!curOk) { console.log(`  ${n} 切换失败`); continue; }

  if (dry) {
    const r = await page.evaluate(String.raw`(() => {
      const norm = (s) => (s || '').replace(/\s+/g, ' ').trim();
      const box = document.querySelector('.questionLi') || document.querySelector('.TiMu');
      const cands = [...box.querySelectorAll('li, a, div, span, label')].filter((e) => {
        const tx = norm(e.innerText);
        return /^[A-H][\s.、:：]/.test(tx) && tx.length < 80 && e.offsetParent !== null;
      });
      return JSON.stringify(cands.slice(0, 8).map((e) => norm(e.innerText).slice(0, 20)));
    })()`);
    console.log(`  ${n} → ${ans} | 可选元素: ${r}`);
    break;
  }

  const res = await pick(ans);
  const o = JSON.parse(res);
  const good = o.ok && o.clicked.length === ans.split('').length;
  console.log(`  ${n} → ${ans} ${good ? '✔' : '✘ ' + res.slice(0, 90)}`);
  await new Promise((r) => setTimeout(r, 220));
}
conn.close();