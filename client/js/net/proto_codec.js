// ============================================================================
// 零依赖 Protobuf 二进制编解码器 + WebSocket 帧封装
// 严格对齐 proto/client/errors.proto、messages.proto 与 brawl.proto
// ============================================================================

export const MSG_ID = {
  S2C_Error: 1,
  C2S_Echo: 1101,
  S2C_Echo: 1102,
  C2S_Ping: 1103,
  S2C_Pong: 1104,
  C2S_Register: 2001,
  S2C_Register: 2002,
  C2S_Login: 2003,
  S2C_Login: 2004,
  C2S_TokenLogin: 2005,
  S2C_TokenLogin: 2006,
  C2S_Logout: 2007,
  S2C_Logout: 2008,
  S2C_Kicked: 2009,
  C2S_ChangePassword: 2010,
  S2C_ChangePassword: 2011,
  C2S_FighterInfo: 2101,
  S2C_FighterInfo: 2102,
  C2S_PveChallenge: 2103,
  S2C_PveChallenge: 2104,
  C2S_ChooseUpgrade: 2105,
  S2C_ChooseUpgrade: 2106,
  C2S_Rename: 2107,
  S2C_Rename: 2108,
  C2S_PvpTargetList: 2201,
  S2C_PvpTargetList: 2202,
  C2S_PvpChallenge: 2203,
  S2C_PvpChallenge: 2204,
  C2S_BattleRecordList: 2205,
  S2C_BattleRecordList: 2206,
  C2S_GetBattleReplay: 2207,
  S2C_GetBattleReplay: 2208,
  C2S_ItemList: 2301,
  S2C_ItemList: 2302,
  C2S_CounterList: 2303,
  S2C_CounterList: 2304,
  C2S_BehaviorList: 2305,
  S2C_BehaviorList: 2306,
  C2S_RankPeriods: 2401,
  S2C_RankPeriods: 2402,
  C2S_RankList: 2403,
  S2C_RankList: 2404,
  C2S_QuestList: 2501,
  S2C_QuestList: 2502,
  C2S_ClaimQuest: 2503,
  S2C_ClaimQuest: 2504,
  C2S_ClaimAllQuests: 2505,
  S2C_ClaimAllQuests: 2506,
  C2S_MailList: 2601,
  S2C_MailList: 2602,
  C2S_MailRead: 2603,
  S2C_MailRead: 2604,
  C2S_MailClaim: 2605,
  S2C_MailClaim: 2606,
  C2S_MailClaimAll: 2607,
  S2C_MailClaimAll: 2608,
  C2S_MailDelete: 2609,
  S2C_MailDelete: 2610,
  S2C_MailNotify: 2611,
};

export const MSG_NAME_BY_ID = Object.fromEntries(
  Object.entries(MSG_ID).map(([k, v]) => [v, k])
);

export const ERROR_CODE = {
  0: "成功",
  1: "未知消息号",
  2: "协议数据非法",
  3: "参数不合法",
  4: "服务端内部错误",
  5: "消息方向错误",
  100: "请先登录角色",
  101: "当前连接已登录",
  102: "角色忙碌中，请稍后重试",
  103: "角色名不能为空且不超过64字",
  105: "服务端未启用 MySQL，无法登录。请设置 GAME_DB_PASSWORD 后重启服务端。",
  106: "该账号已被注册，请直接登录或更换账号名",
  107: "账号不存在或密码错误",
  108: "账号须为 3~32 位字母、数字或下划线",
  109: "密码长度须为 6~64 位",
  110: "会话令牌已失效或过期，请重新输入密码登录",
  111: "该账号已被封禁",
  112: "登录失败次数过多，请 30 秒后再试",
  113: "原密码不正确",
  200: "体力不足！休息一会儿再打吧",
  201: "该关主尚未解锁",
  202: "当前没有待选择的升级盲盒",
  203: "选择的盲盒选项无效",
  204: "请先选完升级三选一盲盒，再打下一局！",
  205: "本周期挑战该对手的次数已用完",
  206: "该战报已复仇过或已超过 24 小时有效期",
  207: "目标对手暂无防守快照",
  208: "该战报已过期或不存在",
  209: "刷新太快啦，请稍等几秒再刷",
  220: "本周期挑战次数已用完",
  221: "请核对最新价格，再确认挑战",
  222: "付费挑战所需物品不足",
  223: "当前不在活动期内",
  230: "排行榜或指定期次不存在",
  231: "该期尚未结算，暂无获奖名单",
  235: "该期正在结算中，请稍后重试",
  240: "任务或成就不存在或未启用",
  241: "任务进度尚未达标",
  242: "该奖励已经领取过了",
  243: "当前没有可一键领取的奖励",
  244: "背包中部分物品将超出持有上限，请先消耗后再领取",
  245: "请先完成并领取前置主线任务",
  250: "邮件不存在",
  251: "邮件已过期",
  252: "该邮件没有附件",
  253: "附件已领取",
  254: "请先领取附件再删除",
  255: "物品将超出上限，请先消耗后再领",
  256: "当前没有可领取的附件",
};

