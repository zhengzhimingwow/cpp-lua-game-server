// 顶部国风街机战斗 HUD（血条、延时扣血白条、头像受击抖动、状态角标、招式卷轴与回合标）

import { STAGE_W } from "./arena.js";

export class BattleHUD {
  constructor() {
    this.bannerText = "企鹅大乐斗";
    this.roundNum = 0;
    this.bannerPop = 0;
    this.koAlpha = 0;
    this.koText = "";
    this.koSub = "";
  }

  setBanner(text, roundNum = null) {
    this.bannerText = text;
    if (roundNum !== null) this.roundNum = roundNum;
    this.bannerPop = 1;
  }

  showKO(title, sub = "") {
    this.koText = title;
    this.koSub = sub;
    this.koAlpha = 1;
  }

  clearKO() {
    this.koAlpha = 0;
    this.koText = "";
    this.koSub = "";
  }

  update(dt, leftFighter, rightFighter) {
    if (this.bannerPop > 0) this.bannerPop = Math.max(0, this.bannerPop - dt * 3.8);
    for (const f of [leftFighter, rightFighter]) {
      if (!f) continue;
      if (f.hpLag > f.hp) {
        if (f.hpLagDelay > 0) f.hpLagDelay -= dt;
        else f.hpLag = Math.max(f.hp, f.hpLag - f.maxHp * dt * 0.95);
      } else {
        f.hpLag = f.hp;
      }
      if (f.avatarShake > 0) f.avatarShake = Math.max(0, f.avatarShake - dt * 3.6);
    }
  }

  draw(ctx, leftFighter, rightFighter) {
    ctx.save();
    if (leftFighter) this.drawSideBar(ctx, leftFighter, true);
    if (rightFighter) this.drawSideBar(ctx, rightFighter, false);
    this.drawCenterBanner(ctx);
    if (this.koAlpha > 0 && this.koText) this.drawKOBanner(ctx);
    ctx.restore();
  }

