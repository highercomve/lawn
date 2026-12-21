import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import viteReact from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import tsconfigPaths from "vite-tsconfig-paths";

export default defineConfig({
  // pragmatic-drag-and-drop ships ESM subpath dirs that Node's SSR resolver
  // can't import (ERR_UNSUPPORTED_DIR_IMPORT); bundle it into the SSR build.
  ssr: {
    noExternal: ["@atlaskit/pragmatic-drag-and-drop"],
  },
  // The build prerenders pages by fetching them from a preview server. Bind it
  // to an explicit IPv4 address: inside Docker builds "localhost" can resolve
  // to an address the server isn't listening on, and every fetch is refused.
  preview: {
    host: "127.0.0.1",
  },
  plugins: [
    tsconfigPaths({
      projects: ["./tsconfig.json"],
    }),
    tanstackStart({
      srcDirectory: "app",
      spa: {
        enabled: true,
        maskPath: "/mono",
        prerender: {
          outputPath: "/_shell",
          crawlLinks: false,
        },
      },
      prerender: {
        enabled: true,
        autoStaticPathsDiscovery: false,
        crawlLinks: false,
      },
      pages: [
        { path: "/" },
        { path: "/es" },
        { path: "/compare/frameio" },
        { path: "/compare/wipster" },
        { path: "/compare/vimeo-review" },
        { path: "/for/video-editors" },
        { path: "/for/agencies" },
        { path: "/pricing" },
        { path: "/tools/frameio-cost-calculator" },
        { path: "/desktop" },
        { path: "/privacy" },
        { path: "/tools/video-revision-rounds" },
        { path: "/templates/video-client-feedback-email" },
        { path: "/guides/send-video-to-client-for-review" },
        { path: "/guides/video-approval-workflow" },
        { path: "/guides/frameio-alternative-davinci-resolve" },
      ],
    }),
    viteReact(),
  ],
});
