// 高精国风武馆擂台渲染器（静态层离屏预烘焙，0 KB 外部贴图，60 FPS 单次拷贝）

export const STAGE_W = 1280;
export const STAGE_H = 720;
export const GROUND_Y = 556;

export class DojoArena {
  constructor() {
    this.bgCanvas = document.createElement("canvas");
    this.bgCanvas.width = STAGE_W;
    this.bgCanvas.height = STAGE_H;
    this.bakeStaticBackground();
    this.cracks = [];
  }

  addGroundCrack(x, y, scale = 1) {
    this.cracks.push({
      x,
      y,
      scale,
      age: 0,
      life: 1.6,
      seed: Math.random() * 100,
    });
  }

  update(dt) {
    for (let i = this.cracks.length - 1; i >= 0; i--) {
      this.cracks[i].age += dt;
      if (this.cracks[i].age >= this.cracks[i].life) {
        this.cracks.splice(i, 1);
      }
    }
  }

  bakeStaticBackground() {
    const ctx = this.bgCanvas.getContext("2d");
    const W = STAGE_W;
    const H = STAGE_H;

    // 1. 晴空云雾渐变
    const sky = ctx.createLinearGradient(0, 0, 0, 400);
    sky.addColorStop(0, "#cdebf2");
    sky.addColorStop(0.55, "#e6f4ec");
    sky.addColorStop(1, "#f7f3dd");
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, W, H);

    // 柔和云团
    this.drawCloud(ctx, 210, 125, 1.15);
    this.drawCloud(ctx, 640, 108, 1.0);
    this.drawCloud(ctx, 975, 130, 1.2);
    this.drawCloud(ctx, 430, 178, 0.78);

    // 远峰、云海和近山分层。轮廓避开中央招式牌。
    const sun = ctx.createRadialGradient(465, 174, 32, 465, 174, 225);
    sun.addColorStop(0, "#fffbdc");
    sun.addColorStop(1, "rgba(255,235,177,0)");
    ctx.fillStyle = sun;
    ctx.fillRect(0, 0, W, 400);
    ctx.fillStyle = "#fffdf0";
    ctx.beginPath();
    ctx.arc(465, 174, 41, 0, 2 * Math.PI);
    ctx.fill();
    const ridge = (path, color, base) => {
      const wash = ctx.createLinearGradient(0, base, 0, 385);
      wash.addColorStop(0, color);
      wash.addColorStop(1, "#f9f2d9");
      ctx.fillStyle = wash;
      ctx.fill(new Path2D(path + " L1280 400 H0 Z"));
    };
    ridge("M0 240 Q180 100 300 215 T510 211 C570 197 578 105 621 124 S702 254 786 190 S880 100 954 202 Q1070 270 1280 120", "#92bfc4", 120);
    ridge("M0 190 Q130 248 215 175 C290 119 315 282 408 250 S481 203 535 239 Q648 317 748 229 T894 226 Q925 254 989 172 T1120 210 L1280 248", "#65a4ae", 155);
    ridge("M0 250 Q158 195 303 293 C375 338 405 254 475 280 S596 357 739 295 S842 245 942 295 Q1018 333 1136 241 L1280 219", "#438b8c", 245);
    ctx.save();
    ctx.globalAlpha = 0.65;
    // 3. 左右古塔与远景亭阁
    this.drawPagoda(ctx, 260, 372, 0.95, 4);
    this.drawPagoda(ctx, 1085, 365, 0.68, 3);

    // 中景翠绿树丛
    this.drawFoliageCluster(ctx, 135, 370, 92, "#4e9d76", "#316e54");
    this.drawFoliageCluster(ctx, 215, 385, 70, "#5caf7f", "#367858");
    this.drawFoliageCluster(ctx, 1135, 375, 86, "#4e9d76", "#316e54");
    this.drawFoliageCluster(ctx, 1040, 390, 62, "#62b584", "#3b805d");

    ctx.restore();
    const haze = ctx.createLinearGradient(0, 225, 0, 392);
    haze.addColorStop(0, "rgba(255,249,222,0)");
    haze.addColorStop(1, "rgba(255,245,212,0.58)");
    ctx.fillStyle = haze;
    ctx.fillRect(0, 225, W, 167);