  drawSideBar(ctx, fighter, isLeft) {
    const barW = 342;
    const barH = 26;
    const topY = 22;
    const avatarR = 34;
    const avatarX = isLeft ? 58 : STAGE_W - 58;
    const avatarY = 50;
    const barStartX = isLeft ? 92 : STAGE_W - 92 - barW;

    // 1. 名称与血量数字背景铭牌
    ctx.save();
    ctx.fillStyle = "rgba(33, 22, 18, 0.84)";
    ctx.strokeStyle = "#e6b85c";
    ctx.lineWidth = 2.2;
    this.roundRect(ctx, barStartX, topY, barW, 24, 6);
    ctx.fill();
    ctx.stroke();

    ctx.font = "900 19px 'PingFang SC', 'Microsoft YaHei', sans-serif";
    ctx.textBaseline = "middle";
    ctx.fillStyle = "#fff6de";
    const title = fighter.level > 1 ? `${fighter.name} Lv.${fighter.level}` : fighter.name;
    if (isLeft) {
      ctx.textAlign = "left";
      ctx.fillText(title, barStartX + 14, topY + 13, 148);
      ctx.textAlign = "right";
      ctx.font = "800 18px ui-monospace, Menlo, monospace";
      ctx.fillStyle = "#ffe296";
      ctx.fillText(`${Math.ceil(fighter.hp)} / ${fighter.maxHp}`, barStartX + barW - 14, topY + 13, 148);
    } else {
      ctx.textAlign = "right";
      ctx.fillText(title, barStartX + barW - 14, topY + 13, 148);
      ctx.textAlign = "left";
      ctx.font = "800 18px ui-monospace, Menlo, monospace";
      ctx.fillStyle = "#c8ffdc";
      ctx.fillText(`${Math.ceil(fighter.hp)} / ${fighter.maxHp}`, barStartX + 14, topY + 13, 148);
    }
    ctx.restore();

    // 2. 斜切血条槽
    const hpY = topY + 28;
    const slant = 16;
    const buildBarPath = (x, y, w, h) => {
      ctx.beginPath();
      if (isLeft) {
        ctx.moveTo(x, y);
        ctx.lineTo(x + w, y);
        ctx.lineTo(x + w - slant, y + h);
        ctx.lineTo(x, y + h);
      } else {
        ctx.moveTo(x, y);
        ctx.lineTo(x + w, y);
        ctx.lineTo(x + w, y + h);
        ctx.lineTo(x + slant, y + h);
      }
      ctx.closePath();
    };

    ctx.save();
    buildBarPath(barStartX, hpY, barW, barH);
    ctx.fillStyle = "#2b1b16";
    ctx.fill();
    ctx.clip();

    const pct = Math.max(0, Math.min(1, fighter.hp / Math.max(1, fighter.maxHp)));
    const lagPct = Math.max(pct, Math.min(1, fighter.hpLag / Math.max(1, fighter.maxHp)));

    if (lagPct > pct) {
      ctx.fillStyle = "#fff1c7";
      if (isLeft) ctx.fillRect(barStartX, hpY, barW * lagPct, barH);
      else ctx.fillRect(barStartX + barW * (1 - lagPct), hpY, barW * lagPct, barH);
    }

    const grad = isLeft
      ? ctx.createLinearGradient(barStartX, hpY, barStartX + barW, hpY)
      : ctx.createLinearGradient(barStartX + barW, hpY, barStartX, hpY);
    if (isLeft) {
      grad.addColorStop(0, "#d93221");
      grad.addColorStop(0.55, "#f27329");
      grad.addColorStop(1, "#ffbe3b");
    } else {
      grad.addColorStop(0, "#1d9c56");
      grad.addColorStop(0.55, "#42cc74");
      grad.addColorStop(1, "#a4f564");
    }
    ctx.fillStyle = grad;
    if (isLeft) ctx.fillRect(barStartX, hpY, barW * pct, barH);
    else ctx.fillRect(barStartX + barW * (1 - pct), hpY, barW * pct, barH);

    ctx.fillStyle = "rgba(255, 255, 255, 0.28)";
    ctx.fillRect(barStartX, hpY + 2, barW, barH * 0.34);
    ctx.restore();

    ctx.save();
    buildBarPath(barStartX, hpY, barW, barH);
    ctx.strokeStyle = "#f2c96b";
    ctx.lineWidth = 3;
    ctx.stroke();
    ctx.strokeStyle = "#422112";
    ctx.lineWidth = 1.2;
    ctx.stroke();
    ctx.restore();

    // 2.5 状态小徽章（护盾 / 眩晕 / 中毒 / 禁疗）
    const tags = [];
    if (fighter.shielded) tags.push({ txt: "🛡护盾", bg: "#1a6891", bd: "#84e8ff" });
    if (fighter.stunned) tags.push({ txt: "⭐眩晕", bg: "#8c5c0c", bd: "#ffe36e" });
    if (fighter.poisoned) tags.push({ txt: "☠中毒", bg: "#5a2282", bd: "#c58cff" });
    if (fighter.antiHeal) tags.push({ txt: "💔禁疗", bg: "#7d1d24", bd: "#ff8c94" });
    if (tags.length > 0) {
      ctx.save();
      ctx.font = "800 12px 'PingFang SC', 'Microsoft YaHei', sans-serif";
      ctx.textBaseline = "middle";
      ctx.textAlign = "center";
      let cursor = isLeft ? barStartX + 4 : barStartX + barW - 4;
      for (const tg of tags) {
        const w = 54;
        const x = isLeft ? cursor : cursor - w;
        const y = hpY + barH + 6;
        ctx.fillStyle = tg.bg;
        ctx.strokeStyle = tg.bd;
        ctx.lineWidth = 1.5;
        this.roundRect(ctx, x, y, w, 20, 5);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = "#ffffff";
        ctx.fillText(tg.txt, x + w / 2, y + 10.5);
        cursor += isLeft ? w + 6 : -(w + 6);
      }
      ctx.restore();
    }

    // 3. 圆形金属头像框
    const sx = fighter.avatarShake > 0 ? (Math.random() - 0.5) * 10 * fighter.avatarShake : 0;
    const sy = fighter.avatarShake > 0 ? (Math.random() - 0.5) * 8 * fighter.avatarShake : 0;

    ctx.save();
    ctx.translate(avatarX + sx, avatarY + sy);
    ctx.beginPath();
    ctx.arc(0, 3, avatarR + 4, 0, Math.PI * 2);
    ctx.fillStyle = "rgba(20, 8, 5, 0.45)";
    ctx.fill();

    ctx.beginPath();
    ctx.arc(0, 0, avatarR, 0, Math.PI * 2);
    ctx.fillStyle = isLeft ? "#2b4d6e" : "#6e261f";
    ctx.fill();

    ctx.save();
    ctx.beginPath();
    ctx.arc(0, 0, avatarR - 3, 0, Math.PI * 2);
    ctx.clip();
    fighter.drawAvatar(ctx, avatarR - 2);
    if (fighter.avatarShake > 0.3) {
      ctx.fillStyle = `rgba(255, 70, 40, ${fighter.avatarShake * 0.42})`;
      ctx.fillRect(-avatarR, -avatarR, avatarR * 2, avatarR * 2);
    }
    ctx.restore();

    ctx.beginPath();
    ctx.arc(0, 0, avatarR, 0, Math.PI * 2);
    ctx.strokeStyle = "#f6ce71";
    ctx.lineWidth = 5;
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(0, 0, avatarR + 2.5, 0, Math.PI * 2);
    ctx.strokeStyle = "#4d2312";
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.restore();
  }

