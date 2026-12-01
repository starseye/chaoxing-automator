/**
 * player.js — 视频播放器对象
 * 职责：定位视频帧、启动播放、读状态、被暂停后自动恢复、处理视频内弹题、等到播完。
 * 关键经验：只调 play() 不加载；必须 load()+play()；8 秒无进展要点大播放按钮。
 */
import { isOnline } from './net.js';
export class VideoPlayer {
  constructor(page, { frameMatch = 'ananas/modules/video', label = 'video', store = null, sectionId = null, mute = true } = {}) {
    this.page = page;
    this.frameMatch = frameMatch;
    this.label = label;
    this.store = store;          // ProgressStore，用于落盘已看位置
    this.sectionId = sectionId;
    this.mute = mute;            // 默认静音：刷课不打扰用户，也避免系统音量弹窗
    this.frame = null;
    this.log = [];
  }

  /** 强制静音（超星在续播/切集时会把 muted 重置掉，需要反复压） */
  async enforceMute() {
    if (!this.mute) return false;
    const r = await this.frame.eval(`(() => {
      const v = document.querySelector('video');
      if (!v) return 'no-video';
      v.muted = true;
      v.volume = 0;
      return v.muted ? 'muted' : 'failed';
    })()`);
    return r === 'muted';
  }

  async locate() {
    this.frame = await this.page.frame(this.frameMatch);
    return this;
  }

  async state() {
    const raw = await this.frame.eval(`(() => {
      const v = document.querySelector('video');
      if (!v) return JSON.stringify({ missing: true });
      return JSON.stringify({
        cur: +(v.currentTime || 0).toFixed(1),
        dur: +(v.duration || 0).toFixed(0),
        paused: v.paused,
        ended: v.ended,
        rs: v.readyState,
        ns: v.networkState,
        rate: v.playbackRate,
        muted: v.muted,
        volume: v.volume,
        err: v.error ? v.error.code : null,
      });
    })()`);
    return JSON.parse(raw);
  }

  /** 启动播放：load → play → 兜底点大播放按钮。preservePosition 会在 load 后把进度拨回去 */
  async start({ graceMs = 8000, preservePosition = true } = {}) {
    const before = await this.state().catch(() => ({ missing: true }));
    const keep = preservePosition && !before.missing ? before.cur : 0;

    await this.frame.eval(`(() => {
      const v = document.querySelector('video');
      v.muted = true;
      v.volume = 0;
      v.load();
      const p = v.play();
      if (p && p.catch) p.catch(() => {});
      return true;
    })()`);
    await new Promise((r) => setTimeout(r, graceMs));

    let st = await this.state();
    if (!st.missing && st.cur < 1) {
      await this.frame.eval(`(() => {
        const b = document.querySelector('.vjs-big-play-button');
        if (b) { b.click(); return 'clicked'; }
        return 'no-button';
      })()`);
      await this.frame.eval(`(() => {
        const v = document.querySelector('video');
        const p = v.play(); if (p && p.catch) p.catch(() => {});
        return true;
      })()`);
      await new Promise((r) => setTimeout(r, 5000));
      st = await this.state();
    }

    // load() 会把进度清零，这里拨回原位（ts>3 才值得拨）
    if (keep > 3 && !st.missing) {
      await this.frame.eval(`(() => {
        const v = document.querySelector('video');
        if (v.readyState >= 1) { v.currentTime = ${keep}; return 'seeked'; }
        return 'not-ready';
      })()`);
      await new Promise((r) => setTimeout(r, 1200));
      st = await this.state();
    }
    return st;
  }

