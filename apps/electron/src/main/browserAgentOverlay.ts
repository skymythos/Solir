export const AGENT_CURSOR_OVERLAY_ID = "__solir_browser_action_overlay__";

export function buildShowAgentCursorOverlayScript(statusText: string): string {
  const safePayload = JSON.stringify({
    id: AGENT_CURSOR_OVERLAY_ID,
    label: statusText.trim() || "Agent active",
  });
  return `(function(cfg){
  try {
    var host = document.getElementById(cfg.id);
    if (!host) {
      host = document.createElement('div');
      host.id = cfg.id;
      host.setAttribute('aria-hidden', 'true');
      host.style.cssText = 'all:initial;position:fixed;inset:0;z-index:2147483647;pointer-events:none;';
      var shadow = host.attachShadow({ mode: 'open' });
      var style = document.createElement('style');
      style.textContent = '.cursor,.ring,.status{position:fixed;pointer-events:none;box-sizing:border-box}.cursor{top:18px;right:18px;width:12px;height:12px;border-radius:50%;background:#2684ff;border:2px solid #fff;box-shadow:0 0 8px rgba(38,132,255,.65)}.ring{top:11px;right:11px;width:26px;height:26px;border:2px solid rgba(38,132,255,.7);border-radius:50%;animation:solirpulse 1.4s ease-out infinite}.status{top:12px;right:44px;border-radius:6px;background:#17304b;color:#fff;padding:5px 10px;font:600 12px/1.2 -apple-system,BlinkMacSystemFont,sans-serif;box-shadow:0 2px 10px rgba(0,0,0,.28);white-space:nowrap}@keyframes solirpulse{from{transform:scale(.6);opacity:.9}to{transform:scale(1.5);opacity:0}}';
      shadow.appendChild(style);
      var classes = ['ring', 'cursor', 'status'];
      for (var i = 0; i < classes.length; i += 1) {
        var el = document.createElement('div');
        el.className = classes[i];
        shadow.appendChild(el);
      }
      document.documentElement.appendChild(host);
    }
    var statusEl = host.shadowRoot && host.shadowRoot.querySelector('.status');
    if (statusEl) {
      statusEl.textContent = cfg.label;
    }
  } catch (_) {}
})(${safePayload});`;
}

export function buildHideAgentCursorOverlayScript(): string {
  const safeId = JSON.stringify(AGENT_CURSOR_OVERLAY_ID);
  return `(function(id){
  try {
    var host = document.getElementById(id);
    if (host) {
      host.remove();
    }
  } catch (_) {}
})(${safeId});`;
}
