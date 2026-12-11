#define NAPI_VERSION 8
#include <node_api.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

typedef void (*solir_intent_cb_t)(const char *json, void *ctx);
typedef void (*solir_release_cb_t)(void *ctx);

extern int64_t solir_chrome_mount(
    void *ns_view_ptr,
    solir_intent_cb_t intent_cb,
    solir_release_cb_t release_cb,
    void *ctx
);
extern int32_t solir_chrome_update_projection(int64_t window_key, const char *json);
extern int32_t solir_chrome_unmount(int64_t window_key);
extern int32_t solir_chrome_toggle_sidebar(int64_t window_key);
extern int32_t solir_chrome_toggle_inspector(int64_t window_key);
extern int32_t solir_chrome_set_appearance(int64_t window_key, const char *mode);
extern char *solir_chrome_inspect_layout(int64_t window_key);
extern int64_t solir_chrome_get_window_number(int64_t window_key);

typedef struct SolirCallbackContext {
    napi_threadsafe_function tsfn;
} SolirCallbackContext;

static void call_js_intent(napi_env env, napi_value js_cb, void *context, void *data) {
    (void)context;
    char *json_copy = (char *)data;
    if (env == NULL || js_cb == NULL || json_copy == NULL) {
        free(json_copy);
        return;
    }

    napi_value global_obj = NULL;
    napi_value arg_str = NULL;
    napi_value result = NULL;
    napi_get_global(env, &global_obj);
    napi_create_string_utf8(env, json_copy, NAPI_AUTO_LENGTH, &arg_str);
    napi_call_function(env, global_obj, js_cb, 1, &arg_str, &result);
    free(json_copy);
}

static void on_swift_intent(const char *json, void *ctx) {
    if (ctx == NULL || json == NULL) {
        return;
    }
    SolirCallbackContext *cb_ctx = (SolirCallbackContext *)ctx;
    if (cb_ctx->tsfn == NULL) {
        return;
    }
    char *copy = strdup(json);
    if (copy == NULL) {
        return;
    }
    napi_status st = napi_call_threadsafe_function(cb_ctx->tsfn, copy, napi_tsfn_nonblocking);
    if (st != napi_ok) {
        free(copy);
    }
}

static void on_swift_release_ctx(void *ctx) {
    if (ctx == NULL) {
        return;
    }
    SolirCallbackContext *cb_ctx = (SolirCallbackContext *)ctx;
    if (cb_ctx->tsfn != NULL) {
        napi_release_threadsafe_function(cb_ctx->tsfn, napi_tsfn_release);
        cb_ctx->tsfn = NULL;
    }
    free(cb_ctx);
}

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
    size_t argc = 2;
    napi_value args[2];
    if (napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok || argc < 2) {
        napi_throw_type_error(env, NULL, "mount requires (nativeWindowHandleBuffer, onIntentCallback)");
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

    napi_valuetype cb_type = napi_undefined;
    if (napi_typeof(env, args[1], &cb_type) != napi_ok || cb_type != napi_function) {
        napi_throw_type_error(env, NULL, "second argument must be a callback function");
        return NULL;
    }

    SolirCallbackContext *cb_ctx = (SolirCallbackContext *)calloc(1, sizeof(SolirCallbackContext));
    if (cb_ctx == NULL) {
        napi_throw_error(env, NULL, "failed to allocate callback context");
        return NULL;
    }

    napi_value resource_name = NULL;
    napi_create_string_utf8(env, "solir_macos_chrome_intent", NAPI_AUTO_LENGTH, &resource_name);
    if (napi_create_threadsafe_function(
            env,
            args[1],
            NULL,
            resource_name,
            0,
            1,
            NULL,
            NULL,
            NULL,
            call_js_intent,
            &cb_ctx->tsfn
        ) != napi_ok) {
        free(cb_ctx);
        napi_throw_error(env, NULL, "failed to create threadsafe function");
        return NULL;
    }

    void *ns_view_ptr = NULL;
    memcpy(&ns_view_ptr, buf_data, sizeof(void *));

    int64_t window_key = solir_chrome_mount(ns_view_ptr, on_swift_intent, on_swift_release_ctx, cb_ctx);
    if (window_key <= 0) {
        on_swift_release_ctx(cb_ctx);
        window_key = 0;
    }

    napi_value ret = NULL;
    napi_create_int64(env, window_key, &ret);
    return ret;
}