const utf8Enc = new TextEncoder();
const utf8Dec = new TextDecoder();

// ---- 底层 Wire 写入器 ----
class Writer {
  constructor() {
    this.chunks = [];
    this.len = 0;
  }
  pushBytes(u8) {
    this.chunks.push(u8);
    this.len += u8.length;
  }
  pushVarint(val) {
    let v = BigInt(val);
    if (v < 0n) v = BigInt.asUintN(64, v);
    const out = [];
    while (v >= 0x80n) {
      out.push(Number((v & 0x7fn) | 0x80n));
      v >>= 7n;
    }
    out.push(Number(v));
    this.pushBytes(Uint8Array.from(out));
  }
  tag(fieldNo, wireType) {
    this.pushVarint((fieldNo << 3) | wireType);
  }
  finish() {
    const out = new Uint8Array(this.len);
    let off = 0;
    for (const c of this.chunks) {
      out.set(c, off);
      off += c.length;
    }
    return out;
  }
}

// ---- 底层 Wire 读取器 ----
class Reader {
  constructor(buf) {
    this.buf = buf;
    this.pos = 0;
    this.end = buf.length;
  }
  eof() {
    return this.pos >= this.end;
  }
  varint() {
    let result = 0n;
    let shift = 0n;
    while (this.pos < this.end) {
      const b = this.buf[this.pos++];
      result |= BigInt(b & 0x7f) << shift;
      if ((b & 0x80) === 0) return result;
      shift += 7n;
    }
    throw new Error("Truncated varint");
  }
  int32() {
    return Number(BigInt.asIntN(32, this.varint()));
  }
  uint32() {
    return Number(BigInt.asUintN(32, this.varint()));
  }
  int64() {
    return BigInt.asIntN(64, this.varint());
  }
  bytes() {
    const n = Number(this.varint());
    const slice = this.buf.subarray(this.pos, this.pos + n);
    this.pos += n;
    return slice;
  }
  skip(wireType) {
    if (wireType === 0) this.varint();
    else if (wireType === 1) this.pos += 8;
    else if (wireType === 2) this.bytes();
    else if (wireType === 5) this.pos += 4;
    else throw new Error("Unsupported wireType " + wireType);
  }
}

