// Renders a page frame by frame by calling window.seek(t) and taking screenshots.
// usage: node render.mjs <page.html> <outdir> <seconds> <fps> [width height] [comma-separated times]
import puppeteer from "puppeteer-core";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const [page_, outdir, secs, fps, w = "880", h = "520", single] = process.argv.slice(2);
const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../..");           // repo root, so pages can load /extension/*
const types = { ".html": "text/html", ".png": "image/png", ".js": "text/javascript", ".css": "text/css" };
const server = http.createServer((req, res) => {
  const p = path.join(root, decodeURIComponent(req.url.split("?")[0]));
  if (!p.startsWith(root)) { res.writeHead(403); return res.end(); }
  fs.readFile(p, (err, data) => {
    if (err) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { "content-type": types[path.extname(p)] || "application/octet-stream" });
    res.end(data);
  });
}).listen(0);
const port = server.address().port;

const browser = await puppeteer.launch({
  executablePath: process.env.CHROME_PATH || "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
  headless: true,
  args: ["--hide-scrollbars", "--force-color-profile=srgb"],
});
const page = await browser.newPage();
await page.setViewport({ width: +w, height: +h, deviceScaleFactor: 2 });
page.on("pageerror", e => console.log("pageerror:", e.message));
await page.goto(`http://localhost:${port}/assets/src/${page_}`, { waitUntil: "networkidle0" });
await page.evaluate(() => window.ready);
fs.mkdirSync(outdir, { recursive: true });

const times = single !== undefined
  ? single.split(",").map(Number)
  : Array.from({ length: Math.round(+secs * +fps) }, (_, i) => i / +fps);
let i = 0;
for (const t of times) {
  await page.evaluate(t => window.seek(t), t);
  await page.screenshot({ path: path.join(outdir, `f${String(i++).padStart(4, "0")}.png`) });
}
await browser.close();
server.close();
console.log("frames:", times.length);
