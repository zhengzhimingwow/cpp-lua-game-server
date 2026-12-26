cmake_minimum_required(VERSION 3.20)
project(cpp_lua_game_server LANGUAGES C CXX)

find_package(Threads REQUIRED)
find_package(Python3 3.9 REQUIRED COMPONENTS Interpreter)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)
set(CMAKE_EXPORT_COMPILE_COMMANDS ON)

find_package(Protobuf CONFIG QUIET)
if(NOT Protobuf_FOUND)
    # 部分 Linux 发行版的开发包由 CMake 自带的 FindProtobuf 定位。
    find_package(Protobuf MODULE REQUIRED)
endif()
find_package(Boost 1.74 CONFIG REQUIRED)
find_package(OpenSSL REQUIRED)

# 编译告警配置
if (CMAKE_CXX_COMPILER_ID MATCHES "Clang|GNU")
    add_compile_options(
        $<$<COMPILE_LANGUAGE:CXX>:-Wall>
        $<$<COMPILE_LANGUAGE:CXX>:-Wextra>
        $<$<COMPILE_LANGUAGE:CXX>:-Wpedantic>
    )
endif()

# ============================================================================
# 1. 内置 Lua 5.4.7 静态库 (third_party/lua/src)
# ============================================================================
file(GLOB LUA_CORE_SOURCES
    "${CMAKE_CURRENT_SOURCE_DIR}/third_party/lua/src/*.c"
)
# 排除独立的解释器入口 lua.c 和编译器入口 luac.c
list(FILTER LUA_CORE_SOURCES EXCLUDE REGEX ".*/(lua|luac)\\.c$")

add_library(lua54 STATIC ${LUA_CORE_SOURCES})
target_include_directories(lua54 PUBLIC "${CMAKE_CURRENT_SOURCE_DIR}/third_party/lua/src")
if (APPLE)
    target_compile_definitions(lua54 PRIVATE LUA_USE_MACOSX)
elseif (UNIX)
    target_compile_definitions(lua54 PRIVATE LUA_USE_LINUX)
    target_link_libraries(lua54 PUBLIC m dl)
endif()

# ============================================================================
# 2. 探测 MySQL C 客户端库 (libmysqlclient)
# ============================================================================
find_path(MYSQL_INCLUDE_DIR
    NAMES mysql.h
    PATHS /opt/homebrew/opt/mysql/include/mysql
          /opt/homebrew/include/mysql
          /usr/local/include/mysql
          /usr/include/mysql
)
find_library(MYSQL_CLIENT_LIB
    NAMES mysqlclient
    PATHS /opt/homebrew/opt/mysql/lib
          /opt/homebrew/lib
          /usr/local/lib
          /usr/lib/x86_64-linux-gnu
)

if (MYSQL_INCLUDE_DIR AND MYSQL_CLIENT_LIB)
    message(STATUS "Found MySQL include: ${MYSQL_INCLUDE_DIR}")
    message(STATUS "Found MySQL library: ${MYSQL_CLIENT_LIB}")
else()
    message(FATAL_ERROR "MySQL C client library (libmysqlclient) not found. "
                        "macOS: brew install mysql ; Linux: apt install libmysqlclient-dev")
endif()

# Quote 必须由连接对应的 MySQL 客户端实现，不能回退到手写转义。
include(CheckCXXSymbolExists)
include(CMakePushCheckState)
cmake_push_check_state(RESET)
set(CMAKE_REQUIRED_INCLUDES "${MYSQL_INCLUDE_DIR}")
set(CMAKE_REQUIRED_LIBRARIES "${MYSQL_CLIENT_LIB}")
check_cxx_symbol_exists(mysql_real_escape_string_quote "mysql.h" MYSQL_HAS_ESCAPE_STRING_QUOTE)
cmake_pop_check_state()
if (NOT MYSQL_HAS_ESCAPE_STRING_QUOTE)
    message(FATAL_ERROR "The selected MySQL headers and libmysqlclient must provide mysql_real_escape_string_quote().")
endif()

