const vendor = "packages/ui-react/src/primitives/dev-liquid-glass/";

export function webSource(path) {
  return /\.(?:[cm][jt]s|[jt]sx?)$/u.test(path);
}

export function webPolicyFile(path) {
  return webSource(path) && !path.startsWith(vendor);
}

export function production(path) {
  if (/(^|\/)(generated|node_modules|target|dist|testdata|__tests__|tests|build)\//i.test(path))
    return false;
  if (/(_test\.go|\.test\.|\.pb\.go|_gen\.rs|I18nGen\.kt|\.gen\.|\.d\.[cm]?ts$)/.test(path))
    return false;
  return webSource(path) || /\.(go|rs|swift|kt)$/u.test(path);
}
