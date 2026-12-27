idf_component_register(
    SRCS "src/fonts.c"
    INCLUDE_DIRS "include"
    REQUIRES pocket_runtime
    PRIV_REQUIRES esp_partition log
    REQUIRED_IDF_TARGETS esp32p4
)

target_compile_options(${COMPONENT_LIB} PRIVATE -Wall -Wextra -Werror)

# The font pack is an image of its own partition, written with the bootloader,
# the partition table and the app by `idf.py flash` and packaged with them by
# tools/firmware-dist.ts.
find_program(POCKET_SHELL_BUN NAMES bun REQUIRED)
set(POCKET_FONT_PACK "" CACHE FILEPATH "Font pack to flash instead of the one tools/system-font.ts bakes")
set(pack "${POCKET_FONT_PACK}")
if(NOT pack)
    get_filename_component(tool "${COMPONENT_DIR}/../../../../tools/system-font.ts" ABSOLUTE)
    get_filename_component(baker "${COMPONENT_DIR}/../../../../../system-font.ts" ABSOLUTE)
    get_filename_component(pocketjs "${COMPONENT_DIR}/../../../../../../vendor/pocketjs" ABSOLUTE)
    set(pack "${CMAKE_BINARY_DIR}/system-font.pack")
    add_custom_command(
        OUTPUT "${pack}"
        COMMAND "${POCKET_SHELL_BUN}" "${tool}" "${pack}"
        DEPENDS "${tool}" "${baker}" "${pocketjs}/tools/font-pack.ts" "${pocketjs}/contracts/spec/font-pack.ts"
            "${pocketjs}/contracts/spec/font-pack-model.ts" "${pocketjs}/framework/compiler/bake-font-pack.ts"
            "${pocketjs}/framework/compiler/bake-font.ts"
        VERBATIM)
endif()
add_custom_target(pocket_font_pack ALL DEPENDS "${pack}")
esptool_py_flash_to_partition(flash "fonts" "${pack}")
add_dependencies(flash pocket_font_pack)
