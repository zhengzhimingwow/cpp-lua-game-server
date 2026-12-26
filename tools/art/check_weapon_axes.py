"""只读检查武器直线部位。坐标基于 140 × 140 预览，排除区间按轴长百分比。"""
from pathlib import Path
from math import hypot
from statistics import mean, pstdev
import re
from PIL import Image

ROOT = Path(__file__).resolve().parents[2] / "assets/art/weapons"
# 每行从握柄到主体，跳过非对称装饰。双剑独立测量。
AXES = {
    "kaishan_hammer": [(115,130,50,60)],
    "jinyue_sickle": [(22,131,38,105)],
    "golf_club": [(21,128,82,48)],
    "police_baton": [(70,134,70,7,42,63)],
    "electric_baton": [(70,134,70,6)],
    "telescopic_baton": [(23,117,125,14)],
    "xiaoli_dagger": [(70,97,70,7)],
    "goujian_sword": [(69,129,69,4)],
    "yitian_sword": [(31,115,132,9,15,30)],
    "cixiong_twin_swords": [(53,111,53,6,20,41),(87,111,87,6,20,41)],
    "dagou_staff": [(25,118,127,12)],
    "wulang_bagua_staff": [(12,130,129,12)],
    "ruyi_jingu_bang": [(11,129,129,12)],
    "fangtian_halberd": [(70,134,70,5)],
    "zhangba_serpent_spear": [(13,126,87,52)],
    "qinglong_guandao": [(19,120,64,74)],
    "tulong_saber": [(13,115,30,100)],
    "qixing_saber": [(15,114,39,90)],
    "gas_cylinder": [(70,116,70,59)],
}
VISUAL = {"water_gun", "italian_cannon", "brick", "folding_stool"}


def residual(alpha, x, y, end_x, end_y, low=-1, high=-1):
    scale = alpha.width / 140
    dx, dy = end_x-x, end_y-y
    length = hypot(dx, dy)
    points = []
    for i in range(101):
        if low <= i <= high:
            continue
        cx, cy = (x+dx*i/100)*scale, (y+dy*i/100)*scale

        def opaque(t):
            u, v = round(cx-dy*t/length), round(cy+dx*t/length)
            return 0 <= u < alpha.width and 0 <= v < alpha.height and alpha.getpixel((u,v)) >= 150

        if not opaque(0):
            continue
        left = right = 0
        while opaque(left-1):
            left -= 1
        while opaque(right+1):
            right += 1
        points.append((i, (left+right)/2))
    if len(points) < 0.9 * (101 - (high-low+1 if low >= 0 else 0)):
        raise ValueError("轴线采样不足，请检查参考坐标")
    center = mean(i for i,_ in points)
    slope = sum((i-center)*v for i,v in points)/sum((i-center)**2 for i,_ in points)
    return pstdev(v-slope*i for i,v in points) * 384 / alpha.width


def main():
    failed = False
    for path in sorted(ROOT.rglob("*.png")):
        name = re.sub(r"^wpn_\d+_", "", path.stem)
        with Image.open(path) as image:
            alpha = image.getchannel("A")
            if image.width != image.height or alpha.getextrema() != (0,255):
                raise ValueError(f"{name} 需要透明正方形 PNG")
            if name in VISUAL:
                print(name, "需目检")
                continue
            if name not in AXES:
                print(name, "未定义验收方式")
                failed = True
                continue
            for axis in AXES[name]:
                error = residual(alpha, *axis)
                print(name, f"{error:.2f}px")
                failed |= error > 0.75
    return int(failed)


if __name__ == "__main__":
    raise SystemExit(main())
