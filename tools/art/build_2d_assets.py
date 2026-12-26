#!/usr/bin/env python3
"""
企鹅 2D 美术资源构建脚本：
从 assets/art/ 读取原图，自动裁边、转 384px WebP、分离企鹅素体（含红/蓝/金三色围巾衍生）
并自动检测武器红布缠柄中心握点 (gripX, gripY)，输出到 client/battle2d/assets/ 与 manifest.json。

用法：
  python3 tools/art/build_2d_assets.py
"""

import json
import os
from pathlib import Path
from PIL import Image

ROOT = Path(__file__).resolve().parents[2]
ART_DIR = ROOT / "assets" / "art"
OUT_DIR = ROOT / "client" / "battle2d" / "assets"

# 武器元数据表：新增武器原图时只需放到 assets/art/weapons/wpn_<id>_<slug>.png 并在此登记或沿用默认配置
WEAPON_META = {
    1006: {
        "slug": "kaishan_hammer",
        "name": "开山金锤",
        "skill_name": "重锤撼地",
        "motion": "slam",
        "scale": 0.58,
        "flip_x": False,
        "idle_angle": 0.04,
        "hand_attach": "front",
        "grip_roi": (0.60, 0.68, 1.0, 1.0),
    },
    1008: {
        "slug": "jinyue_sickle",
        "name": "金月弯镰",
        "skill_name": "弯镰连斩",
        "motion": "slash",
        "scale": 0.50,
        "flip_x": True,
        "idle_angle": 0.06,
        "hand_attach": "front",
        "grip_roi": (0.0, 0.72, 0.36, 1.0),
    },
}


def build_penguin_torso(src_png: Path, out_webp: Path, scarf_tint: str = "red") -> dict:
    """从红围巾企鹅原图分离双翅和双脚，生成平滑躯干素体，并可衍生蓝/金围巾配色。"""
    im = Image.open(src_png).convert("RGBA")
    im = im.crop(im.getbbox())
    im.thumbnail((384, 346), Image.Resampling.LANCZOS)
    w, h = im.size
    px = im.load()

    if scarf_tint == "blue":
        for y in range(min(h, 240)):
            for x in range(w):
                r, g, b, a = px[x, y]
                if a > 30 and r > 70 and g < 85 and b < 85 and (r - g) > 35:
                    px[x, y] = (int(b * 0.6 + 15), int(r * 0.62), int(min(255, r * 0.96 + 18)), a)
    elif scarf_tint == "gold":
        for y in range(min(h, 240)):
            for x in range(w):
                r, g, b, a = px[x, y]
                if a > 30 and r > 70 and g < 85 and b < 85 and (r - g) > 35:
                    # 霸主金围巾（与橙色嘴喙色相区分：更偏亮金黄 + 深棕描边）
                    px[x, y] = (int(min(255, r * 1.04)), int(min(230, r * 0.84)), int(b * 0.35 + 10), a)

    r_ch, g_ch, b_ch, a_ch = im.split()
    a_px = a_ch.load()

    # 1. 沿躯干左弧线分离左翅
    for y in range(176, 253):
        t = (y - 176) / (252 - 176)
        lx = (1 - t) ** 2 * 76 + 2 * (1 - t) * t * 73 + t ** 2 * 81
        for x in range(0, int(lx) + 2):
            r, g, b, a = px[x, y]
            if a > 0 and r < 60 and g < 60 and b < 60 and x < lx:
                a_px[x, y] = int(a_px[x, y] * max(0.0, 1.0 - (lx - x) / 2.0))

    # 2. 沿躯干右弧线分离右翅
    for y in range(166, 255):
        t = (y - 166) / (254 - 166)
        rx = (1 - t) ** 2 * 285 + 2 * (1 - t) * t * 302 + t ** 2 * 292.5
        for x in range(int(rx) - 1, w):
            r, g, b, a = px[x, y]
            if a > 0 and r < 60 and g < 60 and b < 60 and x > rx:
                a_px[x, y] = int(a_px[x, y] * max(0.0, 1.0 - (x - rx) / 2.0))

    # 3. 仅剔除底部两只橙色脚丫及其暖棕外轮廓，完整保留黑色圆身
    for y in range(266, h):
        for x in range(w):
            r, g, b, a = px[x, y]
            if a == 0:
                continue
            if y >= 311 or (r - b) > 15:
                a_px[x, y] = 0

    Image.merge("RGBA", (r_ch, g_ch, b_ch, a_ch)).save(out_webp, format="WEBP", quality=88, method=6)

    # 同步导出 128px 圆形适配特写头像（供正式游戏 HUD / 关卡卡 / 战报卡使用）
    av = im.crop((int(w * 0.10), int(h * 0.02), int(w * 0.74), int(h * 0.66)))
    av.thumbnail((128, 128), Image.Resampling.LANCZOS)
    av_path = out_webp.parent / f"avatar_penguin_{scarf_tint}.webp"
    av.save(av_path, format="WEBP", quality=88, method=6)

    return {
        "file": out_webp.name,
        "avatar": av_path.name,
        "width": w,
        "height": h,
        "bytes": out_webp.stat().st_size,
        "scarf": scarf_tint,
    }


