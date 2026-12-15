import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

const spaPort = Number.parseInt(process.env.BREVIK_SPA_PORT || '4200', 10);
const gatewayHost = process.env.BREVIK_GATEWAY_HOST || '127.0.0.1';
const gatewayPort = Number.parseInt(process.env.BREVIK_GATEWAY_PORT || '8080', 10);
const distRoot = path.resolve(
  process.env.BREVIK_SPA_DIST ||
    path.resolve(import.meta.dirname, '..', '..', 'frontend', 'dist', 'brevik-frontend', 'browser'),
);

if (!Number.isSafeInteger(spaPort) || spaPort < 1024 || spaPort > 65535) {
  throw new Error(`Invalid BREVIK_SPA_PORT: ${process.env.BREVIK_SPA_PORT}`);
}
if (!fs.existsSync(path.join(distRoot, 'index.html'))) {
  throw new Error(`Compiled Angular dist not found at ${distRoot}. Run npm run build first.`);
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.ico': 'image/x-icon',
};

const server = http.createServer((req, res) => {
  const rawUrl = req.url || '/';
  const pathname = rawUrl.split('?')[0];

  if (pathname === '/api' || pathname.startsWith('/api/')) {
    const proxyReq = http.request(
      {
        hostname: gatewayHost,
        port: gatewayPort,
        path: rawUrl,
        method: req.method,
        headers: { ...req.headers, host: `${gatewayHost}:${gatewayPort}` },
        timeout: 20000,
      },
      (upstream) => {
        res.writeHead(upstream.statusCode || 502, upstream.headers);
        upstream.on('close', () => {
          if (!upstream.complete && !res.writableEnded) {
            res.destroy();
          }
        });
        upstream.pipe(res);
      },
    );
    proxyReq.on('timeout', () => proxyReq.destroy(new Error('Gateway proxy timeout')));
    proxyReq.on('error', (err) => {
      if (!res.headersSent) {
        res.writeHead(502, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ success: false, message: `Gateway proxy error: ${err.message}` }));
      } else if (!res.destroyed) {
        res.destroy(err);
      }
    });
    res.on('close', () => {
      if (!res.writableFinished && !proxyReq.destroyed) {
        proxyReq.destroy();
      }
    });
    req.pipe(proxyReq);
    return;
  }

  let decodedPath;
  try {
    decodedPath = decodeURIComponent(pathname);
  } catch {
    res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('Bad Request');
    return;
  }

  const relativePath = decodedPath === '/' ? 'index.html' : decodedPath.replace(/^\/+/, '');
  const resolved = path.resolve(distRoot, relativePath);
  const insideDist = resolved === distRoot || resolved.startsWith(`${distRoot}${path.sep}`);
  const targetFile =
    insideDist && fs.existsSync(resolved) && fs.statSync(resolved).isFile()
      ? resolved
      : path.join(distRoot, 'index.html');

  const ext = path.extname(targetFile).toLowerCase();
  const stream = fs.createReadStream(targetFile);
  res.on('close', () => {
    if (!res.writableFinished && !stream.destroyed) {
      stream.destroy();
    }
  });
  stream.on('open', () => {
    if (!res.headersSent) {
      res.writeHead(200, { 'content-type': MIME[ext] || 'application/octet-stream' });
    }
    stream.pipe(res);
  });
  stream.on('error', () => {
    if (!res.headersSent) {
      res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('Static file read error');
    } else {
      res.destroy();
    }
  });
});

server.listen(spaPort, '127.0.0.1', () => {
  console.log(`BREVIK_QA_SPA_READY port=${spaPort} gateway=${gatewayHost}:${gatewayPort}`);
});

const shutdown = () => server.close(() => process.exit(0));
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
