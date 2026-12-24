const profileLoginEnv = new Map([
  [
    "qwen",
    ["QWEN_CODE_HOME", "QWEN_API_KEY", "DASHSCOPE_API_KEY", "OPENAI_API_KEY", "OPENAI_BASE_URL"],
  ],
  ["grok login", ["GROK_HOME", "GROK_API_KEY", "XAI_API_KEY", "XAI_BASE_URL"]],
  ["dsh tui", ["DSH_HOME", "DEEPSEEK_API_KEY", "DEEPSEEK_BASE_URL", "SOLIR_MAAS_API_KEY"]],
]);

function shellPath(path: string) {
  return '"' + path.replace(/["\\$\x60]/g, "\\$&") + '"';
}

export function buildIsolatedLoginCommand(
  profileHome: string,
  loginHint: string,
  binaryPath?: string
) {
  if (!profileHome) return "";
  const unset = profileLoginEnv.get(loginHint);
  if (unset) {
    if (!binaryPath?.startsWith("/") || /[\r\n\0]/.test(binaryPath)) return "";
    const args = loginHint.split(" ").slice(1);
    return [
      "env",
      ...unset.map((key) => "-u " + key),
      "HOME=" + shellPath(profileHome),
      shellPath(binaryPath),
      ...args,
    ].join(" ");
  }
  let home = profileHome;
  if (loginHint === "agy login" && /Macintosh|Mac OS X/.test(navigator.userAgent))
    home = home.replace(/\/home$/, "/agy");
  return "HOME=" + shellPath(home) + " " + loginHint;
}
