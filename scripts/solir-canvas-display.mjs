import { bounded, scratch, verificationScope } from "./verification-scope.mjs";

async function shutdown(server, grace) {
  try {
    await bounded(() => server.close(), grace, "Browser close");
  } catch (error) {
    try {
      await bounded(() => server.kill(), grace, "Browser termination");
    } catch (failure) {
      throw new AggregateError([error, failure], "Could not stop the test browser");
    }
    throw error;
  }
}

function own(scope, opening, dispose, timeout, label) {
  return scope.defer(() =>
    bounded(
      async () => {
        const value = await opening.catch(() => null);
        if (value) await dispose(value);
      },
      timeout,
      label
    )
  );
}

function blockRegistrations() {
  if (typeof ServiceWorkerContainer === "undefined") return;
  Object.defineProperty(ServiceWorkerContainer.prototype, "register", {
    configurable: false,
    writable: false,
    value: async () => {
      throw new DOMException(
        "Service workers are disabled in Canvas verification",
        "NotAllowedError"
      );
    },
  });
}

export async function withCanvasDisplay(
  { chromium, executablePath, timeoutMs = 60000, closeMs = 4000 },
  run
) {
  if (!Number.isSafeInteger(closeMs) || closeMs <= 0 || closeMs > 6000)
    throw new Error("Invalid browser close timeout");
  return verificationScope(async (scope) => {
    const home = await scratch(scope);
    scope.signal.throwIfAborted();
    const launchMs = Math.min(timeoutMs, 15000);
    const starting = chromium.launchServer({
      host: "127.0.0.1",
      port: 0,
      headless: true,
      chromiumSandbox: true,
      executablePath,
      timeout: launchMs,
      handleSIGTERM: false,
      handleSIGINT: false,
      handleSIGHUP: false,
      artifactsDir: home,
      env: { HOME: home, TMPDIR: home, PATH: process.env.PATH, LANG: process.env.LANG },
      args: [
        "--disable-background-networking",
        "--disable-extensions",
        "--disable-sync",
        "--disable-gpu",
        "--no-first-run",
        "--screen-info={1600x1040}",
      ],
    });
    own(
      scope,
      starting,
      (server) => shutdown(server, closeMs),
      launchMs + 2 * closeMs,
      "Browser launch cleanup"
    );
    const server = await starting;
    scope.signal.throwIfAborted();
    const connecting = chromium.connect(server.wsEndpoint(), { timeout: 8000 });
    own(scope, connecting, (browser) => browser.close(), closeMs, "Browser disconnect");
    const browser = await connecting;
    const { signal } = scope;
    let busy = false;
    async function scene(options, drive) {
      signal.throwIfAborted();
      if (busy) throw new Error("Finish the active Canvas scene first");
      busy = true;
      try {
        const { viewport, colorScheme, locale, deviceScaleFactor, reducedMotion } = options;
        const opening = browser.newContext({
          viewport: viewport ?? { width: 1380, height: 880 },
          screen: { width: 1600, height: 1040 },
          colorScheme,
          locale,
          deviceScaleFactor,
          reducedMotion,
          acceptDownloads: false,
          permissions: [],
        });
        const release = own(
          scope,
          opening,
          (context) => context.close(),
          closeMs,
          "Canvas context close"
        );
        let result;
        try {
          const context = await opening;
          signal.throwIfAborted();
          await context.addInitScript(blockRegistrations);
          await context.route(/^https?:/, (route) => route.abort());
          await context.routeWebSocket(/.*/, (ws) => ws.close());
          const page = await context.newPage();
          page.setDefaultTimeout(5000);
          signal.throwIfAborted();
          result = await drive(page, signal);
        } catch (error) {
          try {
            await release();
          } catch (cleanup) {
            throw new AggregateError([error, cleanup], "Canvas scene and context cleanup failed");
          }
          throw error;
        }
        await release();
        return result;
      } finally {
        busy = false;
      }
    }
    signal.throwIfAborted();
    return run({ scene, signal, pid: server.process().pid, defer: scope.defer });
  }, timeoutMs);
}
