import { ACTION, FLAG } from "./game_data.js";

// 离线友谊试玩与单兵器试招战报（仅使用 1006 开山金锤与 1008 金月弯镰，永不发往服务端）
function event(round, actor_side, action_type, damage, attacker_hp_after, defender_hp_after, flags = 0, ref_id = 0) {
  return {
    round,
    actor_side,
    action_type,
    damage,
    attacker_hp_after,
    defender_hp_after,
    flags,
    ref_id,
    extra_ref_id: 0,
    heal: 0,
  };
}

export const PRACTICE_REPLAY = {
  battle_type: 2,
  attacker: { name: "红巾企鹅", level: 10, hp_max: 360, skill_ids: [], weapon_ids: [1006, 1008] },
  defender: { name: "蓝巾企鹅", level: 10, hp_max: 372, skill_ids: [], weapon_ids: [1006, 1008] },
  winner_side: 1,
  events: [
    event(1, 1, ACTION.WEAPON_ATK, 138, 360, 234, FLAG.CRIT, 1006),
    event(1, 2, ACTION.COUNTER, 48, 312, 234, 0, 1008),
    event(2, 2, ACTION.WEAPON_ATK, 0, 312, 234, FLAG.MISS, 1006),
    event(2, 1, ACTION.WEAPON_ATK, 94, 312, 140, 0, 1008),
    event(2, 1, ACTION.COMBO, 140, 312, 0, FLAG.CRIT, 1008),
  ],
};

// 单把兵器试招（1006 开山金锤 / 1008 金月弯镰）
export function practiceFor(id) {
  if (!id) return PRACTICE_REPLAY;
  const wid = Number(id) === 1008 ? 1008 : 1006;
  const events =
    wid === 1008
      ? [
          event(1, 1, ACTION.WEAPON_ATK, 86, 360, 130, 0, 1008),
          event(1, 1, ACTION.COMBO, 130, 360, 0, FLAG.CRIT, 1008),
        ]
      : [event(1, 1, ACTION.WEAPON_ATK, 156, 360, 0, FLAG.CRIT, 1006)];
  return {
    battle_type: 1,
    attacker: { ...PRACTICE_REPLAY.attacker, weapon_ids: [wid], skill_ids: [] },
    defender: { ...PRACTICE_REPLAY.defender, weapon_ids: [1006], hp_max: wid === 1008 ? 216 : 156 },
    winner_side: 1,
    events,
  };
}
