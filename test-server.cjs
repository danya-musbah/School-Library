const http = require("http");
const fs = require("fs");
const path = require("path");
const { Readable } = require("stream");

const types = {
  ".html":"text/html",
  ".js":"text/javascript",
  ".mjs":"text/javascript",
  ".json":"application/json",
  ".css":"text/css",
  ".png":"image/png",
  ".webp":"image/webp",
  ".svg":"image/svg+xml"
};

const pdfFunction = import("./functions/api/pdf/[bookId].js");

http.createServer(async (request, response) => {
  const url = new URL(request.url, "http://127.0.0.1:4174");
  if (url.pathname.startsWith("/api/pdf/")) {
    try {
      const { onRequestGet } = await pdfFunction;
      const bookId = decodeURIComponent(url.pathname.slice("/api/pdf/".length));
      const result = await onRequestGet({
        request:new Request(url, { method:request.method, headers:request.headers }),
        params:{ bookId }
      });
      response.writeHead(result.status, Object.fromEntries(result.headers));
      if (result.body) Readable.fromWeb(result.body).pipe(response);
      else response.end();
    } catch (error) {
      response.writeHead(500, { "Content-Type":"application/json; charset=utf-8" });
      response.end(JSON.stringify({ error:error.message }));
    }
    return;
  }

  const pathname = url.pathname === "/" ? "/index.html" : decodeURIComponent(url.pathname);
  const file = path.resolve(process.cwd(), `.${pathname}`);
  if (!file.startsWith(`${process.cwd()}${path.sep}`) && file !== path.join(process.cwd(), "index.html")) {
    response.writeHead(403);
    response.end();
    return;
  }
  fs.stat(file, (error, stats) => {
    if (error || !stats.isFile()) {
      response.writeHead(404);
      response.end();
      return;
    }
    response.writeHead(200, {
      "Content-Type": types[path.extname(file)] || "application/octet-stream",
      "Cache-Control":"no-cache"
    });
    fs.createReadStream(file).pipe(response);
  });
}).listen(4174, "127.0.0.1", () => console.log("ready"));
