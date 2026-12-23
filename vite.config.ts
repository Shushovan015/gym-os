import { defineConfig, type ProxyOptions } from "vite";
import react from "@vitejs/plugin-react";
import path from "path";

// The frontend talks only to the PHP/MariaDB backend under /api.
// For local development, point GYM_PHP_DEV_URL at a running PHP server.
const phpRoutes: Record<string, ProxyOptions> = process.env.GYM_PHP_DEV_URL
  ? { "/api": { target: process.env.GYM_PHP_DEV_URL } }
  : {};

export default defineConfig({
  envPrefix: [],
  build: { sourcemap: false },
  preview: { proxy: { ...phpRoutes } },
  plugins: [react()],
  optimizeDeps: {
    include: ["react-dom", "react-dom/client"],
  },
  server: {
    proxy: {
      ...phpRoutes,
    },
  },
  resolve: {
    alias: {
      "@src": path.resolve(__dirname, "src"),
      "@Redux": path.resolve(__dirname, "src/redux"),
      "@Actions": path.resolve(__dirname, "src/redux/actions"),
      "@Reducers": path.resolve(__dirname, "src/redux/reducers"),
      "@Sagas": path.resolve(__dirname, "src/redux/sagas"),
      "@Services": path.resolve(__dirname, "src/redux/services"),
      "@Pages": path.resolve(__dirname, "src/pages"),
      "@Routes": path.resolve(__dirname, "src/routes"),
    },
  },
});
