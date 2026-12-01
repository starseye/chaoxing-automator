/**
 * runner.js — 课程级编排（面向对象）
 *
 * 流程：课程目录 → 逐节（发现卡片 → 播视频 → 做测验）→ 全部完成后进考试
 * 每步落盘，随时可断点续跑。
 */
import fs from 'node:fs';
import path from 'node:path';
import { CdpConnection, Page } from './cdp.js';
import { VideoPlayer } from './player.js';
import { FontDecoder } from './font.js';
import { WorkSheet } from './work.js';
import { CourseTree } from './course.js';
import { store } from './store.js';
import { answerQuestion } from './quiz-rules.js';
import { CX_HOME } from './paths.js';
import { COURSE, PORT, cardsUrl, WINDOW_BOUNDS } from './config.js';

const KB_FILE = path.join(CX_HOME, 'kb', 'harvest.txt');
const STATUS_FILE = path.join(CX_HOME, 'status.json');
function writeStatus(patch) {
  try {
    let cur = {};
    try { cur = JSON.parse(fs.readFileSync(STATUS_FILE, 'utf8')); } catch { /* 首次 */ }
    fs.writeFileSync(STATUS_FILE, JSON.stringify({ ...cur, ...patch, updatedAt: new Date().toISOString() }, null, 1));
  } catch { /* 忽略 */ }
}
const pad = (n) => String(n).padStart(2, '0');
const clock = () => { const d = new Date(); return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`; };
const log = (...a) => console.log(`[${clock()}]`, ...a);

/** 卡片发现：num 递增直到空白，记录每张卡的类型 */
export class CardScanner {
  constructor(page, course = COURSE) { this.page = page; this.course = course; }

  async scan(knowledgeid, maxNum = 6) {
    const cards = [];
    for (let n = 0; n < maxNum; n++) {
      await this.page.navigate(cardsUrl(knowledgeid, n, this.course), 7000);
      this.page.invalidate();
      const info = await this.page.evaluate(`(() => {
        const t = (document.title || '').trim();
        const body = (document.body ? document.body.innerText : '').replace(/\\s+/g, ' ').slice(0, 120);
        const iframes = [...document.querySelectorAll('iframe')].map((f) => f.src || '');
        return JSON.stringify({
          title: t,
          body,
          video: iframes.some((s) => s.includes('ananas/modules/video')),
          work: iframes.some((s) => s.includes('ananas/modules/work')),
        });
      })()`).catch(() => '{}');
      const c = JSON.parse(info || '{}');

      // 会话失效的假页面：绝不能当成「本节没有卡片」，否则会被误标完成
      if (/提交失败|温馨提示|用户登录|404/.test((c.title || '') + ' ' + (c.body || ''))) {
        const err = new Error('会话失效：' + (c.title || c.body || '未知'));
        err.nametag = 'SESSION_EXPIRED';
        throw err;
      }
      if (/章节未开放|无权限|长时间没有操作/.test(c.body || '')) {
        const err = new Error('章节未开放（前置未完成或 token 失效）：' + (c.body || '').slice(0, 40));
        err.nametag = 'LOCKED';
        throw err;
      }

      if (!c.title && !c.video && !c.work) break;   // 空白卡 → 到底了
      cards.push({ num: n, ...c });
    }
    return cards;
  }

  static pick(cards, kind) {
    if (kind === 'video') return cards.find((c) => c.video);
    if (kind === 'work') return cards.find((c) => c.work);
    return undefined;
  }
}

/** 单节执行器 */
export class SectionRunner {
  constructor(page, knowledgeid, course = COURSE) {
    this.page = page;
    this.knowledgeid = knowledgeid;
    this.scanner = new CardScanner(page);
    this.course = course;
  }

  async runVideo(card) {
    if (!card) { log('  · 无视频卡'); return 'skipped'; }
    const player = new VideoPlayer(this.page, { store, sectionId: this.knowledgeid });
    await this.page.navigate(cardsUrl(this.knowledgeid, card.num, this.course), 9000);
    this.page.invalidate();
    await player.locate();
    const saved = store.get(this.knowledgeid);
    const st = await player.start();
    log(`  · 起播 ${st.cur}s/${st.dur}s muted=${st.muted}`);

    // 断点续播：页面重开后从「已看位置 - 30 秒」接上，绝不向前跳到没看过的地方
    if (saved.videoMax > 10 && st.cur < saved.videoMax - 5 && saved.videoMax < (st.dur || 1e9)) {
      const back = Math.max(0, saved.videoMax - 30);
      const r = await player.seekResume(back).catch((e) => ({ ok: false, reason: e.message }));
      if (r.ok) log(`  · 断点续播 → ${Math.round(back)}s（上次看到 ${Math.round(saved.videoMax)}s）`);
    }
    const r = await player.watchFinished({
      tickMs: 15000,
      onTick: (s) => {
        log(`    ${Math.floor(s.cur / 60)}m${pad(Math.round(s.cur % 60))}s / ${Math.floor((s.dur || 0) / 60)}m${pad(Math.round((s.dur || 0) % 60))}s muted=${s.muted}`);
        writeStatus({ stage: 'video', section: this.knowledgeid, cur: Math.round(s.cur), dur: Math.round(s.dur || 0), paused: s.paused });
      },
      onPauseRecovered: (x) => log(x.resumed ? '    ↩ 暂停已恢复' : '    ⚠ 暂停恢复失败'),
    });
    if (r.ok) store.update(this.knowledgeid, { videoDone: true });
    return r.ok;
  }

  async runQuiz(card, { autoAnswer = false } = {}) {
    if (!card) { log('  · 无测验卡'); return 'skipped'; }
    await this.page.navigate(cardsUrl(this.knowledgeid, card.num, this.course), 9000);
    this.page.invalidate();

    const dec = new FontDecoder(this.page);
    const dr = await dec.decryptPage();
    if (!dr.ok) { log('  · 解密失败:', dr.reason); return false; }
    log(`  · 解密完成 ${dr.cracked} 字${dr.fromCache ? '（缓存命中）' : ''}`);

    const sheet = new WorkSheet(this.page);
    await sheet.locate();
    const qs = await sheet.questions();
    log(`  · 读到 ${qs.length} 题`);

    const face = await sheet.faceRecognition();
    if (face.need) { log('  ⚠ 人脸识别，停下等本人'); return false; }

    if (!autoAnswer) {
      for (const q of qs) {
        console.log(`      [${q.i}] ${WorkSheet.typeName(q.type)} ${(q.title || '').replace(/^\d+\s*/, '').slice(0, 46)}`);
        q.options.forEach((o, k) => console.log(`           ${String.fromCharCode(65 + k)}. ${o.slice(0, 30)}`));
      }
      store.update(this.knowledgeid, { quizPending: true, quizCount: qs.length });
      log('  · 题目已提取，等待人工给答案');
      return true;
    }

    // 自动作答：规则优先（题干关键词 → 选项关键词），命中不了才用启发式兜底
    for (const q of qs) {
      const vals = q.values;
      if (!vals.length) continue;
      const a = answerQuestion(q);
      const pick = a.value || vals[0];
      const r = await sheet.choose(q.i, pick);
      log(`      [${q.i}] ${WorkSheet.typeName(q.type)} → ${pick} (${a.by}) ${r.ok ? '✔' : '✘'}`);
    }

    const sub = await sheet.submit();
    const score = (sub.after && sub.after.text || '').match(/本次成绩[:：]\s*(\d+)/);
    const s = score ? Number(score[1]) : null;
    log(`  · 已提交，成绩 ${s === null ? '未知' : s}`);
    store.update(this.knowledgeid, { workDone: true, workScore: s });
    return true;
  }

  /**
   * 边刷边抓：把本节里「非视频、非测验」的卡片（学习目标 / 文档 / PPT）文本存进题库。
   * 为什么不能提前抓全部节：学习通是闯关模式，没解锁的节只会返回「章节未开放」。
   */
  async harvest(cards) {
    const live = cards.filter((c) => !c.video && !c.work);
    if (!live.length) return;
    try {
      fs.mkdirSync(path.dirname(KB_FILE), { recursive: true });
      const parts = [];
      for (const c of live) {
        await this.page.navigate(cardsUrl(this.knowledgeid, c.num, this.course), 6000);
        this.page.invalidate();
        const raw = await this.page.evaluate(`(() => {
          const t = (x) => (x || '').replace(/\\s+/g, ' ').trim();
          return JSON.stringify({ title: document.title, body: t(document.body ? document.body.innerText : '') });
        })()`).catch(() => null);
        if (!raw) continue;
        const o = JSON.parse(raw);
        if (!o.body || /章节未开放|提交失败|页面不存在|无权限/.test(o.body + o.title)) continue;
        parts.push(`[${o.title || '卡片'}] ${o.body}`);
      }
      if (!parts.length) return;
      const header = `\n\n===== ${this.knowledgeid} =====\n`;
      const text = header + parts.join('\n');
      if (fs.existsSync(KB_FILE)) {
        const old = fs.readFileSync(KB_FILE, 'utf8');
        if (!old.includes(`===== ${this.knowledgeid} =====`)) fs.appendFileSync(KB_FILE, text);
      } else {
        fs.writeFileSync(KB_FILE, `课程：${this.course.name || ''}（${this.course.courseid}）\n${text}`);
      }
      log(`  · 题库已收录本节 ${parts.length} 张卡片文本`);
    } catch (e) {
      log('  · 题库收录失败（不影响刷课）: ' + e.message.slice(0, 60));
    }
  }

  async run({ autoAnswer = false } = {}) {
    const cards = await this.scanner.scan(this.knowledgeid);
    log(`  卡片: ${cards.map((c) => `#${c.num}:${c.title || (c.video ? '视频' : c.work ? '测验' : '?')}`).join('  ')}`);

    if (process.env.CX_HARVEST === '1') await this.harvest(cards);

    const vCard = CardScanner.pick(cards, 'video');
    const wCard = CardScanner.pick(cards, 'work');

    if (!vCard && !wCard) {
      const others = cards.filter((c) => !c.video && !c.work).map((c) => c.title || `#${c.num}`);
      log(`  ✘ 本节没有可自动处理的卡片（识别到：${others.join(' / ') || '空'}）`);
      log('     → 若有 PPT/阅读/外链等任务点，脚本不支持，课程任务点不会全绿');
      return false;
    }
    const extras = cards.filter((c) => !c.video && !c.work && c.title);
    if (extras.length) {
      log(`  · 本节还含 ${extras.length} 个非视频/测验卡片（${extras.map((c) => c.title).join('/')}），脚本不处理`);
    }

    const s = store.get(this.knowledgeid);
    if (!s.videoDone) {
      if (vCard) {
        const ok = await this.runVideo(vCard);
        if (!ok) { log('  视频未完成，停在此节'); return false; }
      } else {
        log('  · 本节无视频卡，跳过视频阶段');
        store.update(this.knowledgeid, { videoDone: true, note: 'no-video-card' });
      }
    }
    if (!s.workDone) {
      if (wCard) {
        const ok = await this.runQuiz(wCard, { autoAnswer });
        if (!ok) { log('  测验未完成，停在此节'); return false; }
      } else {
        log('  · 本节无测验卡，跳过测验阶段');
        store.update(this.knowledgeid, { workDone: true, note: 'no-quiz-card' });
      }
    }
    store.update(this.knowledgeid, { done: true });
    return true;
  }
}

