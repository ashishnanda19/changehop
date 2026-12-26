import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react()],
  // The page is served under a secret path, so it names its files relative to itself.
  base: "./",
  build: {
    outDir: "../../assets/web",
    emptyOutDir: true,
    // Everything is a file of its own: the page's rules allow no data: addresses.
    assetsInlineLimit: 0,
    // The licences of what is bundled go with it.
    license: { fileName: "licenses.md" },
    rollupOptions: { input: ["phone.html"] },
  },
});