// ---- Schema 定义（完全对齐 proto/client/*.proto） ----
const SCHEMAS = {
  S2C_Error: {
    1: ["request_id", "uint32"],
    2: ["code", "int32"],
  },
  C2S_Ping: {
    1: ["nonce", "int64"],
  },
  S2C_Pong: {
    1: ["nonce", "int64"],
    2: ["server_time_ms", "int64"],
  },
  FighterStats: {
    1: ["hp_max", "int32"],
    2: ["str", "int32"],
    3: ["agi", "int32"],
    4: ["spd", "int32"],
    5: ["atk_base", "int32"],
    6: ["hit_rate", "int32"],
    7: ["dodge_rate", "int32"],
    8: ["crit_rate", "int32"],
    9: ["crit_dmg", "int32"],
    10: ["combo_rate", "int32"],
    11: ["counter_rate", "int32"],
  },
  PendingUpgrade: {
    1: ["remaining_count", "int32"],
    2: ["option_ids", "int32", true],
  },
  FighterProfile: {
    1: ["user_id", "int64"],
    2: ["name", "string"],
    3: ["species_id", "int32"],
    4: ["level", "int32"],
    5: ["exp", "int64"],
    6: ["next_level_exp", "int64"],
    7: ["combat_power", "int64"],
    8: ["stamina", "int32"],
    9: ["stamina_max", "int32"],
    10: ["next_stamina_at", "int64"],
    11: ["pve_max_cleared", "int32"],
    12: ["stats", "FighterStats"],
    13: ["weapon_ids", "int32", true],
    14: ["skill_ids", "int32", true],
    15: ["pending_upgrade", "PendingUpgrade"],
  },
  BattleActorSnapshot: {
    1: ["uid", "int64"],
    2: ["npc_stage_id", "int32"],
    3: ["name", "string"],
    4: ["species_id", "int32"],
    5: ["level", "int32"],
    6: ["hp_max", "int32"],
    7: ["weapon_ids", "int32", true],
    8: ["skill_ids", "int32", true],
  },
  BattleEvent: {
    1: ["round", "int32"],
    2: ["actor_side", "int32"],
    3: ["action_type", "int32"],
    4: ["ref_id", "int32"],
    5: ["extra_ref_id", "int32"],
    6: ["flags", "int32"],
    7: ["damage", "int32"],
    8: ["heal", "int32"],
    9: ["attacker_hp_after", "int32"],
    10: ["defender_hp_after", "int32"],
  },
  BattleReplay: {
    1: ["replay_id", "int64"],
    2: ["battle_type", "int32"],
    3: ["timestamp", "int64"],
    4: ["winner_side", "int32"],
    5: ["attacker", "BattleActorSnapshot"],
    6: ["defender", "BattleActorSnapshot"],
    7: ["events", "BattleEvent", true],
  },
  ItemAmount: {
    1: ["item_id", "int32"],
    2: ["quantity", "int64"],
    3: ["name", "string"],
  },
  C2S_CounterList: { 1: ["counter_id", "int32"], 2: ["scope_ids", "int64", true] },
  CounterUsage: {
    1: ["scope_id", "int64"],
    2: ["free_used", "int32"],
    3: ["paid_used", "int32"],
    4: ["free_left", "int32"],
    5: ["paid_left", "int32"],
  },
  S2C_CounterList: {
    1: ["counter_id", "int32"],
    2: ["period_id", "int64"],
    3: ["free_limit", "int32"],
    4: ["paid_limit", "int32"],
    5: ["price", "ItemAmount"],
    6: ["usages", "CounterUsage", true],
    7: ["reset_at", "int64"],
    8: ["reset_type", "int32"],
    9: ["server_time", "int64"],
  },
  C2S_BehaviorList: { 1: ["rule_ids", "int32", true] },
  BehaviorProgress: {
    1: ["rule_id", "int32"],
    2: ["name", "string"],
    3: ["progress", "int64"],
    4: ["target", "int64"],
    5: ["reached", "bool"],
    6: ["active", "bool"],
    7: ["period_id", "int64"],
    8: ["reset_at", "int64"],
  },
  S2C_BehaviorList: { 1: ["entries", "BehaviorProgress", true] },
  C2S_ItemList: {},
  S2C_ItemList: { 1: ["items", "ItemAmount", true] },
  BattleReward: {
    1: ["exp_gained", "int64"],
    2: ["first_clear", "bool"],
    3: ["level_before", "int32"],
    4: ["level_after", "int32"],
    5: ["stamina_refilled", "bool"],
    6: ["items", "ItemAmount", true],
    7: ["items_capped", "bool"],
  },
  C2S_Register: {
    1: ["server_id", "int32"],
    2: ["account", "string"],
    3: ["password", "string"],
    4: ["name", "string"],
  },
  S2C_Register: {
    1: ["is_new_user", "bool"],
    2: ["profile", "FighterProfile"],
    3: ["session_token", "string"],
    4: ["token_expire_at", "int64"],
    5: ["account", "string"],
  },
  C2S_Login: {
    1: ["server_id", "int32"],
    2: ["account", "string"],
    3: ["password", "string"],
    4: ["name", "string"],
  },
  S2C_Login: {
    1: ["is_new_user", "bool"],
    2: ["profile", "FighterProfile"],
    3: ["session_token", "string"],
    4: ["token_expire_at", "int64"],
    5: ["account", "string"],
  },
  C2S_TokenLogin: {
    1: ["server_id", "int32"],
    2: ["account", "string"],
    3: ["session_token", "string"],
  },
  S2C_TokenLogin: {
    1: ["is_new_user", "bool"],
    2: ["profile", "FighterProfile"],
    3: ["session_token", "string"],
    4: ["token_expire_at", "int64"],
    5: ["account", "string"],
  },
  C2S_Logout: {
    1: ["revoke_token", "bool"],
  },
  S2C_Logout: {
    1: ["server_time", "int64"],
  },
  S2C_Kicked: {
    1: ["reason", "int32"],
    2: ["message", "string"],
  },
  C2S_ChangePassword: {
    1: ["old_password", "string"],
    2: ["new_password", "string"],
  },
  S2C_ChangePassword: {
    1: ["session_token", "string"],
    2: ["token_expire_at", "int64"],
  },
  C2S_FighterInfo: {},
  S2C_FighterInfo: {
    1: ["profile", "FighterProfile"],
  },
  C2S_PveChallenge: {
    1: ["stage_id", "int32"],
    2: ["confirmed_cost", "ItemAmount"],
  },
  S2C_PveChallenge: {
    1: ["replay", "BattleReplay"],
    2: ["reward", "BattleReward"],
    3: ["profile", "FighterProfile"],
  },
  C2S_ChooseUpgrade: {
    1: ["chosen_id", "int32"],
  },
  S2C_ChooseUpgrade: {
    1: ["chosen_id", "int32"],
    2: ["profile", "FighterProfile"],
  },
  C2S_Rename: {
    1: ["name", "string"],
  },
  S2C_Rename: {
    1: ["profile", "FighterProfile"],
  },
  PvpTarget: {
    1: ["target_uid", "int64"],
    2: ["bot_seed", "int32"],
    3: ["is_bot", "bool"],
    4: ["name", "string"],
    5: ["species_id", "int32"],
    6: ["level", "int32"],
    7: ["combat_power", "int64"],
    8: ["period_attacked", "int32"],
    9: ["period_limit", "int32"],
  },
  BattleRecordSummary: {
    1: ["record_id", "int64"],
    2: ["replay_id", "int64"],
    3: ["battle_type", "int32"],
    4: ["is_attacker", "bool"],
    5: ["opponent_uid", "int64"],
    6: ["opponent_name", "string"],
    7: ["opponent_species_id", "int32"],
    8: ["opponent_level", "int32"],
    9: ["opponent_power", "int64"],
    10: ["is_win", "bool"],
    11: ["can_revenge", "bool"],
    12: ["revenge_expire_at", "int64"],
    13: ["created_at", "int64"],
    14: ["summary_text", "string"],
  },
  C2S_PvpTargetList: {
    1: ["refresh", "bool"],
  },
  S2C_PvpTargetList: {
    1: ["targets", "PvpTarget", true],
    2: ["next_refresh_at", "int64"],
  },
  C2S_PvpChallenge: {
    1: ["target_uid", "int64"],
    2: ["bot_seed", "int32"],
    3: ["revenge_record_id", "int64"],
  },
  S2C_PvpChallenge: {
    1: ["replay", "BattleReplay"],
    2: ["reward", "BattleReward"],
    3: ["profile", "FighterProfile"],
    4: ["record_id", "int64"],
  },
  C2S_BattleRecordList: {},
  S2C_BattleRecordList: {
    1: ["records", "BattleRecordSummary", true],
    2: ["pending_revenge_count", "int32"],
  },
  C2S_GetBattleReplay: {
    1: ["replay_id", "int64"],
  },
  S2C_GetBattleReplay: {
    1: ["replay", "BattleReplay"],
  },
  RankRewardTier: {
    1: ["rank_from", "int32"],
    2: ["rank_to", "int32"],
    3: ["gold", "int64"],
  },
  RankPeriodInfo: {
    1: ["board_id", "int32"],
    2: ["period_id", "int64"],
    3: ["board_name", "string"],
    4: ["score_type", "int32"],
    5: ["min_score", "int64"],
    6: ["start_at", "int64"],
    7: ["end_at", "int64"],
    8: ["status", "int32"],
    9: ["top_n", "int32"],
  },
  RankEntry: {
    1: ["rank_no", "int32"],
    2: ["user_id", "int64"],
    3: ["name", "string"],
    4: ["species_id", "int32"],
    5: ["level", "int32"],
    6: ["score", "int64"],
    7: ["reached_at", "int64"],
    8: ["gold", "int64"],
  },
  RankMyStatus: {
    1: ["ranked", "bool"],
    2: ["rank_no", "int32"],
    3: ["score", "int64"],
    4: ["reached_at", "int64"],
    5: ["reward_gold", "int64"],
  },
  C2S_RankPeriods: {},
  S2C_RankPeriods: {
    1: ["periods", "RankPeriodInfo", true],
    2: ["server_time", "int64"],
  },
  C2S_RankList: {
    1: ["board_id", "int32"],
    2: ["period_id", "int64"],
    3: ["settled_view", "bool"],
    4: ["page", "int32"],
    5: ["board_ver", "int64"],
  },
  S2C_RankList: {
    1: ["board_id", "int32"],
    2: ["period_id", "int64"],
    3: ["settled_view", "bool"],
    4: ["board_name", "string"],
    5: ["score_type", "int32"],
    6: ["min_score", "int64"],
    7: ["start_at", "int64"],
    8: ["end_at", "int64"],
    9: ["status", "int32"],
    10: ["board_ver", "int64"],
    11: ["page", "int32"],
    12: ["page_size", "int32"],
    13: ["total_entries", "int32"],
    14: ["entries", "RankEntry", true],
    15: ["my_status", "RankMyStatus"],
    16: ["tiers", "RankRewardTier", true],
    17: ["server_time", "int64"],
  },
  QuestEntry: {
    1: ["quest_id", "int32"],
    2: ["category", "int32"],
    3: ["sort_order", "int32"],
    4: ["title", "string"],
    5: ["desc_text", "string"],
    6: ["progress", "int64"],
    7: ["target", "int64"],
    8: ["reached", "bool"],
    9: ["claimed", "bool"],
    10: ["claimed_at", "int64"],
    11: ["reset_at", "int64"],
    12: ["rewards", "ItemAmount", true],
    13: ["prev_quest_id", "int32"],
    14: ["unlocked", "bool"],
    15: ["jump_type", "string"],
  },
  C2S_QuestList: {},
  S2C_QuestList: {
    1: ["quests", "QuestEntry", true],
    2: ["claimable_count", "int32"],
    3: ["daily_claimable", "int32"],
    4: ["weekly_claimable", "int32"],
    5: ["achievement_claimable", "int32"],
    6: ["server_time", "int64"],
    7: ["main_claimable", "int32"],
  },
  C2S_ClaimQuest: {
    1: ["quest_id", "int32"],
  },
  S2C_ClaimQuest: {
    1: ["quest", "QuestEntry"],
    2: ["granted", "ItemAmount", true],
    3: ["claimable_count", "int32"],
  },
  C2S_ClaimAllQuests: {
    1: ["category", "int32"],
  },
  S2C_ClaimAllQuests: {
    1: ["claimed_quest_ids", "int32", true],
    2: ["granted", "ItemAmount", true],
    3: ["quests", "QuestEntry", true],
    4: ["claimable_count", "int32"],
    5: ["daily_claimable", "int32"],
    6: ["weekly_claimable", "int32"],
    7: ["achievement_claimable", "int32"],
    8: ["server_time", "int64"],
    9: ["main_claimable", "int32"],
  },
  MailAttachment: {
    1: ["item_id", "int32"],
    2: ["quantity", "int64"],
    3: ["name", "string"],
  },
  MailEntry: {
    1: ["mail_id", "int64"],
    2: ["mail_type", "int32"],
    3: ["title", "string"],
    4: ["content", "string"],
    5: ["attachments", "MailAttachment", true],
    6: ["is_read", "bool"],
    7: ["claimed_at", "int64"],
    8: ["created_at", "int64"],
    9: ["expire_at", "int64"],
  },
  C2S_MailList: {},
  S2C_MailList: {
    1: ["mails", "MailEntry", true],
    2: ["unread_count", "int32"],
    3: ["claimable_count", "int32"],
    4: ["red_count", "int32"],
    5: ["server_time", "int64"],
  },
  C2S_MailRead: {
    1: ["mail_id", "int64"],
  },
  S2C_MailRead: {
    1: ["mail_id", "int64"],
    2: ["red_count", "int32"],
  },
  C2S_MailClaim: {
    1: ["mail_id", "int64"],
  },
  S2C_MailClaim: {
    1: ["mail_id", "int64"],
    2: ["claimed_at", "int64"],
    3: ["granted", "MailAttachment", true],
    4: ["red_count", "int32"],
  },
  C2S_MailClaimAll: {},
  S2C_MailClaimAll: {
    1: ["claimed_mail_ids", "int64", true],
    2: ["granted", "MailAttachment", true],
    3: ["partial_limit", "bool"],
    4: ["red_count", "int32"],
  },
  C2S_MailDelete: {
    1: ["mail_id", "int64"],
  },
  S2C_MailDelete: {
    1: ["deleted_mail_ids", "int64", true],
    2: ["red_count", "int32"],
  },
  S2C_MailNotify: {
    1: ["unread_count", "int32"],
    2: ["claimable_count", "int32"],
    3: ["red_count", "int32"],
  },
};

