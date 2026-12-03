import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { NextConfig } from "next";

// The self-hosted Docker image (deploy/selfhost/Dockerfile) sets LSR_STANDALONE=1: Next copies just
// the files the server needs into .next/standalone, and the image renders slides with the system's
// Chromium instead of @sparticuz/chromium, so that binary isn't traced in
const STANDALONE = process.env.LSR_STANDALONE === "1"

const CHROMIUM_BINARY = STANDALONE ? [] : ["./node_modules/@sparticuz/chromium/bin/**", "../../node_modules/.pnpm/@sparticuz+chromium@*/node_modules/@sparticuz/chromium/bin/**"]
// Room files (G5) and documents (T6): src/server/jack/files/extract.ts imports the worker statically,
// which file tracing follows; listed here too so a later change to a dynamic import can't quietly drop it
const PDF_WORKER = ["./node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs", "../../node_modules/.pnpm/pdfjs-dist@*/node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs"]
// sharp's native binary loads libvips through the link next to it (rpath $ORIGIN/../../sharp-libvips-
// linux-x64/lib). File tracing keeps that link but not the files it points to, so sharp failed on Vercel
// with "libvips-cpp.so…: cannot open shared object file". This adds them at pnpm's real path, for the
// libvips the installed sharp names (Next has an older sharp with its own). Not under the link: Vercel
// rejects files in a symlinked directory. One copy is about 19 MB, and the room page has to stay under
// Vercel's 250 MB
const SHARP = JSON.parse(readFileSync("./node_modules/sharp/package.json", "utf8")) as { optionalDependencies: Record<string, string> }
const LIBVIPS = [`../../node_modules/.pnpm/@img+sharp-libvips-linux-x64@${SHARP.optionalDependencies["@img/sharp-libvips-linux-x64"]}/node_modules/@img/sharp-libvips-linux-x64/lib/**`]

const nextConfig: NextConfig = {
  ...(STANDALONE ? { output: "standalone" as const, outputFileTracingRoot: resolve(process.cwd(), "../..") } : {}),
  // Jack renders slides in headless Chromium (src/server/jack/decks/renderer.ts). The Chromium build
  // finds its binary next to its own files, so neither package can be bundled, and the binary has to
  // be traced into the functions that render: the room page (Jack's reply loop runs there, in the
  // actions it posts to, and proposals applied there), the deck page (Publish to Instagram and Add to
  // gallery render slides a deck hasn't rendered yet), the deck image and export routes, render-check,
  // and the hand-off route that runs scheduled Jack replies. pnpm links the package from node_modules/.pnpm and the code runs
  // from there, so the binary is included at that real path as well as through the link.
  // pdfjs-dist (text from PDFs Jack reads) loads its worker file from next to its own build at runtime;
  // bundled, it can't find it ("Setting up fake worker failed"), so it stays a plain Node package too.
  // That alone doesn't get the worker onto Vercel: file tracing only follows legacy/build/pdf.mjs. The
  // code that reads PDFs must import "pdfjs-dist/legacy/build/pdf.worker.mjs" statically and set
  // globalThis.pdfjsWorker to it (pdfjs checks that before loading the file), or the worker has to be
  // added to outputFileTracingIncludes for the routes that read PDFs.
  serverExternalPackages: ["@sparticuz/chromium", "puppeteer-core", "pdfjs-dist"],
  // Only those routes: a route the binary reaches grows by about 70 MB, Vercel splits big routes into
  // more functions, and the Hobby plan takes at most 12 functions per deployment (with these on every
  // /admin/jack and /api/admin/jack route, previews failed with "No more than 12 Serverless Functions").
  // Keys match the route path anywhere in it ("/app/admin/jack/[roomId]"), so brackets are escaped.
  // libvips goes where sharp runs (src/server/jack/sharp.ts loads it on first use): photo copies when a
  // room file is registered, and gallery adds and Instagram publishing, applied from the room, the deck
  // page or Proposals, or run by a job. Not the reply route: Jack's replies never run sharp, and with
  // Chromium it's already near the 250 MB limit.
  outputFileTracingIncludes: {
    "/admin/jack/\\[roomId\\]": [...CHROMIUM_BINARY, ...LIBVIPS],
    "/admin/jack/decks/\\[deckId\\]": [...CHROMIUM_BINARY, ...LIBVIPS],
    "/admin/jack/proposals": LIBVIPS,
    "/api/admin/jack/decks/**": CHROMIUM_BINARY,
    "/api/admin/jack/render-check": CHROMIUM_BINARY,
    "/api/admin/jack/run": [...CHROMIUM_BINARY, ...PDF_WORKER],
    "/api/admin/jack/files/**": [...PDF_WORKER, ...LIBVIPS],
    "/api/cron/tick": [...PDF_WORKER, ...LIBVIPS],
  },
  images: {
    remotePatterns: [
      { protocol: "https", hostname: "res.cloudinary.com" },
      { protocol: "https", hostname: "www.longhornsimracing.org" },
      { protocol: "https", hostname: "lh3.googleusercontent.com" },
      { protocol: "https", hostname: "cdn.shopify.com" },
    ],
  },
  async redirects() {
    return [
      { source: "/series/:slug", destination: "/lone-star-cup", permanent: true },
    ];
  },
}

export default nextConfig;
