#!/usr/bin/env node
// Tiny static server for the viewer (no dependencies).
//
//   node tools/serve.mjs [port] [--no-open] [--no-kill]
//
// The port defaults to 4173 and is freed before listening: an old viewer left
// running from a previous session is the normal case, and EADDRINUSE reads like
// a broken tool. Killing is deliberate and forceful, so `--no-kill` refuses
// instead. Once listening, the scene editor opens in the default browser;
// `--no-open` is for headless use.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';

const DEFAULT_PORT = 4173;

const args = process.argv.slice(2);
const noKill = args.includes('--no-kill') || args.includes('--keep-port');
const noOpen = args.includes('--no-open') || args.includes('--no-browser');
const portArg = args.find((arg) => /^\d+$/.test(arg));
const port = Number.parseInt(portArg || String(DEFAULT_PORT), 10);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  console.error('usage: node tools/serve.mjs [port] [--no-open] [--no-kill]');
  process.exit(2);
}

const root = process.cwd();
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.json': 'application/json',
};

function run(command, argv) {
  const result = spawnSync(command, argv, { encoding: 'utf8' });
  // fuser writes PIDs to stdout and the port label to stderr; keep them on
  // separate lines or the last PID and the label concatenate.
  return `${result.stdout || ''}\n${result.stderr || ''}`;
}

/** PIDs listening on a TCP port, using whichever platform tool is present. */
function listeningPids(targetPort) {
  if (process.platform === 'win32') {
    const rows = run('netstat', ['-ano', '-p', 'tcp']).split(/\r?\n/);
    const pids = [];
    for (const row of rows) {
      if (!/\sLISTENING\s/.test(row)) continue;
      if (!new RegExp(`:${targetPort}\\s`).test(row)) continue;
      const pid = Number.parseInt(row.trim().split(/\s+/).pop(), 10);
      if (Number.isInteger(pid) && pid > 0) pids.push(pid);
    }
    return [...new Set(pids)];
  }

  // lsof is the precise form where it exists (macOS, many Linux installs).
  const lsof = run('lsof', ['-ti', `tcp:${targetPort}`, '-sTCP:LISTEN']);
  const fromLsof = lsof.split(/\s+/).filter((token) => /^\d+$/.test(token)).map(Number);
  if (fromLsof.length) return [...new Set(fromLsof)];

  // fuser is present on this Debian image and prints `PORT/tcp:  PID PID`.
  const fuser = run('fuser', ['-n', 'tcp', String(targetPort)]);
  const pids = [];
  for (const line of fuser.split(/\r?\n/)) {
    const tail = line.includes(':') ? line.slice(line.indexOf(':') + 1) : line;
    for (const token of tail.trim().split(/\s+/)) {
      if (/^\d+$/.test(token)) pids.push(Number(token));
    }
  }
  return [...new Set(pids)];
}

function killPid(pid) {
  if (pid === process.pid || pid <= 1) return false;
  try {
    if (process.platform === 'win32') {
      spawnSync('taskkill', ['/PID', String(pid), '/F'], { stdio: 'ignore' });
    } else {
      process.kill(pid, 'SIGKILL');
    }
    return true;
  } catch (error) {
    if (error.code !== 'ESRCH') {
      console.error(`port ${port}: could not stop PID ${pid} (${error.code || error.message})`);
    }
    return false;
  }
}

function freePort() {
  const pids = listeningPids(port);
  if (!pids.length) return;
  console.log(`port ${port}: stopping ${pids.map((pid) => `PID ${pid}`).join(', ')}`);
  for (const pid of pids) killPid(pid);
  // Give the kernel a moment to release the listening socket before bind.
  const deadline = Date.now() + 1000;
  while (Date.now() < deadline && listeningPids(port).length) {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 40);
  }
}

if (!noKill) freePort();

/** Open a URL through the platform's default browser. */
function openInBrowser(url) {
  const [command, argv] = process.platform === 'win32'
    ? ['cmd', ['/c', 'start', '', url]]
    : process.platform === 'darwin'
      ? ['open', [url]]
      : ['xdg-open', [url]];
  const child = spawn(command, argv, { detached: true, stdio: 'ignore' });
  child.once('error', (error) => {
    console.error(`could not open ${url} (${error.code || error.message})`);
  });
  child.unref();
}

const handler = async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    let path = decodeURIComponent(url.pathname);
    // Serve the site homepage at the root; redirect /app to the scene editor
    // rather than serving app HTML at "/" (relative modules then resolve to
    // the site root and 404).
    if (path === '/') {
      path = '/index.html';
    } else if (path === '/ai-disclosure' || path === '/ai-disclosure/') {
      path = '/ai-disclosure/index.html';
    } else if (path === '/demos' || path === '/demos/') {
      path = '/demos/index.html';
    } else if (path === '/app' || path === '/app/') {
      res.writeHead(302, { location: '/app/scene.html' });
      res.end();
      return;
    }
    if (path === '/demo' || path === '/demo/') {
      res.writeHead(302, { location: '/app/scene.html?demo=slice' });
      res.end();
      return;
    }
    if (path === '/play' || path === '/play/') {
      res.writeHead(302, { location: '/app/scene.html?demo=slice&play=1' });
      res.end();
      return;
    }
    const full = normalize(join(root, path));
    if (!full.startsWith(root)) {
      res.writeHead(403).end('forbidden');
      return;
    }
    const body = await readFile(full);
    res.writeHead(200, {
        'content-type': TYPES[extname(full)] || 'application/octet-stream',
        'cache-control': 'no-store',
      });
    res.end(body);
  } catch {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end('not found');
  }
};

function start(attempt = 0) {
  const server = createServer(handler);
  server.once('error', (error) => {
    if (error.code === 'EADDRINUSE' && !noKill && attempt < 2) {
      freePort();
      setTimeout(() => start(attempt + 1), 150);
      return;
    }
    console.error(`port ${port}: ${error.code || error.message}`);
    if (error.code === 'EADDRINUSE' && noKill) {
      console.error('run without --no-kill to stop the existing process');
    }
    process.exitCode = 1;
  });
  server.listen(port, () => {
    const homeUrl = `http://localhost:${port}/`;
    const sceneUrl = `http://localhost:${port}/app/scene.html`;
    console.log(`Homepage:     ${homeUrl}`);
    console.log(`Demos:        http://localhost:${port}/demos/`);
    console.log(`Scene editor: ${sceneUrl}`);
    console.log(`Slice demo:   http://localhost:${port}/play`);
    console.log(`Part editor:  http://localhost:${port}/app/3d.html`);
    console.log(`2D viewer:    http://localhost:${port}/app/index.html`);
    if (!noOpen) openInBrowser(homeUrl);
  });
}

start();
