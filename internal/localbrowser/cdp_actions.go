package localbrowser

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"strings"
	"time"
)

type cdpConn struct {
	ws   *wsConn
	next int
}

type cdpTargetInfo struct {
	TargetID string `json:"targetId"`
	Type     string `json:"type"`
	Title    string `json:"title"`
	URL      string `json:"url"`
}

func executeCDPActionWithOptions(ctx context.Context, wsEndpoint string, activateOnNavigate bool, in validatedActionInput) (ActionResult, error) {
	if in.raw.Action == "tabs" {
		return listBrowserTabs(ctx, wsEndpoint)
	}
	c, targetID, sid, cleanup, err := dialAttachedPage(ctx, wsEndpoint, in.raw.TargetID)
	if err != nil {
		return ActionResult{}, err
	}
	defer cleanup()

	if err := c.performAction(ctx, sid, targetID, activateOnNavigate, in); err != nil {
		c.tryOverlay(ctx, sid, in.raw.Action+" failed", 0, 0, false, "failed")
		return ActionResult{}, err
	}
	snap, err := c.captureSnapshot(ctx, sid)
	if err != nil {
		return ActionResult{}, err
	}
	res := ActionResult{
		Action:     in.raw.Action,
		TargetID:   targetID,
		URL:        snap.URL,
		Title:      snap.Title,
		SnapshotID: snap.SnapshotID,
		Snapshot:   snap.Snapshot,
	}
	if in.raw.Action == "screenshot" || in.raw.Screenshot {
		if err := c.capturePNGScreenshot(ctx, sid, &res); err != nil {
			return ActionResult{}, err
		}
	}
	return res, nil
}

func dialLocalCDP(ctx context.Context, wsEndpoint string) (*cdpConn, func(), error) {
	ws, err := dialLoopbackWS(ctx, wsEndpoint)
	if err != nil {
		return nil, nil, err
	}
	return &cdpConn{ws: ws}, func() { _ = ws.Close() }, nil
}

func listBrowserTabs(ctx context.Context, wsEndpoint string) (ActionResult, error) {
	c, cleanup, err := dialLocalCDP(ctx, wsEndpoint)
	if err != nil {
		return ActionResult{}, err
	}
	defer cleanup()

	infos, err := c.listPageTargets(ctx)
	if err != nil {
		return ActionResult{}, err
	}
	tabs := make([]TabInfo, 0, len(infos))
	for _, info := range infos {
		tabs = append(tabs, TabInfo{TargetID: info.TargetID, Title: info.Title, URL: info.URL})
	}
	return ActionResult{Action: "tabs", Tabs: tabs}, nil
}

func dialAttachedPage(ctx context.Context, wsEndpoint, requestedTargetID string) (*cdpConn, string, string, func(), error) {
	c, cleanup, err := dialLocalCDP(ctx, wsEndpoint)
	if err != nil {
		return nil, "", "", nil, err
	}
	targetID, err := c.selectPageTarget(ctx, requestedTargetID)
	if err != nil {
		cleanup()
		return nil, "", "", nil, err
	}
	var attached struct {
		SessionID string `json:"sessionId"`
	}
	if err := c.call(ctx, "Target.attachToTarget", map[string]any{"targetId": targetID, "flatten": true}, "", &attached); err != nil {
		cleanup()
		return nil, "", "", nil, err
	}
	_ = c.call(ctx, "Runtime.enable", map[string]any{}, attached.SessionID, nil)
	_ = c.call(ctx, "Page.enable", map[string]any{}, attached.SessionID, nil)
	return c, targetID, attached.SessionID, cleanup, nil
}

func (c *cdpConn) capturePNGScreenshot(ctx context.Context, sid string, res *ActionResult) error {
	var shot struct {
		Data string `json:"data"`
	}
	if err := c.call(ctx, "Page.captureScreenshot", map[string]any{"format": "png"}, sid, &shot); err != nil {
		return err
	}
	res.Screenshot = shot.Data
	res.MIMEType = "image/png"
	return nil
}

func (c *cdpConn) listPageTargets(ctx context.Context) ([]cdpTargetInfo, error) {
	var list struct {
		TargetInfos []cdpTargetInfo `json:"targetInfos"`
	}
	if err := c.call(ctx, "Target.getTargets", map[string]any{}, "", &list); err != nil {
		return nil, err
	}
	out := make([]cdpTargetInfo, 0, len(list.TargetInfos))
	for _, info := range list.TargetInfos {
		if info.Type == "page" && !strings.HasPrefix(info.URL, "devtools://") {
			out = append(out, info)
		}
	}
	return out, nil
}

