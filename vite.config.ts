import { defineConfig, loadEnv, type Plugin, type ProxyOptions } from "vite";
import react from "@vitejs/plugin-react";
import path from "path";

const backupProxy: ProxyOptions = {
  target: `http://127.0.0.1:${process.env.GYM_BACKUP_PORT || 4174}`,
  configure(proxy) {
    proxy.on("proxyReq", (request, incoming) => {
      const origin = incoming.headers.origin;
      if (!origin || origin === `http://${incoming.headers.host}` || origin === `https://${incoming.headers.host}`) {
        request.removeHeader("origin");
      }
    });
  },
};
const backupRoutes = { "/api/backup": backupProxy, "/api/maintenance": backupProxy };
const phpRoutes: Record<string, ProxyOptions> = process.env.GYM_PHP_DEV_URL
  ? { "/api": { target: process.env.GYM_PHP_DEV_URL } }
  : {};

const enforcePhpRuntime: Plugin = {
  name: "php-production-runtime",
  generateBundle(_options, bundle) {
    for (const output of Object.values(bundle)) {
      if (output.type === "chunk" && Object.keys(output.modules).some((id) => /[\\/]@supabase[\\/]/.test(id))) {
        this.error("The PHP production build must not contain the legacy backend SDK.");
      }
    }
  },
};

export default defineConfig(({ mode }) => {
  const php = mode === "php";
  const publicEnv = php ? {} : loadEnv(mode, process.cwd(), "VITE_");
  const legacyUrl = publicEnv.VITE_SUPABASE_URL?.trim() ?? "";
  const legacyKey = publicEnv.VITE_SUPABASE_ANON_KEY?.trim() ?? "";
  if (legacyUrl) {
    let url: URL | undefined;
    try {
      url = new URL(legacyUrl);
    } catch {
      // The check below reports a configuration error without printing the value.
    }
    if (!url || !["https:", "http:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
      throw new Error("VITE_SUPABASE_URL must be a public HTTP(S) base URL.");
    }
  }
  if (legacyKey && !/^sb_publishable_[A-Za-z0-9_-]+$/.test(legacyKey)) {
    let role: unknown;
    try {
      const parts = legacyKey.split(".");
      if (parts.length === 3) role = JSON.parse(Buffer.from(parts[1], "base64url").toString()).role;
    } catch {
      // An unreadable JWT cannot be used as a public legacy key.
    }
    if (role !== "anon") throw new Error("VITE_SUPABASE_ANON_KEY must be a publishable or legacy anon key.");
  }
  return {
    envPrefix: [],
    build: { sourcemap: false },
    define: {
      "import.meta.env.VITE_GYM_BACKEND": JSON.stringify(php ? "php" : (publicEnv.VITE_GYM_BACKEND ?? "")),
      "import.meta.env.VITE_SUPABASE_URL": JSON.stringify(legacyUrl),
      "import.meta.env.VITE_SUPABASE_ANON_KEY": JSON.stringify(legacyKey),
    },
    preview: { proxy: { ...(php ? {} : backupRoutes), ...phpRoutes } },
    plugins: php ? [react(), enforcePhpRuntime] : [react()],
    optimizeDeps: {
      include: ["react-dom", "react-dom/client"],
    },
    server: {
      proxy: {
        ...backupRoutes,
        ...phpRoutes,
      },
    },
    resolve: {
      alias: {
        ...(php ? { "@src/Client/supabase": path.resolve(__dirname, "src/Client/legacyBackendUnavailable.ts") } : {}),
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
  };
});