function defaultFor(type, repeated) {
  if (repeated) return [];
  if (type === "int32" || type === "uint32") return 0;
  if (type === "int64") return 0n;
  if (type === "bool") return false;
  if (type === "string") return "";
  return null;
}

export function encodeMessage(typeName, obj = {}) {
  const schema = SCHEMAS[typeName];
  if (!schema) throw new Error("Unknown schema " + typeName);
  const w = new Writer();
  for (const [fstr, [name, type, repeated]] of Object.entries(schema)) {
    const fno = Number(fstr);
    const val = obj[name];
    if (val === undefined || val === null) continue;
    if (repeated) {
      if (!Array.isArray(val) || val.length === 0) continue;
      if (type === "int32" || type === "uint32" || type === "int64") {
        const pw = new Writer();
        for (const item of val) pw.pushVarint(item);
        const packed = pw.finish();
        w.tag(fno, 2);
        w.pushVarint(packed.length);
        w.pushBytes(packed);
      } else {
        for (const item of val) {
          const sub = encodeMessage(type, item);
          w.tag(fno, 2);
          w.pushVarint(sub.length);
          w.pushBytes(sub);
        }
      }
      continue;
    }
    if (type === "int32" || type === "uint32") {
      if (val !== 0) {
        w.tag(fno, 0);
        w.pushVarint(val);
      }
    } else if (type === "int64") {
      if (BigInt(val) !== 0n) {
        w.tag(fno, 0);
        w.pushVarint(BigInt(val));
      }
    } else if (type === "bool") {
      if (val) {
        w.tag(fno, 0);
        w.pushVarint(1);
      }
    } else if (type === "string") {
      if (val.length > 0) {
        const b = utf8Enc.encode(val);
        w.tag(fno, 2);
        w.pushVarint(b.length);
        w.pushBytes(b);
      }
    } else {
      const sub = encodeMessage(type, val);
      w.tag(fno, 2);
      w.pushVarint(sub.length);
      w.pushBytes(sub);
    }
  }
  return w.finish();
}