/** 课程级编排 */
export class CourseRunner {
  constructor(page, course = COURSE) { this.page = page; this.course = course; }

  async sections() {
    const tree = new CourseTree(this.page, this.course);
    await tree.open();
    return tree.sections();
  }

  async run({ only = null } = {}) {
    const secs = await this.sections();
    log(`课程 ${this.course.name || this.course.courseid} 共 ${secs.length} 节`);
    for (const s of secs) {
      if (only && s.chapterId !== only) continue;
      const st = store.get(s.chapterId);
      log(`→ ${s.index} ${s.name}（剩余任务点 ${s.remaining}${st.done ? '，本程序已标记完成' : ''}）`);
      if (s.remaining === 0 && st.done) { log('  已完成，跳过'); continue; }
      const runner = new SectionRunner(this.page, s.chapterId, this.course);
      const ok = await runner.run({ autoAnswer: true });
      if (!ok) { log('  中断，先停在这里'); return { ok: false, section: s }; }
    }
    return { ok: true };
  }
}

// CLI
if (process.argv[1] && process.argv[1].endsWith('runner.js')) {
  const onlyArg = (process.argv.find((a) => a.startsWith('--only=')) || '').split('=')[1] || null;
  const conn = await CdpConnection.open(PORT);
  const page = await Page.attach(conn, /chaoxing/);
  await page.enable();
  await page.setBounds(WINDOW_BOUNDS.visible);
  const runner = new CourseRunner(page);
  const r = await runner.run({ only: onlyArg });
  log('结束:', JSON.stringify(r));
  conn.close();
}











