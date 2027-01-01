import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

// The address of a review page is the reviewer's key, and the page can approve. Both
// ways to host the app have to keep it out of caches, other sites and frames.
const HEADERS = {
  "Cache-Control": "no-store",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "Content-Security-Policy": "frame-ancestors 'none'; object-src 'none'; base-uri 'none'",
};
const read = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");

test("Vercel protects the review and share pages", () => {
  const { routes } = JSON.parse(read("vercel.json")) as {
    routes: { src?: string; headers?: object; continue?: boolean }[];
  };
  // First, and going on, so that whatever serves the page afterwards has them.
  const [first] = routes;
  // Vercel, like the router, takes an address in any case.
  for (const path of ["/review/abc", "/share/abc", "/Review/abc"]) {
    assert.match(path, new RegExp(`^${first.src}$`, "i"));
  }
  assert.doesNotMatch("/dashboard/share/abc", new RegExp(`^${first.src}$`));
  assert.equal(first.continue, true);
  assert.deepEqual(first.headers, HEADERS);
});

test("nginx protects the review and share pages", () => {
  const block = /location ~\* \^\/\(review\|share\)\/ \{([^}]*)\}/.exec(
    read("docker/nginx.conf"),
  )![1];
  for (const [name, value] of Object.entries(HEADERS)) {
    assert.ok(block.includes(`add_header ${name} "${value}";`), name);
  }
});
