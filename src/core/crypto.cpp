#include "core/crypto.h"

#include <openssl/crypto.h>
#include <openssl/evp.h>
#include <openssl/rand.h>

#include <array>
#include <cstddef>

namespace game::core::crypto {
namespace {

constexpr int kPbkdf2Iterations = 20000;
constexpr size_t kSaltBytes = 16;
constexpr size_t kHashBytes = 32;
constexpr size_t kTokenBytes = 32;

std::string ToHex(const unsigned char* data, size_t len) {
    static constexpr char kHex[] = "0123456789abcdef";
    std::string out;
    out.resize(len * 2);
    for (size_t i = 0; i < len; ++i) {
        out[i * 2] = kHex[(data[i] >> 4) & 0x0f];
        out[i * 2 + 1] = kHex[data[i] & 0x0f];
    }
    return out;
}

int HexNibble(char c) {
    if (c >= '0' && c <= '9') return c - '0';
    if (c >= 'a' && c <= 'f') return c - 'a' + 10;
    if (c >= 'A' && c <= 'F') return c - 'A' + 10;
    return -1;
}

bool FromHex(std::string_view hex, unsigned char* out, size_t expected_bytes) {
    if (hex.size() != expected_bytes * 2) return false;
    for (size_t i = 0; i < expected_bytes; ++i) {
        const int hi = HexNibble(hex[i * 2]);
        const int lo = HexNibble(hex[i * 2 + 1]);
        if (hi < 0 || lo < 0) return false;
        out[i] = static_cast<unsigned char>((hi << 4) | lo);
    }
    return true;
}

}  // namespace

bool HashPassword(std::string_view password, std::string& salt_hex, std::string& hash_hex) {
    std::array<unsigned char, kSaltBytes> salt{};
    if (RAND_bytes(salt.data(), static_cast<int>(salt.size())) != 1) return false;
    std::array<unsigned char, kHashBytes> derived{};
    if (PKCS5_PBKDF2_HMAC(password.data(), static_cast<int>(password.size()),
                          salt.data(), static_cast<int>(salt.size()),
                          kPbkdf2Iterations, EVP_sha256(),
                          static_cast<int>(derived.size()), derived.data()) != 1) {
        return false;
    }
    salt_hex = ToHex(salt.data(), salt.size());
    hash_hex = ToHex(derived.data(), derived.size());
    return true;
}

bool VerifyPassword(std::string_view password, std::string_view salt_hex, std::string_view hash_hex) {
    std::array<unsigned char, kSaltBytes> salt{};
    std::array<unsigned char, kHashBytes> expected{};
    if (!FromHex(salt_hex, salt.data(), salt.size()) ||
        !FromHex(hash_hex, expected.data(), expected.size())) {
        return false;
    }
    std::array<unsigned char, kHashBytes> actual{};
    if (PKCS5_PBKDF2_HMAC(password.data(), static_cast<int>(password.size()),
                          salt.data(), static_cast<int>(salt.size()),
                          kPbkdf2Iterations, EVP_sha256(),
                          static_cast<int>(actual.size()), actual.data()) != 1) {
        return false;
    }
    return CRYPTO_memcmp(actual.data(), expected.data(), kHashBytes) == 0;
}

std::string Sha256Hex(std::string_view input) {
    std::array<unsigned char, kHashBytes> digest{};
    unsigned int digest_len = 0;
    if (EVP_Digest(input.data(), input.size(), digest.data(), &digest_len, EVP_sha256(), nullptr) != 1 ||
        digest_len != kHashBytes) {
        return {};
    }
    return ToHex(digest.data(), digest.size());
}

bool GenerateSessionToken(std::string& token_hex, std::string& token_hash_hex) {
    std::array<unsigned char, kTokenBytes> raw{};
    if (RAND_bytes(raw.data(), static_cast<int>(raw.size())) != 1) return false;
    token_hex = ToHex(raw.data(), raw.size());
    token_hash_hex = Sha256Hex(token_hex);
    return !token_hash_hex.empty();
}

bool ConstantTimeEquals(std::string_view a, std::string_view b) {
    if (a.size() != b.size()) return false;
    if (a.empty()) return true;
    return CRYPTO_memcmp(a.data(), b.data(), a.size()) == 0;
}

int64_t AccountShardKey(std::string_view account) {
    uint64_t h = 14695981039346656037ULL;
    for (unsigned char c : account) {
        h ^= c;
        h *= 1099511628211ULL;
    }
    return static_cast<int64_t>(h & 0x7fffffffffffffffULL);
}

}  // namespace game::core::crypto
