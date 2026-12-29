use std::ffi::{CStr, CString};
use std::os::raw::{c_char, c_void};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GlassRegion {
    pub id: String,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub corner_radius: f64,
}

#[derive(Default)]
pub struct MacGlassState {
    key: Mutex<i64>,
}

#[cfg(target_os = "macos")]
extern "C" {
    fn solir_glass_mount(ns_view_ptr: *mut c_void) -> i64;
    fn solir_glass_set_regions(window_key: i64, json_ptr: *const c_char) -> i32;
    fn solir_glass_set_appearance(window_key: i64, mode_ptr: *const c_char) -> i32;
    fn solir_glass_unmount(window_key: i64) -> i32;
    fn solir_glass_inspect_layout(window_key: i64) -> *mut c_char;
    fn solir_window_zoom_attach(ns_view_ptr: *mut c_void) -> i64;
    fn solir_window_zoom_toggle(ns_view_ptr: *mut c_void) -> i32;
    fn solir_window_zoom_is_filled(ns_view_ptr: *mut c_void) -> i32;
    fn solir_window_zoom_unmount_all();
    fn free(ptr: *mut c_void);
}

impl MacGlassState {
    pub(crate) unsafe fn ensure_mounted(&self, _ns_view_ptr: *mut c_void) -> i64 {
        #[cfg(target_os = "macos")]
        {
            let Ok(mut guard) = self.key.lock() else {
                return 0;
            };
            if *guard > 0 {
                return *guard;
            }
            if _ns_view_ptr.is_null() {
                return 0;
            }
            let _ = unsafe { solir_window_zoom_attach(_ns_view_ptr) };
            let mounted = unsafe { solir_glass_mount(_ns_view_ptr) };
            *guard = mounted;
            mounted
        }
        #[cfg(not(target_os = "macos"))]
        {
            0
        }
    }

    pub fn set_regions(&self, regions: &[GlassRegion]) -> Result<bool, String> {
        let json = serde_json::to_string(regions).map_err(|e| e.to_string())?;
        #[cfg(target_os = "macos")]
        {
            let key = self
                .key
                .lock()
                .map_err(|_| "glass lock poisoned")?
                .to_owned();
            if key <= 0 {
                return Ok(false);
            }
            let c_json = CString::new(json).map_err(|e| e.to_string())?;
            let rc = unsafe { solir_glass_set_regions(key, c_json.as_ptr()) };
            Ok(rc == 0)
        }
        #[cfg(not(target_os = "macos"))]
        {
            let _ = json;
            Ok(false)
        }
    }

    pub fn set_appearance(&self, mode: &str) -> Result<bool, String> {
        #[cfg(target_os = "macos")]
        {
            let key = self
                .key
                .lock()
                .map_err(|_| "glass lock poisoned")?
                .to_owned();
            if key <= 0 {
                return Ok(false);
            }
            let c_mode = CString::new(mode).map_err(|e| e.to_string())?;
            let rc = unsafe { solir_glass_set_appearance(key, c_mode.as_ptr()) };
            Ok(rc == 0)
        }
        #[cfg(not(target_os = "macos"))]
        {
            let _ = mode;
            Ok(false)
        }
    }

    pub fn inspect_layout(&self) -> String {
        #[cfg(target_os = "macos")]
        {
            let key = self.key.lock().map(|g| *g).unwrap_or(0);
            if key <= 0 {
                return "{}".to_string();
            }
            let ptr = unsafe { solir_glass_inspect_layout(key) };
            if ptr.is_null() {
                return "{}".to_string();
            }
            let out = unsafe { CStr::from_ptr(ptr).to_string_lossy().into_owned() };
            unsafe { free(ptr.cast::<c_void>()) };
            out
        }
        #[cfg(not(target_os = "macos"))]
        {
            "{}".to_string()
        }
    }

    pub fn unmount(&self) {
        #[cfg(target_os = "macos")]
        {
            unsafe { solir_window_zoom_unmount_all() };
            if let Ok(mut guard) = self.key.lock() {
                if *guard > 0 {
                    let _ = unsafe { solir_glass_unmount(*guard) };
                    *guard = 0;
                }
            }
        }
    }
}

pub fn is_window_work_area_zoomed(window: &tauri::Window) -> bool {
    #[cfg(target_os = "macos")]
    {
        let Ok(ptr) = window.ns_view() else {
            return false;
        };
        if ptr.is_null() {
            return false;
        }
        unsafe { solir_window_zoom_is_filled(ptr) == 1 }
    }
    #[cfg(not(target_os = "macos"))]
    {
        window.is_maximized().unwrap_or(false)
    }
}

#[tauri::command]
pub fn window_toggle_work_area_zoom(window: tauri::Window) -> Result<bool, String> {
    if window.label() == "mini-overlay" || !window.is_resizable().unwrap_or(false) {
        return Ok(false);
    }
    #[cfg(target_os = "macos")]
    {
        let ptr = window.ns_view().map_err(|e| e.to_string())?;
        if ptr.is_null() {
            return Ok(false);
        }
        let rc = unsafe { solir_window_zoom_toggle(ptr) };
        if rc < 0 {
            return Ok(false);
        }
        Ok(rc == 1)
    }
    #[cfg(not(target_os = "macos"))]
    {
        if window.is_maximized().map_err(|e| e.to_string())? {
            window.unmaximize().map_err(|e| e.to_string())?;
            return Ok(false);
        }
        if window.is_maximizable().map_err(|e| e.to_string())? {
            window.maximize().map_err(|e| e.to_string())?;
            return Ok(true);
        }
        Ok(false)
    }
}

#[tauri::command]
pub fn glass_set_regions(
    regions: Vec<GlassRegion>,
    state: tauri::State<'_, MacGlassState>,
) -> Result<bool, String> {
    state.set_regions(&regions)
}

#[tauri::command]
pub fn glass_set_appearance(
    mode: String,
    state: tauri::State<'_, MacGlassState>,
) -> Result<bool, String> {
    state.set_appearance(&mode)
}

#[tauri::command]
pub fn glass_inspect_layout(state: tauri::State<'_, MacGlassState>) -> String {
    state.inspect_layout()
}
