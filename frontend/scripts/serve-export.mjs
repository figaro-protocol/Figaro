#!/usr/bin/env node
/**
 * serve-export.mjs — a minimal, leak-free static file server for the Next.js
 * static export (`output: 'export'`).
 *
 * Why not `npx serve`: under the full Playwright suite's sustained,
 * heavily-prefetched request load, `serve` (serve-handler) leaks a file
 * descriptor per aborted request and crashes on macOS's per-process fd cap
 * (`kern.maxfilesperproc` = 10240) with an unhandled EMFILE — taking every
 * subsequent test down with CONNECTION_REFUSED. This server destroys the file
 * ReadStream the moment the response closes (client abort included), so fds are
 * released promptly and a request-level error can never crash the process.
 *
 * Clean-URL resolution covers both Next export shapes (the build uses
 * trailingSlash: true, so the directory form is the live one):
 *   /                → index.html
 *   /s/view          → s/view/index.html    (or s/view.html under the flat shape;
 *   /s/view/         → s/view/index.html     query string is ignored for files)
 *   /_next/static/…  → served verbatim
 *   unknown          → 404.html with status 404
 *
 * Usage: SERVE_DIR=<dir> PORT=<port> node scripts/serve-export.mjs
 *        (or: node scripts/serve-export.mjs <dir> <port>)
 */
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { isProgram } from "../../scripts/run-as-program.mjs";

const MIME = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".txt": "text/plain; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".gif": "image/gif",
    ".webp": "image/webp",
    ".ico": "image/x-icon",
    ".woff": "font/woff",
    ".woff2": "font/woff2",
    ".ttf": "font/ttf",
    ".map": "application/json; charset=utf-8",
    ".xml": "application/xml; charset=utf-8",
    ".wasm": "application/wasm",
};

/**
 * Resolve a request pathname to a file under `root`, or null if none exists.
 * Order: exact file → `.html` → `/index.html`. A path that resolves outside
 * `root` (a `..`, an encoded `%2e%2e`, a sibling directory sharing `root`'s
 * name as a prefix) is never read.
 */
export function resolveFile(root, pathname) {
    const base = path.resolve(root);
    let rel;
    try {
        rel = decodeURIComponent(pathname);
    } catch {
        return null;
    }
    const abs = path.join(base, rel);
    const candidates =
        rel === "/" || rel === ""
            ? [path.join(base, "index.html")]
            : [abs, abs + ".html", path.join(abs, "index.html")];

    for (const c of candidates) {
        // Each candidate is resolved and confined to the root before the disk is read.
        const file = path.resolve(c);
        if (!file.startsWith(base + path.sep)) continue;
        try {
            if (fs.statSync(file).isFile()) return file;
        } catch {
            // not this candidate
        }
    }
    return null;
}

/** The Content-Type a file of the export is served with. */
export function contentTypeOf(file) {
    return MIME[path.extname(file).toLowerCase()] || "application/octet-stream";
}

// Stream a file to the response, releasing the fd on any close/error.
function sendFile(req, res, file, status) {
    res.writeHead(status, { "Content-Type": contentTypeOf(file) });
    const stream = fs.createReadStream(file);
    const cleanup = () => stream.destroy();
    // Client aborted / response finished → drop the fd immediately.
    res.on("close", cleanup);
    stream.on("error", () => {
        cleanup();
        if (!res.headersSent) res.writeHead(500);
        res.end();
    });
    stream.pipe(res);
}

if (isProgram(import.meta.url)) {
    const ROOT = path.resolve(process.argv[2] || process.env.SERVE_DIR || "out");
    const PORT = Number(process.argv[3] || process.env.PORT || 3000);

    const server = http.createServer((req, res) => {
        const pathname = (req.url || "/").split("?")[0];
        const file = resolveFile(ROOT, pathname);
        if (file) {
            sendFile(req, res, file, 200);
            return;
        }
        const notFound = path.join(ROOT, "404.html");
        if (fs.existsSync(notFound)) {
            sendFile(req, res, notFound, 404);
        } else {
            res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
            res.end("Not found");
        }
    });

    // A stray socket/stream error must never take the process down.
    server.on("clientError", (_err, socket) => {
        if (socket.writable) socket.end("HTTP/1.1 400 Bad Request\r\n\r\n");
    });

    server.listen(PORT, () => {
        console.log(`serve-export: hosting ${ROOT} at http://127.0.0.1:${PORT}`);
    });
}