# ============================================================================
# 3. 从 DDL 离线生成表结构。测试表只生成到测试目标。
# ============================================================================
set(GENERATED_DIR "${CMAKE_CURRENT_BINARY_DIR}/generated")
function(generate_db_rows input output)
    set(generator "${CMAKE_CURRENT_SOURCE_DIR}/tools/codegen/generate_tables.py")
    set(ddl "${CMAKE_CURRENT_SOURCE_DIR}/${input}")
    add_custom_command(
        OUTPUT "${GENERATED_DIR}/db/${output}"
        COMMAND "${Python3_EXECUTABLE}" "${generator}" "${ddl}" "${GENERATED_DIR}/db/${output}" ${ARGN}
        DEPENDS "${generator}" "${ddl}"
        COMMENT "Generating ${output} from ${input}"
        VERBATIM)
endfunction()
generate_db_rows(sql/init.sql tables.gen.h --registry)
generate_db_rows(tests/fixtures/autosave_fixture.sql test_tables.gen.h)
add_custom_command(
    OUTPUT "${GENERATED_DIR}/db/config_seed.gen.h"
    COMMAND "${Python3_EXECUTABLE}" -B "${CMAKE_CURRENT_SOURCE_DIR}/tools/codegen/generate_config_seed.py"
            "${CMAKE_CURRENT_SOURCE_DIR}/sql/init.sql" "${CMAKE_CURRENT_SOURCE_DIR}/sql/cfg_seed.sql"
            "${GENERATED_DIR}/db/config_seed.gen.h"
    DEPENDS tools/codegen/generate_config_seed.py tools/codegen/generate_tables.py sql/init.sql sql/cfg_seed.sql
    COMMENT "Generating offline configuration from cfg_seed.sql"
    VERBATIM)

# 编辑器和部署目录共用已签入的 Lua 枚举，clean 不删除源目录文件。
add_custom_target(lua_enums
    COMMAND "${Python3_EXECUTABLE}" -B tools/codegen/generate_config_seed.py sql/init.sql sql/cfg_seed.sql
            scripts/config/enum_seed.lua --lua-enums
    WORKING_DIRECTORY "${CMAKE_CURRENT_SOURCE_DIR}"
    VERBATIM)

# 客户端、内部 gRPC 和测试协议隔离。一次生成同组文件，修改 import 也会重建。
function(generate_proto_library target root prefix)
    set(out "${GENERATED_DIR}/${target}")
    set(import_path "${root}")
    if(prefix)
        # 只允许导入指定目录，防止客户端描述文件意外包含内部服务定义。
        set(import_path "${prefix}=${root}/${prefix}")
    endif()
    set(outputs)
    foreach(input IN LISTS ARGN)
        file(RELATIVE_PATH relative "${root}" "${input}")
        string(REGEX REPLACE "[.]proto$" "" stem "${relative}")
        list(APPEND outputs "${out}/${stem}.pb.cc" "${out}/${stem}.pb.h")
    endforeach()
    add_custom_command(
        OUTPUT ${outputs} "${out}/${target}.desc"
        COMMAND "${CMAKE_COMMAND}" -E make_directory "${out}"
        COMMAND protobuf::protoc "--proto_path=${import_path}" "--cpp_out=${out}"
                "--descriptor_set_out=${out}/${target}.desc" --include_imports ${ARGN}
        DEPENDS protobuf::protoc ${ARGN}
        COMMENT "Generating ${target} with protoc"
        VERBATIM)
    add_library(${target} STATIC ${outputs})
    target_include_directories(${target} SYSTEM PUBLIC "${out}")
    target_link_libraries(${target} PUBLIC protobuf::libprotobuf)
    if(CMAKE_CXX_COMPILER_ID MATCHES "Clang")
        # 新版 protoc 输出使用了 Clang 的 _Nonnull 标注，仅对生成文件关闭此告警。
        target_compile_options(${target} PRIVATE -Wno-nullability-extension)
    endif()
endfunction()

file(GLOB CLIENT_PROTOS CONFIGURE_DEPENDS "${CMAKE_CURRENT_SOURCE_DIR}/proto/client/*.proto")
generate_proto_library(client_proto "${CMAKE_CURRENT_SOURCE_DIR}/proto" client ${CLIENT_PROTOS})

