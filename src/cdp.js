/**
 * cdp.js — Chromium DevTools Protocol 的最小面向对象封装
 * 职责：连接、页面（Page）、帧上下文（FrameContext）三级抽象。
 * 不关心业务，只提供“能对浏览器做任何事”的能力。
 */
import fs from 'node:fs';

export class CdpConnection {
  /** 连接到一个已开启 --remote-debugging-port 的浏览器 */
  static async open(port = 9333) {
    const ver = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
    const ws = new WebSocket(ver.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      ws.addEventListener('open', resolve, { once: true });
      ws.addEventListener('error', reject, { once: true });
    });
    const conn = new CdpConnection(ws);
    conn.browserVersion = ver.Browser;
    return conn;
  }

  constructor(ws) {
    this.ws = ws;
    this.seq = 0;
    this.pending = new Map();
    this.ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data);
      const slot = msg.id && this.pending.get(msg.id);
      if (!slot) return;
      this.pending.delete(msg.id);
      clearTimeout(slot.timer);
      msg.error ? slot.reject(new Error(`${msg.error.message} (${msg.error.code})`)) : slot.resolve(msg.result);
    });
  }

  send(method, params = {}, sessionId) {
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP 超时: ${method}`));
      }, 15000);
      this.pending.set(id, { resolve, reject, timer });
      this.ws.send(JSON.stringify(sessionId ? { id, method, params, sessionId } : { id, method, params }));
    });
  }

  async targets(type = 'page') {
    return (await this.send('Target.getTargets')).targetInfos.filter((t) => t.type === type);
  }

  close() {
    try { this.ws.close(); } catch { /* 已断开 */ }
  }
}

/** 一个标签页 */
export class Page {
  static async attach(conn, matcher = /chaoxing/) {
    const list = await conn.targets('page');
    const target = list.find((t) => matcher.test(t.url)) || list[0];
    if (!target) throw new Error('没有可用的页面');
    const { sessionId } = await conn.send('Target.attachToTarget', { targetId: target.targetId, flatten: true });
    return new Page(conn, target.targetId, sessionId);
  }

  constructor(conn, targetId, sessionId) {
    this.conn = conn;
    this.targetId = targetId;
    this.sessionId = sessionId;
    this._frames = new Map();
  }

  async enable() {
    await this.conn.send('Page.enable', {}, this.sessionId);
    await this.conn.send('Runtime.enable', {}, this.sessionId);
    return this;
  }

  async navigate(url, waitMs = 8000) {
    await this.conn.send('Page.navigate', { url }, this.sessionId);
    await new Promise((r) => setTimeout(r, waitMs));
    return this;
  }

  async evaluate(expression, { contextId } = {}) {
    const params = { expression, returnByValue: true, awaitPromise: false };
    if (contextId) params.contextId = contextId;
    const res = await this.conn.send('Runtime.evaluate', params, this.sessionId);
    if (res.exceptionDetails) throw new Error('页面异常: ' + JSON.stringify(res.exceptionDetails).slice(0, 300));
    return res.result.value;
  }

  /** 求值并等待 Promise 完成（用于页面内的异步破解流程） */
  async evaluateAsync(expression, { contextId } = {}) {
    const params = { expression, returnByValue: true, awaitPromise: true };
    if (contextId) params.contextId = contextId;
    const res = await this.conn.send('Runtime.evaluate', params, this.sessionId);
    if (res.exceptionDetails) throw new Error('页面异常: ' + JSON.stringify(res.exceptionDetails).slice(0, 300));
    return res.result.value;
  }

  /** 按 URL 子串取 iframe，返回可反复 evaluate 的 FrameContext */
  async frame(substr) {
    if (this._frames.has(substr)) return this._frames.get(substr);
    const tree = await this.conn.send('Page.getFrameTree', {}, this.sessionId);
    const flat = [];
    (function walk(node) {
      if (!node) return;
      flat.push(node.frame);
      (node.childFrames || []).forEach(walk);
    })(tree.frameTree);
    const frame = flat.find((f) => (f.url || '').includes(substr));
    if (!frame) throw new Error(`找不到帧 "${substr}"，现有: ${flat.map((f) => f.url.slice(0, 60)).join(' | ')}`);
    const { executionContextId } = await this.conn.send(
      'Page.createIsolatedWorld',
      { frameId: frame.id, worldName: 'cx-' + substr.replace(/\W/g, '').slice(-8) },
      this.sessionId,
    );
    const ctx = new FrameContext(this, frame, executionContextId);
    this._frames.set(substr, ctx);
    return ctx;
  }

  /** 页面跳转后帧上下文全部失效 */
  invalidate() { this._frames.clear(); }

  async bringToFront() { await this.conn.send('Page.bringToFront', {}, this.sessionId).catch(() => {}); }

  async setBounds(bounds) {
    const { windowId } = await this.conn.send('Browser.getWindowForTarget', { targetId: this.targetId });
    await this.conn.send('Browser.setWindowBounds', { windowId, bounds });
    return bounds;
  }

  async screenshot(path) {
    const { data } = await this.conn.send('Page.captureScreenshot', { format: 'png' }, this.sessionId);
    fs.writeFileSync(path, Buffer.from(data, 'base64'));
    return path;
  }
}

/** 一个 iframe 的执行上下文 */
export class FrameContext {
  constructor(page, frame, executionContextId) {
    this.page = page;
    this.frame = frame;
    this.contextId = executionContextId;
  }

  url() { return this.frame.url; }

  async eval(expression) {
    const res = await this.page.conn.send(
      'Runtime.evaluate',
      { expression, returnByValue: true, contextId: this.contextId },
      this.page.sessionId,
    );
    if (res.exceptionDetails) throw new Error('帧内异常: ' + JSON.stringify(res.exceptionDetails).slice(0, 300));
    return res.result.value;
  }

  async json(expression) {
    const raw = await this.eval(expression);
    return typeof raw === 'string' ? JSON.parse(raw) : raw;
  }
}