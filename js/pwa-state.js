export function isStandaloneMode(environment = globalThis) {
  return Boolean(
    environment.matchMedia?.("(display-mode: standalone)").matches
    || environment.navigator?.standalone === true
  );
}

export function supportsIOSInstallGuide(environment = globalThis) {
  const userAgent = environment.navigator?.userAgent || "";
  const platform = environment.navigator?.platform || "";
  const touchPoints = environment.navigator?.maxTouchPoints || 0;
  return /iPad|iPhone|iPod/i.test(userAgent)
    || (platform === "MacIntel" && touchPoints > 1);
}
