/** A short name for this browser to give the desktop when it pairs, so the
 *  desktop's list of devices says "Chrome on Windows" rather than a bare id.
 *  It comes from the user-agent string, which is all the page is willing to
 *  read: no fingerprinting beyond what the browser sends with every request. */
export function describeBrowser(userAgent: string): string {
  const browser = /Edg(?:e|A|iOS)?\//.test(userAgent)
    ? 'Edge'
    : /OPR\/|Opera/.test(userAgent)
      ? 'Opera'
      : /Firefox\/|FxiOS\//.test(userAgent)
        ? 'Firefox'
        : /Chrome\/|CriOS\//.test(userAgent)
          ? 'Chrome'
          : /Safari\//.test(userAgent)
            ? 'Safari'
            : 'Browser'
  const system = /Windows/.test(userAgent)
    ? 'Windows'
    : /iPhone|iPad|iPod/.test(userAgent)
      ? 'iOS'
      : /Android/.test(userAgent)
        ? 'Android'
        : /Mac OS X|Macintosh/.test(userAgent)
          ? 'macOS'
          : /CrOS/.test(userAgent)
            ? 'ChromeOS'
            : /Linux|X11/.test(userAgent)
              ? 'Linux'
              : 'a computer'
  return `${browser} on ${system}`
}
