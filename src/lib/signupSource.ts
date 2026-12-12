// Remembers how a visitor first arrived (?ref=, utm_*, the referring site and
// the first page), so the dashboard can record it when they sign up
// (activation.touch). Kept in localStorage only until then; nothing is sent
// for visitors who never sign in.

const STORAGE_KEY = "cutroom-first-touch";
const SESSION_KEY = "cutroom-activity-touched";

export type FirstTouch = {
  ref?: string;
  utmSource?: string;
  utmMedium?: string;
  utmCampaign?: string;
  referrer?: string;
  landingPath?: string;
  firstVisitAt?: number;
};

function clean(value: string | null, max = 100): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed.slice(0, max) : undefined;
}

/** The first touch for a URL and referrer. Exported for tests. */
export function firstTouchFrom(href: string, referrer: string, now: number): FirstTouch {
  const url = new URL(href);
  const reviewRoute = /^\/(share|watch)\/[^/]+\/?$/.exec(url.pathname)?.[1];
  let externalReferrer: string | undefined;
  if (referrer) {
    try {
      const ref = new URL(referrer);
      // Only other sites: moving between our own pages isn't a source.
      if (ref.host !== url.host) externalReferrer = `${ref.host}${ref.pathname}`.slice(0, 300);
    } catch {
      externalReferrer = undefined;
    }
  }
  return {
    ref: clean(url.searchParams.get("ref")) ?? (reviewRoute ? `${reviewRoute}-link` : undefined),
    utmSource: clean(url.searchParams.get("utm_source")),
    utmMedium: clean(url.searchParams.get("utm_medium")),
    utmCampaign: clean(url.searchParams.get("utm_campaign")),
    referrer: externalReferrer,
    landingPath: reviewRoute ? `/${reviewRoute}` : url.pathname.slice(0, 300),
    firstVisitAt: now,
  };
}

/** Saves the first touch on a visitor's first page view; later visits keep it. */
export function captureFirstTouch() {
  try {
    if (localStorage.getItem(STORAGE_KEY)) return;
    // The dashboard and auth pages aren't where anyone comes from.
    if (/^\/(dashboard|sign-in|sign-up|desktop\/link)/.test(window.location.pathname)) return;
    const touch = firstTouchFrom(window.location.href, document.referrer, Date.now());
    localStorage.setItem(STORAGE_KEY, JSON.stringify(touch));
  } catch {
    // Storage blocked (private mode): the source just isn't recorded.
  }
}

export function readFirstTouch(): FirstTouch | undefined {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return undefined;
    const parsed = JSON.parse(raw) as FirstTouch;
    return typeof parsed === "object" && parsed !== null ? parsed : undefined;
  } catch {
    return undefined;
  }
}

/** True once per browser session, so the dashboard reports activity at most that often. */
export function shouldReportActivity(): boolean {
  try {
    if (sessionStorage.getItem(SESSION_KEY)) return false;
    sessionStorage.setItem(SESSION_KEY, "1");
    return true;
  } catch {
    return true;
  }
}

export function deviceKind(userAgent: string): "mobile" | "desktop" {
  return /Mobi|Android|iPhone|iPad|iPod/i.test(userAgent) ? "mobile" : "desktop";
}