  drawCenterBanner(ctx) {
    const cx = STAGE_W * 0.5;
    const cy = 46;
    const popScale = 1 + Math.sin(this.bannerPop * Math.PI) * 0.16;

    ctx.save();
    ctx.translate(cx, cy);
    ctx.scale(popScale, popScale);

    const w = 264;
    const h = 44;
    ctx.beginPath();
    ctx.moveTo(-w / 2 + 18, -h / 2);
    ctx.lineTo(w / 2 - 18, -h / 2);
    ctx.lineTo(w / 2, 0);
    ctx.lineTo(w / 2 - 18, h / 2);
    ctx.lineTo(-w / 2 + 18, h / 2);
    ctx.lineTo(-w / 2, 0);
    ctx.closePath();

    const bg = ctx.createLinearGradient(0, -h / 2, 0, h / 2);
    bg.addColorStop(0, "#4c7f8a");
    bg.addColorStop(0.5, "#315b66");
    bg.addColorStop(1, "#22414a");
    ctx.fillStyle = bg;
    ctx.fill();
    ctx.strokeStyle = "#f2ca6b";
    ctx.lineWidth = 3.5;
    ctx.stroke();
    ctx.strokeStyle = "#2b160d";
    ctx.lineWidth = 1.4;
    ctx.stroke();

    for (const s of [-1, 1]) {
      ctx.beginPath();
      ctx.arc(s * (w / 2 - 14), 0, 4.5, 0, Math.PI * 2);
      ctx.fillStyle = "#ffe596";
      ctx.fill();
    }

    ctx.font = "900 22px 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.lineJoin = "round";
    ctx.lineWidth = 5;
    ctx.strokeStyle = "#1b2c30";
    ctx.strokeText(this.bannerText, 0, 1);
    const tg = ctx.createLinearGradient(0, -14, 0, 14);
    tg.addColorStop(0, "#ffffff");
    tg.addColorStop(1, "#ffebb5");
    ctx.fillStyle = tg;
    ctx.fillText(this.bannerText, 0, 1);
    ctx.restore();

    if (this.roundNum > 0) {
      ctx.save();
      ctx.fillStyle = "rgba(33, 21, 16, 0.78)";
      ctx.strokeStyle = "rgba(242, 202, 107, 0.65)";
      ctx.lineWidth = 1.6;
      this.roundRect(ctx, cx - 46, cy + 26, 92, 22, 11);
      ctx.fill();
      ctx.stroke();
      ctx.font = "800 16px 'PingFang SC', 'Microsoft YaHei', sans-serif";
      ctx.fillStyle = "#ffe59c";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(`第 ${this.roundNum} 回合`, cx, cy + 37.5);
      ctx.restore();
    }
  }

  drawKOBanner(ctx) {
    ctx.save();
    ctx.translate(STAGE_W * 0.5, 224);
    ctx.globalAlpha = this.koAlpha;

    ctx.fillStyle = "rgba(30, 14, 10, 0.76)";
    ctx.strokeStyle = "#ffd368";
    ctx.lineWidth = 3;
    this.roundRect(ctx, -205, -48, 410, 96, 16);
    ctx.fill();
    ctx.stroke();

    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.lineJoin = "round";
    ctx.font = "900 44px 'PingFang SC', 'Microsoft YaHei', sans-serif";
    ctx.lineWidth = 8;
    ctx.strokeStyle = "#4d1409";
    ctx.strokeText(this.koText, 0, -10);
    const g = ctx.createLinearGradient(0, -34, 0, 14);
    g.addColorStop(0, "#fff8c7");
    g.addColorStop(0.5, "#ffba2e");
    g.addColorStop(1, "#ef5918");
    ctx.fillStyle = g;
    ctx.fillText(this.koText, 0, -10);

    if (this.koSub) {
      ctx.font = "700 16px 'PingFang SC', 'Microsoft YaHei', sans-serif";
      ctx.fillStyle = "#ffe8b5";
      ctx.fillText(this.koSub, 0, 28);
    }
    ctx.restore();
  }

  roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }
}
