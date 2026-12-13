// ============================================================================
// 《小象团团 · 街头乐斗》客户端静态配置表（与 sql/cfg_seed.sql / brawl_cfg.lua 同步）
// 额外补充演出动作模板 anim（heavy / fast / throw），立体道具动作见 tuantuan/prop_motion.js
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
  1001: { id: 1001, name: "卷起来的招聘传单", category: "中型", anim: "fast", desc: "创角新手武器，朴实无华但很顺手", flavor: "甩出卷紧的招聘传单糊了对手一脸" },
  1002: { id: 1002, name: "共享单车车座", category: "投掷", anim: "throw", desc: "25%概率拍晕对手1回合（限2次）", flavor: "拆下共享单车车座精准砸向天灵盖" },
  1003: { id: 1003, name: "路边塑料折凳", category: "中型", anim: "fast", desc: "攻击后下回合前+15%反击率", flavor: "抄起大排档七武器之首顺势架好反击姿势" },
  1004: { id: 1004, name: "隔夜螺蛳粉", category: "中型", anim: "throw", desc: "命中附带2回合生化臭气中毒", flavor: "端出一碗灵魂酸笋精准泼脸，臭气弥漫" },
  1005: { id: 1005, name: "尖叫鸡", category: "重型", anim: "heavy", desc: "50%概率惨叫吓飞对手武器（缴械）", flavor: "用鼻子甩起尖叫鸡，吓得它咯咯直叫" },
  1006: { id: 1006, name: "老板画的大饼", category: "重型", anim: "heavy", desc: "高伤低命中，暴击伤害额外+40%", flavor: "祭出沉甸甸的明年涨薪大饼狠狠砸下" },
  1007: { id: 1007, name: "外卖保温箱", category: "重型", anim: "heavy", desc: "无视对手一半闪避，稳重铁盒砸脸", flavor: "举起外卖箱，喊了一声“您的外卖到了！”" },
  1008: { id: 1008, name: "广场舞双扇", category: "小型", anim: "fast", desc: "使用该武器时连击率额外+35%", flavor: "伴随最炫民族风左右开弓疯狂连抽" },
  1009: { id: 1009, name: "星光激光笔", category: "小型", anim: "fast", desc: "专晃要害，暴击率额外+25%", flavor: "红点直晃对手要害打出精准暴击" },
  1010: { id: 1010, name: "高空冰美式", category: "投掷", anim: "throw", desc: "连续泼出2~3杯冰美式（限1次）", flavor: "鼻尖一弹，冰美式飞上天" },
  1011: { id: 1011, name: "过期五仁月饼", category: "投掷", anim: "throw", desc: "高破防伤+禁疗2回合（限1次）", flavor: "掏出坚硬如铁的陈年五仁月饼砸过去" },
  1012: { id: 1012, name: "物业防爆钢叉", category: "重型", anim: "heavy", desc: "排面神器：目标血量<30%时伤害翻倍", flavor: "亮出保安队长祖传防爆钢叉迎面一叉" },
  1013: { id: 1013, name: "地铁皮搋子", category: "中型", anim: "fast", desc: "35%概率直接吸走偷取对手1把武器", flavor: "举起地铁皮搋子往对手身上一按" },
  1014: { id: 1014, name: "城中村平底锅", category: "中型", anim: "heavy", desc: "命中清脆咣当一声，获35%减伤护盾", flavor: "抡起城中村平底锅咣当一声砸在脑门上" },
  1015: { id: 1015, name: "甩飞蓝牙耳机盒", category: "重型", anim: "throw", desc: "高伤，但未命中会弹回来砸自己脚", flavor: "大力甩出蓝牙耳机盒试图砸脸" },
};

