import fs from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import type { Plugin, ResolvedConfig } from "vite";
import { defineConfig } from "vitest/config";

type ConnectMiddleware = (
  req: IncomingMessage,
  res: ServerResponse,
  next: () => void,
) => void;

const FRONTEND_DIR = fileURLToPath(new URL(".", import.meta.url));

function contentTypeForVadAsset(fileName: string): string {
  if (fileName.endsWith(".wasm")) {
    return "application/wasm";
  }
  if (fileName.endsWith(".js") || fileName.endsWith(".mjs")) {
    return "text/javascript; charset=utf-8";
  }
  return "application/octet-stream";
}

function buildVadAssetAllowlist(frontendRoot: string): Map<string, string> {
  const allowlist = new Map<string, string>();
  const vadDistDir = path.join(
    frontendRoot,
    "node_modules",
    "@ricky0123",
    "vad-web",
    "dist",
  );
  const vadFiles = [
    "vad.worklet.bundle.min.js",
    "silero_vad_v5.onnx",
    "silero_vad_legacy.onnx",
  ];
  for (const fileName of vadFiles) {
    const fullPath = path.join(vadDistDir, fileName);
    if (fs.existsSync(fullPath)) {
      allowlist.set(fileName, fullPath);
    }
  }

  const ortDistDir = path.join(frontendRoot, "node_modules", "onnxruntime-web", "dist");
  if (fs.existsSync(ortDistDir)) {
    for (const entry of fs.readdirSync(ortDistDir)) {
      if (
        entry.startsWith("ort-wasm") &&
        (entry.endsWith(".wasm") || entry.endsWith(".mjs"))
      ) {
        const fullPath = path.join(ortDistDir, entry);
        if (fs.statSync(fullPath).isFile()) {
          allowlist.set(entry, fullPath);
        }
      }
    }
  }

  return allowlist;
}

function createVadMiddleware(allowlist: Map<string, string>): ConnectMiddleware {
  return (req, res, next) => {
    const rawUrl = req.url ?? "";
    const pathname = rawUrl.split("?", 1)[0] ?? "";
    if (!pathname.startsWith("/vad/")) {
      next();
      return;
    }

    if (req.method !== "GET" && req.method !== "HEAD") {
      res.statusCode = 405;
      res.end("Method Not Allowed");
      return;
    }

    const subPath = pathname.slice("/vad/".length);
    let decodedName: string;
    try {
      decodedName = decodeURIComponent(subPath);
    } catch {
      res.statusCode = 400;
      res.end("Bad Request");
      return;
    }

    const baseName = path.posix.basename(decodedName);
    if (!decodedName || decodedName !== baseName || decodedName.includes("\\")) {
      res.statusCode = 404;
      res.end("Not Found");
      return;
    }

    const filePath = allowlist.get(baseName);
    if (!filePath || !fs.existsSync(filePath)) {
      res.statusCode = 404;
      res.end("Not Found");
      return;
    }

    const stat = fs.statSync(filePath);
    res.statusCode = 200;
    res.setHeader("Content-Type", contentTypeForVadAsset(baseName));
    res.setHeader("Content-Length", String(stat.size));

    if (req.method === "HEAD") {
      res.end();
      return;
    }

    const stream = fs.createReadStream(filePath);
    stream.on("error", () => {
      if (!res.headersSent) {
        res.statusCode = 500;
      }
      res.end();
    });
    stream.pipe(res);
  };
}

export function localVadAssetsPlugin(): Plugin {
  const allowlist = buildVadAssetAllowlist(FRONTEND_DIR);
  const middleware = createVadMiddleware(allowlist);
  let resolvedConfig: ResolvedConfig | null = null;

  return {
    name: "local-vad-assets",
    configResolved(config) {
      resolvedConfig = config;
    },
    configureServer(server) {
      server.middlewares.use(middleware);
    },
    configurePreviewServer(server) {
      server.middlewares.use(middleware);
    },
    closeBundle() {
      if (!resolvedConfig || resolvedConfig.command !== "build") {
        return;
      }
      const targetDir = path.resolve(
        resolvedConfig.root,
        resolvedConfig.build.outDir,
        "vad",
      );
      fs.mkdirSync(targetDir, { recursive: true });
      for (const [fileName, srcPath] of allowlist.entries()) {
        fs.copyFileSync(srcPath, path.join(targetDir, fileName));
      }
    },
  };
}

export default defineConfig({
  plugins: [react(), localVadAssetsPlugin()],
  define: {
    "process.env.IS_PREACT": JSON.stringify("false"),
  },
  server: {
    port: 5173,
    proxy: {
      "/api": {
        target: "http://127.0.0.1:8000",
        changeOrigin: true,
      },
      "/ws": {
        target: "ws://127.0.0.1:8000",
        ws: true,
      },
    },
  },
  test: {
    environment: "jsdom",
    setupFiles: "./src/test/setup.ts",
    globals: true,
  },
});
