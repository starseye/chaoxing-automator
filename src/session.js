/**
 * session.js — 会话守护
 *
 * 长时间挂机后（尤其断网几小时），学习通的 enc/openc 会失效，
 * 直接拼知识卡片 URL 会返回「提交失败 / 章节未开放」这种假页面。
 * 正确做法是：先访问课程壳页和目录页，让平台重新签发 token，再进卡片。
 */
import { COURSE } from './config.js';

export class SessionExpired extends Error {
  constructor(detail) { super('会话失效: ' + detail); this.name = 'SessionExpired'; }
}

export class SessionGuard {
  constructor(page, course = COURSE) {
    this.page = page;
    this.course = course;
  }

  /** 打开课程壳页 + 目录页，刷新 enc/token */
  async warm() {
    const shell =
      'https://mooc1.chaoxing.com/visit/stucoursemiddle' +
      `?courseid=${this.course.courseid}&clazzid=${this.course.clazzid}&cpi=${this.course.cpi}&ismooc2=1&v=2`;
    await this.page.navigate(shell, 8000);
    this.page.invalidate();

    const tree =
      'https://mooc2-ans.chaoxing.com/mooc2-ans/mycourse/studentcourse' +
      `?courseid=${this.course.courseid}&clazzid=${this.course.clazzid}&cpi=${this.course.cpi}` +
      `&ut=s&userId=${this.course.userId || 425575748}`;
    await this.page.navigate(tree, 8000);
    this.page.invalidate();

    const st = await this.check();
    return st;
  }

  /** 读当前页状态：是否登录、是否错误页 */
  async check() {
    const raw = await this.page.evaluate(`(() => {
      const t = (s) => (s || '').replace(/\\s+/g, ' ').trim();
      return JSON.stringify({
        title: document.title,
        href: location.href.slice(0, 90),
        text: t(document.body.innerText).slice(0, 200),
      });
    })()`);
    const o = JSON.parse(raw);
    const bad =
      /提交失败|404|温馨提示|用户登录|请重新登录/.test(o.title + ' ' + o.text) ||
      /章节未开放|无权限|长时间没有操作|请尝试重新进入课程/.test(o.text) ||
      /passport|login/.test(o.href);
    return { ...o, ok: !bad, bad };
  }

  /** 如果当前页是错误页，就预热一次并复查 */
  async ensureHealthy() {
    let st = await this.check();
    if (st.ok) return st;
    await this.warm();
    st = await this.check();
    if (!st.ok) throw new SessionExpired(st.title + ' / ' + st.text.slice(0, 40));
    return st;
  }

  /** 判断当前是否处于「已登录」状态（被踢下线时会是登录页/扫码页） */
  async isLoggedIn() {
    try {
      await this.page.navigate('https://i.chaoxing.com/base', 7000);
      this.page.invalidate();
      const raw = await this.page.evaluate(`(() => {
        const t = (document.body ? document.body.innerText : '') || '';
        return JSON.stringify({
          href: location.href.slice(0, 90),
          hasLoginForm: /扫码登录|手机号|密码登录|请登录|立即登录/.test(t),
          hasSpace: /个人空间|我的课程|退出|课程/.test(t),
        });
      })()`);
      const o = JSON.parse(raw);
      const loggedOut = /passport|login/i.test(o.href) || (o.hasLoginForm && !o.hasSpace);
      return { ok: !loggedOut, ...o };
    } catch (e) {
      return { ok: false, error: e.message.slice(0, 60) };
    }
  }
}
