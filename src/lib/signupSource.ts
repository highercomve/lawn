// Remembers how a visitor first arrived (?ref=, utm_*, the referring site and
// the first page), so the dashboard can record it when they sign up
// (activation.touch). Kept in localStorage until then. The only thing sent for
// visitors who never sign in is one anonymous channel key on their first visit
// (e.g. "ref:instagram-dm"), counted per day so each channel's visits can be
// compared with its signups. No id, cookie or page history goes with it.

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
  // In any case, as the router takes it: the rest of the address is a key.
  const reviewRoute = /^\/(share|watch|review)\/[^/]+\/?$/i.exec(url.pathname)?.[1].toLowerCase();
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

function keyPart(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9._/-]/g, "-")
    .slice(0, 80);
}

/**
 * The channel a first touch belongs to, as one short key: the ?ref= tag, else
 * utm_source, else the referring site, else "direct" plus the first path
 * segment it landed on. Mirrored by the growth report (daily-report.py), and
 * validated by convex/visits.ts. Exported for tests.
 */
export function channelKey(touch: FirstTouch): string {
  if (touch.ref) return `ref:${keyPart(touch.ref)}`;
  if (touch.utmSource) return `utm:${keyPart(touch.utmSource)}`;
  if (touch.referrer) return `site:${keyPart(touch.referrer.split("/")[0].replace(/^www\./, ""))}`;
  const segment = (touch.landingPath ?? "/").split("/")[1] ?? "";
  return `direct:/${keyPart(segment)}`;
}

/** Counts one first visit for its channel (fire and forget, same origin). */
function reportFirstVisit(touch: FirstTouch) {
  try {
    if (navigator.webdriver || typeof navigator.sendBeacon !== "function") return;
    navigator.sendBeacon("/http/visit", channelKey(touch));
  } catch {
    // Counting visits is best effort.
  }
}

/** Saves the first touch on a visitor's first page view; later visits keep it. */
export function captureFirstTouch() {
  try {
    if (localStorage.getItem(STORAGE_KEY)) return;
    // The dashboard and auth pages aren't where anyone comes from.
    if (/^\/(dashboard|sign-in|sign-up|desktop\/link)/.test(window.location.pathname)) return;
    const touch = firstTouchFrom(window.location.href, document.referrer, Date.now());
    localStorage.setItem(STORAGE_KEY, JSON.stringify(touch));
    reportFirstVisit(touch);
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
