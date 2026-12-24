import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

const page = (p: string) => fileURLToPath(new URL(p, import.meta.url));

export default defineConfig({
  build: { emptyOutDir: true, outDir: "../dist", rollupOptions: { input: { explore: page("web/explore.html"), index: page("web/index.html") } } },
  plugins: [react()],
  root: "web",
});