    // 4. 擂台后方木质围栏
    ctx.save();
    ctx.globalAlpha = 0.8;
    this.drawRailing(ctx, 385);
    ctx.restore();

    // 5. 擂台主地面（暖金石砖圆台 + 2.5D 透视纹样）
    const floorGrad = ctx.createLinearGradient(0, 392, 0, H);
    floorGrad.addColorStop(0, "#ecd19c");
    floorGrad.addColorStop(0.45, "#f5e0b3");
    floorGrad.addColorStop(1, "#dfb878");
    ctx.fillStyle = floorGrad;
    ctx.fillRect(0, 392, W, H - 392);

    // 远端地砖接缝
    ctx.strokeStyle = "rgba(155, 106, 56, 0.35)";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(0, 396);
    ctx.lineTo(W, 396);
    ctx.moveTo(0, 414);
    ctx.lineTo(W, 414);
    ctx.stroke();

    // 擂台中央大圆环与太极风车徽记
    const cx = W * 0.5;
    const cy = 548;
    ctx.save();
    ctx.translate(cx, cy);
    ctx.scale(1, 0.34);

    // 外圈暖阴影带
    ctx.beginPath();
    ctx.arc(0, 0, 560, 0, Math.PI * 2);
    ctx.fillStyle = "#f4dfb2";
    ctx.fill();
    ctx.lineWidth = 10;
    ctx.strokeStyle = "#c89b5c";
    ctx.stroke();

    // 放射石板线
    ctx.strokeStyle = "rgba(176, 125, 67, 0.22)";
    ctx.lineWidth = 4;
    for (let i = 0; i < 16; i++) {
      const a = (i / 16) * Math.PI * 2;
      ctx.beginPath();
      ctx.moveTo(Math.cos(a) * 195, Math.sin(a) * 195);
      ctx.lineTo(Math.cos(a) * 556, Math.sin(a) * 556);
      ctx.stroke();
    }

    // 中圈刻环
    ctx.beginPath();
    ctx.arc(0, 0, 455, 0, Math.PI * 2);
    ctx.lineWidth = 6;
    ctx.strokeStyle = "#cfa468";
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(0, 0, 330, 0, Math.PI * 2);
    ctx.lineWidth = 5;
    ctx.strokeStyle = "rgba(195, 144, 79, 0.62)";
    ctx.stroke();

    // 台沿嵌铜菱纹，中心留给战斗动作。
    ctx.save();
    ctx.fillStyle = "rgba(163,92,35,0.42)";
    ctx.strokeStyle = "#ffedbd";
    ctx.lineWidth = 3;
    for (let i = 0; i < 32; i++) {
      ctx.rotate(Math.PI / 16);
      ctx.beginPath();
      ctx.moveTo(469, 0);
      ctx.lineTo(493, -10);
      ctx.lineTo(532, 0);
      ctx.lineTo(493, 10);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    }
    ctx.restore();

    // 中心太极风车纹
    ctx.beginPath();
    ctx.arc(0, 0, 195, 0, Math.PI * 2);
    ctx.fillStyle = "#ebd09c";
    ctx.fill();
    ctx.lineWidth = 7;
    ctx.strokeStyle = "#c59352";
    ctx.stroke();

    ctx.fillStyle = "rgba(198, 146, 78, 0.36)";
    for (let i = 0; i < 4; i++) {
      ctx.save();
      ctx.rotate((i * Math.PI) / 2);
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.quadraticCurveTo(85, -75, 165, -20);
      ctx.quadraticCurveTo(105, 45, 0, 0);
      ctx.fill();
      ctx.restore();
    }

    ctx.beginPath();
    ctx.arc(0, 0, 42, 0, Math.PI * 2);
    ctx.fillStyle = "#f5e1b6";
    ctx.fill();
    ctx.lineWidth = 5;
    ctx.strokeStyle = "#c59352";
    ctx.stroke();

    ctx.restore();

