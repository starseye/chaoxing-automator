/**
 * work.js — 章节测验 / 作业对象（应用 ocsjs 的成熟做法）
 *
 * 三点关键借鉴：
 *  1. 题干在 DOM 里是 font-cxsecret 密文，读题前必须先解密（见 font.js）
 *  2. 选项点击目标是 ul li .after（单选多选）或 ul li label:not(.before)（判断），
 *     不是 li 本身——点 li 中心会落在空白区，不记账
 *  3. 提交直接调页面自带函数 btnBlueSubmit() / submitCheckTimes()，比找按钮文本稳
 */
export class WorkSheet {
  constructor(page) {
    this.page = page;
    this.frame = null;
  }

  /** 逐层下钻到含 .TiMu 的文档 */
  static DESCEND = `
    let doc = document, g = 0;
    while (!doc.querySelector('.TiMu') && g++ < 5) {
      const f = [...doc.querySelectorAll('iframe')].find((x) => (x.src || '').includes('ananas/modules/work')) || doc.querySelector('iframe');
      if (!f) break;
      doc = f.contentDocument || doc;
    }`;

  async locate() {
    this.frame = await this.page.frame('doHomeWorkNew');
    return this;
  }

  /** 题目结构化信息（题干文本需先解密，否则是乱码） */
  async questions() {
    const raw = await this.page.evaluate(`(() => {${WorkSheet.DESCEND}
      return JSON.stringify([...doc.querySelectorAll('.TiMu')].map((q, i) => {
        const typeEl = q.querySelector('input[id^=answertype]');
        return {
          i: i + 1,
          data: q.getAttribute('data'),
          type: typeEl ? Number(typeEl.value) : null,
          title: (q.querySelector('.Zy_TItle') || {}).innerText || '',
          options: [...q.querySelectorAll('li')].map((li) => (li.innerText || '').replace(/\\s+/g, ' ').trim()),
          values: [...q.querySelectorAll('input[type=radio],input[type=checkbox]')].map((x) => x.value),
        };
      }));
    })()`);
    return JSON.parse(raw);
  }

  /** 学习通题目类型码 → 语义 */
  static typeName(code) {
    return (
      {
        0: 'single', 1: 'multiple', 2: 'short', 3: 'judgement',
        4: 'completion', 5: 'noun', 6: 'essay', 7: 'calc',
        8: 'other', 9: 'entry', 10: 'material', 11: 'line',
        14: 'fill', 15: 'reader',
      }[code] || 'unknown'
    );
  }

  /** 选中：value 是选项值（A/B/C/D 或 true/false） */
  async choose(index, value) {
    const raw = await this.page.evaluate(`(() => {${WorkSheet.DESCEND}
      const q = doc.querySelectorAll('.TiMu')[${index - 1}];
      if (!q) return JSON.stringify({ ok: false, reason: 'no-question' });
      const input = [...q.querySelectorAll('input')].find((x) => x.value === ${JSON.stringify(String(value))});
      if (!input) return JSON.stringify({ ok: false, reason: 'no-option' });
      const li = input.closest('li');
      // 单选题的「A 语义性」文字在 a.after 里；判断题在 label 里
      const target = li.querySelector('a.after') || li.querySelector('label:not(.before)') || input.closest('label') || li;
      target.click();
      if (!input.checked) { input.click(); }
      return JSON.stringify({ ok: input.checked, value: input.value, via: target.tagName + '.' + (target.className || '') });
    })()`);
    return JSON.parse(raw);
  }

  /** 当前已选 */
  async chosen() {
    const raw = await this.page.evaluate(`(() => {${WorkSheet.DESCEND}
      return JSON.stringify([...doc.querySelectorAll('.TiMu')].map((q, i) => {
        const c = q.querySelector('input[type=radio]:checked, input[type=checkbox]:checked');
        return { i: i + 1, value: c ? c.value : null };
      }));
    })()`);
    return JSON.parse(raw);
  }

  /** 提交：调用页面自带函数（ocsjs 的做法） */
  async submit() {
    const r = await this.page.evaluate(`(() => {${WorkSheet.DESCEND}
      const w = doc.defaultView;
      const log = {};
      try { if (typeof w.btnBlueSubmit === 'function') { w.btnBlueSubmit(); log.submit = 'btnBlueSubmit'; } } catch (e) { log.submitErr = String(e).slice(0, 80); }
      return JSON.stringify(log);
    })()`);
    const step1 = JSON.parse(r);

    await new Promise((res) => setTimeout(res, 2000));

    const step2Raw = await this.page.evaluate(`(() => {${WorkSheet.DESCEND}
      const w = doc.defaultView, log = {};
      try { if (typeof w.submitCheckTimes === 'function') { w.submitCheckTimes(); log.check = 'submitCheckTimes'; } } catch (e) { log.checkErr = String(e).slice(0, 80); }
      try { const t = (doc.defaultView.top || window.top); if (t.$ && t.$('#workpop').length) { t.$('#workpop').hide(); log.pop = 'hidden'; } } catch (e) { log.popErr = String(e).slice(0, 60); }
      return JSON.stringify(log);
    })()`);
    const step2 = JSON.parse(step2Raw);

    await new Promise((res) => setTimeout(res, 4000));
    const after = await this.page.evaluate(`(() => {${WorkSheet.DESCEND}
      return JSON.stringify({
        url: (doc.location.href || '').slice(-80),
        text: (doc.body.innerText || '').replace(/\\s+/g, ' ').slice(0, 260),
      });
    })()`);

    return { step1, step2, after: JSON.parse(after) };
  }

  /** 人脸识别检测：超星两种实现 */
  async faceRecognition() {
    const raw = await this.page.evaluate(`(() => {
      const t = (document.defaultView.top || window.top).document;
      const qr = [...t.querySelectorAll('#fcqrimg')].filter((e) => e.getAttribute('src'));
      const mask = [...t.querySelectorAll('.chapterVideoFaceMaskDiv')].filter((e) => e.style.display !== 'none');
      return JSON.stringify({ qr: qr.length, mask: mask.length, need: qr.length > 0 || mask.length > 0 });
    })()`);
    return JSON.parse(raw);
  }
}