static napi_value napi_update_projection(napi_env env, napi_callback_info info) {
    size_t argc = 2;
    napi_value args[2];
    if (napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok || argc < 2) {
        napi_throw_type_error(env, NULL, "updateProjection requires (windowKey, jsonString)");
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
        napi_throw_type_error(env, NULL, "updateProjection jsonString must be a string");
        return NULL;
    }

    int32_t rc = solir_chrome_update_projection(window_key, buf);
    free(buf);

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

    int32_t rc = solir_chrome_unmount(window_key);
    napi_value ret = NULL;
    napi_get_boolean(env, rc == 0, &ret);
    return ret;
}

static napi_value napi_toggle_sidebar(napi_env env, napi_callback_info info) {
    size_t argc = 1;
    napi_value args[1];
    if (napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok || argc < 1) {
        napi_throw_type_error(env, NULL, "toggleSidebar requires (windowKey)");
        return NULL;
    }

    int64_t window_key = 0;
    if (!read_window_key(env, args[0], &window_key)) {
        napi_value ret = NULL;
        napi_get_boolean(env, false, &ret);
        return ret;
    }

    int32_t rc = solir_chrome_toggle_sidebar(window_key);
    napi_value ret = NULL;
    napi_get_boolean(env, rc == 0, &ret);
    return ret;
}

static napi_value napi_toggle_inspector(napi_env env, napi_callback_info info) {
    size_t argc = 1;
    napi_value args[1];
    if (napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok || argc < 1) {
        napi_throw_type_error(env, NULL, "toggleInspector requires (windowKey)");
        return NULL;
    }

    int64_t window_key = 0;
    if (!read_window_key(env, args[0], &window_key)) {
        napi_value ret = NULL;
        napi_get_boolean(env, false, &ret);
        return ret;
    }

    int32_t rc = solir_chrome_toggle_inspector(window_key);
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

    char *buf = copy_napi_string(env, args[1]);
    if (buf == NULL) {
        napi_throw_type_error(env, NULL, "setAppearance mode must be a string");
        return NULL;
    }

    int32_t rc = solir_chrome_set_appearance(window_key, buf);
    free(buf);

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

    char *json = solir_chrome_inspect_layout(window_key);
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
        napi_create_int64(env, -1, &ret);
        return ret;
    }

    int64_t win_num = solir_chrome_get_window_number(window_key);
    napi_value ret = NULL;
    napi_create_int64(env, win_num, &ret);
    return ret;
}

static napi_value init_module(napi_env env, napi_value exports) {
    napi_property_descriptor props[] = {
        { "mount", NULL, napi_mount, NULL, NULL, NULL, napi_default, NULL },
        { "updateProjection", NULL, napi_update_projection, NULL, NULL, NULL, napi_default, NULL },
        { "unmount", NULL, napi_unmount, NULL, NULL, NULL, napi_default, NULL },
        { "toggleSidebar", NULL, napi_toggle_sidebar, NULL, NULL, NULL, napi_default, NULL },
        { "toggleInspector", NULL, napi_toggle_inspector, NULL, NULL, NULL, napi_default, NULL },
        { "setAppearance", NULL, napi_set_appearance, NULL, NULL, NULL, napi_default, NULL },
        { "inspectLayout", NULL, napi_inspect_layout, NULL, NULL, NULL, napi_default, NULL },
        { "getWindowNumber", NULL, napi_get_window_number, NULL, NULL, NULL, napi_default, NULL }
    };
    napi_define_properties(env, exports, sizeof(props) / sizeof(props[0]), props);
    return exports;
}

NAPI_MODULE(NODE_GYP_MODULE_NAME, init_module)