func (c *cdpConn) selectPageTarget(ctx context.Context, requestedTargetID string) (string, error) {
	pages, err := c.listPageTargets(ctx)
	if err != nil {
		return "", err
	}
	if requestedTargetID != "" {
		for _, info := range pages {
			if info.TargetID == requestedTargetID {
				return info.TargetID, nil
			}
		}
		return "", fmt.Errorf("browser tab targetId=%s not found; call tabs to list available tabs", requestedTargetID)
	}
	if len(pages) > 0 {
		return pages[0].TargetID, nil
	}
	var created struct {
		TargetID string `json:"targetId"`
	}
	if err := c.call(ctx, "Target.createTarget", map[string]any{"url": "about:blank"}, "", &created); err != nil {
		return "", err
	}
	return created.TargetID, nil
}

func (c *cdpConn) performAction(ctx context.Context, sid, targetID string, activateOnNavigate bool, in validatedActionInput) error {
	switch in.raw.Action {
	case "observe", "screenshot":
		return c.evalOverlay(ctx, sid, "Observing page", 0, 0, false, "done")
	case "navigate":
		return c.performNavigate(ctx, sid, targetID, activateOnNavigate, in.raw.URL)
	case "click":
		return c.performClick(ctx, sid, in)
	case "type":
		return c.performType(ctx, sid, in)
	case "key":
		return c.performKey(ctx, sid, in.raw.Key)
	case "scroll":
		return c.performScroll(ctx, sid, in.raw.DeltaX, in.raw.DeltaY)
	default:
		return errors.New("unsupported action")
	}
}

func (c *cdpConn) performNavigate(ctx context.Context, sid, targetID string, activate bool, targetURL string) error {
	if activate {
		_ = c.call(ctx, "Target.activateTarget", map[string]any{"targetId": targetID}, "", nil)
	}
	c.tryOverlay(ctx, sid, "Navigating", 0, 0, false, "working")
	if err := c.call(ctx, "Page.navigate", map[string]any{"url": targetURL}, sid, nil); err != nil {
		return err
	}
	timer := time.NewTimer(350 * time.Millisecond)
	defer timer.Stop()
	select {
	case <-timer.C:
	case <-ctx.Done():
		return ctx.Err()
	}
	return c.evalOverlay(ctx, sid, "Navigation complete", 0, 0, false, "done")
}

func (c *cdpConn) performClick(ctx context.Context, sid string, in validatedActionInput) error {
	x, y, err := c.resolvePoint(ctx, sid, in)
	if err != nil {
		return err
	}
	c.tryOverlay(ctx, sid, "Clicking", x, y, true, "working")
	if err := c.dispatchMouseClick(ctx, sid, x, y); err != nil {
		return err
	}
	return c.evalOverlay(ctx, sid, "Click complete", x, y, true, "done")
}

func (c *cdpConn) performType(ctx context.Context, sid string, in validatedActionInput) error {
	if in.hasTarget() {
		x, y, err := c.resolvePoint(ctx, sid, in)
		if err != nil {
			return err
		}
		c.tryOverlay(ctx, sid, "Typing", x, y, true, "working")
		if err := c.dispatchMouseClick(ctx, sid, x, y); err != nil {
			return err
		}
	} else {
		c.tryOverlay(ctx, sid, "Typing", 0, 0, false, "working")
	}
	if err := c.call(ctx, "Input.insertText", map[string]any{"text": in.raw.Text}, sid, nil); err != nil {
		return err
	}
	return c.evalOverlay(ctx, sid, "Typing complete", 0, 0, false, "done")
}

func (c *cdpConn) performKey(ctx context.Context, sid, key string) error {
	c.tryOverlay(ctx, sid, "Pressing key", 0, 0, false, "working")
	for _, eventType := range []string{"keyDown", "keyUp"} {
		if err := c.call(ctx, "Input.dispatchKeyEvent", map[string]any{"type": eventType, "key": key}, sid, nil); err != nil {
			return err
		}
	}
	return c.evalOverlay(ctx, sid, "Key press complete", 0, 0, false, "done")
}

func (c *cdpConn) performScroll(ctx context.Context, sid string, dx, dy float64) error {
	c.tryOverlay(ctx, sid, "Scrolling", 0, 0, false, "working")
	if err := c.call(ctx, "Input.dispatchMouseEvent", map[string]any{
		"type":   "mouseWheel",
		"x":      200,
		"y":      200,
		"deltaX": dx,
		"deltaY": dy,
	}, sid, nil); err != nil {
		return err
	}
	return c.evalOverlay(ctx, sid, "Scroll complete", 0, 0, false, "done")
}

