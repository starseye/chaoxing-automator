/**
 * exam.js — 期末考试执行器
 *
 * 设计约定（按用户要求）：
 *   · 默认认为考试没有人脸识别，正常一路答完并自动提交
 *   · 一旦检测到人脸识别：停在原地、反复提醒，等人脸通过后自动继续并提交
 *
 * 常量的选择：考试只有一次，提交不可逆，所以每一步都记录下来，出问题能复盘。
 */
import fs from 'node:fs';
import { CdpConnection, Page } from './cdp.js';
import { FontDecoder } from './font.js';
import { WorkSheet } from './work.js';
import { COURSE, PORT } from './config.js';
import { PATHS } from './paths.js';
import { answerQuestion } from './quiz-rules.js';

const pad = (n) => String(n).padStart(2, '0');
const clock = () => { const d = new Date(); return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`; };
const log = (...a) => console.log(`[${clock()}]`, ...a);

/** 通用下钻：一路进 iframe 直到找到含 .TiMu 的文档（考试页层级和作业页不同） */
const GENERIC_DESCEND = `
  let doc = document, g = 0;
  while (!doc.querySelector('.TiMu') && g++ < 6) {
    const frames = [...doc.querySelectorAll('iframe')];
    let next = null;
    for (const f of frames) { try { if (f.contentDocument && f.contentDocument.querySelector('.TiMu')) { next = f; break; } } catch (e) {} }
    if (!next) next = frames.find((f) => /exam|work|test/i.test(f.src || '')) || frames[0];
    if (!next) break;
    doc = next.contentDocument || doc;
  }`;

/** 人脸识别守卫：检测 → 提醒 → 轮询等待通过 */
export class FaceGuard {
  constructor(page, { pollMs = 8000, timeoutMs = 30 * 60000, alertFile = PATHS.faceAlert, mode = 'wait' } = {}) {
    this.page = page;
    this.mode = mode;          // wait=等待本人识别；abort=直接放弃（考试策略）
    this.pollMs = pollMs;
    this.timeoutMs = timeoutMs;
    this.alertFile = alertFile;
  }

  /** 检测当前是否有人脸识别待处理 */
  async detect() {
    const raw = await this.page.evaluate(`(() => {
      const docs = [document];
      const collect = (doc, depth) => {
        if (depth > 6) return;
        for (const f of doc.querySelectorAll('iframe')) {
          try { if (f.contentDocument) { docs.push(f.contentDocument); collect(f.contentDocument, depth + 1); } } catch (e) {}
        }
      };
      collect(document, 0);
      let qr = 0, mask = 0, hint = 0;
      for (const d of docs) {
        qr += [...d.querySelectorAll('#fcqrimg')].filter((e) => e.getAttribute('src')).length;
        mask += [...d.querySelectorAll('.chapterVideoFaceMaskDiv')].filter((e) => e.style.display !== 'none').length;
        hint += [...d.querySelectorAll('[class*=face], [id*=face]')].filter((e) => e.offsetParent && /人脸|识别|拍照/.test(e.innerText || '')).length;
      }
      return JSON.stringify({ qr, mask, hint, need: qr + mask + hint > 0 });
    })()`);
    return JSON.parse(raw);
  }

  /** 阻塞直到人脸识别解除（或超时）；期间每轮都提醒 */
  async waitClear(onNotify) {
    const first = await this.detect();
    if (!first.need) return { ok: true, waited: 0 };

    if (this.mode === 'abort') {
      const e = new Error('FACE_REQUIRED');
      e.code = 'FACE_REQUIRED';
      e.detail = first;
      throw e;
    }

    log('⚠⚠ 检测到人脸识别，已暂停，等待本人完成识别 ⚠⚠');
    try {
      fs.writeFileSync(this.alertFile, `检测到人脸识别 ${new Date().toISOString()}\n请在学习通窗口完成人脸识别，完成后脚本会自动继续。\n`);
    } catch { /* 忽略写文件失败 */ }
    if (onNotify) await onNotify(first).catch(() => {});

    // 本地提示音（能在你不在电脑前时引起注意）
    process.stdout.write('\u0007');

    const started = Date.now();
    let round = 0;
    while (Date.now() - started < this.timeoutMs) {
      await new Promise((r) => setTimeout(r, this.pollMs));
      round++;
      const s = await this.detect().catch(() => ({ need: true }));
      if (!s.need) {
        log(`✔ 人脸识别已通过（等待 ${Math.round((Date.now() - started) / 1000)} 秒），继续执行`);
        try { fs.unlinkSync(this.alertFile); } catch { /* 已删除 */ }
        return { ok: true, waited: Math.round((Date.now() - started) / 1000) };
      }
      log(`  … 仍在等待人脸识别（第 ${round} 次检查，已等 ${Math.round((Date.now() - started) / 1000)} 秒）`);
    }
    log('✘ 等待人脸识别超时，停止考试流程');
    return { ok: false, waited: Math.round((Date.now() - started) / 1000) };
  }
}

/** 期末考试执行器 */
export class ExamRunner {
  constructor(page, { onNotify, course } = {}) {
    this.page = page;
    this.course = course || COURSE;
    this.onNotify = onNotify;         // 通知回调
    this.face = new FaceGuard(page, { mode: 'abort' });
    this.log = [];
  }

  async note(msg) { this.log.push(`[${clock()}] ${msg}`); log(msg); }

  /** 从课程壳页进入考试列表，点「进入考试」 */
  async enter() {
    const url =
      'https://mooc1.chaoxing.com/visit/stucoursemiddle' +
      `?courseid=${this.course.courseid}&clazzid=${this.course.clazzid}&cpi=${this.course.cpi}&ismooc2=1&v=2`;
    await this.page.navigate(url, 9000);
    this.page.invalidate();

    await this.page.evaluate(`(() => {
      const a = [...document.querySelectorAll('a')].find((x) => (x.innerText || '').trim() === '考试');
      if (a) a.click();
      return true;
    })()`);
    await new Promise((r) => setTimeout(r, 8000));

    const examUrl = await this.page.evaluate(`(() => {
      const f = [...document.querySelectorAll('iframe')].find((x) => (x.src || '').includes('exam-list'));
      return f ? f.src : null;
    })()`);
    if (!examUrl) throw new Error('找不到考试列表 iframe');
    await this.note('考试列表: ' + examUrl.slice(0, 90));

    await this.page.navigate(examUrl, 9000);
    this.page.invalidate();

    const list = await this.page.evaluate(`(() => {
      const t = (s) => (s || '').replace(/\\s+/g, ' ').trim();
      const btn = [...document.querySelectorAll('a')].find((a) => /进入考试|继续考试/.test(t(a.innerText)));
      const summary = t(document.body.innerText).slice(0, 200);
      return JSON.stringify({ hasBtn: !!btn, btnText: btn ? t(btn.innerText) : null, summary });
    })()`);
    await this.note('考试列表状态: ' + list);
    return JSON.parse(list);
  }

  /** 点「进入考试」并处理开始前的确认弹层 */
  async start() {
    await this.page.evaluate(`(() => {
      const t = (s) => (s || '').replace(/\\s+/g, ' ').trim();
      const btn = [...document.querySelectorAll('a')].find((a) => /进入考试|继续考试/.test(t(a.innerText)));
      if (btn) btn.click();
      return true;
    })()`);
    await new Promise((r) => setTimeout(r, 5000));

    // 人脸识别（开考前）
    const gate = await this.face.waitClear(this.onNotify);
    if (!gate.ok) return { ok: false, reason: 'face-timeout' };

    // 考试须知弹层 → 开始考试
    const started = await this.page.evaluate(`(() => {
      const t = (s) => (s || '').replace(/\\s+/g, ' ').trim();
      const go = [...document.querySelectorAll('a,button')].find((e) => e.offsetParent && /开始考试|进入考试|立即考试|确定/.test(t(e.innerText)));
      if (!go) return JSON.stringify({ clicked: null, text: t(document.body.innerText).slice(0, 160) });
      go.click();
      return JSON.stringify({ clicked: t(go.innerText) });
    })()`);
    await this.note('开始考试: ' + started);
    await new Promise((r) => setTimeout(r, 8000));

    // 可能弹了新窗口，重新挂到含题目的目标
    await this.reattachToExam();
    return { ok: true };
  }

  /** 考试可能在新的标签页打开 */
  async reattachToExam() {
    const targets = await this.page.conn.targets('page');
    const exam = targets.find((t) => /exam-ans|reVersionTest|exam\/test/.test(t.url));
    if (exam && exam.targetId !== this.page.targetId) {
      const { sessionId } = await this.page.conn.send('Target.attachToTarget', { targetId: exam.targetId, flatten: true });
      this.page = new Page(this.page.conn, exam.targetId, sessionId);
      await this.page.enable();
      await this.note('已切换到考试标签页: ' + exam.url.slice(0, 80));
    }
    return this.page;
  }

  /** 读全卷题目（解密后） */
  async readPaper() {
    const gate = await this.face.waitClear(this.onNotify);
    if (!gate.ok) throw new Error('face-timeout');

    const dec = new FontDecoder(this.page);
    const dr = await dec.decryptPage().catch((e) => ({ ok: false, reason: e.message }));
    await this.note('解密: ' + JSON.stringify(dr));

    const raw = await this.page.evaluate(`(() => {${GENERIC_DESCEND}
      return JSON.stringify({
        url: (doc.location.href || '').slice(0, 100),
        count: doc.querySelectorAll('.TiMu').length,
        questions: [...doc.querySelectorAll('.TiMu')].map((q, i) => {
          const typeEl = q.querySelector('input[id^=answertype]');
          return {
            i: i + 1,
            type: typeEl ? Number(typeEl.value) : null,
            title: (q.querySelector('.Zy_TItle') || {}).innerText || '',
            options: [...q.querySelectorAll('li')].map((li) => (li.innerText || '').replace(/\\s+/g, ' ').trim()),
            values: [...q.querySelectorAll('input[type=radio],input[type=checkbox]')].map((x) => x.value),
          };
        }),
      });
    })()`);
    return JSON.parse(raw);
  }

  /** 按答案填全卷（answers: ['A','B','true',...]） */
  async answerAll(answers) {
    const results = [];
    for (let i = 0; i < answers.length; i++) {
      const gate = await this.face.waitClear(this.onNotify);
      if (!gate.ok) return { ok: false, reason: 'face-timeout', results };

      const val = String(typeof answers[i] === 'string' ? answers[i] : answers[i].value);
      const raw = await this.page.evaluate(`(() => {${GENERIC_DESCEND}
        const q = doc.querySelectorAll('.TiMu')[${i}];
        if (!q) return JSON.stringify({ ok: false, reason: 'no-question' });
        const input = [...q.querySelectorAll('input')].find((x) => x.value === ${JSON.stringify(val)});
        if (!input) return JSON.stringify({ ok: false, reason: 'no-option' });
        const li = input.closest('li');
        const target = li.querySelector('a.after') || li.querySelector('label:not(.before)') || input.closest('label') || li;
        target.click();
        if (!input.checked) input.click();
        return JSON.stringify({ ok: input.checked, value: input.value });
      })()`);

      const r = JSON.parse(raw);
      results.push(r);
      await this.note(`第 ${i + 1} 题 → ${val}  ${r.ok ? '✔' : '✘ ' + (r.reason || '')}`);
    }
    return { ok: true, results };
  }

  /** 提交并读结果 */
  async submit() {
    const gate = await this.face.waitClear(this.onNotify);
    if (!gate.ok) return { ok: false, reason: 'face-timeout' };

    const step1 = await this.page.evaluate(`(() => {${GENERIC_DESCEND}
      const w = doc.defaultView, out = {};
      for (const fn of ['btnBlueSubmit', 'submitCheckTimes', 'submitTest', 'saveTest']) {
        try { if (typeof w[fn] === 'function') { w[fn](); out[fn] = 'called'; break; } } catch (e) { out[fn] = 'err:' + String(e).slice(0, 50); }
      }
      return JSON.stringify(out);
    })()`);
    await this.note('提交调用: ' + step1);

    await new Promise((r) => setTimeout(r, 2500));
    const step2 = await this.page.evaluate(`(() => {
      const t = (s) => (s || '').replace(/\\s+/g, ' ').trim();
      const docs = [document];
      const collect = (d, dep) => { if (dep > 6) return; for (const f of d.querySelectorAll('iframe')) { try { if (f.contentDocument) { docs.push(f.contentDocument); collect(f.contentDocument, dep + 1); } } catch (e) {} } };
      collect(document, 0);
      const out = [];
      for (const d of docs) {
        const btn = [...d.querySelectorAll('a,button')].filter((e) => e.offsetParent && /^(确定|确认|是|提交|交卷)$/.test(t(e.innerText)));
        if (btn.length) { btn[0].click(); out.push(t(btn[0].innerText)); break; }
      }
      return JSON.stringify(out);
    })()`);
    await this.note('确认弹层: ' + step2);

    await new Promise((r) => setTimeout(r, 5000));
    const result = await this.page.evaluate(`(() => {${GENERIC_DESCEND}
      return JSON.stringify({ url: (doc.location.href || '').slice(0, 90), text: (doc.body.innerText || '').replace(/\\s+/g, ' ').slice(0, 400) });
    })()`).catch(() => '{}');
    return { ok: true, result: JSON.parse(result || '{}'), trace: this.log };
  }

  /** 无人值守整卷作答：规则引擎逐题给答案，然后提交 */
  async autoAnswerPaper({ submit = true } = {}) {
    const paper = await this.readPaper();
    await this.note(`整卷 ${paper.count} 题，开始规则作答`);
    const values = paper.questions.map((q) => {
      const a = answerQuestion({ type: q.type, title: q.title, options: q.options, values: q.values });
      return a.value || (q.values && q.values[0]);
    });
    const filled = await this.answerAll(values);
    if (!filled.ok) return { ok: false, stage: 'answer', paper, filled };
    if (!submit) return { ok: true, stage: 'filled', paper, filled };
    const submitted = await this.submit();
    return { ok: submitted.ok, stage: 'submitted', paper, submitted };
  }

  /** 全流程：进入 → 开始 → 读卷 → 填答案 → 提交 */
  async run(answersForPaper, { submit = true } = {}) {
    const enter = await this.enter();
    if (!enter.hasBtn) {
      await this.note('没有可进入的考试（可能已完成或未开放）');
      return { ok: false, reason: 'no-exam' };
    }
    await this.start();
    const paper = await this.readPaper();
    await this.note(`读到 ${paper.count} 题`);
    if (!answersForPaper) {
      return { ok: true, stage: 'paper-read', paper };
    }
    const filled = await this.answerAll(answersForPaper);
    if (!filled.ok) return { ok: false, stage: 'answer', ...filled };

    if (!submit) {
      await this.note('已填完，按要求未提交');
      return { ok: true, stage: 'filled', paper, filled };
    }
    const submitted = await this.submit();
    return { ok: submitted.ok, stage: 'submitted', paper, submitted };
  }
}



