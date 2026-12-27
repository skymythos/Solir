function solirPickElements(pins,canAdjust=true) {
  const excerptLength = 160;
  const markerInset = 3;
  const minimumAreaEdge = 5;
  window.solirStopPicking?.();
  if (!document.documentElement) return;
  const host = document.createElement("div");
  host.style.cssText = "all:initial;position:fixed;inset:0;z-index:2147483647;pointer-events:none";
  const root = host.attachShadow({ mode: "closed" });
  document.documentElement.append(host);
  const css = document.createElement("style");
  css.textContent = `
    .outline{position:fixed;box-sizing:border-box;border:2px solid #0285ff;background:#0285ff09;box-shadow:inset 0 0 0 1px #ffffff52}
    .area{background:#0285ff1a;border-radius:3px}
    .marker{pointer-events:auto;position:fixed;display:grid;place-items:center;cursor:pointer;width:25px;height:25px;padding:0;border:2px solid white;border-radius:50% 50% 50% 4px;color:white;background:#087cf0;font:650 12px system-ui;box-shadow:0 1px 3px #0003,0 3px 9px #0002;transition:scale 120ms}
    .marker:hover,.marker:focus-visible{scale:1.12;background:#0664cf}
    .outline[hidden],.marker[hidden]{display:none}
  `;
  const box = document.createElement("div");
  box.hidden = true;
  root.append(css, box);
  const selector = (element) => {
    const parts = [];
    for (let node = element; node; node = node.parentElement) {
      if (node.id && document.querySelectorAll("#" + CSS.escape(node.id)).length === 1) {
        parts.unshift("#" + CSS.escape(node.id));
        break;
      }
      const siblings = Array.from(node.parentElement?.children ?? []).filter(
        (other) => other.localName === node.localName
      );
      let part = CSS.escape(node.localName);
      if (siblings.length > 1) part += ":nth-of-type(" + (siblings.indexOf(node) + 1) + ")";
      parts.unshift(part);
    }
    return parts.join(" > ");
  };
  const preview=solirAdjustments(root,selector);
  const controller = new AbortController();
  const listen = (name, fn) =>
    window.addEventListener(name, fn, { capture: true, signal: controller.signal });
  const send = (body) => window.webkit.messageHandlers.solirPick.postMessage(body);
  const outline = (rect, area) => {
    box.hidden = false;
    box.className = "outline";
    if (area) box.classList.add("area");
    Object.assign(box.style, {
      left: rect.x + "px",
      top: rect.y + "px",
      width: rect.width + "px",
      height: rect.height + "px",
    });
  };
  const bounds = (target, area) => {
    const rect = target.getBoundingClientRect();
    if (!area) return rect;
    return new DOMRect(rect.x + area.x, rect.y + area.y, area.width, area.height);
  };
  const pick = (target, area, index, adjusting=false) => {
    const rect = bounds(target, area);
    const excerpt =
      (!area &&
        (target.getAttribute("aria-label") || target.getAttribute("alt") || target.innerText)) ||
      "";
    box.hidden = true;
    const event = {
      selector: selector(target),
      tagName: target.localName,
      textExcerpt: excerpt.replace(/\s+/g, " ").trim().slice(0, excerptLength),
      rect: rect.toJSON(),
      area,
      index,
    };
    if(!area&&canAdjust){
      event.basis=preview.basis(target);
      event.adjusting=Boolean(adjusting&&event.basis);
    }
    send(event);
  };
  function resolve(pin){
    try{return document.querySelector(pin.selector)}
    catch{return null}
  }
  const markers = [];
  for (const pin of pins) {
    if (pin.page && pin.page !== location.href) continue;
    const target = resolve(pin);
    if (!target) continue;
    if (canAdjust && pin.page===location.href && !pin.area)preview.add(target,pin.style);
    if(pin.editing)continue;
    const mark = document.createElement("button");
    mark.className = "marker";
    mark.textContent = String(pin.index);
    mark.onpointerenter = () => outline(bounds(target, pin.area), pin.area);
    mark.onpointerleave = () => {
      box.hidden = true;
    };
    mark.onclick = (e) => {
      if (e.isTrusted) pick(target, pin.area, pin.index, e.altKey);
    };
    root.append(mark);
    markers.push({ target, mark, area: pin.area });
  }
  let start;
  let paused = false;
  let hideMarkers = false;
  let peeking = false;
  const reposition = () => {
    preview.layout();
    box.hidden = true;
    for (const { target, mark, area } of markers) {
      const rect = bounds(target, area);
      mark.hidden =
        hideMarkers ||
        paused ||
        !target.isConnected ||
        rect.bottom <= 0 ||
        rect.right <= 0 ||
        rect.x >= innerWidth ||
        rect.y >= innerHeight;
      mark.style.left = Math.min(innerWidth - 28, Math.max(markerInset, rect.x - 9)) + "px";
      mark.style.top = Math.max(markerInset, rect.y - 20) + "px";
    }
  };
  const inside = (e) =>
    e.clientX >= 0 && e.clientY >= 0 && e.clientX < innerWidth && e.clientY < innerHeight;
  const dragRect = (e) => {
    if (!start) return;
    const w = Math.abs(e.clientX - start.x);
    const h = Math.abs(e.clientY - start.y);
    if (w < minimumAreaEdge || h < minimumAreaEdge) return;
    return new DOMRect(Math.min(start.x, e.clientX), Math.min(start.y, e.clientY), w, h);
  };
  const captures = (e) =>
    !paused && !peeking && e.isTrusted && e.target !== host && e.target instanceof Element;
  const stop = (e) => {
    e.preventDefault();
    e.stopImmediatePropagation();
  };
  listen("pointermove", (e) => {
    if (!captures(e) || !inside(e)) return;
    const area = dragRect(e);
    if (start && area) start.last = area;
    outline(area || e.target.getBoundingClientRect(), area);
  });
  listen("pointerdown", (e) => {
    if (!captures(e) || e.button !== 0 || !inside(e)) return;
    stop(e);
    start = { x: e.clientX, y: e.clientY, target: e.target };
  });
  listen("pointerup", (e) => {
    if (!start || !captures(e)) return;
    stop(e);
    let rect = start.last;
    if (inside(e)) rect = dragRect(e);
    if (!rect && !inside(e)) return resume();
    const target = start.target;
    start = undefined;
    if (!rect) return pick(target,undefined,undefined,e.altKey);
    const anchor = target.getBoundingClientRect();
    pick(target, {
      x: rect.x - anchor.x,
      y: rect.y - anchor.y,
      width: rect.width,
      height: rect.height,
    });
  });
  listen("click", (e) => {
    if (captures(e)) stop(e);
  });
  listen("keydown", (e) => {
    if (e.isComposing || !e.isTrusted || !["Space", "Escape"].includes(e.code)) return;
    stop(e);
    if (e.code === "Escape") return send({ type: "exitPicker" });
    if (!paused) send({ type: "pickerPaused", paused:true });
    paused = true;
    preview.original(true);
    start = undefined;
    reposition();
  });
  const resume = () => {
    if (paused) send({ type:"pickerPaused",paused:false });
    paused = false;
    preview.original(peeking);
    start = undefined;
    reposition();
  };
  listen("keyup", (e) => {
    if (e.code !== "Space" || !e.isTrusted || !paused) return;
    stop(e);
    resume();
  });
  listen("blur", (e) => {
    if (e.target === window) resume();
  });
  listen("pointercancel", () => {
    start = undefined;
    reposition();
  });
  listen("scroll", reposition);
  listen("resize", reposition);
  const observer = new ResizeObserver(reposition);
  for (const { target } of markers) observer.observe(target);
  reposition();
  window.solirMarkerVisibility = (hide, peek) => {
    hideMarkers = hide;
    peeking = peek;
    preview.original(peeking||paused);
    start = undefined;
    reposition();
  };
  window.solirStopPicking = () => {
    resume();
    delete window.solirMarkerVisibility;
    preview.dispose();
    controller.abort();
    observer.disconnect();
    host.remove();
    delete window.solirStopPicking;
  };
}
