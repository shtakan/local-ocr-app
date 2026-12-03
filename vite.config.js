import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

// В ESM-конфиге нет __dirname: корень проекта вычисляем из import.meta.url.
const projectRoot = path.resolve(fileURLToPath(new URL(".", import.meta.url)));

// Tauri ждёт фронтенд на фиксированном порту.
export default defineConfig({
  clearScreen: false,
  server: {
    // Vite 8 блокирует только настоящие 8.3-имена Windows (например, PROGRA~1),
    // а не любой символ "~" в пути. Поэтому strict включён всегда, а разрешён
    // только каталог проекта — даже если проект лежит в папке вроде ~AI~.
    fs: {
      strict: true,
      allow: [projectRoot],
    },
    // host обязан совпадать с devUrl в tauri.conf.json и с connect-src CSP:
    // HMR-клиент открывает WebSocket на тот же хост и порт.
    host: "127.0.0.1",
    port: 1420,
    strictPort: true,
    hmr: {
      protocol: "ws",
      host: "127.0.0.1",
    },
    watch: {
      ignored: ["**/src-tauri/**"],
    },
  },
});
