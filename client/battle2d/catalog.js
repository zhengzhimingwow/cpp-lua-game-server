// 企鹅大乐斗 2D 兵器目录（精简保留 2 把真实 GPT 主力兵器，与 sql/cfg_seed.sql 1:1 对齐）

export const ACTION = {
  WEAPON_ATK: 1,
  SKILL_CAST: 2,
  FIST_ATK: 3,
  COUNTER: 4,
  COMBO: 5,
  THROW_WEAPON: 6,
  DISARM: 7,
  STEAL_WEAPON: 8,
  FEIGN_DEATH: 9,
  DOT_TICK: 10,
  SELF_HURT: 11,
  STUN_SKIP: 12,
};

export const FLAG = {
  NONE: 0,
  MISS: 1,
  CRIT: 2,
  STUN: 4,
  POISON: 8,
  ANTI_HEAL: 16,
  SHIELD: 32,
  WEAPON_CONSUMED: 64,
  DISARMED: 128,
};

// 当前仅保留两把核心兵器，后续新增透明 PNG 放入 assets/art/weapons/ 后在此登记即可
export const WEAPON_CATALOG = {
  1006: { id: 1006, name: "开山金锤", skillName: "重锤撼地", motion: "slam", hitStyle: "gold", desc: "重型跳砸 · 暴击伤害 +35%" },
  1008: { id: 1008, name: "金月弯镰", skillName: "弯镰连斩", motion: "slash", hitStyle: "cyan", desc: "奔跑连斩 · 连击率 +35%" },
};

export const SKILL_CATALOG = {};

export function buildFallbackWeaponCanvas() {
  const c = document.createElement("canvas");
  c.width = 64;
  c.height = 64;
  return { canvas: c, gripX: 0.5, gripY: 0.5, scale: 0.5 };
}
