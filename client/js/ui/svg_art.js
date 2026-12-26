// 企鹅大乐斗 2D 头像与兵器图标组件（统一使用 assets/art 构建出的轻量 WebP 资源）
import { WEAPONS } from "../data/game_data.js";

export function tuantuanPortrait(rival = false, boss = false) {
  const src = boss
    ? "./battle2d/assets/avatar_penguin_gold.webp"
    : rival
      ? "./battle2d/assets/avatar_penguin_blue.webp"
      : "./battle2d/assets/avatar_penguin_red.webp";
  return `<img class="tuantuan-img" src="${src}" alt="企鹅斗士" />`;
}

export function weaponSVG(id) {
  const num = Number(id);
  const w = WEAPONS[num];
  if (w && w.icon) {
    return `<img class="weapon-webp-icon" src="${w.icon}" alt="${w.name}" />`;
  }
  const s = 'stroke="#4a3228" stroke-width="2.6" stroke-linejoin="round" stroke-linecap="round"';
  const emojiMap = {
    9001: "💪",
    9002: "💨",
    9003: "⚡",
    9004: "❤️",
  };
  const ch = emojiMap[num] || "✨";
  return `<svg viewBox="0 0 64 64">
    <circle cx="32" cy="32" r="26" fill="#fff3b0" ${s}/>
    <text x="32" y="42" text-anchor="middle" font-size="28">${ch}</text>
  </svg>`;
}