  /** 被暂停就恢复（悬停、失焦、平台暂停检测都会造成） */
  async resumeIfPaused() {
    const st = await this.state();
    if (st.missing) return { resumed: false, reason: 'no-video', st };
    if (st.ended) return { resumed: false, reason: 'ended', st };
    if (!st.paused) return { resumed: false, reason: 'playing', st };

    // 先直接 play
    await this.frame.eval(`(() => {
      const v = document.querySelector('video');
      v.muted = true;
      v.volume = 0;
      const p = v.play(); if (p && p.catch) p.catch(() => {});
      return true;
    })()`);
    await new Promise((r) => setTimeout(r, 1500));
    let after = await this.state();
    if (!after.paused) return { resumed: true, via: 'play', st: after };

    // 还是暂停 → 可能被平台蒙层挡住，点播放按钮
    await this.frame.eval(`(() => {
      const b = document.querySelector('.vjs-big-play-button, .vjs-play-control');
      if (b) { b.click(); return 'clicked'; }
      return 'none';
    })()`);
    await new Promise((r) => setTimeout(r, 3500));
    after = await this.state();
    return { resumed: !after.paused, via: 'button', st: after };
  }

  /**
   * 拨回某个位置。
   * 铁律：只允许往回拨到「已经看过的地方」，绝不向前跳到没看过的位置——
   * 向前跳是最典型的刷课特征，会导致任务点判为未完成。
   */
  async seekTo(sec) {
    const st = await this.state();
    if (st.missing) throw new Error('seekTo: 没有视频元素');
    const target = Math.max(0, Math.min(sec, (st.dur || 99999) - 5));
    if (st.dur && target > st.cur + 5) {
      return { seeked: false, reason: 'forward-seek-forbidden', from: st.cur, target };
    }
    await this.frame.eval(`(() => {
      const v = document.querySelector('video');
      if (v.readyState < 1) return 'not-ready';
      v.currentTime = ${target};
      return 'ok';
    })()`);
    await new Promise((r) => setTimeout(r, 1200));
    return { seeked: true, target, state: await this.state() };
  }

  /** 断点续播专用：允许向前跳到「已看过的位置」（普通 seekTo 会拒绝向前跳） */
  async seekResume(sec) {
    const st = await this.state();
    if (st.missing) return { ok: false, reason: 'no-video' };
    const target = Math.max(0, Math.min(sec, (st.dur || 99999) - 5));
    await this.frame.eval(`(() => {
      const v = document.querySelector('video');
      if (v.readyState < 1) return 'not-ready';
      v.currentTime = ${target};
      return 'ok';
    })()`);
    await new Promise((r) => setTimeout(r, 1500));
    const after = await this.state();
    return { ok: true, target, cur: after.cur };
  }

  /**
   * 视频中弹出的题目：答对才能继续播放。
   * 选择器照 ocsjs：选项 .ans-videoquiz-opt label，提交 #videoquiz-submit。
   * 因为可能要答对才放行，这里做「换一个再试」：同一道题记住试过的选项，避免重复点同一个。
   */
  async handleInlineQuiz() {
    const raw = await this.frame.eval(`(() => {
      const opts = [...document.querySelectorAll('.ans-videoquiz-opt label, #video .ans-videoquiz label')];
      const submit = document.querySelector('#videoquiz-submit, .ans-videoquiz-submit, #video .ans-videoquiz button');
      if (!opts.length) return JSON.stringify({ found: false });
      const box = document.querySelector('.ans-videoquiz') || opts[0].closest('div');
      const key = ((box && box.innerText) || opts.map((o) => o.innerText).join('')).replace(/\\s+/g, '').slice(0, 60);
      const items = opts.map((o, i) => ({ i, text: (o.innerText || '').replace(/\\s+/g, ' ').trim().slice(0, 20) }));
      return JSON.stringify({ found: true, key, count: opts.length, items });
    })()`);
    const info = JSON.parse(raw);
    if (!info.found) return { found: false };

    // 同一道题：排除已经试过的选项
    if (!this._quizTried) this._quizTried = new Map();
    const tried = this._quizTried.get(info.key) || new Set();
    let candidates = info.items.filter((x) => !tried.has(x.i));
    if (!candidates.length) { tried.clear(); candidates = info.items; }   // 全试过了，重新来一轮
    const pick = candidates[Math.floor(Math.random() * candidates.length)];
    tried.add(pick.i);
    this._quizTried.set(info.key, tried);

    const clicked = await this.frame.eval(`(() => {
      const opts = [...document.querySelectorAll('.ans-videoquiz-opt label, #video .ans-videoquiz label')];
      const submit = document.querySelector('#videoquiz-submit, .ans-videoquiz-submit, #video .ans-videoquiz button');
      const target = opts[${pick.i}];
      if (!target) return JSON.stringify({ ok: false });
      target.click();
      if (submit) submit.click();
      return JSON.stringify({ ok: true });
    })()`);
    await new Promise((r) => setTimeout(r, 2800));

    // 复查：题还在说明答错了，下一轮换选项
    const still = await this.frame.eval(`(() => JSON.stringify({
      here: document.querySelectorAll('.ans-videoquiz-opt label, #video .ans-videoquiz label').length > 0
    }))()`).catch(() => '{"here":false}');
    return { found: true, picked: pick.text, index: pick.i, attempts: tried.size, stillThere: JSON.parse(still).here };
  }

