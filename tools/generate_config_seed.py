"""从 cfg_seed.sql 生成无数据库模式的只读初始数据。运行时与 MySQL 共用解码器。"""
import argparse
import json
from pathlib import Path
import re
import sqlite3
import sys

from generate_tables import parse, require


def generate(ddl, seed):
    tables = {name: (fields, keys) for name, fields, keys in parse(ddl) if name.startswith("s_")}
    # 只解释项目种子文件的显式列和 VALUES。用内存库处理引号、逗号、列序和主键，
    # 不连接 MySQL，不执行 USE，也不把种子文件作为任意 SQL 脚本执行。
    db = sqlite3.connect(":memory:")
    try:
        for table, (fields, keys) in tables.items():
            cols = ", ".join(f"`{name}` {'TEXT' if width else 'INTEGER'} NOT NULL"
                             for name, (_, width, _) in fields.items())
            pk = ", ".join(f"`{name}`" for name in keys)
            db.execute(f"CREATE TABLE `{table}` ({cols}, PRIMARY KEY ({pk})) WITHOUT ROWID")
        stmt = ""
        for line in seed.splitlines():
            if not line.strip() or line.lstrip().startswith("--"):
                continue
            stmt += line + "\n"
            if not sqlite3.complete_statement(stmt):
                continue
            sql, stmt = stmt.strip(), ""
            if sql == "USE `game_cfg_db`;":
                continue
            match = re.fullmatch(r"(?:REPLACE|INSERT) INTO `(s_[a-z0-9_]+)`\s*"
                                 r"\(([\s`a-z0-9_,]+)\)\s*VALUES\s*(\(.*\));", sql, re.S)
            require(match and match[1] in tables, f"配置种子语句格式错误 {sql[:60]}")
            require("\\" not in sql, "配置种子请使用双单引号转义，避免数据库转义规则差异")
            # 离线构建主动拒绝重复主键，避免后写的行静默覆盖前一行。
            db.execute(f"INSERT INTO `{match[1]}` ({match[2]}) VALUES {match[3]}")
        require(not stmt.strip(), "配置种子语句未结束")

        def strings(values):
            return "{" + ", ".join(json.dumps(str(v), ensure_ascii=False) for v in values) + "}"

        lines = ["// Generated from sql/cfg_seed.sql. Do not edit.", "#pragma once",
                 '#include "db/mysql_conn.h"', "", "namespace game::db::generated {",
                 "inline QueryResult ConfigSeed(std::string_view name) {"]
        for table, (fields, keys) in tables.items():
            order = ", ".join(f"`{key}`" for key in keys)
            rows = db.execute(f"SELECT * FROM `{table}` ORDER BY {order}")
            lines.append(f'    if (name == "{table}") return {{{strings(fields)}, {{')
            lines.extend(f"        {strings(row)}," for row in rows)
            lines.append("    }};")
        return "\n".join(lines + ["    return {};", "}", "}  // namespace game::db::generated", ""])
    finally:
        db.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    for param in ("ddl", "seed", "out"):
        parser.add_argument(param, type=Path)
    args = parser.parse_args()
    try:
        header = generate(args.ddl.read_text(encoding="utf-8"), args.seed.read_text(encoding="utf-8"))
        args.out.parent.mkdir(parents=True, exist_ok=True)
        args.out.write_text(header, encoding="utf-8")
    except (OSError, ValueError, sqlite3.Error) as exc:
        sys.exit(f"配置种子生成失败 {exc}")
