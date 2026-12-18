import { ACTION, FLAG } from "./game_data.js";

// 手写战报只用于登录前的动画试玩，永不发送到服务端或写入个人记录。
function event(round, actor_side, action_type, damage, attacker_hp_after, defender_hp_after, flags = 0, ref_id = 0) {
  return { round, actor_side, action_type, damage, attacker_hp_after, defender_hp_after, flags, ref_id,
    extra_ref_id: 0, heal: 0 };
}

export const PRACTICE_REPLAY = {
  attacker: { name: "团团·明黄", level: 1, hp_max: 100, skill_ids: [2002], weapon_ids: [1005,1007,1008] },
  defender: { name: "团团·青柠", level: 1, hp_max: 100, skill_ids: [], weapon_ids: [1010,1014] },
  winner_side: 1,
  events: [
    event(1, 1, ACTION.WEAPON_ATK, 15, 100, 85, 0, 1005),
    event(1, 2, ACTION.COUNTER, 0, 100, 85, FLAG.MISS),
    event(2, 2, ACTION.WEAPON_ATK, 15, 85, 85, 0, 1010),
    event(2, 1, ACTION.WEAPON_ATK, 14, 85, 71, 0, 1007),
    event(3, 2, ACTION.WEAPON_ATK, 16, 69, 71, 0, 1014),
    event(3, 1, ACTION.WEAPON_ATK, 15, 69, 56, 0, 1008),
    event(4, 1, ACTION.SKILL_CAST, 20, 69, 36, 0, 2002),
    event(4, 1, ACTION.SKILL_CAST, 16, 69, 20, 0, 2002),
    event(4, 1, ACTION.SKILL_CAST, 20, 69, 0, FLAG.CRIT, 2002),
  ],
};

// 由玩家挑选单件道具试招，仅用于检视出手、受击和音效，不计算真实伤害。
export function practiceFor(id) {
  if (!id) return PRACTICE_REPLAY;
  return {
    attacker:{ ...PRACTICE_REPLAY.attacker, weapon_ids:[id], skill_ids:[] },
    defender:{ ...PRACTICE_REPLAY.defender, weapon_ids:[], hp_max:25 },
    winner_side:1,
    events:[event(1,1,ACTION.WEAPON_ATK,25,100,0,0,id)],
  };
}