def detect_red_grip(im: Image.Image, roi=(0.0, 0.5, 1.0, 1.0)):
    """自动识别武器原图红布缠柄的质心坐标（归一化 0..1）。"""
    w, h = im.size
    px = im.load()
    x0, y0 = int(w * roi[0]), int(h * roi[1])
    x1, y1 = int(w * roi[2]), int(h * roi[3])
    xs, ys = [], []
    for y in range(y0, y1):
        for x in range(x0, x1):
            r, g, b, a = px[x, y]
            if a > 180 and r > 140 and g < 55 and b < 55:
                xs.append(x)
                ys.append(y)
    if not xs:
        return 0.5, 0.8
    return round(sum(xs) / len(xs) / w, 4), round(sum(ys) / len(ys) / h, 4)


def build_weapon(src_png: Path, weapon_id: int, out_webp: Path) -> dict:
    meta = WEAPON_META.get(weapon_id, {
        "slug": src_png.stem,
        "name": src_png.stem,
        "skill_name": src_png.stem,
        "motion": "swing",
        "scale": 0.54,
        "flip_x": False,
        "idle_angle": 0.0,
        "hand_attach": "front",
        "grip_roi": (0.0, 0.5, 1.0, 1.0),
    })
    im = Image.open(src_png).convert("RGBA")
    im = im.crop(im.getbbox())
    im.thumbnail((384, 384), Image.Resampling.LANCZOS)
    im.save(out_webp, format="WEBP", quality=88, method=6)
    gx, gy = detect_red_grip(im, meta.get("grip_roi", (0.0, 0.5, 1.0, 1.0)))
    return {
        "weapon_id": weapon_id,
        "file": out_webp.name,
        "name": meta["name"],
        "skill_name": meta["skill_name"],
        "motion": meta["motion"],
        "width": im.size[0],
        "height": im.size[1],
        "bytes": out_webp.stat().st_size,
        "gripX": gx,
        "gripY": gy,
        "scale": meta["scale"],
        "flipX": meta["flip_x"],
        "idleAngle": meta["idle_angle"],
        "handAttach": meta["hand_attach"],
    }


def main():
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    # 清理旧命名文件，保持运行时目录与清单严格一致
    for old in OUT_DIR.glob("*.webp"):
        old.unlink()

    manifest = {"version": 1, "characters": {}, "weapons": {}}

    penguin_src = ART_DIR / "characters" / "char_penguin_red.png"
    if not penguin_src.exists():
        raise FileNotFoundError(f"Missing master character sprite: {penguin_src}")

    for variant, cid in [
        ("red", "char_penguin_red"),
        ("blue", "char_penguin_blue"),
        ("gold", "char_penguin_gold"),
    ]:
        out_path = OUT_DIR / f"{cid}_body.webp"
        info = build_penguin_torso(penguin_src, out_path, variant)
        manifest["characters"][cid] = info
        print(f"[char] {out_path.name}: {info['width']}x{info['height']} ({info['bytes']/1024:.1f} KB)")

    for src in sorted((ART_DIR / "weapons").glob("wpn_*.png")):
        parts = src.stem.split("_")
        if len(parts) < 2 or not parts[1].isdigit():
            print(f"[skip] unrecognized weapon filename: {src.name}")
            continue
        wid = int(parts[1])
        out_path = OUT_DIR / f"{src.stem}.webp"
        info = build_weapon(src, wid, out_path)
        manifest["weapons"][str(wid)] = info
        print(
            f"[wpn ] {out_path.name}: {info['width']}x{info['height']} "
            f"({info['bytes']/1024:.1f} KB) grip=({info['gripX']}, {info['gripY']})"
        )

    manifest_path = OUT_DIR / "manifest.json"
    manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    total_kb = (
        sum(c["bytes"] for c in manifest["characters"].values())
        + sum(w["bytes"] for w in manifest["weapons"].values())
    ) / 1024
    print(f"[done] Wrote {manifest_path.relative_to(ROOT)} (total sprites: {total_kb:.1f} KB)")


if __name__ == "__main__":
    main()
