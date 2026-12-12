#define NAPI_VERSION 8
#include <node_api.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

extern int64_t solir_glass_mount(void *ns_view_ptr);
extern int32_t solir_glass_set_regions(int64_t window_key, const char *regions_json);
extern int32_t solir_glass_set_appearance(int64_t window_key, const char *mode);
extern int32_t solir_glass_unmount(int64_t window_key);
extern char *solir_glass_inspect_layout(int64_t window_key);
extern int64_t solir_glass_get_window_number(int64_t window_key);

static char *copy_napi_string(napi_env env, napi_value val) {
    size_t str_len = 0;
    if (napi_get_value_string_utf8(env, val, NULL, 0, &str_len) != napi_ok) {
        return NULL;
    }
    char *buf = (char *)malloc(str_len + 1);
    if (buf == NULL) {
        return NULL;
    }
    size_t copied = 0;
    napi_get_value_string_utf8(env, val, buf, str_len + 1, &copied);
    return buf;
}

static bool read_window_key(napi_env env, napi_value val, int64_t *out_key) {
    if (napi_get_value_int64(env, val, out_key) != napi_ok || *out_key <= 0) {
        return false;
    }
    return true;
}

static napi_value napi_mount(napi_env env, napi_callback_info info) {
    size_t argc = 1;
    napi_value args[1];
    if (napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok || argc < 1) {
        napi_throw_type_error(env, NULL, "mount requires (nativeWindowHandleBuffer)");
        return NULL;
    }

    bool is_buffer = false;
    if (napi_is_buffer(env, args[0], &is_buffer) != napi_ok || !is_buffer) {
        napi_throw_type_error(env, NULL, "first argument must be a Buffer from getNativeWindowHandle()");
        return NULL;
    }

    void *buf_data = NULL;
    size_t buf_len = 0;
    if (napi_get_buffer_info(env, args[0], &buf_data, &buf_len) != napi_ok || buf_len < sizeof(void *)) {
        napi_throw_range_error(env, NULL, "nativeWindowHandleBuffer is too small");
        return NULL;
    }

    void *ns_view_ptr = NULL;
    memcpy(&ns_view_ptr, buf_data, sizeof(void *));

    int64_t window_key = solir_glass_mount(ns_view_ptr);
    if (window_key <= 0) {
        window_key = 0;
    }

    napi_value ret = NULL;
    napi_create_int64(env, window_key, &ret);
    return ret;
}

static napi_value napi_set_glass_regions(napi_env env, napi_callback_info info) {
    size_t argc = 2;
    napi_value args[2];
    if (napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok || argc < 2) {
        napi_throw_type_error(env, NULL, "setGlassRegions requires (windowKey, regionsJson)");
        return NULL;
    }

    int64_t window_key = 0;
    if (!read_window_key(env, args[0], &window_key)) {
        napi_value ret = NULL;
        napi_get_boolean(env, false, &ret);
        return ret;
    }

    char *buf = copy_napi_string(env, args[1]);
    if (buf == NULL) {
        napi_throw_type_error(env, NULL, "setGlassRegions regionsJson must be a string");
        return NULL;
    }

    int32_t rc = solir_glass_set_regions(window_key, buf);
    free(buf);

    napi_value ret = NULL;
    napi_get_boolean(env, rc == 0, &ret);
    return ret;
}

static napi_value napi_set_appearance(napi_env env, napi_callback_info info) {
    size_t argc = 2;
    napi_value args[2];
    if (napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok || argc < 2) {
        napi_throw_type_error(env, NULL, "setAppearance requires (windowKey, mode)");
        return NULL;
    }

    int64_t window_key = 0;
    if (!read_window_key(env, args[0], &window_key)) {
        napi_value ret = NULL;
        napi_get_boolean(env, false, &ret);
        return ret;
    }

    char *mode = copy_napi_string(env, args[1]);
    if (mode == NULL) {
        napi_throw_type_error(env, NULL, "setAppearance mode must be a string");
        return NULL;
    }

    int32_t rc = solir_glass_set_appearance(window_key, mode);
    free(mode);

    napi_value ret = NULL;
    napi_get_boolean(env, rc == 0, &ret);
    return ret;
}

static napi_value napi_unmount(napi_env env, napi_callback_info info) {
    size_t argc = 1;
    napi_value args[1];
    if (napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok || argc < 1) {
        napi_throw_type_error(env, NULL, "unmount requires (windowKey)");
        return NULL;
    }

    int64_t window_key = 0;
    if (!read_window_key(env, args[0], &window_key)) {
        napi_value ret = NULL;
        napi_get_boolean(env, false, &ret);
        return ret;
    }

    int32_t rc = solir_glass_unmount(window_key);
    napi_value ret = NULL;
    napi_get_boolean(env, rc == 0, &ret);
    return ret;
}

static napi_value napi_inspect_layout(napi_env env, napi_callback_info info) {
    size_t argc = 1;
    napi_value args[1];
    if (napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok || argc < 1) {
        napi_throw_type_error(env, NULL, "inspectLayout requires (windowKey)");
        return NULL;
    }

    int64_t window_key = 0;
    if (!read_window_key(env, args[0], &window_key)) {
        napi_value ret = NULL;
        napi_create_string_utf8(env, "{}", NAPI_AUTO_LENGTH, &ret);
        return ret;
    }

    char *json = solir_glass_inspect_layout(window_key);
    napi_value ret = NULL;
    if (json == NULL) {
        napi_create_string_utf8(env, "{}", NAPI_AUTO_LENGTH, &ret);
        return ret;
    }
    napi_create_string_utf8(env, json, NAPI_AUTO_LENGTH, &ret);
    free(json);
    return ret;
}

static napi_value napi_get_window_number(napi_env env, napi_callback_info info) {
    size_t argc = 1;
    napi_value args[1];
    if (napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok || argc < 1) {
        napi_throw_type_error(env, NULL, "getWindowNumber requires (windowKey)");
        return NULL;
    }

    int64_t window_key = 0;
    if (!read_window_key(env, args[0], &window_key)) {
        napi_value ret = NULL;
        napi_create_int64(env, 0, &ret);
        return ret;
    }

    int64_t num = solir_glass_get_window_number(window_key);
    napi_value ret = NULL;
    napi_create_int64(env, num, &ret);
    return ret;
}

static napi_value init_module(napi_env env, napi_value exports) {
    napi_property_descriptor props[] = {
        { "mount", NULL, napi_mount, NULL, NULL, NULL, napi_default, NULL },
        { "setGlassRegions", NULL, napi_set_glass_regions, NULL, NULL, NULL, napi_default, NULL },
        { "setAppearance", NULL, napi_set_appearance, NULL, NULL, NULL, napi_default, NULL },
        { "unmount", NULL, napi_unmount, NULL, NULL, NULL, napi_default, NULL },
        { "inspectLayout", NULL, napi_inspect_layout, NULL, NULL, NULL, napi_default, NULL },
        { "getWindowNumber", NULL, napi_get_window_number, NULL, NULL, NULL, napi_default, NULL },
    };
    napi_define_properties(env, exports, sizeof(props) / sizeof(props[0]), props);
    return exports;
}

NAPI_MODULE(NODE_GYP_MODULE_NAME, init_module)