# 底座静态库 game_base（主程序与测试共用）
add_library(game_base STATIC
    "${GENERATED_DIR}/db/tables.gen.h"
    "${GENERATED_DIR}/db/config_seed.gen.h"
    src/core/time_util.cpp
    src/core/logger.cpp
    src/core/timer.cpp
    src/core/app.cpp
    src/core/crypto.cpp
    src/core/rank_index.cpp
    src/net/ws_server.cpp
    src/script/lua_engine.cpp
    src/script/lua_config.cpp
    src/script/lua_protocol.cpp
    src/script/lua_protobuf.cpp
    src/script/lua_db.cpp
    src/db/mysql_conn.cpp
    src/db/db_proxy.cpp
    src/db/config_manager.cpp
    src/db/snapshot_table.cpp
    src/idgen/id_allocator.cpp
)
add_dependencies(game_base lua_enums)
target_include_directories(game_base PUBLIC "${CMAKE_CURRENT_SOURCE_DIR}/src" "${GENERATED_DIR}")
# MySQL 头文件按系统头处理，避免第三方头触发 -Wpedantic 告警
target_include_directories(game_base SYSTEM PUBLIC "${MYSQL_INCLUDE_DIR}")
target_link_libraries(game_base PUBLIC lua54 client_proto "${MYSQL_CLIENT_LIB}" OpenSSL::Crypto Threads::Threads
                               PRIVATE Boost::headers)

# ============================================================================
# 4. 游戏服务端主程序 (game_server)
# ============================================================================
add_executable(game_server src/main.cpp)
target_link_libraries(game_server PRIVATE game_base)

# 直接在构建目录启动时也能从 scripts/ 加载入口和热更清单。保留已有的自定义目录。
if(NOT EXISTS "${CMAKE_CURRENT_BINARY_DIR}/scripts" AND NOT IS_SYMLINK "${CMAKE_CURRENT_BINARY_DIR}/scripts")
    file(RELATIVE_PATH script_dir "${CMAKE_CURRENT_BINARY_DIR}" "${CMAKE_CURRENT_SOURCE_DIR}/scripts")
    file(CREATE_LINK "${script_dir}" "${CMAKE_CURRENT_BINARY_DIR}/scripts" SYMBOLIC)
endif()

