import { request as httpRequest } from "node:http";

const READ_ONLY_TOOLS = new Set(["read", "grep", "find", "ls"]);

function loopbackCall(target, token, value, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error("ABORTED"));
      return;
    }
    const url = new URL(target);
    const body = value === undefined ? undefined : JSON.stringify(value);
    let settled = false;
    const req = httpRequest(
      {
        hostname: url.hostname,
        port: url.port,
        path: url.pathname + url.search,
        method: value === undefined ? "GET" : "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
          ...(body === undefined
            ? {}
            : { "content-length": String(Buffer.byteLength(body)) }),
        },
      },
      (res) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () => {
          if (settled) return;
          settled = true;
          signal?.removeEventListener("abort", onAbort);
          const status = res.statusCode ?? 500;
          resolve({
            ok: status >= 200 && status < 300,
            status,
            text: Buffer.concat(chunks).toString("utf8"),
          });
        });
        res.on("error", (err) => {
          if (settled) return;
          settled = true;
          signal?.removeEventListener("abort", onAbort);
          reject(err);
        });
      },
    );
    const onAbort = () => {
      if (settled) return;
      settled = true;
      req.destroy(new Error("ABORTED"));
      reject(new Error("ABORTED"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    req.setTimeout(0);
    req.on("socket", (socket) => socket.setTimeout(0));
    req.on("error", (err) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener("abort", onAbort);
      reject(err);
    });
    if (body !== undefined) req.write(body);
    req.end();
  });
}

export default async function skybotCoordinatorExtension(pi) {
  const endpoint = process.env.SKYBOT_PI_BRIDGE_URL;
  const token = process.env.SKYBOT_PI_BRIDGE_TOKEN;
  if (!endpoint || !/^http:\/\/127\.0\.0\.1:\d+$/.test(endpoint) || !token) {
    throw new Error("SkyBot Pi bridge unavailable");
  }

  const call = async (path, value, signal) => {
    const response = await loopbackCall(endpoint + path, token, value, signal);
    if (!response.ok) {
      let msg = `SkyBot Pi bridge failed (${response.status})`;
      try {
        const parsed = JSON.parse(response.text);
        if (parsed?.error) msg = String(parsed.error);
      } catch {
      }
      throw new Error(msg);
    }
    return JSON.parse(response.text);
  };

  const tools = await call("/tools");
  const bridgeToolNames = new Set();
  for (const tool of tools) {
    bridgeToolNames.add(tool.name);
    pi.registerTool({
      ...tool,
      execute: async (id, input, signal) =>
        call("/tool", { id, name: tool.name, input }, signal),
    });
  }

  const allowedTools = new Set([...READ_ONLY_TOOLS, ...bridgeToolNames]);
  const constrainTools = () => {
    pi.setActiveTools(
      pi
        .getAllTools()
        .filter((t) => allowedTools.has(t.name))
        .map((t) => t.name),
    );
  };

  pi.on("tool_call", async (event) => {
    if (allowedTools.has(event.toolName)) return;
    return {
      block: true,
      terminate: false,
      reason: `Main coordinator session permits read-only inspection and project coordination tools only; use project_dispatch_thread to execute "${event.toolName}" in an isolated worktree thread.`,
    };
  });

  pi.on("session_start", async (_event, ctx) => {
    constrainTools();
    ctx.ui.notify("skybot_pi_bridge_ready", "info");
  });
}
