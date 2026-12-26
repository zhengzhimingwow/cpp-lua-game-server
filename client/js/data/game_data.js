// ============================================================================
// 《企鹅大乐斗》客户端静态配置表（与 sql/cfg_seed.sql / brawl_cfg.lua 1:1 同步）
// 当前精简保留 2 把真实 GPT 主力兵器：1006 开山金锤、1008 金月弯镰（无旧技能）
// ============================================================================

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
  MISS: 1,
  CRIT: 2,
  STUN: 4,
  POISON: 8,
  ANTI_HEAL: 16,
  SHIELD: 32,
  WEAPON_CONSUMED: 64,
  DISARMED: 128,
};

export const WEAPONS = {
  1006: {
    id: 1006,
    name: "开山金锤",
    category: "重型",
    anim: "slam",
    icon: "./battle2d/assets/wpn_1006_kaishan_hammer.webp",
    desc: "助跑跳砸 · 高伤重击，暴击伤害额外 +35%",
    flavor: "纵身跃起祭出开山金锤，一记重锤撼地狠狠砸下！",
  },
  1008: {
    id: 1008,
    name: "金月弯镰",
    category: "轻巧",
    anim: "slash",
    icon: "./battle2d/assets/wpn_1008_jinyue_sickle.webp",
    desc: "疾奔连斩 · 灵巧锋利，使用连击率额外 +35%",
    flavor: "俯身疾奔挥出金月弯镰，寒光闪过顺势连斩！",
  },
};

export const SKILLS = {};

export const FALLBACK_BOOSTS = {
  9001: { id: 9001, name: "铁臂苦练", type: "属性强化", desc: "永久基础力量 +4" },
  9002: { id: 9002, name: "轻功身法", type: "属性强化", desc: "永久基础敏捷 +4" },
  9003: { id: 9003, name: "疾风步法", type: "属性强化", desc: "永久基础速度 +4" },
  9004: { id: 9004, name: "铁布衫功", type: "属性强化", desc: "永久生命上限 +35" },
};

export const PVE_STAGES = [
  { id: 1,  name: "武馆扫地鹅",          species_id: 7, level: 1,  hp: 65,  str: 7,  agi: 6,  spd: 6,  weapons: [1006],       win_exp: 30, first_exp: 40,  tag: "开山金锤热身" },
  { id: 2,  name: "门房护院鹅",          species_id: 7, level: 2,  hp: 95,  str: 10, agi: 9,  spd: 9,  weapons: [1008],       win_exp: 32, first_exp: 45,  tag: "金月弯镰快攻" },
  { id: 3,  name: "铁锤二师兄",          species_id: 7, level: 4,  hp: 135, str: 13, agi: 12, spd: 11, weapons: [1006],       win_exp: 35, first_exp: 55,  tag: "重锤撼地" },
  { id: 4,  name: "疾风快镰鹅",          species_id: 7, level: 6,  hp: 170, str: 15, agi: 16, spd: 15, weapons: [1008],       win_exp: 40, first_exp: 65,  tag: "高速连斩" },
  { id: 5,  name: "擂台守关将",          species_id: 7, level: 8,  hp: 210, str: 17, agi: 19, spd: 21, weapons: [1006, 1008], win_exp: 45, first_exp: 75,  tag: "锤镰双修" },
  { id: 6,  name: "铜锤大师兄",          species_id: 7, level: 10, hp: 265, str: 26, agi: 15, spd: 16, weapons: [1006],       win_exp: 50, first_exp: 90,  tag: "高力重击" },
  { id: 7,  name: "残月双镰侠",          species_id: 7, level: 12, hp: 330, str: 22, agi: 20, spd: 18, weapons: [1008, 1006], win_exp: 55, first_exp: 105, tag: "双武连击" },
  { id: 8,  name: "黑风武馆副馆主",      species_id: 7, level: 15, hp: 385, str: 26, agi: 28, spd: 26, weapons: [1008, 1006], win_exp: 62, first_exp: 120, tag: "暴击压制" },
  { id: 9,  name: "金锤镇山护法",        species_id: 7, level: 18, hp: 460, str: 33, agi: 26, spd: 24, weapons: [1006, 1008], win_exp: 70, first_exp: 140, tag: "攻守兼备" },
  { id: 10, name: "武馆总教头·金巾霸主", species_id: 7, level: 20, hp: 540, str: 38, agi: 34, spd: 32, weapons: [1006, 1008], win_exp: 80, first_exp: 180, tag: "终极霸主" },
];

export function describeItem(id) {
  if (WEAPONS[id]) return { kind: "weapon", badge: `兵器 · ${WEAPONS[id].category}`, ...WEAPONS[id] };
  if (SKILLS[id]) return { kind: "skill", badge: `绝招 · ${SKILLS[id].type}`, ...SKILLS[id] };
  if (FALLBACK_BOOSTS[id]) return { kind: "boost", badge: "武学强化", ...FALLBACK_BOOSTS[id] };
  return { kind: "unknown", badge: "未知", id, name: `#${id}`, desc: "" };
}
