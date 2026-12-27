import { it, expect, vi } from "vite-plus/test";
import { appChannel, readApp, type AppRequest } from "../lib/appProtocol";
const data = {
  uri: "ui://host/overview",
  html: "<main>Report</main>",
  input: { period: "April" },
  result: { content: [] },
};
const request = {
  jsonrpc: "2.0",
  id: 3,
  method: "ui/message",
  params: { content: [{ type: "text", text: "Review report" }] },
};
function open() {
  const review = vi.fn<(r: AppRequest) => void>();
  const send = vi.fn(),
    ready = vi.fn(),
    resize = vi.fn();
  const channel = appChannel(data, { review, send, ready, resize }, false, "light");
  return { ...channel, send, review, resize, ready };
}
it("releases content once, after a successful handshake, and requires a human decision", () => {
  const app = open();
  app.receive(request);
  expect(app.review).not.toHaveBeenCalled();
  app.receive({ jsonrpc: "2.0", id: "i", method: "ui/initialize" });
  const ready = { jsonrpc: "2.0", method: "ui/notifications/initialized" };
  app.receive(ready);
  app.receive(ready);
  expect(app.ready).toHaveBeenCalledTimes(1);
  expect(app.send).toHaveBeenLastCalledWith({
    jsonrpc: "2.0",
    method: "ui/notifications/tool-result",
    params: data.result,
  });
  app.receive(request);
  app.receive({ ...request, id: 4 });
  expect(app.review).toHaveBeenCalledTimes(1);
  const proposal = app.review.mock.calls[0]?.[0];
  expect(proposal?.text).toBe("Review report");
  const previous = app.send.mock.calls.length;
  proposal?.finish(true);
  proposal?.finish(true);
  expect(app.send).toHaveBeenCalledTimes(previous + 1);
  app.receive(request);
  app.close();
  const count = app.send.mock.calls.length;
  app.review.mock.calls[1]?.[0].finish(true);
  app.receive(request);
  expect(app.send).toHaveBeenCalledTimes(count);
  expect(app.review).toHaveBeenCalledTimes(2);
});
it("does not expose tools, credentials, unsupported links or oversized submissions", () => {
  const app = open();
  app.receive({ jsonrpc: "2.0", id: 5, method: "ui/initialize" });
  app.receive({ jsonrpc: "2.0", method: "ui/notifications/initialized" });
  for (const url of ["file:///user", "https://name:pass@host/", "solir://thread/id"])
    app.receive({ ...request, method: "ui/open-link", params: { url } });
  app.receive({ ...request, method: "tools/call" });
  app.receive({ ...request, params: { content: [{ type: "text", text: "a".repeat(32769) }] } });
  expect(app.review).not.toHaveBeenCalled();
  app.receive({ ...request, method: "ui/open-link", params: { url: "https://example.com" } });
  expect(app.review).toHaveBeenCalledTimes(1);
  expect(() =>
    readApp(new TextEncoder().encode(JSON.stringify({ ...data, uri: "https://host" })))
  ).toThrow();
  expect(() => readApp(new Uint8Array(3145729))).toThrow();
});
