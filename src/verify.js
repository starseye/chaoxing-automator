/**
 * verify.js — 章节完成度核查与修复
 *
 * 卡住时先回头检查「上一节」：视频看完了吗？作业做了吗？提交了吗？
 * 三项都确认完成，才允许继续下一章。
 */
import { CourseTree } from './course.js';
import { SectionRunner, CardScanner } from './runner.js';
import { store } from './store.js';
import { cardsUrl } from './config.js';

const pad = (n) => String(n).padStart(2, '0');
const clock = () => { const d = new Date(); return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`; };
const log = (...a) => console.log(`[${clock()}]`, ...a);

export class SectionVerifier {
  constructor(page, course) {
    this.page = page;
    this.course = course;
  }

  /** 从目录里读某节的剩余任务点数 */
  async remainingOf(chapterId) {
    try {
      const tree = new CourseTree(this.page, this.course);
      await tree.open();
      const secs = await tree.sections();
      const hit = secs.find((s) => s.chapterId === String(chapterId));
      return hit ? hit.remaining : null;
    } catch (e) {
      log('  读取任务点失败:', e.message.slice(0, 60));
      return null;
    }
  }

  /** 打开某节，实地检查视频是否看完、作业是否提交 */
  async inspect(chapterId) {
    const remaining = await this.remainingOf(chapterId);
    const sectionDone = remaining === null || remaining === 0;

    const scanner = new CardScanner(this.page, this.course);
    let cards = [];
    try {
      cards = await scanner.scan(chapterId);
    } catch (e) {
      return { ok: false, reason: '扫描失败: ' + e.message.slice(0, 60), video: null, work: null, remaining };
    }

    const vCard = CardScanner.pick(cards, 'video');
    const wCard = CardScanner.pick(cards, 'work');
    const saved = store.get(chapterId);

    let video = { exists: !!vCard, done: false, detail: '' };
    if (!vCard) {
      video = { exists: false, done: true, detail: '本节无视频卡' };
    } else {
      await this.page.navigate(cardsUrl(chapterId, vCard.num, this.course), 8000);
      this.page.invalidate();
      const st = await this.page.evaluate(`(() => {
        let doc = document, g = 0;
        while (!doc.querySelector('video') && g++ < 5) {
          const f = [...doc.querySelectorAll('iframe')].find((x) => (x.src || '').includes('ananas/modules/video')) || doc.querySelector('iframe');
          if (!f) break;
          doc = f.contentDocument || doc;
        }
        const v = doc.querySelector('video');
        if (!v) return JSON.stringify({ found: false });
        return JSON.stringify({ found: true, cur: +(v.currentTime || 0).toFixed(0), dur: +(v.duration || 0).toFixed(0) });
      })()`).catch(() => '{"found":false}');
      const s = JSON.parse(st);
      const nearEnd = s.found && s.dur > 0 && s.cur >= s.dur - 30;
      const unloaded = !s.found || !s.dur;
      video = {
        exists: true,
        done: Boolean(saved.videoDone) || nearEnd || (unloaded && sectionDone),
        detail: s.found ? `${s.cur}s/${s.dur}s${unloaded ? '（未加载，按任务点判断）' : ''}` : '读不到视频',
      };
    }

    let work = { exists: !!wCard, done: false, detail: '' };
    if (!wCard) {
      work = { exists: false, done: true, detail: '本节无测验卡' };
    } else {
      await this.page.navigate(cardsUrl(chapterId, wCard.num, this.course), 9000);
      this.page.invalidate();
      const st = await this.page.evaluate(`(() => {
        let doc = document, g = 0;
        while (!doc.querySelector('.TiMu') && g++ < 5) {
          const f = [...doc.querySelectorAll('iframe')].find((x) => (x.src || '').includes('ananas/modules/work')) || doc.querySelector('iframe');
          if (!f) break;
          doc = f.contentDocument || doc;
        }
        const body = (doc.body ? doc.body.innerText : '').replace(/\\s+/g, ' ');
        const score = body.match(/本次成绩[:：]\\s*(\\d+)/);
        const submitted = /本次成绩|已完成|您的答案/.test(body);
        const submitBtn = [...doc.querySelectorAll('a.workBtnIndex')].some((e) => /提交/.test(e.innerText || ''));
        return JSON.stringify({ submitted, score: score ? Number(score[1]) : null, hasSubmitBtn: submitBtn, snippet: body.slice(0, 80) });
      })()`).catch(() => '{}');
      const s = JSON.parse(st);
      work = {
        exists: true,
        done: Boolean(saved.workDone) || s.submitted || sectionDone,
        detail: s.score !== null ? `已提交，成绩 ${s.score}` : s.submitted ? '显示已完成' : s.hasSubmitBtn ? '还停在答题界面（未提交）' : '状态不明',
        score: s.score ?? null,
      };
    }

    const ok = video.done && work.done && sectionDone;
    return { ok, remaining, video, work, chapterId };
  }

  /** 回头核查上一节；没完成就补做缺的部分 */
  async ensureComplete(chapterId, { autoAnswer = true } = {}) {
    log(`  ↩ 回头核查上一节 ${chapterId}`);
    let r = await this.inspect(chapterId);
    log(`  核查结果: 视频 ${r.video.done ? '✔' : '✘'}（${r.video.detail}）| 作业 ${r.work.done ? '✔' : '✘'}（${r.work.detail}）| 剩余任务点 ${r.remaining}`);

    if (r.ok) return { ok: true, repaired: false, detail: r };

    const runner = new SectionRunner(this.page, chapterId, this.course);
    if (!r.video.done) { log('  → 补视频'); store.update(chapterId, { videoDone: false }); }
    if (!r.work.done) { log('  → 补作业'); store.update(chapterId, { workDone: false }); }
    const ok = await runner.run({ autoAnswer }).catch((e) => { log('  补做失败:', e.message.slice(0, 80)); return false; });

    r = await this.inspect(chapterId);
    log(`  补做后: 视频 ${r.video.done ? '✔' : '✘'} | 作业 ${r.work.done ? '✔' : '✘'} | 剩余 ${r.remaining}`);
    return { ok: r.ok, repaired: true, detail: r, runOk: ok };
  }
}