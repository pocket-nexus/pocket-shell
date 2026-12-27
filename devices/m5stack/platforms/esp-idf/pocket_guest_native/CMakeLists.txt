if(CMAKE_BUILD_EARLY_EXPANSION)
    idf_component_register(REQUIRES pocket_runtime pocket_worker_esp PRIV_REQUIRES esp_mm esp_timer heap log REQUIRED_IDF_TARGETS esp32p4)
    return()
endif()
# native/ at the repository root holds what the modules are compiled with.
get_filename_component(native_root "${CMAKE_CURRENT_LIST_DIR}/../../../../../native" ABSOLUTE)
idf_component_register(
    SRCS "src/guest.c" "src/image.c" "src/exports.c"
    INCLUDE_DIRS "include"
    PRIV_INCLUDE_DIRS "${native_root}"
    REQUIRES pocket_runtime pocket_worker_esp
    PRIV_REQUIRES esp_mm esp_timer heap log
    REQUIRED_IDF_TARGETS esp32p4
)
target_compile_options(${COMPONENT_LIB} PRIVATE -Wall -Wextra -Werror)
