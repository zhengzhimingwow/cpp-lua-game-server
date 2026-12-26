// 标准服务端 BattleReplay 演示用例（仅含 开山金锤 1006 与 金月弯镰 1008）

import { ACTION, FLAG, WEAPON_CATALOG } from "./catalog.js";

function ev(round, actor_side, action_type, ref_id, damage, attacker_hp_after, defender_hp_after, {
  flags = 0,
  extra_ref_id = 0,
  heal = 0,
} = {}) {
  return {
    round,
    actor_side,
    action_type,
    ref_id,
    extra_ref_id,
    flags,
    damage,
    heal,
    attacker_hp_after,
    defender_hp_after,
  };
}

// 1. 双武器招牌演示（开山金锤重锤撼地 + 金月弯镰二连斩 KO）
export const SHOWCASE_REPLAY = {
  replay_id: 900001,
  battle_type: 2,
  winner_side: 1,
  attacker: {
    uid: 1001,
    name: "红巾企鹅",
    species_id: 7,
    level: 10,
    hp_max: 360,
    weapon_ids: [1006, 1008],
    skill_ids: [],
  },
  defender: {
    uid: 1002,
    name: "蓝巾企鹅",
    species_id: 7,
    level: 10,
    hp_max: 372,
    weapon_ids: [1006, 1008],
    skill_ids: [],
  },
  events: [
    ev(1, 1, ACTION.WEAPON_ATK, 1006, 156, 360, 216, { flags: FLAG.CRIT | FLAG.STUN }),
    ev(2, 1, ACTION.WEAPON_ATK, 1008, 86, 360, 130),
    ev(2, 1, ACTION.COMBO, 1008, 130, 360, 0, { flags: FLAG.CRIT }),
  ],
};

// 2. 双武器互殴实战战报（开山金锤 / 金月弯镰 / 闪避 / 反击 / 连击 / 暴击）
export const FULL_MECHANICS_REPLAY = {
  replay_id: 900002,
  battle_type: 2,
  winner_side: 1,
  attacker: {
    uid: 1001,
    name: "红巾企鹅",
    species_id: 7,
    level: 12,
    hp_max: 360,
    weapon_ids: [1006, 1008],
    skill_ids: [],
  },
  defender: {
    uid: 2002,
    name: "金巾擂主",
    species_id: 7,
    level: 12,
    hp_max: 380,
    weapon_ids: [1006, 1008],
    skill_ids: [],
  },
  events: [
    ev(1, 1, ACTION.WEAPON_ATK, 1006, 118, 360, 262, { flags: FLAG.CRIT }),
    ev(1, 2, ACTION.COUNTER, 1008, 52, 308, 262),
    ev(2, 2, ACTION.WEAPON_ATK, 1006, 0, 308, 262, { flags: FLAG.MISS }),
    ev(2, 1, ACTION.WEAPON_ATK, 1008, 72, 308, 190),
    ev(2, 1, ACTION.COMBO, 1008, 88, 308, 102, { flags: FLAG.CRIT }),
    ev(3, 2, ACTION.WEAPON_ATK, 1008, 54, 254, 102),
    ev(3, 1, ACTION.WEAPON_ATK, 1006, 102, 254, 0, { flags: FLAG.CRIT }),
  ],
};

// 3. 单把武器试招战报（仅 1006 / 1008）
export function buildSingleDemoReplay(refId, opponentName = "蓝巾企鹅") {
  const wid = WEAPON_CATALOG[refId] ? refId : 1006;
  const w = WEAPON_CATALOG[wid];
  const defHp = 260;
  const events =
    wid === 1008
      ? [
          ev(1, 1, ACTION.WEAPON_ATK, 1008, 86, 360, defHp - 86),
          ev(1, 1, ACTION.COMBO, 1008, 126, 360, defHp - 212, { flags: FLAG.CRIT }),
        ]
      : [ev(1, 1, ACTION.WEAPON_ATK, 1006, 156, 360, defHp - 156, { flags: FLAG.CRIT })];

  return {
    replay_id: 910000 + wid,
    battle_type: 1,
    winner_side: 1,
    attacker: { uid: 1001, name: "红巾企鹅", level: 10, hp_max: 360, weapon_ids: [wid], skill_ids: [] },
    defender: { uid: 1002, name: opponentName, level: 10, hp_max: defHp, weapon_ids: [1006, 1008], skill_ids: [] },
    events,
    _previewOnly: true,
    _title: w.name,
  };
}
