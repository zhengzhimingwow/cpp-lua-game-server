cmake_minimum_required(VERSION 3.20)
project(cpp_lua_game_server LANGUAGES C CXX)

find_package(Threads REQUIRED)
find_package(Python3 3.9 REQUIRED COMPONENTS Interpreter)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)
set(CMAKE_EXPORT_COMPILE_COMMANDS ON)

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
    set(generator "${CMAKE_CURRENT_SOURCE_DIR}/tools/generate_tables.py")
    set(ddl "${CMAKE_CURRENT_SOURCE_DIR}/${input}")
    add_custom_command(
        OUTPUT "${GENERATED_DIR}/db/${output}"
        COMMAND "${Python3_EXECUTABLE}" "${generator}" "${ddl}" "${GENERATED_DIR}/db/${output}" ${ARGN}
        DEPENDS "${generator}" "${ddl}"
        COMMENT "Generating ${output} from ${input}"
        VERBATIM)
endfunction()
generate_db_rows(sql/init.sql tables.gen.h --registry)
generate_db_rows(tests/autosave_fixture.sql test_tables.gen.h)

# 底座静态库 game_base（主程序与测试共用）
add_library(game_base STATIC
    "${GENERATED_DIR}/db/tables.gen.h"
    src/core/time_util.cpp
    src/core/logger.cpp
    src/core/timer.cpp
    src/core/app.cpp
    src/net/tcp_server.cpp
    src/script/lua_engine.cpp
    src/script/lua_db.cpp
    src/db/mysql_conn.cpp
    src/db/db_proxy.cpp
    src/db/snapshot_table.cpp
    src/idgen/id_allocator.cpp
)
target_include_directories(game_base PUBLIC "${CMAKE_CURRENT_SOURCE_DIR}/src" "${GENERATED_DIR}")
# MySQL 头文件按系统头处理，避免第三方头触发 -Wpedantic 告警
target_include_directories(game_base SYSTEM PUBLIC "${MYSQL_INCLUDE_DIR}")
target_link_libraries(game_base PUBLIC lua54 "${MYSQL_CLIENT_LIB}" Threads::Threads)

# ============================================================================
# 4. 游戏服务端主程序 (game_server)
# ============================================================================
add_executable(game_server src/main.cpp)
target_link_libraries(game_server PRIVATE game_base)

# ============================================================================
# 5. 测试程序
# ============================================================================
add_executable(test_mysql_conn tests/test_mysql_conn.cpp)
target_link_libraries(test_mysql_conn PRIVATE game_base)

add_executable(test_db_proxy tests/test_db_proxy.cpp)
target_link_libraries(test_db_proxy PRIVATE game_base)
target_compile_definitions(test_db_proxy PRIVATE TEST_SCRIPT_DIR="${CMAKE_CURRENT_SOURCE_DIR}/tests")

add_executable(test_persistence tests/test_persistence.cpp "${GENERATED_DIR}/db/test_tables.gen.h")
target_link_libraries(test_persistence PRIVATE game_base)
target_compile_definitions(test_persistence PRIVATE
    SCRIPT_DIR="${CMAKE_CURRENT_SOURCE_DIR}/scripts"
    TEST_SCRIPT_DIR="${CMAKE_CURRENT_SOURCE_DIR}/tests")