func (c *cdpConn) resolvePoint(ctx context.Context, sid string, in validatedActionInput) (float64, float64, error) {
	if in.point != nil {
		return in.point.x, in.point.y, nil
	}
	var evalRes struct {
		Result struct {
			Value struct {
				Found         bool    `json:"found"`
				Stale         bool    `json:"stale"`
				RequestedSnap string  `json:"requestedSnap"`
				CurrentSnap   string  `json:"currentSnap"`
				X             float64 `json:"x"`
				Y             float64 `json:"y"`
			} `json:"value"`
		} `json:"result"`
	}
	js, err := BuildResolveTargetJS(in.raw.Ref, in.raw.Selector, in.raw.Role, in.raw.Name)
	if err != nil {
		return 0, 0, err
	}
	if err := c.call(ctx, "Runtime.evaluate", map[string]any{"expression": js, "returnByValue": true}, sid, &evalRes); err != nil {
		return 0, 0, err
	}
	v := evalRes.Result.Value
	if v.Stale {
		return 0, 0, fmt.Errorf("stale_element_ref: snapshot %s is stale (current is %s); call observe to refresh before acting", v.RequestedSnap, v.CurrentSnap)
	}
	if !v.Found {
		return 0, 0, errors.New("target interactive element not found on current page; call observe to get latest @sN:e1 snapshot")
	}
	return v.X, v.Y, nil
}

func (c *cdpConn) dispatchMouseClick(ctx context.Context, sid string, x, y float64) error {
	for _, ev := range []string{"mouseMoved", "mousePressed", "mouseReleased"} {
		params := map[string]any{"type": ev, "x": x, "y": y}
		if ev != "mouseMoved" {
			params["button"] = "left"
			params["clickCount"] = 1
		}
		if err := c.call(ctx, "Input.dispatchMouseEvent", params, sid, nil); err != nil {
			return err
		}
	}
	return nil
}

type pageSnapshot struct {
	URL        string `json:"url"`
	Title      string `json:"title"`
	SnapshotID string `json:"snapshotId"`
	Snapshot   string `json:"snapshot"`
}

func (c *cdpConn) captureSnapshot(ctx context.Context, sid string) (pageSnapshot, error) {
	var evalRes struct {
		Result struct {
			Value pageSnapshot `json:"value"`
		} `json:"result"`
	}
	if err := c.call(ctx, "Runtime.evaluate", map[string]any{"expression": ObserveSnapshotJS, "returnByValue": true}, sid, &evalRes); err != nil {
		return pageSnapshot{}, err
	}
	return evalRes.Result.Value, nil
}

func (c *cdpConn) tryOverlay(ctx context.Context, sid, label string, x, y float64, hasPoint bool, state string) {
	if err := c.evalOverlay(ctx, sid, label, x, y, hasPoint, state); err != nil {
		slog.Debug("cdp overlay update skipped", "state", state, "error", err)
	}
}

func (c *cdpConn) evalOverlay(ctx context.Context, sid, label string, x, y float64, hasPoint bool, state string) error {
	js, err := BuildOverlayJS(label, x, y, hasPoint, state)
	if err != nil {
		return err
	}
	return c.call(ctx, "Runtime.evaluate", map[string]any{"expression": js, "returnByValue": true}, sid, nil)
}

func (c *cdpConn) call(ctx context.Context, method string, params any, session string, out any) error {
	c.next++
	reqID := c.next
	frame := map[string]any{"id": reqID, "method": method, "params": params}
	if session != "" {
		frame["sessionId"] = session
	}
	raw, err := json.Marshal(frame)
	if err != nil {
		return err
	}
	if err := c.ws.WriteText(ctx, raw); err != nil {
		return err
	}
	for {
		data, err := c.ws.ReadText(ctx)
		if err != nil {
			return err
		}
		var resp struct {
			ID     int             `json:"id"`
			Result json.RawMessage `json:"result"`
			Error  *struct {
				Code    int    `json:"code"`
				Message string `json:"message"`
			} `json:"error"`
		}
		if json.Unmarshal(data, &resp) != nil {
			continue
		}
		if resp.ID != reqID {
			continue
		}
		if resp.Error != nil {
			return fmt.Errorf("CDP %s error (%d): %s", method, resp.Error.Code, resp.Error.Message)
		}
		if out == nil {
			return nil
		}
		return json.Unmarshal(resp.Result, out)
	}
}
