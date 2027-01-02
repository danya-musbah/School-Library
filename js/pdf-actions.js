export function isIOSLike(environment = globalThis) {
  const userAgent = environment.navigator?.userAgent || "";
  const platform = environment.navigator?.platform || "";
  const touchPoints = environment.navigator?.maxTouchPoints || 0;
  return /iPad|iPhone|iPod/i.test(userAgent)
    || (platform === "MacIntel" && touchPoints > 1);
}

export function openPDFInBrowser(url, environment = globalThis) {
  const opened = environment.open?.(url, "_blank");
  if (opened) {
    try {
      opened.opener = null;
    } catch {
      // Some browsers expose a non-writable WindowProxy opener.
    }
    return "browser";
  }
  environment.location?.assign(url);
  return "browser";
}

export function startPDFDownload({
  url,
  filename,
  isIOS = isIOSLike(),
  environment = globalThis
}) {
  if (isIOS) {
    openPDFInBrowser(url, environment);
    return "browser";
  }

  const document = environment.document;
  const anchor = document?.createElement("a");
  if (!anchor || !("download" in anchor)) {
    openPDFInBrowser(url, environment);
    return "browser";
  }

  anchor.href = url;
  anchor.download = filename;
  anchor.rel = "noopener";
  anchor.hidden = true;
  document.body.append(anchor);
  try {
    anchor.click();
    return "download";
  } catch (error) {
    openPDFInBrowser(url, environment);
    return "browser";
  } finally {
    anchor.remove();
  }
}