# ============================================================================
# 5. 测试程序
# ============================================================================
include(CTest)
if(BUILD_TESTING)
    add_executable(test_mysql_conn tests/cpp/test_mysql_conn.cpp)
    target_link_libraries(test_mysql_conn PRIVATE game_base)

    add_executable(test_db_proxy tests/cpp/test_db_proxy.cpp)
    target_link_libraries(test_db_proxy PRIVATE game_base)
    target_compile_definitions(test_db_proxy PRIVATE TEST_SCRIPT_DIR="${CMAKE_CURRENT_SOURCE_DIR}/tests/lua")

    add_executable(test_persistence tests/cpp/test_persistence.cpp "${GENERATED_DIR}/db/test_tables.gen.h")
    target_link_libraries(test_persistence PRIVATE game_base)
    target_compile_definitions(test_persistence PRIVATE
        SCRIPT_DIR="${CMAKE_CURRENT_SOURCE_DIR}/scripts"
        TEST_SCRIPT_DIR="${CMAKE_CURRENT_SOURCE_DIR}/tests/lua")

    add_executable(test_config_table tests/cpp/test_config_table.cpp)
    target_link_libraries(test_config_table PRIVATE game_base)
    add_test(NAME config_table COMMAND test_config_table)

    add_executable(test_rank_index tests/cpp/test_rank_index.cpp)
    target_link_libraries(test_rank_index PRIVATE game_base)
    add_test(NAME rank_index COMMAND test_rank_index)
    add_test(NAME generate_tables
        COMMAND "${Python3_EXECUTABLE}" -B "${CMAKE_CURRENT_SOURCE_DIR}/tests/e2e/test_generate_tables.py")
    option(GAME_TEST_MYSQL_CONFIG "Run configuration integration tests with a temporary local mysqld" OFF)
    if(GAME_TEST_MYSQL_CONFIG)
        add_test(NAME game_config
            COMMAND "${Python3_EXECUTABLE}" -B "${CMAKE_CURRENT_SOURCE_DIR}/tests/e2e/test_game_config.py"
                    "$<TARGET_FILE:game_server>" "$<TARGET_FILE:protobuf::protoc>")
        set_tests_properties(game_config PROPERTIES TIMEOUT 120)
        add_test(NAME rank_e2e
            COMMAND "${Python3_EXECUTABLE}" -B "${CMAKE_CURRENT_SOURCE_DIR}/tests/e2e/test_rank_e2e.py"
                    "$<TARGET_FILE:game_server>" "$<TARGET_FILE:protobuf::protoc>")
        set_tests_properties(rank_e2e PROPERTIES TIMEOUT 120)
        add_test(NAME quest_e2e
            COMMAND "${Python3_EXECUTABLE}" -B "${CMAKE_CURRENT_SOURCE_DIR}/tests/e2e/test_quest_e2e.py"
                    "$<TARGET_FILE:game_server>" "$<TARGET_FILE:protobuf::protoc>")
        set_tests_properties(quest_e2e PROPERTIES TIMEOUT 120)
        add_test(NAME auth_e2e
            COMMAND "${Python3_EXECUTABLE}" -B "${CMAKE_CURRENT_SOURCE_DIR}/tests/e2e/test_auth_e2e.py"
                    "$<TARGET_FILE:game_server>" "$<TARGET_FILE:protobuf::protoc>")
        set_tests_properties(auth_e2e PROPERTIES TIMEOUT 120)
    endif()
    add_executable(test_async tests/cpp/test_async.cpp)
    target_link_libraries(test_async PRIVATE game_base)
    target_compile_definitions(test_async PRIVATE
        SCRIPT_DIR="${CMAKE_CURRENT_SOURCE_DIR}/scripts"
        TEST_SCRIPT_DIR="${CMAKE_CURRENT_SOURCE_DIR}/tests/lua")
    add_test(NAME lua_async COMMAND test_async)

    add_executable(test_module_manager tests/cpp/test_module_manager.cpp)
    target_link_libraries(test_module_manager PRIVATE game_base)
    target_compile_definitions(test_module_manager PRIVATE
        SCRIPT_DIR="${CMAKE_CURRENT_SOURCE_DIR}/scripts"
        TEST_SCRIPT_DIR="${CMAKE_CURRENT_SOURCE_DIR}/tests/lua")
    add_test(NAME module_manager COMMAND test_module_manager)
    add_test(NAME lua_event COMMAND test_module_manager --events)
    add_test(NAME player_modules COMMAND test_module_manager --players)
    add_test(NAME player_items COMMAND test_module_manager --items)
    add_test(NAME player_counters COMMAND test_module_manager --counters)
    add_test(NAME player_behavior COMMAND test_module_manager --behavior)
    add_test(NAME rank_system COMMAND test_module_manager --rank)
    add_test(NAME quest_system COMMAND test_module_manager --quest)
    add_test(NAME auth_system COMMAND test_module_manager --auth)
    add_test(NAME monitor COMMAND test_module_manager --monitor)
    add_test(NAME module_lifecycle
        COMMAND "${Python3_EXECUTABLE}" -B "${CMAKE_CURRENT_SOURCE_DIR}/tests/e2e/test_module_lifecycle.py"
                "$<TARGET_FILE:game_server>")
    set_tests_properties(module_lifecycle PROPERTIES TIMEOUT 25)
    add_test(NAME lua_hot_reload
        COMMAND "${Python3_EXECUTABLE}" -B "${CMAKE_CURRENT_SOURCE_DIR}/tests/e2e/test_hot_reload.py"
                "$<TARGET_FILE:game_server>" "$<TARGET_FILE:protobuf::protoc>")
    set_tests_properties(lua_hot_reload PROPERTIES TIMEOUT 30)

    add_executable(test_brawl tests/cpp/test_brawl.cpp)
    target_link_libraries(test_brawl PRIVATE game_base)
    target_compile_definitions(test_brawl PRIVATE
        SCRIPT_DIR="${CMAKE_CURRENT_SOURCE_DIR}/scripts"
        TEST_SCRIPT_DIR="${CMAKE_CURRENT_SOURCE_DIR}/tests/lua")
    add_test(NAME brawl_m1 COMMAND test_brawl)

    generate_proto_library(test_proto "${CMAKE_CURRENT_SOURCE_DIR}/tests/fixtures" ""
                           "${CMAKE_CURRENT_SOURCE_DIR}/tests/fixtures/lua_protobuf_fixture.proto")
    add_executable(test_lua_protobuf tests/cpp/test_lua_protobuf.cpp)
    target_link_libraries(test_lua_protobuf PRIVATE game_base test_proto)
    add_test(NAME lua_protobuf COMMAND test_lua_protobuf)
    add_test(NAME client_protocol
        COMMAND "${Python3_EXECUTABLE}" "${CMAKE_CURRENT_SOURCE_DIR}/tests/e2e/test_client_protocol.py"
                "$<TARGET_FILE:game_server>" "$<TARGET_FILE:protobuf::protoc>")
    set_tests_properties(client_protocol PROPERTIES TIMEOUT 30)
endif()
