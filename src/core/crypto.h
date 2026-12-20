#pragma once

#include <cstdint>
#include <string>
#include <string_view>

namespace game::core::crypto {

// 生成 16 字节随机盐 + PBKDF2-HMAC-SHA256 派生密码哈希（均为小写 Hex）。
bool HashPassword(std::string_view password, std::string& salt_hex, std::string& hash_hex);

// 常量时间校验明文密码与已存盐值/哈希是否匹配。
bool VerifyPassword(std::string_view password, std::string_view salt_hex, std::string_view hash_hex);

// 生成 32 字节 CSPRNG 会话令牌及其 SHA-256 摘要（仅摘要入库）。
bool GenerateSessionToken(std::string& token_hex, std::string& token_hash_hex);

// 计算任意字节串的 SHA-256 小写 Hex 摘要。
std::string Sha256Hex(std::string_view input);

// 常量时间字节串比较（防计时侧信道）。
bool ConstantTimeEquals(std::string_view a, std::string_view b);

// 将账号名稳定映射为非负分片键，保证同账号认证写读在 DBProxy 内严格保序。
int64_t AccountShardKey(std::string_view account);

}  // namespace game::core::crypto
