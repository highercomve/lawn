import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";
const path = (relative: string) => fileURLToPath(new URL(relative, import.meta.url));

export default defineConfig({
  root: path("."),
  plugins: [react()],
  resolve: {
    alias: {
      "@convex": path("../../convex"),
      "@": path("../../src"),
      // The pages run without a backend, a router or an account.
      "convex/react": path("./stubs/convex.ts"),
      "@tanstack/react-router": path("./stubs/router.tsx"),
      "@clerk/tanstack-react-start": path("./stubs/clerk.tsx"),
    },
  },
  server: {
    port: 5397,
    strictPort: true,
    fs: { allow: [path("../..")] },
  },
});
