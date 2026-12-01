/**
 * net.js — 联网状态探测
 * 断网时视频学时会白跑（平台收不到进度上报），所以必须暂停而不是硬撑。
 */
let cached = { at: 0, online: true };
const TTL = 20000;

export async function isOnline(force = false) {
  const now = Date.now();
  if (!force && now - cached.at < TTL) return cached.online;

  const probe = async (url) => {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 6000);
    try {
      const res = await fetch(url, { method: 'HEAD', signal: ctl.signal, redirect: 'manual' });
      return res.status > 0;
    } catch {
      return false;
    } finally {
      clearTimeout(timer);
    }
  };

  const ok = (await probe('https://mooc1.chaoxing.com')) || (await probe('https://www.baidu.com'));
  cached = { at: now, online: ok };
  return ok;
}

export function resetNetCache() { cached = { at: 0, online: true }; }