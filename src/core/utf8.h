#pragma once

#include <climits>
#include <string_view>

#if __has_include(<utf8_validity.h>)
#include <utf8_validity.h>
#else
#include <google/protobuf/stubs/common.h>
#endif

namespace game::core {

inline bool ValidUtf8(std::string_view text) {
#if __has_include(<utf8_validity.h>)
    return utf8_range::IsStructurallyValid({text.data(), text.size()});
#else
    // Ubuntu 24.04 的 Protobuf 3.21 由 libprotobuf 本身提供校验。
    return text.size() <= INT_MAX &&
           google::protobuf::internal::IsStructurallyValidUTF8(text.data(), static_cast<int>(text.size()));
#endif
}

}  // namespace game::core
