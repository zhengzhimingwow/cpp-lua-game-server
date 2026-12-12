"""离线验证 DDL 和生成规则，不需要连接 MySQL。"""
from pathlib import Path
import re
import sys
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.dont_write_bytecode = True
sys.path.insert(0, str(ROOT / "tools"))
from generate_tables import generate


SAMPLE = """CREATE TABLE d_sample (
    slot VARCHAR(12) NOT NULL,
    user_id BIGINT NOT NULL, -- @shard
    score INT NOT NULL DEFAULT 0, -- @save
    note VARCHAR(32) NOT NULL,
    PRIMARY KEY (user_id, slot)
) ENGINE=InnoDB;"""


class GeneratorTest(unittest.TestCase):
    def test_current_tables(self):
        ddl = (ROOT / "sql/init.sql").read_text(encoding="utf-8")
        out = generate(ddl, True)
        self.assertEqual(generate(ddl, True), out)
        self.assertEqual(out.count("struct DUser {"), 1)
        self.assertIn("std::int32_t level{};", out)
        self.assertIn("std::int32_t step{};", out)
        self.assertIn('FROM `d_user` WHERE `user_id` = ?"', out)
        self.assertIn("add(TableStore<DUser>::Snapshot())", out)
        self.assertIn("add(TableStore<DUserWallet>::Snapshot())", out)
        self.assertIn("add(TableStore<DUserFighter>::Snapshot())", out)
        self.assertNotIn("add(TableStore<DUserArsenal>", out)
        base = out.split("struct DUser {")[1].split("\n};")[0]
        wallet = out.split("struct DUserWallet {")[1].split("\n};")[0]
        fighter = out.split("struct DUserFighter {")[1].split("\n};")[0]
        arsenal = out.split("struct DUserArsenal {")[1].split("\n};")[0]
        self.assertNotIn("gold", base)
        self.assertIn("std::int32_t species_id{};", base)
        self.assertIn("std::int64_t combat_power{};", base)
        self.assertIn("std::int32_t power_ver{};", base)
        self.assertIn("FROM `d_user` WHERE `user_id` > ? ORDER BY `user_id` LIMIT ?", base)
        self.assertIn("std::int64_t gold{};", wallet)
        self.assertIn('FROM `d_user_wallet` WHERE `user_id` = ?"', wallet)
        self.assertNotIn("&DUserWallet::level", wallet)
        self.assertIn("std::int32_t stamina{};", fighter)
        self.assertIn("std::int32_t pick_opt_3{};", fighter)
        self.assertIn('FROM `d_user_fighter` WHERE `user_id` = ?"', fighter)
        self.assertIn("std::int32_t entry_id{};", arsenal)
        self.assertNotIn("kWritable", arsenal)
        self.assertNotIn("struct SWeapon", out)
        self.assertNotIn("add(TableStore<DIdAlloc>", out)

    def test_forbid_business_defaults(self):
        for default in ("1", "-1", "10000", "'0'", "NULL", "(2+1)"):
            with self.subTest(default=default), self.assertRaises(ValueError):
                generate(SAMPLE.replace("DEFAULT 0", "DEFAULT " + default), False)
        for default in ("''", "'guest'", "0"):
            with self.subTest(default=default), self.assertRaises(ValueError):
                generate(SAMPLE.replace("note VARCHAR(32) NOT NULL,",
                                        f"note VARCHAR(32) NOT NULL DEFAULT {default},"), False)
        for path in (ROOT / "sql/migrations").glob("*.sql"):
            for line in path.read_text(encoding="utf-8").splitlines():
                statement = line.split("--", 1)[0]
                self.assertNotRegex(statement, re.compile(
                    r"(?<!DROP )\bDEFAULT\s+(?!0(?:\s|[,;]|$)|CHAR(?:SET|ACTER)|COLLATE)\S", re.I))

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