export const SKILLS = {
  2001: { id: 2001, name: "泰山压顶", type: "主动大招", desc: "必中！从天而降屁股坐脸造成1.9倍攻击巨伤", flavor: "纵身一跃使出【泰山压顶】，大屁股直接坐脸！" },
  2002: { id: 2002, name: "旋风连拳", type: "主动连打", desc: "旋身连打3拳，每下独立判定暴击", flavor: "大耳朵一扇，转身打出【旋风连拳】！" },
  2003: { id: 2003, name: "现场躺平", type: "绝境被动", desc: "受致命伤时65%当场躺平碰瓷，免死并回30%血", flavor: "顺势往地上一倒发动【现场躺平】碰瓷回血！" },
  2004: { id: 2004, name: "顺手牵羊", type: "主动缴械", desc: "攻击并必定缴械对手伤害最高的武器", flavor: "趁乱发动【顺手牵羊】直接缴掉对方神装！" },
  2005: { id: 2005, name: "掀桌狂扔", type: "暴怒被动", desc: "武器攻击20%概率怒砸出去2.2倍必暴（本场消耗）", flavor: "彻底上头发动【掀桌狂扔】把家伙直接砸了出去！" },
  2006: { id: 2006, name: "撸铁猛兽", type: "常驻被动", desc: "永久提升力量 +15%", flavor: "" },
  2007: { id: 2007, name: "早高峰闪避", type: "常驻被动", desc: "永久提升闪避 +12%、速度 +10%", flavor: "" },
  2008: { id: 2008, name: "疯狂连点", type: "常驻被动", desc: "永久提升连击率 +15%", flavor: "" },
  2009: { id: 2009, name: "记仇小本本", type: "常驻被动", desc: "永久提升反击率 +15%、反击伤害 +25%", flavor: "" },
  2010: { id: 2010, name: "疯狂炫饭", type: "主动吸血", desc: "狠咬1.1倍伤害并将60%转化为自身回血", flavor: "张开大嘴发动【疯狂炫饭】边咬边回血！" },
};

export const FALLBACK_BOOSTS = {
  9001: { id: 9001, name: "肌肉突击训练", type: "属性强化", desc: "永久基础力量 +4" },
  9002: { id: 9002, name: "早高峰闪避课", type: "属性强化", desc: "永久基础敏捷 +4" },
  9003: { id: 9003, name: "百米抢座冲刺", type: "属性强化", desc: "永久基础速度 +4" },
  9004: { id: 9004, name: "疯狂贴秋膘", type: "属性强化", desc: "永久生命上限 +35" },
};

export const PVE_STAGES = [
  { id: 1, name: "早点摊蹭饭王", species_id: 7, level: 1, hp: 65, win_exp: 30, first_exp: 40, tag: "新手热身" },
  { id: 2, name: "小区保安队长", species_id: 7, level: 2, hp: 95, win_exp: 32, first_exp: 45, tag: "小心车座拍晕" },
  { id: 3, name: "夜市螺蛳粉摊主", species_id: 7, level: 4, hp: 135, win_exp: 35, first_exp: 55, tag: "生化毒气+炫饭" },
  { id: 4, name: "公园广场舞领队", species_id: 7, level: 6, hp: 170, win_exp: 40, first_exp: 65, tag: "缴械连抽" },
  { id: 5, name: "地铁挤门王", species_id: 7, level: 8, hp: 210, win_exp: 45, first_exp: 75, tag: "高敏偷武器" },
  { id: 6, name: "健身房拳王", species_id: 7, level: 10, hp: 265, win_exp: 50, first_exp: 90, tag: "大饼狂扔流" },
  { id: 7, name: "睡衣摸鱼总监", species_id: 7, level: 12, hp: 330, win_exp: 55, first_exp: 105, tag: "躺平反击王" },
  { id: 8, name: "菜场砍价战神", species_id: 7, level: 15, hp: 385, win_exp: 62, first_exp: 120, tag: "高速暴击连打" },
  { id: 9, name: "城中村包租婆", species_id: 7, level: 18, hp: 460, win_exp: 70, first_exp: 140, tag: "钢叉泰山压顶" },
  { id: 10, name: "整条街老大·金链团团", species_id: 7, level: 20, hp: 540, win_exp: 80, first_exp: 180, tag: "终极街头霸主" },
];

export function describeItem(id) {
  if (WEAPONS[id]) return { kind: "weapon", badge: `武器 · ${WEAPONS[id].category}`, ...WEAPONS[id] };
  if (SKILLS[id]) return { kind: "skill", badge: `技能 · ${SKILLS[id].type}`, ...SKILLS[id] };
  if (FALLBACK_BOOSTS[id]) return { kind: "boost", badge: "保底强化", ...FALLBACK_BOOSTS[id] };
  return { kind: "unknown", badge: "未知", id, name: `#${id}`, desc: "" };
}
