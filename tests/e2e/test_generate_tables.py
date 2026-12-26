"""离线验证 DDL 和生成规则，不需要连接 MySQL。"""
from pathlib import Path
import sqlite3
import sys
import unittest

ROOT = Path(__file__).resolve().parents[2]
sys.dont_write_bytecode = True
sys.path.insert(0, str(ROOT / "tools" / "codegen"))
from generate_tables import generate
from generate_config_seed import generate as generate_seed


SAMPLE = """CREATE TABLE d_sample (
    slot VARCHAR(12) NOT NULL,
    user_id BIGINT NOT NULL, -- @shard
    score INT NOT NULL DEFAULT 0, -- @save
    note VARCHAR(32) NOT NULL,
    PRIMARY KEY (user_id, slot)
) ENGINE=InnoDB;"""


class GeneratorTest(unittest.TestCase):
    def test_offline_seed(self):
        ddl = """CREATE TABLE s_sample (
    item_id BIGINT NOT NULL,
    label VARCHAR(32) NOT NULL,
    PRIMARY KEY (item_id)
) ENGINE=InnoDB;"""
        seed = """USE `game_cfg_db`;
REPLACE INTO `s_sample` (`label`, `item_id`) VALUES
('abc''s, elephant', 9007199254740993),
('象', 3);"""
        out = generate_seed(ddl, seed)
        self.assertIn('{"item_id", "label"}', out)
        self.assertLess(out.index('{"3", "象"}'), out.index("""{"9007199254740993", "abc's, elephant"}"""))
        with self.assertRaises(sqlite3.IntegrityError):
            generate_seed(ddl, seed.replace("9007199254740993", "3"))
        for bad in [seed[:-1], seed.replace("s_sample", "d_sample"), "DELETE FROM s_sample;"]:
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                generate_seed(ddl, bad)

    def test_lua_enums(self):
        ddl = (ROOT / "sql/init.sql").read_text(encoding="utf-8")
        seed = (ROOT / "sql/cfg_seed.sql").read_text(encoding="utf-8")
        out = generate_seed(ddl, seed, enums=True)
        self.assertEqual(out, (ROOT / "scripts/config/enum_seed.lua").read_text(encoding="utf-8"))
        for member in ("GOLD = 1,", "PVP_TARGET = 2,", "LOGIN = 5,"):
            self.assertIn(member, out)
        for bad in ("BANANA", "gold", "1GOLD", "GOLD-1", "X" * 49):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                generate_seed(ddl, seed.replace("'GOLD'", f"'{bad}'"), enums=True)

    def test_current_tables(self):
        ddl = (ROOT / "sql/init.sql").read_text(encoding="utf-8")
        out = generate(ddl, True)
        self.assertEqual(generate(ddl, True), out)
        self.assertEqual(out.count("struct DUser {"), 1)
        self.assertIn("std::int32_t level{};", out)
        self.assertIn("std::int32_t step{};", out)
        self.assertIn('FROM `d_user` WHERE `user_id` = ?"', out)
        self.assertIn("add(TableStore<DUser>::Snapshot())", out)
        self.assertIn("add(TableStore<DUserFighter>::Snapshot())", out)
        self.assertIn("add(TableStore<DUserItem>::Snapshot())", out)
        self.assertIn("add(TableStore<DUserCounter>::Snapshot())", out)
        self.assertIn("add(TableStore<DUserBehavior>::Snapshot())", out)
        self.assertIn("add(TableStore<DUserQuest>::Snapshot())", out)
        self.assertIn("struct DRankEntry {", out)
        self.assertIn("struct DRankPvpWin {", out)
        self.assertIn("struct DRankReward {", out)
        self.assertIn("struct DAccount {", out)
        self.assertNotIn("add(TableStore<DRankEntry>", out)
        self.assertNotIn("add(TableStore<DRankPvpWin>", out)
        self.assertNotIn("add(TableStore<DRankReward>", out)
        self.assertNotIn("add(TableStore<DAccount>", out)
        self.assertIn('FROM `d_user_item` WHERE `user_id` = ? AND `item_id` = ?"', out)
        self.assertNotIn("add(TableStore<DUserArsenal>", out)
        base = out.split("struct DUser {")[1].split("\n};")[0]
        item = out.split("struct DUserItem {")[1].split("\n};")[0]
        fighter = out.split("struct DUserFighter {")[1].split("\n};")[0]
        arsenal = out.split("struct DUserArsenal {")[1].split("\n};")[0]
        self.assertNotIn("gold", base)
        self.assertIn("std::int32_t species_id{};", base)
        self.assertIn("std::int64_t combat_power{};", base)
        self.assertIn("std::int32_t power_ver{};", base)
        self.assertIn("FROM `d_user` WHERE `user_id` > ? ORDER BY `user_id` LIMIT ?", base)
        self.assertIn("std::int64_t quantity{};", item)
        self.assertIn("std::int32_t stamina{};", fighter)
        self.assertIn("std::int32_t pick_opt_3{};", fighter)
        self.assertIn('FROM `d_user_fighter` WHERE `user_id` = ?"', fighter)
        self.assertIn("std::int32_t entry_id{};", arsenal)
        self.assertNotIn("kWritable", arsenal)
        self.assertNotIn("add(TableStore<DIdAlloc>", out)

    def test_config_tables(self):
        ddl = (ROOT / "sql/init.sql").read_text(encoding="utf-8")
        out = generate(ddl, True)
        tables = [("s_species", "SSpecies", "species_id"), ("s_level_exp", "SLevelExp", "level"),
                  ("s_weapon", "SWeapon", "weapon_id"), ("s_skill", "SSkill", "skill_id"),
                  ("s_pve_stage", "SPveStage", "stage_id"), ("s_item", "SItem", "item_id"),
                  ("s_counter", "SCounter", "counter_id")]
        for table, row, key in tables:
            block = out.split(f"struct {row} {{")[1].split("\n};")[0]
            self.assertIn(f'kTable = "{table}"', block)
            self.assertIn(f'FROM `game_cfg_db`.`{table}` ORDER BY `{key}`"', block)
            self.assertIn(f"std::make_tuple({key})", block)
            self.assertIn("kKeys{0}", block)
            self.assertNotIn(f"TableStore<{row}>", out)
            for token in ("kInsert", "kWritable", "kShard", "kSelectPage", "SELECT *"):
                self.assertNotIn(token, block)
        self.assertIn('FROM `game_cfg_db`.`s_reward` ORDER BY `reward_id`, `item_id`"', out)
        types = (", ".join(f"Table<{row}>" for _, row, _ in tables)
                 + ", Table<SCounterPeriod>, Table<SReward>, Table<SBehaviorType>, Table<SBehaviorRule>, Table<SBehaviorPeriod>"
                 + ", Table<SServerConfig>, Table<SRankBoard>, Table<SRankPeriod>, Table<SRankRewardTier>, Table<SQuest>")
        self.assertIn(f"using ConfigTables = std::tuple<{types}>;", out)

    def test_config_composite_key(self):
        sample = SAMPLE.replace("d_sample", "s_sample").replace(" -- @shard", "").replace(" -- @save", "")
        out = generate(sample, True)
        self.assertIn("kKeys{1, 0}", out)
        self.assertIn("std::make_tuple(user_id, slot)", out)
        self.assertIn('kSelectAll = "SELECT `slot`, `user_id`, `score`, `note` '
                      'FROM `game_cfg_db`.`s_sample` ORDER BY `user_id`, `slot`"', out)
        self.assertIn("using ConfigTables = std::tuple<Table<SSample>>;", out)
        self.assertNotIn("TableStore<SSample>", out)
        for flag in ("@save", "@shard"):
            with self.subTest(flag=flag), self.assertRaises(ValueError):
                generate(sample.replace("DEFAULT 0,", f"DEFAULT 0, -- {flag}"), True)

    def test_forbid_business_defaults(self):
        for default in ("1", "-1", "10000", "'0'", "NULL", "(2+1)"):
            with self.subTest(default=default), self.assertRaises(ValueError):
                generate(SAMPLE.replace("DEFAULT 0", "DEFAULT " + default), False)
        for default in ("''", "'guest'", "0"):
            with self.subTest(default=default), self.assertRaises(ValueError):
                generate(SAMPLE.replace("note VARCHAR(32) NOT NULL,",
                                        f"note VARCHAR(32) NOT NULL DEFAULT {default},"), False)

    def test_key_order_and_add_columns(self):
        out = generate(SAMPLE, True)
        self.assertIn("WHERE `user_id` = ? AND `slot` = ?", out)
        self.assertIn("kKeys{1, 0}", out)
        self.assertIn("kShard = 1", out)
        self.assertIn("kWritable{2}", out)
        extra = "    stamina INT NOT NULL DEFAULT 0, -- @save\n    motto VARCHAR(32) NOT NULL, -- @save\n"
        out = generate(SAMPLE.replace("    note", extra + "    note"), True)
        self.assertIn("std::int32_t stamina{};", out)
        self.assertIn("std::string motto{};", out)
        self.assertIn("kWritable{2, 3, 4}", out)
        self.assertIn('{"motto", &DSample::motto, 32}', out)

    def test_invalid_definitions(self):
        for old, new in [("d_sample", "d_id_alloc"), ("score INT", "score FLOAT"),
                         ("score INT", "account INT"), ("score INT", "user_id INT"),
                         ("score INT", "class INT"), ("score INT", "score`bad INT"),
                         ("-- @shard", "-- @save"), ("-- @save", "-- @unknown"),
                         ("(user_id, slot)", "(slot, bad_key)"), ("(user_id, slot)", "(slot, slot)"),
                         ("(user_id, slot)", "(slot)")]:
            with self.subTest(new=new), self.assertRaises(ValueError):
                generate(SAMPLE.replace(old, new), True)


if __name__ == "__main__":
    unittest.main()
