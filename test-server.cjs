const http = require("http");
const fs = require("fs");
const path = require("path");

const types = {
  ".html":"text/html",
  ".js":"text/javascript",
  ".mjs":"text/javascript",
  ".json":"application/json",
  ".css":"text/css",
  ".png":"image/png",
  ".webp":"image/webp"
};

http.createServer((request, response) => {
  let pathname = new URL(request.url, "http://localhost").pathname;
  if (pathname === "/") pathname = "/index.html";
  const file = path.join(process.cwd(), pathname.substring(1));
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