    // 左上方暖光，石台外缘压暗，朱柱向右后方投影。
    const light = ctx.createRadialGradient(512, 476, 55, 512, 476, 705);
    light.addColorStop(0, "rgba(255,252,213,0.45)");
    light.addColorStop(0.56, "rgba(255,226,157,0.12)");
    light.addColorStop(1, "rgba(103,54,43,0.35)");
    ctx.fillStyle = light;
    ctx.fillRect(0, 392, W, H - 392);
    ctx.fillStyle = "rgba(99,52,36,0.16)";
    ctx.fill(new Path2D("M0 464 L109 466 L264 720 H0 Z M1166 475 L1280 449 V720 H1265 Z"));

    // 6. 左右武馆前景朱红大柱与青瓦飞檐
    this.drawDojoPillar(ctx, true);
    this.drawDojoPillar(ctx, false);

    // 轻微底部暖晕压暗，突出角色脚底
    const vig = ctx.createLinearGradient(0, H - 90, 0, H);
    vig.addColorStop(0, "rgba(75, 40, 18, 0)");
    vig.addColorStop(1, "rgba(75, 40, 18, 0.28)");
    ctx.fillStyle = vig;
    ctx.fillRect(0, H - 90, W, 90);
  }

  drawCloud(ctx, x, y, s) {
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(s, s);
    ctx.fillStyle = "rgba(255, 255, 250, 0.78)";
    ctx.beginPath();
    ctx.arc(-44, 8, 22, 0, Math.PI * 2);
    ctx.arc(-15, -4, 30, 0, Math.PI * 2);
    ctx.arc(22, 0, 26, 0, Math.PI * 2);
    ctx.arc(52, 10, 19, 0, Math.PI * 2);
    ctx.rect(-46, 8, 98, 22);
    ctx.fill();
    ctx.restore();
  }

  drawPagoda(ctx, x, baseY, s, tiers) {
    ctx.save();
    ctx.translate(x, baseY);
    ctx.scale(s, s);
    ctx.lineJoin = "round";

    for (let i = 0; i < tiers; i++) {
      const y = -i * 42;
      const bodyW = 68 - i * 10;
      const roofW = 104 - i * 13;

      // 塔身
      ctx.fillStyle = i % 2 === 0 ? "#d97a4a" : "#c6633c";
      ctx.strokeStyle = "#5a2b1c";
      ctx.lineWidth = 2.5;
      ctx.fillRect(-bodyW / 2, y - 36, bodyW, 36);
      ctx.strokeRect(-bodyW / 2, y - 36, bodyW, 36);

      // 门窗
      ctx.fillStyle = "#4d281f";
      ctx.fillRect(-7, y - 26, 14, 22);

      // 飞檐青瓦
      ctx.beginPath();
      ctx.moveTo(-roofW * 0.56, y - 30);
      ctx.quadraticCurveTo(-roofW * 0.25, y - 36, 0, y - 50);
      ctx.quadraticCurveTo(roofW * 0.25, y - 36, roofW * 0.56, y - 30);
      ctx.quadraticCurveTo(roofW * 0.25, y - 24, 0, y - 26);
      ctx.quadraticCurveTo(-roofW * 0.25, y - 24, -roofW * 0.56, y - 30);
      ctx.closePath();
      ctx.fillStyle = "#2d6e78";
      ctx.fill();
      ctx.strokeStyle = "#1a3c42";
      ctx.lineWidth = 2.5;
      ctx.stroke();

      // 金色檐边
      ctx.beginPath();
      ctx.moveTo(-roofW * 0.5, y - 30);
      ctx.quadraticCurveTo(0, y - 26, roofW * 0.5, y - 30);
      ctx.strokeStyle = "#f2c15a";
      ctx.lineWidth = 2;
      ctx.stroke();
    }

    // 塔刹尖顶
    const topY = -tiers * 42 - 6;
    ctx.strokeStyle = "#4f2a17";
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(0, topY);
    ctx.lineTo(0, topY - 26);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(0, topY - 28, 5, 0, Math.PI * 2);
    ctx.fillStyle = "#f7cb52";
    ctx.fill();
    ctx.stroke();

    ctx.restore();
  }

  drawFoliageCluster(ctx, x, y, r, fill, dark) {
    ctx.save();
    ctx.translate(x, y);
    const blobs = [
      [-r * 0.58, r * 0.14, r * 0.52],
      [r * 0.54, r * 0.18, r * 0.48],
      [-r * 0.22, -r * 0.22, r * 0.56],
      [r * 0.22, -r * 0.18, r * 0.54],
      [0, r * 0.08, r * 0.58],
    ];
    ctx.fillStyle = dark;
    for (const [bx, by, br] of blobs) {
      ctx.beginPath();
      ctx.arc(bx, by + 6, br + 3, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.fillStyle = fill;
    for (const [bx, by, br] of blobs) {
      ctx.beginPath();
      ctx.arc(bx, by, br, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  drawRailing(ctx, y) {
    const W = STAGE_W;
    // 上下横栏
    ctx.fillStyle = "#b55b38";
    ctx.strokeStyle = "#522114";
    ctx.lineWidth = 2.5;
    ctx.fillRect(0, y - 34, W, 10);
    ctx.strokeRect(-2, y - 34, W + 4, 10);
    ctx.fillRect(0, y - 10, W, 12);
    ctx.strokeRect(-2, y - 10, W + 4, 12);

    // 竖栏棂格
    ctx.fillStyle = "#c97448";
    for (let x = 28; x < W; x += 28) {
      ctx.fillRect(x - 3, y - 24, 6, 14);
    }

    // 主望柱与金顶圆球
    const posts = [148, 300, 454, 640, 826, 980, 1132];
    for (const px of posts) {
      ctx.fillStyle = "#b65735";
      ctx.strokeStyle = "#4d1e12";
      ctx.lineWidth = 2.8;
      ctx.fillRect(px - 10, y - 46, 20, 56);
      ctx.strokeRect(px - 10, y - 46, 20, 56);

      // 柱头金球
      ctx.beginPath();
      ctx.arc(px, y - 55, 11, 0, Math.PI * 2);
      const g = ctx.createRadialGradient(px - 3, y - 59, 2, px, y - 55, 12);
      g.addColorStop(0, "#fff2ad");
      g.addColorStop(0.5, "#f0b43b");
      g.addColorStop(1, "#a86214");
      ctx.fillStyle = g;
      ctx.fill();
      ctx.stroke();
    }
  }

  drawDojoPillar(ctx, isLeft) {
    ctx.save();
    if (!isLeft) {
      ctx.translate(STAGE_W, 0);
      ctx.scale(-1, 1);
    }

    // 前景树叶垂枝
    this.drawFoliageCluster(ctx, 138, 122, 62, "#5cb465", "#2c6639");
    this.drawFoliageCluster(ctx, 212, 92, 46, "#6ec26f", "#347240");

    // 朱红大柱
    const pGrad = ctx.createLinearGradient(0, 0, 96, 0);
    pGrad.addColorStop(0, "#751f18");
    pGrad.addColorStop(0.45, "#b73828");
    pGrad.addColorStop(0.8, "#d44b35");
    pGrad.addColorStop(1, "#822219");
    ctx.fillStyle = pGrad;
    ctx.strokeStyle = "#3e110d";
    ctx.lineWidth = 4;
    ctx.fillRect(26, 110, 66, 365);
    ctx.strokeRect(26, 110, 66, 365);

    // 柱础石座
    ctx.fillStyle = "#b49c7b";
    ctx.fillRect(14, 465, 92, 22);
    ctx.strokeRect(14, 465, 92, 22);
    ctx.fillStyle = "#d9c29e";
    ctx.fillRect(20, 456, 80, 12);
    ctx.strokeRect(20, 456, 80, 12);

    // 金色柱箍
    ctx.fillStyle = "#e8a835";
    ctx.fillRect(22, 178, 74, 14);
    ctx.strokeRect(22, 178, 74, 14);

    // 飞檐斗拱与青瓦屋檐
    ctx.beginPath();
    ctx.moveTo(-10, 88);
    ctx.lineTo(175, 108);
    ctx.quadraticCurveTo(222, 102, 246, 78);
    ctx.quadraticCurveTo(185, 146, 135, 142);
    ctx.lineTo(-10, 144);
    ctx.closePath();
    const rGrad = ctx.createLinearGradient(0, 75, 0, 145);
    rGrad.addColorStop(0, "#357f8a");
    rGrad.addColorStop(1, "#1f4e57");
    ctx.fillStyle = rGrad;
    ctx.fill();
    ctx.strokeStyle = "#162d32";
    ctx.lineWidth = 4;
    ctx.stroke();

    // 檐下金边
    ctx.beginPath();
    ctx.moveTo(0, 138);
    ctx.quadraticCurveTo(145, 142, 234, 88);
    ctx.strokeStyle = "#f2be4d";
    ctx.lineWidth = 4.5;
    ctx.stroke();

    ctx.restore();
  }

  drawLantern(ctx, anchorX, anchorY, phase, time) {
    const sway = Math.sin(time * 1.9 + phase) * 0.085;
    ctx.save();
    ctx.translate(anchorX, anchorY);
    ctx.rotate(sway);

    // 挂绳
    ctx.strokeStyle = "#5c2214";
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(0, 32);
    ctx.stroke();

    // 暖光晕
    const glow = ctx.createRadialGradient(0, 68, 6, 0, 68, 56);
    glow.addColorStop(0, "rgba(255, 196, 82, 0.36)");
    glow.addColorStop(1, "rgba(255, 140, 40, 0)");
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.arc(0, 68, 56, 0, Math.PI * 2);
    ctx.fill();

    // 灯笼主体
    const lg = ctx.createRadialGradient(-8, 58, 5, 0, 68, 36);
    lg.addColorStop(0, "#ff7b47");
    lg.addColorStop(0.55, "#e03422");
    lg.addColorStop(1, "#8d1812");
    ctx.fillStyle = lg;
    ctx.strokeStyle = "#48100c";
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.ellipse(0, 68, 28, 34, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    // 灯笼骨架纹
    ctx.strokeStyle = "rgba(90, 16, 10, 0.45)";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.ellipse(0, 68, 12, 33, 0, 0, Math.PI * 2);
    ctx.stroke();

    // 上下金盖
    ctx.fillStyle = "#f2b83e";
    ctx.strokeStyle = "#4d230d";
    ctx.lineWidth = 2.5;
    ctx.fillRect(-15, 31, 30, 9);
    ctx.strokeRect(-15, 31, 30, 9);
    ctx.fillRect(-13, 98, 26, 8);
    ctx.strokeRect(-13, 98, 26, 8);

    // 流苏穗子（带轻微延迟摆动）
    const tasselSway = Math.sin(time * 1.9 + phase - 0.6) * 6;
    ctx.strokeStyle = "#d92b1e";
    ctx.lineWidth = 4;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(0, 106);
    ctx.quadraticCurveTo(tasselSway * 0.5, 124, tasselSway, 140);
    ctx.stroke();

    ctx.restore();
  }

  drawBack(ctx, time) {
    ctx.drawImage(this.bgCanvas, 0, 0);
    this.drawLantern(ctx, 166, 134, 0.2, time);
    this.drawLantern(ctx, STAGE_W - 166, 134, 2.3, time);

    // 锤击震地裂纹（随时间淡出）
    for (const c of this.cracks) {
      const alpha = Math.max(0, 1 - c.age / c.life);
      ctx.save();
      ctx.translate(c.x, c.y);
      ctx.scale(c.scale, c.scale * 0.36);
      ctx.globalAlpha = alpha * 0.78;
      ctx.strokeStyle = "#5c3318";
      ctx.lineWidth = 5;
      ctx.lineCap = "round";
      for (let i = 0; i < 8; i++) {
        const ang = (i / 8) * Math.PI * 2 + (c.seed % 0.5);
        const len = 68 + ((i * 29) % 45);
        ctx.beginPath();
        ctx.moveTo(Math.cos(ang) * 14, Math.sin(ang) * 14);
        ctx.lineTo(
          Math.cos(ang + 0.14) * len * 0.55,
          Math.sin(ang + 0.14) * len * 0.55
        );
        ctx.lineTo(Math.cos(ang) * len, Math.sin(ang) * len);
        ctx.stroke();
      }
      ctx.restore();
    }
  }
}
