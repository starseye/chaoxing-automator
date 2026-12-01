"""
slide_solve.py — 学习通滑块验证：用「拼图块轮廓 vs 背景边缘」定位缺口

关键点（用户指出）：背景上常常不止一个轮廓，必须选与滑块同水平高度的那一个。

原理：
  1. 缺口在背景上画的是轮廓线，不是实心色块 → 像素匹配必然失败
  2. 拼图块 alpha 轮廓与缺口轮廓形状一致 → 叠到边缘图上匹配峰值尖锐
  3. 多个轮廓时，用「垂直方向限定」排除画在别的高度上的假轮廓：
     真缺口的轮廓集中在拼图块的 y 区间内，区间外应当干净

输出：{"piece_left": N, "confident": bool, "candidates": [...]}
用法：python slide_solve.py <bg.jpg> <piece.png>
"""
import sys
import json
import numpy as np
from PIL import Image


def erode(m):
    out = m.copy()
    out[1:, :] &= m[:-1, :]
    out[:-1, :] &= m[1:, :]
    out[:, 1:] &= m[:, :-1]
    out[:, :-1] &= m[:, 1:]
    return out


def edge_map(bg):
    g = bg.mean(axis=2)
    gx = np.zeros_like(g)
    gy = np.zeros_like(g)
    gx[:, 1:-1] = g[:, 2:] - g[:, :-2]
    gy[1:-1, :] = g[2:, :] - g[:-2, :]
    mag = np.sqrt(gx * gx + gy * gy)
    return mag > np.percentile(mag, 88)


def solve(bg, pc):
    H, W, _ = bg.shape
    ph, pw, _ = pc.shape
    M = pc[:, :, 3] > 200
    if M.sum() < 100:
        return {'ok': False, 'reason': '拼图块透明，读不到轮廓'}

    ys, xs = np.where(M)
    y0, y1 = int(ys.min()), int(ys.max())
    cy_piece = (y0 + y1) / 2.0

    edge = edge_map(bg)
    boundary = M & ~erode(M)

    # 拼图块高度区间内 / 外的边缘密度（用于排除异高度的假轮廓）
    inside_rows = slice(max(0, y0), min(H, y1 + 1))

    scored = []
    for dx in range(0, W - pw + 1):
        sub = edge[:, dx:dx + pw]
        band = sub[boundary]
        if not band.size:
            continue
        e = float(band.mean())

        # 垂直限定：同一列带内，拼图块 y 区间内的边缘密度 应明显高于区间外
        col_band = sub[:, :]
        dens_in = float(col_band[inside_rows, :].mean())
        mask_out = np.ones(H, dtype=bool)
        mask_out[max(0, y0 - 12):min(H, y1 + 12)] = False
        dens_out = float(col_band[mask_out, :].mean()) if mask_out.any() else 0.0
        vconf = dens_in / (dens_in + dens_out + 1e-6)

        score = 0.72 * e + 0.28 * vconf
        scored.append({'dx': dx, 'edge': round(e, 3), 'vconf': round(vconf, 3), 'score': round(score, 3)})

    if not scored:
        return {'ok': False, 'reason': '没有候选位置'}

    scored.sort(key=lambda r: -r['score'])
    best = scored[0]

    # 候选之间至少隔一个拼图块宽度才算不同轮廓
    distinct = []
    for c in scored:
        if all(abs(c['dx'] - d['dx']) > pw * 0.6 for d in distinct):
            distinct.append(c)
        if len(distinct) >= 4:
            break

    second = distinct[1]['score'] if len(distinct) > 1 else 0.0
    ratio = best['score'] / second if second > 1e-6 else 99.0
    confident = best['edge'] > 0.35 and ratio > 1.10 and best['vconf'] > 0.45

    return {
        'ok': True,
        'piece_left': best['dx'],
        'edge': best['edge'],
        'vconf': best['vconf'],
        'score': best['score'],
        'second': second,
        'ratio': round(ratio, 2),
        'confident': bool(confident),
        'candidates': distinct,
        'piece_y': [y0, y1],
    }


if __name__ == '__main__':
    bg = np.asarray(Image.open(sys.argv[1]).convert('RGB'), dtype=np.float32)
    pc = np.asarray(Image.open(sys.argv[2]).convert('RGBA'), dtype=np.float32)
    print(json.dumps(solve(bg, pc), ensure_ascii=False))