  /** 弹题处理完后把残留遮罩收掉，避免挡住视频 */
  async dismissInlineQuiz() {
    await this.frame.eval(`(() => {
      const box = document.querySelector('.ans-videoquiz');
      if (box) box.style.display = 'none';
      document.querySelectorAll('.x-component-default').forEach((e) => { e.style.display = 'none'; });
      return true;
    })()`).catch(() => {});
  }

  /** 轮询直到播完；每 tick 打印一行，暂停立即恢复，进度落盘 */
  async watchFinished({
    tickMs = 15000,
    maxMinutes = 90,
    onTick = null,
    onPauseRecovered = null,
  } = {}) {
    const startedAt = Date.now();
    let lastCur = -1;
    let hardStalls = 0;

    while ((Date.now() - startedAt) / 60000 < maxMinutes) {
      await new Promise((r) => setTimeout(r, tickMs));

      // 断网保护：网断了继续播是白费（进度上报不上去），暂停等待恢复
      if (!(await isOnline())) {
        if (!this._offline) { this._offline = true; console.log('[离线] 网络中断，暂停等待恢复…'); }
        await new Promise((r) => setTimeout(r, 30000));
        continue;
      }
      if (this._offline) { this._offline = false; console.log('[恢复] 网络已恢复，继续播放'); }

      // 视频内弹题：答对才能继续；同一题记住试过的选项，答错换一个再试
      const iq = await this.handleInlineQuiz().catch(() => ({ found: false }));
      if (iq.found) {
        console.log(`[弹题] 视频内题目：第 ${iq.attempts} 次尝试，选「${iq.picked}」${iq.stillThere ? ' → 题目仍在，换一个再答' : ' → 已通过'}`);
        if (!iq.stillThere) await this.dismissInlineQuiz();
      }

      let st;
      try {
        st = await this.state();
      } catch (e) {
        // 帧失效（页面跳转/刷新）→ 重新定位
        this.page.invalidate();
        await this.locate();
        await this.start({ graceMs: 3000 });
        continue;
      }
      if (st.missing) {
        this.page.invalidate();
        await this.locate();
        continue;
      }

      if (st.ended || (st.dur > 0 && st.cur >= st.dur - 2)) {
        return { ok: true, reason: 'finished', state: st };
      }

      // 静音守卫：超星切集/续播会把 muted 重置，每次采样都压一遍
      if (this.mute && st.muted === false) {
        await this.enforceMute();
      }

      if (st.paused) {
        const r = await this.resumeIfPaused();
        st = r.st;
        if (onPauseRecovered) onPauseRecovered(r);
        if (!r.resumed) {
          hardStalls++;
          if (hardStalls >= 5) return { ok: false, reason: 'pause-unrecoverable', state: st };
        } else {
          hardStalls = 0;
        }
      } else if (st.cur === lastCur) {
        hardStalls++;
        if (hardStalls >= 4) {
          await this.start({ graceMs: 4000 });
          hardStalls = 0;
        }
      } else {
        hardStalls = 0;
      }

      lastCur = st.cur;
      if (this.store && this.sectionId) this.store.markWatched(this.sectionId, st.cur, st.dur);
      if (onTick) onTick(st);
    }
    return { ok: false, reason: 'timeout', state: await this.state().catch(() => null) };
  }
}

