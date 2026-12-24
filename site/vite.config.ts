import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react()],
  // It works at any address, also in a folder such as /changehop/ on GitHub Pages.
  base: "./",
  build: {
    assetsInlineLimit: 0,
    // White cards on the blue page need light-dark() as the browser does it (all of them since 2024).
    cssTarget: ["chrome123", "safari17.5", "firefox120"],
    // The licences of what is bundled go with it.
    license: { fileName: "licenses.md" },
  },
  // Astryx's parts import their own styles, which Node cannot read.
  ssr: { noExternal: true },
});
