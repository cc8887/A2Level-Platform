'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

const ROOT_DIR = __dirname;

function parseCliArgs(argv) {
  const opts = {
    port: Number(process.env.PORT) || 8080,
    host: process.env.HOST || (process.env.K_SERVICE ? '0.0.0.0' : '127.0.0.1'),
    autoPort: process.env.AUTO_PORT === '1' || process.env.AUTO_PORT === 'true',
    openBrowser: false,
  };
  for (let i = 2; i < argv.length; i++) {
    const arg = argv[i];
    if ((arg === '--port' || arg === '-p') && argv[i + 1]) {
      const parsed = Number(argv[++i]);
      if (Number.isInteger(parsed) && parsed > 0 && parsed < 65536) opts.port = parsed;
    } else if ((arg === '--host' || arg === '-H') && argv[i + 1]) {
      opts.host = argv[++i];
    } else if (arg === '--auto-port') {
      opts.autoPort = true;
    } else if (arg === '--open') {
      opts.openBrowser = true;
    }
  }
  return opts;
}

const CLI = parseCliArgs(process.argv);

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.mp3': 'audio/mpeg',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.wav': 'audio/wav',
  '.ttf': 'font/ttf',
  '.xml': 'application/xml; charset=utf-8',
};

const BLOCKED_PREFIXES = ['/tests', '/docs', '/.git', '/server.js', '/package.json', '/scripts', '/notebooks'];

function safeResolve(urlPath) {
  let pathname;
  try {
    pathname = decodeURIComponent(urlPath.split('?')[0]);
  } catch (_e) {
    return null;
  }
  if (pathname === '/') pathname = '/index.html';
  else if (pathname.endsWith('/')) pathname += 'index.html';
  for (const prefix of BLOCKED_PREFIXES) {
    if (pathname === prefix || pathname.startsWith(prefix + '/')) return null;
  }
  const normalized = path.normalize(pathname).replace(/^(\.\.[/\\])+/, '');
  const fullPath = path.join(ROOT_DIR, normalized);
  if (!fullPath.startsWith(ROOT_DIR)) return null;
  return fullPath;
}

function openUrlInBrowser(url) {
  try {
    if (process.platform === 'win32') {
      spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore' }).unref();
    } else if (process.platform === 'darwin') {
      spawn('open', [url], { detached: true, stdio: 'ignore' }).unref();
    } else {
      spawn('xdg-open', [url], { detached: true, stdio: 'ignore' }).unref();
    }
  } catch (_err) {
    // Non-fatal: user can open URL manually
  }
}

const server = http.createServer((req, res) => {
  if (!req.url) {
    res.writeHead(400);
    res.end('Bad Request');
    return;
  }

  if (req.url === '/healthz') {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: true, service: 'a2level-platform' }));
    return;
  }

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Method Not Allowed');
    return;
  }

  const filePath = safeResolve(req.url);
  if (!filePath) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not Found');
    return;
  }

  fs.stat(filePath, (err, stat) => {
    if (err || !stat.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
      return;
    }

    const ext = path.extname(filePath).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';
    const cacheControl =
      ext === '.html' || ext === '.js' || ext === '.css'
        ? 'public, max-age=60'
        : 'public, max-age=86400';

    const range = req.headers.range;
    if (range && stat.size > 0) {
      const m = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
      if (!m) {
        res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` });
        res.end();
        return;
      }
      const start = m[1] ? Number(m[1]) : 0;
      const end = m[2] ? Math.min(Number(m[2]), stat.size - 1) : stat.size - 1;
      if (start >= stat.size || start > end) {
        res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` });
        res.end();
        return;
      }
      res.writeHead(206, {
        'Content-Type': contentType,
        'Content-Range': `bytes ${start}-${end}/${stat.size}`,
        'Accept-Ranges': 'bytes',
        'Content-Length': end - start + 1,
        'Cache-Control': cacheControl,
        'X-Content-Type-Options': 'nosniff',
      });
      if (req.method === 'HEAD') {
        res.end();
        return;
      }
      const stream = fs.createReadStream(filePath, { start, end });
      stream.on('error', () => {
        if (!res.headersSent) res.writeHead(500);
        res.end();
      });
      stream.pipe(res);
      return;
    }

    res.writeHead(200, {
      'Content-Type': contentType,
      'Content-Length': stat.size,
      'Accept-Ranges': 'bytes',
      'Cache-Control': cacheControl,
      'X-Content-Type-Options': 'nosniff',
    });

    if (req.method === 'HEAD') {
      res.end();
      return;
    }

    const stream = fs.createReadStream(filePath);
    stream.on('error', () => {
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
    stream.pipe(res);
  });
});

let currentPort = CLI.port;
const maxPort = CLI.autoPort ? Math.min(65535, CLI.port + 20) : CLI.port;

server.on('error', (err) => {
  if (err && err.code === 'EADDRINUSE' && currentPort < maxPort) {
    console.warn(`[A2Level] 端口 ${currentPort} 已被占用，自动尝试 ${currentPort + 1} ...`);
    currentPort += 1;
    server.listen(currentPort, CLI.host);
    return;
  }
  console.error(`[A2Level] 服务启动失败:`, err.message || err);
  process.exit(1);
});

server.listen(currentPort, CLI.host, () => {
  const displayHost = CLI.host === '0.0.0.0' ? 'localhost' : CLI.host;
  const localUrl = `http://${displayHost}:${currentPort}`;
  console.log('');
  console.log('============================================================');
  console.log('  A2Level v0.1 · 实时流式造路马里奥本地服务已启动');
  console.log(`  访问地址 : ${localUrl}`);
  console.log(`  健康检查 : ${localUrl}/healthz`);
  console.log('  停止服务 : 按 Ctrl + C');
  console.log('============================================================');
  console.log('');
  if (CLI.openBrowser) {
    openUrlInBrowser(localUrl);
  }
});