export function decodeMessage(typeName, buf) {
  const schema = SCHEMAS[typeName];
  if (!schema) throw new Error("Unknown schema " + typeName);
  const out = {};
  for (const [, [name, type, repeated]] of Object.entries(schema)) {
    out[name] = defaultFor(type, repeated);
  }
  const r = new Reader(buf);
  while (!r.eof()) {
    const tag = Number(r.varint());
    const fno = tag >>> 3;
    const wt = tag & 7;
    const def = schema[fno];
    if (!def) {
      r.skip(wt);
      continue;
    }
    const [name, type, repeated] = def;
    if (repeated) {
      if (wt === 2 && (type === "int32" || type === "uint32" || type === "int64")) {
        const sub = new Reader(r.bytes());
        while (!sub.eof()) {
          out[name].push(type === "int64" ? sub.int64() : type === "uint32" ? sub.uint32() : sub.int32());
        }
      } else if (wt === 0) {
        out[name].push(type === "int64" ? r.int64() : type === "uint32" ? r.uint32() : r.int32());
      } else if (wt === 2) {
        out[name].push(decodeMessage(type, r.bytes()));
      } else {
        r.skip(wt);
      }
      continue;
    }
    if (type === "int32") out[name] = r.int32();
    else if (type === "uint32") out[name] = r.uint32();
    else if (type === "int64") out[name] = r.int64();
    else if (type === "bool") out[name] = r.varint() !== 0n;
    else if (type === "string") out[name] = utf8Dec.decode(r.bytes());
    else out[name] = decodeMessage(type, r.bytes());
  }
  return out;
}

