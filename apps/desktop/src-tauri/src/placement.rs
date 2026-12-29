use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

const MIN_WIDTH: f64 = 520.0;
const MIN_HEIGHT: f64 = 560.0;

#[derive(Deserialize, Serialize, Clone, Copy, Debug, PartialEq)]
pub struct Frame {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

impl Frame {
    fn parse(raw: &str) -> Option<Self> {
        let parts: Vec<f64> = raw
            .split(',')
            .map(|v| v.trim().parse())
            .collect::<std::result::Result<_, _>>()
            .ok()?;
        let [x, y, width, height]: [f64; 4] = parts.try_into().ok()?;
        Some(Self {
            x,
            y,
            width,
            height,
        })
    }

    fn fits(self, area: Self) -> Option<Self> {
        if ![self.x, self.y, self.width, self.height]
            .iter()
            .all(|v| v.is_finite())
            || self.width < MIN_WIDTH
            || self.height < MIN_HEIGHT
        {
            return None;
        }
        if !(area.x..area.x + area.width).contains(&self.x)
            || !(area.y..area.y + area.height).contains(&self.y)
        {
            return None;
        }
        let width = self.width.min(area.width);
        let height = self.height.min(area.height);
        Some(Self {
            x: self.x.min(area.x + area.width - width),
            y: self.y.min(area.y + area.height - height),
            width,
            height,
        })
    }
}

pub fn background_launch() -> bool {
    if std::env::var("SOLIR_BACKGROUND_LAUNCH").as_deref() != Ok("1") {
        return false;
    }
    std::env::var("SOLIR_WINDOW_BOUNDS")
        .ok()
        .and_then(|v| Frame::parse(&v))
        .is_some_and(|f| f.x != 0.0 || f.y != 0.0)
}

pub fn child_origin(width: f64, height: f64) -> Option<(f64, f64)> {
    if !background_launch() {
        return None;
    }
    let frame = Frame::parse(&std::env::var("SOLIR_WINDOW_BOUNDS").ok()?)?;
    let max_x = (frame.x + frame.width - width).max(frame.x);
    let max_y = (frame.y + frame.height - height).max(frame.y);
    Some(((frame.x + 24.0).min(max_x), (frame.y + 24.0).min(max_y)))
}

fn path() -> std::path::PathBuf {
    crate::sidecar::resolve_solir_home().join("meta/window-bounds.json")
}

pub fn initial(app: &tauri::App) -> Option<Frame> {
    let background = background_launch();
    let desired = std::env::var("SOLIR_WINDOW_BOUNDS")
        .ok()
        .and_then(|v| Frame::parse(&v))
        .or_else(|| serde_json::from_slice(&std::fs::read(path()).ok()?).ok())?;
    app.available_monitors()
        .ok()?
        .into_iter()
        .find_map(|monitor| {
            let position = monitor.position();
            if background && position.x == 0 && position.y == 0 {
                return None;
            }
            let scale = monitor.scale_factor();
            let area = monitor.work_area();
            let origin = area.position.to_logical::<f64>(scale);
            let size = area.size.to_logical::<f64>(scale);
            desired.fits(Frame {
                x: origin.x,
                y: origin.y,
                width: size.width,
                height: size.height,
            })
        })
}

fn launch_frame(frame: Option<Frame>, background: bool) -> std::io::Result<Option<Frame>> {
    if background && frame.is_none() {
        return Err(std::io::Error::new(
            std::io::ErrorKind::NotFound,
            "Background display unavailable",
        ));
    }
    Ok(frame)
}

pub fn build_main(
    builder: tauri::WebviewWindowBuilder<'_, tauri::Wry, tauri::App>,
    frame: Option<Frame>,
    background: bool,
) -> tauri::Result<tauri::WebviewWindow> {
    let Some(frame) = launch_frame(frame, background)? else {
        return builder.build();
    };
    let builder = builder.position(frame.x, frame.y);
    let builder = if background {
        builder.inner_size(frame.width, frame.height).focused(false)
    } else {
        builder.visible(false)
    };
    let window = builder.build()?;
    window.set_size(tauri::LogicalSize::new(frame.width, frame.height))?;
    window.set_position(tauri::LogicalPosition::new(frame.x, frame.y))?;
    if !background {
        window.show()?;
    }
    Ok(window)
}

pub fn save(app: &AppHandle) -> std::result::Result<(), Box<dyn std::error::Error>> {
    let Some(win) = app.get_window("main") else {
        return Ok(());
    };
    if std::env::var_os("SOLIR_WINDOW_BOUNDS").is_some()
        || win.is_minimized()?
        || win.is_maximized()?
        || crate::macos_glass::is_window_work_area_zoomed(&win)
        || win.is_fullscreen()?
    {
        return Ok(());
    }
    let scale = win.scale_factor()?;
    let position = win.outer_position()?.to_logical::<f64>(scale);
    let size = win.inner_size()?.to_logical::<f64>(scale);
    let frame = Frame {
        x: position.x,
        y: position.y,
        width: size.width,
        height: size.height,
    };
    let file = path();
    let tmp = file.with_extension("tmp");
    std::fs::write(&tmp, serde_json::to_vec(&frame)?)?;
    std::fs::rename(tmp, file)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_interactive_launch_can_use_default_placement() {
        let frame = Frame::parse("1600,60,1380,880");
        assert_eq!(launch_frame(None, false).unwrap(), None);
        assert_eq!(launch_frame(frame, false).unwrap(), frame);
        assert_eq!(launch_frame(frame, true).unwrap(), frame);
        assert_eq!(
            launch_frame(None, true).unwrap_err().kind(),
            std::io::ErrorKind::NotFound
        );
    }

    #[test]
    fn reject_unreachable_bounds_and_fit_a_smaller_display() {
        let area = Frame::parse("1512,30,1560,940").unwrap();
        for raw in [
            "0,0,1100,800",
            "1500,123",
            "NaN,40,1100,800",
            "1600,40,-10,800",
        ] {
            assert_eq!(Frame::parse(raw).and_then(|f| f.fits(area)), None);
        }
        assert_eq!(
            Frame::parse("1550,50,1800,1300").unwrap().fits(area),
            Some(area)
        );
    }

    #[test]
    fn background_launch_requires_flag_and_non_primary_bounds() {
        let prev_flag = std::env::var_os("SOLIR_BACKGROUND_LAUNCH");
        let prev_bounds = std::env::var_os("SOLIR_WINDOW_BOUNDS");

        std::env::remove_var("SOLIR_BACKGROUND_LAUNCH");
        std::env::set_var("SOLIR_WINDOW_BOUNDS", "1600,60,1380,880");
        assert!(!background_launch());
        assert_eq!(child_origin(960.0, 680.0), None);

        std::env::set_var("SOLIR_BACKGROUND_LAUNCH", "1");
        std::env::set_var("SOLIR_WINDOW_BOUNDS", "0,0,1380,880");
        assert!(!background_launch());
        assert_eq!(child_origin(960.0, 680.0), None);

        std::env::set_var("SOLIR_WINDOW_BOUNDS", "1600,60,1380,880");
        assert!(background_launch());
        assert_eq!(child_origin(960.0, 680.0), Some((1624.0, 84.0)));
        assert_eq!(child_origin(1500.0, 1000.0), Some((1600.0, 60.0)));

        match prev_flag {
            Some(val) => std::env::set_var("SOLIR_BACKGROUND_LAUNCH", val),
            None => std::env::remove_var("SOLIR_BACKGROUND_LAUNCH"),
        }
        match prev_bounds {
            Some(val) => std::env::set_var("SOLIR_WINDOW_BOUNDS", val),
            None => std::env::remove_var("SOLIR_WINDOW_BOUNDS"),
        }
    }
}
