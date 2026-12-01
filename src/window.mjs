// 刷课窗口 显示/隐藏 开关：node window.mjs show|hide
const BASE = 'http://127.0.0.1:9333';
const mode = process.argv[2] || 'show';

const ver = await (await fetch(BASE + '/json/version')).json();
const ws = new WebSocket(ver.webSocketDebuggerUrl);
let id = 0; const pending = new Map();
ws.addEventListener('message', (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && pending.has(m.id)) { const { res, rej } = pending.get(m.id); pending.delete(m.id); m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result); }
});
await new Promise((r, j) => { ws.addEventListener('open', r); ws.addEventListener('error', j); });
const send = (method, params = {}) => new Promise((res, rej) => {
  const mid = ++id; pending.set(mid, { res, rej });
  ws.send(JSON.stringify({ id: mid, method, params }));
});

const targets = (await send('Target.getTargets')).targetInfos.filter(t => t.type === 'page');
const page = targets.find(t => /chaoxing/.test(t.url)) || targets[0];
const { windowId } = await send('Browser.getWindowForTarget', { targetId: page.targetId });

// show → 副屏 DISPLAY1 (1280,-231 1560x1040) 上正常显示；hide → 移到所有显示器之外
const bounds = mode === 'hide'
  ? { left: -2400, top: 0, width: 1200, height: 800, windowState: 'normal' }
  : { left: 1300, top: -220, width: 1500, height: 980, windowState: 'normal' };

await send('Browser.setWindowBounds', { windowId, bounds });
if (mode !== 'hide') {
  await send('Target.activateTarget', { targetId: page.targetId }).catch(() => {});
}
console.log(mode === 'hide' ? '✔ 窗口已收起（播放不受影响）' : '✔ 窗口已显示（播放不受影响）');
ws.close();