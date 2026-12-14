import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { cloudflare } from "@cloudflare/vite-plugin";

// The Cloudflare Vite plugin runs the Worker and the D1 binding locally, so
// development matches production. The built Worker also serves the client
// assets, all on one origin.
export default defineConfig({
  plugins: [react(), cloudflare()],
  server: {
    port: 3000,
    host: true,
  },
  preview: {
    port: 3000,
    host: true,
  },
});