// ---- WebSocket 客户端封装（大端 2 字节消息号 + 25s 心跳） ----
export class GameSocket {
  constructor({ onMessage, onError, onStatus }) {
    this.ws = null;
    this.url = "";
    this.onMessage = onMessage;
    this.onError = onError;
    this.onStatus = onStatus;
    this.pingTimer = null;
    this.pingSeq = 1n;
  }

  connect(url) {
    this.close();
    this.url = url;
    this.onStatus("connecting", `正在连接 ${url} ...`);
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(url);
      ws.binaryType = "arraybuffer";
      let settled = false;

      ws.onopen = () => {
        settled = true;
        this.ws = ws;
        this.onStatus("connected", "已连接服务端");
        this.pingTimer = setInterval(() => {
          if (this.ws && this.ws.readyState === WebSocket.OPEN) {
            this.send("C2S_Ping", { nonce: this.pingSeq++ });
          }
        }, 25000);
        resolve();
      };

      ws.onerror = () => {
        if (!settled) {
          settled = true;
          this.onStatus("disconnected", "连接游戏服失败");
          reject(new Error("WebSocket 连接失败"));
        }
      };

      ws.onclose = () => {
        if (this.pingTimer) {
          clearInterval(this.pingTimer);
          this.pingTimer = null;
        }
        if (this.ws === ws) this.ws = null;
        this.onStatus("disconnected", "连接已断开");
      };

      ws.onmessage = (ev) => {
        const bytes = new Uint8Array(ev.data);
        if (bytes.length < 2) return;
        const msgId = (bytes[0] << 8) | bytes[1];
        const name = MSG_NAME_BY_ID[msgId];
        if (!name) return;
        const payload = decodeMessage(name, bytes.subarray(2));
        if (name === "S2C_Pong") return;
        if (name === "S2C_Error") {
          this.onError(payload);
        } else {
          this.onMessage(name, payload);
        }
      };
    });
  }

  send(msgName, fields = {}) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      throw new Error("未连接到服务端");
    }
    const id = MSG_ID[msgName];
    const body = encodeMessage(msgName, fields);
    const frame = new Uint8Array(2 + body.length);
    frame[0] = (id >>> 8) & 0xff;
    frame[1] = id & 0xff;
    frame.set(body, 2);
    this.ws.send(frame);
  }

  close() {
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    if (this.ws) {
      try { this.ws.close(); } catch {}
      this.ws = null;
    }
  }
}
