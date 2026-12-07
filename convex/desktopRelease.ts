// The desktop app's newest release, for the /desktop page.
//
// nginx puts this line into the prerendered page at request time (an SSI
// include, docker/nginx.conf) and caches it for a few minutes, so a new
// release shows on the page without redeploying the site. The page's own
// browser fetch of the same data stays as the fallback.

import { httpAction } from "./_generated/server";

const RELEASES_URL = "https://api.github.com/repos/highercomve/lawn/releases/latest";
const TAG_PREFIX = "desktop-v";
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "Version 0.2.0 · Dec 7, 2026", or null when the tag isn't a desktop release. */
export function releaseLine(tag: unknown, publishedAt: unknown): string | null {
  if (typeof tag !== "string" || !tag.startsWith(TAG_PREFIX)) return null;
  const version = tag.slice(TAG_PREFIX.length);
  if (!/^\d+\.\d+\.\d+$/.test(version)) return null;
  const date = typeof publishedAt === "string" ? new Date(publishedAt) : null;
  const when =
    date && !Number.isNaN(date.getTime())
      ? ` · ${MONTHS[date.getUTCMonth()]} ${date.getUTCDate()}, ${date.getUTCFullYear()}`
      : "";
  return `Version ${version}${when}`;
}

/**
 * GET /desktop/latest-release: the line as plain text. When GitHub can't be
 * reached it answers 503 with no body: nginx then keeps serving the last line
 * it cached, or the page shows its own fallback. Only the validated version
 * and a formatted date reach the page, so the text is safe to include as HTML.
 */
export const latestRelease = httpAction(async () => {
  let line = "";
  try {
    const response = await fetch(RELEASES_URL, {
      headers: { Accept: "application/vnd.github+json", "User-Agent": "cutroom-site" },
    });
    if (response.ok) {
      const data = (await response.json()) as { tag_name?: unknown; published_at?: unknown };
      line = releaseLine(data.tag_name, data.published_at) ?? "";
    } else {
      console.warn("GitHub releases answered", response.status);
    }
  } catch (error) {
    console.warn("GitHub releases unreachable", error instanceof Error ? error.message : error);
  }
  return new Response(line, {
    status: line ? 200 : 503,
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      // nginx caches it; a short max-age keeps any other cache honest too.
      "Cache-Control": line ? "public, max-age=300" : "no-store",
    },
  });
});
