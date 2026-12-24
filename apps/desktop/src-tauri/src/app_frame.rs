use tauri::http::Response;

const POLICY:&str="sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; connect-src 'none'; frame-src 'none'; media-src data: blob:; worker-src 'none'; form-action 'none'; object-src 'none'; base-uri 'none'";
const BOOT: &str = r#"<!doctype html><meta charset="utf-8"><script>
if(window!==window.top){
const parentHosts=new Set(["tauri://localhost","http://tauri.localhost","https://tauri.localhost","http://127.0.0.1:5173"])
function mount(event){
if(event.source!==parent||!parentHosts.has(event.origin))return
if(event.data?.method!=="solir/app-mount"||typeof event.data.html!=="string")return
removeEventListener("message",mount)
document.open()
document.write(event.data.html)
document.close()
}
addEventListener("message",mount)
parent.postMessage({method:"solir/app-ready"},"*")
}
</script>"#;

pub fn resource(url: &tauri::Url) -> bool {
    matches!(
        url.as_str(),
        "solir-mcp://localhost/frame"
            | "http://solir-mcp.localhost/frame"
            | "https://solir-mcp.localhost/frame"
    )
}

pub fn serve(owner: &str, request: tauri::http::Request<Vec<u8>>) -> Response<Vec<u8>> {
    let child = request
        .headers()
        .get("sec-fetch-dest")
        .is_none_or(|dest| dest == "iframe");
    if !crate::delight::trusted(owner)
        || !child
        || request.method() != "GET"
        || request.uri().path() != "/frame"
        || request.uri().query().is_some()
    {
        return Response::builder().status(403).body(Vec::new()).unwrap();
    }
    Response::builder()
 .header("Content-Type","text/html; charset=utf-8")
 .header("Content-Security-Policy",POLICY)
 .header("Cache-Control","no-store")
 .header("Referrer-Policy","no-referrer")
 .header("X-Content-Type-Options","nosniff")
 .header("Permissions-Policy","camera=(),microphone=(),geolocation=(),clipboard-write=(),clipboard-read=(),display-capture=(),usb=(),payment=()")
 .body(BOOT.as_bytes().to_vec()).unwrap()
}

#[cfg(test)]
mod tests {
    use super::*;
    fn request(dest: &str) -> tauri::http::Request<Vec<u8>> {
        tauri::http::Request::builder()
            .uri("solir-mcp://localhost/frame")
            .header("Sec-Fetch-Dest", dest)
            .body(Vec::new())
            .unwrap()
    }
    #[test]
    fn only_an_isolated_child_receives_the_static_app_bootstrap() {
        assert_eq!(serve("main", request("document")).status(), 403);
        assert_eq!(serve("solir-browser-1", request("iframe")).status(), 403);
        let response = serve("main", request("iframe"));
        assert_eq!(response.status(), 200);
        assert_eq!(response.headers()["content-security-policy"], POLICY);
        assert!(resource(&"solir-mcp://localhost/frame".parse().unwrap()));
        for url in [
            "solir-mcp://remote/frame",
            "solir-mcp://localhost/frame?q=x",
            "https://solir-mcp.localhost.local/frame",
        ] {
            assert!(!resource(&url.parse().unwrap()))
        }
    }
}
