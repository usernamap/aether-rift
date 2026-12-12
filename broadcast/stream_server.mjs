#!/usr/bin/env node
/**
 * AETHER RIFT v2.0 — Standalone Multi-Platform Broadcast Studio Runner
 *
 * Zero external npm dependencies — pure Node.js 24 stdlib + FFmpeg + Google Chrome:
 * - Static loopback HTTP server for `dist/` (proper MIME types, path traversal guard, `/health`)
 * - Built-in RFC 6455 WebSocket server on `/control` (JSON AI + chat bridge) & `/media` (binary WebM -> FFmpeg stdin)
 * - Auto-launches headless/headed Google Chrome with isolated temp profile cleaned up on exit
 * - Wires YouTube Live Chat + Twitch IRC Chat + Vote Aggregator + Dual-Brain LLM + FFmpeg RTMP/MP4 pipeline
 * - Supports `--no-chrome` OBS Browser Source mode!
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  DEFAULT_STREAM_ENV_PATH,
  VALID_TARGETS,
  isEbmlHeader,
  loadStreamEnv,
  redactText,
  spawnFfmpegPipeline,
} from './ffmpeg_pipeline.mjs';
import {
  createVoteAggregator,
  createYouTubeChatBridge,
  parseChatCommand,
} from './youtube_chat.mjs';
import { createTwitchChatBridge } from './twitch_chat.mjs';
import { createStrategicBrain } from './agent_brain.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const DEFAULT_CHROME_PATH = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

const MIME_TYPES = Object.freeze({
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
});

// ============================================================================
// RFC 6455 Native WebSocket Primitives (Zero External Dependencies)
// ============================================================================

export function computeWebSocketAccept(clientKey) {
  return crypto
    .createHash('sha1')
    .update(`${String(clientKey).trim()}${WS_GUID}`)
    .digest('base64');
}

export function encodeWsFrame(opcode, data = Buffer.alloc(0)) {
  const payload = Buffer.isBuffer(data)
    ? data
    : Buffer.from(typeof data === 'string' ? data : JSON.stringify(data), 'utf8');
  const len = payload.length;

  let header;
  if (len < 126) {
    header = Buffer.allocUnsafe(2);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = len;
  } else if (len <= 0xffff) {
    header = Buffer.allocUnsafe(4);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.allocUnsafe(10);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }

  return Buffer.concat([header, payload]);
}

export function createWsFrameDecoder({
  maxPayloadBytes = 24 * 1024 * 1024,
  onMessage,
  onPing,
  onPong,
  onClose,
  onError,
} = {}) {
  // Chunk-queue + offset avoids O(N^2) Buffer.concat copying on large 4K60 WebM/H.264 frames
  let queue = [];
  let queueOffset = 0;
  let bufferedBytes = 0;
  let fragOpcode = null;
  let fragChunks = [];
  let fragTotalLen = 0;

  function fail(message, closeCode = 1002) {
    queue = [];
    queueOffset = 0;
    bufferedBytes = 0;
    if (typeof onError === 'function') {
      onError(new Error(message), closeCode);
    }
  }

  function peekByte(relIdx) {
    let idx = queueOffset + relIdx;
    for (let i = 0; i < queue.length; i += 1) {
      const c = queue[i];
      if (idx < c.length) return c[idx];
      idx -= c.length;
    }
    return 0;
  }

  function readSlice(byteLen) {
    if (byteLen === 0) return Buffer.alloc(0);
    if (queue.length > 0 && queue[0].length - queueOffset >= byteLen) {
      const out = Buffer.allocUnsafe(byteLen);
      queue[0].copy(out, 0, queueOffset, queueOffset + byteLen);
      queueOffset += byteLen;
      bufferedBytes -= byteLen;
      if (queueOffset >= queue[0].length) {
        queue.shift();
        queueOffset = 0;
      }
      return out;
    }
    const out = Buffer.allocUnsafe(byteLen);
    let written = 0;
    while (written < byteLen && queue.length > 0) {
      const head = queue[0];
      const avail = head.length - queueOffset;
      const take = Math.min(avail, byteLen - written);
      head.copy(out, written, queueOffset, queueOffset + take);
      written += take;
      queueOffset += take;
      bufferedBytes -= take;
      if (queueOffset >= head.length) {
        queue.shift();
        queueOffset = 0;
      }
    }
    return out;
  }

  function skipBytes(byteLen) {
    let rem = byteLen;
    while (rem > 0 && queue.length > 0) {
      const head = queue[0];
      const avail = head.length - queueOffset;
      if (rem >= avail) {
        rem -= avail;
        bufferedBytes -= avail;
        queue.shift();
        queueOffset = 0;
      } else {
        queueOffset += rem;
        bufferedBytes -= rem;
        rem = 0;
      }
    }
  }

  function unmaskFast(payload, m0, m1, m2, m3) {
    const len = payload.length;
    const mask32 = (m0 | (m1 << 8) | (m2 << 16) | (m3 << 24)) >>> 0;
    let i = 0;
    const alignedEnd = len & ~3;
    for (; i < alignedEnd; i += 4) {
      payload.writeUInt32LE((payload.readUInt32LE(i) ^ mask32) >>> 0, i);
    }
    for (; i < len; i += 1) {
      const r = i & 3;
      payload[i] ^= r === 0 ? m0 : r === 1 ? m1 : r === 2 ? m2 : m3;
    }
  }

  function push(chunk) {
    if (!chunk || chunk.length === 0) return;
    const bufChunk = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    queue.push(bufChunk);
    bufferedBytes += bufChunk.length;

    while (bufferedBytes >= 2) {
      const b0 = peekByte(0);
      const b1 = peekByte(1);
      const fin = (b0 & 0x80) !== 0;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let payloadLen = b1 & 0x7f;
      let headerLen = 2;

      if (payloadLen === 126) {
        if (bufferedBytes < 4) return;
        payloadLen = (peekByte(2) << 8) | peekByte(3);
        headerLen = 4;
      } else if (payloadLen === 127) {
        if (bufferedBytes < 10) return;
        let bigLen = 0n;
        for (let k = 2; k < 10; k += 1) {
          bigLen = (bigLen << 8n) | BigInt(peekByte(k));
        }
        if (bigLen > BigInt(maxPayloadBytes)) {
          fail(`WebSocket frame exceeds maxPayloadBytes (${maxPayloadBytes})`, 1009);
          return;
        }
        payloadLen = Number(bigLen);
        headerLen = 10;
      }

      if (payloadLen > maxPayloadBytes) {
        fail(`WebSocket frame exceeds maxPayloadBytes (${maxPayloadBytes})`, 1009);
        return;
      }

      const maskBytes = masked ? 4 : 0;
      const frameEnd = headerLen + maskBytes + payloadLen;
      if (bufferedBytes < frameEnd) return;

      skipBytes(headerLen);
      let m0 = 0;
      let m1 = 0;
      let m2 = 0;
      let m3 = 0;
      if (masked) {
        const maskBuf = readSlice(4);
        m0 = maskBuf[0];
        m1 = maskBuf[1];
        m2 = maskBuf[2];
        m3 = maskBuf[3];
      }
      const payload = readSlice(payloadLen);
      if (masked && payloadLen > 0) {
        unmaskFast(payload, m0, m1, m2, m3);
      }

      // Control frames (Close 0x8, Ping 0x9, Pong 0xA)
      if (opcode === 0x8) {
        const code = payload.length >= 2 ? payload.readUInt16BE(0) : 1000;
        const reason = payload.length > 2 ? payload.subarray(2).toString('utf8') : '';
        if (typeof onClose === 'function') onClose(code, reason);
        return;
      }
      if (opcode === 0x9) {
        if (typeof onPing === 'function') onPing(payload);
        continue;
      }
      if (opcode === 0xA) {
        if (typeof onPong === 'function') onPong(payload);
        continue;
      }

      // Data frames (Text 0x1, Binary 0x2, Continuation 0x0)
      if (opcode === 0x1 || opcode === 0x2) {
        if (fin) {
          if (typeof onMessage === 'function') onMessage(opcode, payload);
        } else {
          fragOpcode = opcode;
          fragChunks = [payload];
          fragTotalLen = payload.length;
        }
      } else if (opcode === 0x0) {
        if (fragOpcode === null) {
          fail('Unexpected WebSocket continuation frame', 1002);
          return;
        }
        fragTotalLen += payload.length;
        if (fragTotalLen > maxPayloadBytes) {
          fragOpcode = null;
          fragChunks = [];
          fragTotalLen = 0;
          fail(`Fragmented WebSocket message exceeds maxPayloadBytes (${maxPayloadBytes})`, 1009);
          return;
        }
        fragChunks.push(payload);
        if (fin) {
          const fullPayload = Buffer.concat(fragChunks, fragTotalLen);
          const completedOpcode = fragOpcode;
          fragOpcode = null;
          fragChunks = [];
          fragTotalLen = 0;
          if (typeof onMessage === 'function') onMessage(completedOpcode, fullPayload);
        }
      } else {
        fail(`Unsupported WebSocket opcode 0x${opcode.toString(16)}`, 1002);
        return;
      }
    }
  }

  return { push };
}

function attachWebSocketClient(socket, head, { maxPayloadBytes, onMessage, onClose }) {
  let closed = false;

  const sendFrame = (opcode, data) => {
    if (closed || socket.destroyed || !socket.writable) return false;
    try {
      socket.write(encodeWsFrame(opcode, data));
      return true;
    } catch {
      return false;
    }
  };

  const close = (code = 1000, reason = '') => {
    if (closed) return;
    closed = true;
    try {
      const reasonBuf = Buffer.from(String(reason).slice(0, 120), 'utf8');
      const payload = Buffer.allocUnsafe(2 + reasonBuf.length);
      payload.writeUInt16BE(code, 0);
      reasonBuf.copy(payload, 2);
      if (!socket.destroyed && socket.writable) {
        socket.write(encodeWsFrame(0x8, payload));
      }
    } catch {
      // Ignore close write errors
    }
    try {
      socket.end();
    } catch {
      // Ignore
    }
    if (typeof onClose === 'function') onClose(code, reason);
  };

  const decoder = createWsFrameDecoder({
    maxPayloadBytes,
    onMessage: (opcode, payload) => {
      if (typeof onMessage === 'function') onMessage(opcode, payload);
    },
    onPing: (payload) => sendFrame(0xA, payload),
    onPong: () => {},
    onClose: (code, reason) => close(code, reason),
    onError: (_err, code) => close(code || 1002, 'Protocol error'),
  });

  socket.on('data', (chunk) => {
    if (!closed) decoder.push(chunk);
  });
  socket.on('error', () => close(1006, 'Socket error'));
  socket.on('close', () => {
    if (!closed) {
      closed = true;
      if (typeof onClose === 'function') onClose(1006, 'Closed');
    }
  });

  if (head && head.length > 0) {
    queueMicrotask(() => {
      if (!closed) decoder.push(head);
    });
  }

  return {
    sendJson: (obj) => sendFrame(0x1, JSON.stringify(obj)),
    sendText: (text) => sendFrame(0x1, String(text)),
    sendBinary: (buf) => sendFrame(0x2, buf),
    close,
  };
}

// ============================================================================
// CLI Argument Parser
// ============================================================================

function normalizeResolutionArg(raw) {
  const clean = String(raw || '').trim().toLowerCase();
  if (clean === '4k' || clean === 'uhd' || clean === '2160p') return '3840x2160';
  if (clean === '1440p' || clean === '2k' || clean === 'qhd') return '2560x1440';
  if (clean === '1080p' || clean === 'fhd') return '1920x1080';
  if (clean === '720p' || clean === 'hd') return '1280x720';
  return String(raw || '1280x720').trim();
}

export function parseCliArgs(argv) {
  const opts = {
    target: 'local',
    out: '/tmp/aether-rift-preview.mp4',
    duration: null,
    brain: null,
    model: null,
    resolution: '1280x720',
    twitchResolution: '1920x1080',
    twitchBitrate: '6000k',
    fps: 60,
    bitrate: null,
    audioBitrate: '160k',
    port: 8795,
    url: null,
    noChrome: false,
    headed: false,
    noChat: false,
    silentAudio: false,
    encoder: process.platform === 'darwin' ? 'h264_videotoolbox' : 'libx264',
    help: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = () => argv[i + 1];

    if (arg === '--help' || arg === '-h') {
      opts.help = true;
    } else if (arg === '--target' && next()) {
      opts.target = next().toLowerCase();
      i += 1;
    } else if (arg === '--out' && next()) {
      opts.out = next();
      i += 1;
    } else if (arg === '--duration' && next()) {
      const sec = Number(next());
      if (!Number.isFinite(sec) || sec <= 0) {
        throw new Error(`Invalid --duration "${next()}". Expected positive seconds.`);
      }
      opts.duration = sec;
      i += 1;
    } else if (arg === '--brain' && next()) {
      opts.brain = next().toLowerCase();
      i += 1;
    } else if (arg === '--model' && next()) {
      opts.model = next();
      i += 1;
    } else if (arg === '--resolution' && next()) {
      opts.resolution = normalizeResolutionArg(next());
      i += 1;
    } else if (arg === '--twitch-resolution' && next()) {
      opts.twitchResolution = normalizeResolutionArg(next());
      i += 1;
    } else if (arg === '--twitch-bitrate' && next()) {
      opts.twitchBitrate = next();
      i += 1;
    } else if (arg === '--fps' && next()) {
      opts.fps = Number(next());
      i += 1;
    } else if (arg === '--bitrate' && next()) {
      opts.bitrate = next();
      i += 1;
    } else if (arg === '--audio-bitrate' && next()) {
      opts.audioBitrate = next();
      i += 1;
    } else if (arg === '--port' && next()) {
      opts.port = Number(next());
      i += 1;
    } else if (arg === '--url' && next()) {
      opts.url = next();
      i += 1;
    } else if (arg === '--encoder' && next()) {
      opts.encoder = next();
      i += 1;
    } else if (arg === '--no-chrome') {
      opts.noChrome = true;
    } else if (arg === '--headed') {
      opts.headed = true;
    } else if (arg === '--no-chat') {
      opts.noChat = true;
    } else if (arg === '--silent-audio') {
      opts.silentAudio = true;
    } else {
      throw new Error(`Unknown CLI argument: ${arg}`);
    }
  }

  if (!VALID_TARGETS.includes(opts.target)) {
    throw new Error(`Invalid --target "${opts.target}". Expected: ${VALID_TARGETS.join(' | ')}`);
  }

  return opts;
}

function printHelp() {
  console.log(`
AETHER RIFT v2.0 — Multi-Platform YouTube & Twitch Broadcast Studio Runner

Usage:
  node broadcast/stream_server.mjs [options]

Options:
  --target <mode>        local | youtube | twitch | dual (default: local)
  --out <path.mp4>       Output MP4 path when --target local (default: /tmp/aether-rift-preview.mp4)
  --duration <seconds>   Optional auto-stop duration (omit for 24/7 marathon stream)
  --brain <mode>         heuristic | codex | ollama (default: heuristic or AETHER_BRAIN_MODE)
  --model <name>         Model override for codex/ollama
  --resolution <WxH>     1280x720 | 1920x1080 (default: 1280x720)
  --fps <n>              Capture & encode FPS (default: 60)
  --bitrate <rate>       Video bitrate (default: 4500k @ 720p, 6000k @ 1080p)
  --encoder <codec>      libx264 | h264_videotoolbox (default: libx264)
  --port <n>             Loopback HTTP/WS studio port (default: 8795)
  --url <url>            Optional external game URL (e.g. GitHub Pages URL)
  --no-chrome            OBS Browser Source mode (serve UI + LLM + chat bridge without Chrome/FFmpeg)
  --headed               Launch visible Chrome instead of --headless=new
  --no-chat              Disable YouTube/Twitch chat bridges even when credentials exist
  --silent-audio         Force synthetic silent 48kHz stereo track in FFmpeg
  -h, --help             Show this help message
`.trim());
}

// ============================================================================
// Broadcast Studio Server & Orchestrator
// ============================================================================

function isLoopbackAddress(remoteAddress) {
  if (!remoteAddress) return true;
  return (
    remoteAddress === '127.0.0.1' ||
    remoteAddress === '::1' ||
    remoteAddress === '::ffff:127.0.0.1'
  );
}

function buildBroadcastPageUrl(baseOrigin, customUrl, port, fps, resolution, noChrome) {
  const targetUrl = new URL(customUrl || `${baseOrigin}/`);
  targetUrl.searchParams.set('broadcast', '1');
  targetUrl.searchParams.set('agent', '1');
  targetUrl.searchParams.set('bridge', `ws://127.0.0.1:${port}/control`);
  targetUrl.searchParams.set('resolution', resolution);
  if (!noChrome) {
    targetUrl.searchParams.set('capture', '1');
    targetUrl.searchParams.set('local_mute', '1');
    targetUrl.searchParams.set('media', `ws://127.0.0.1:${port}/media`);
    targetUrl.searchParams.set('fps', String(fps));
  }
  return targetUrl.toString();
}

export async function startBroadcastStudio(options = {}) {
  const { env, envPath, loadedFromFile, insecurePermissions } = loadStreamEnv(
    options.envPath || DEFAULT_STREAM_ENV_PATH,
  );

  const secrets = [
    env.YOUTUBE_STREAM_KEY,
    env.TWITCH_STREAM_KEY,
    env.YOUTUBE_CLIENT_SECRET,
    env.YOUTUBE_REFRESH_TOKEN,
    env.TWITCH_OAUTH_TOKEN,
  ].filter(Boolean);

  const log = (msg) => {
    const ts = new Date().toISOString().slice(11, 19);
    console.log(`[${ts}] ${redactText(String(msg), secrets)}`);
  };

  if (insecurePermissions) {
    log(`[WARN] ${envPath} has permissive mode; run \`chmod 600 ${envPath}\` (INV-POSIX-0600).`);
  }

  const target = options.target || 'local';
  const brainMode = options.brain || env.AETHER_BRAIN_MODE || 'heuristic';
  const resolution = normalizeResolutionArg(options.resolution || '1280x720');
  const twitchResolution = normalizeResolutionArg(options.twitchResolution || '1920x1080');
  const twitchBitrate = options.twitchBitrate || '6000k';
  const fps = Number(options.fps) || 60;
  const [winWidth, winHeight] = resolution.split('x').map((n) => Number(n) || 720);
  const serveDir = fs.existsSync(path.join(ROOT_DIR, 'dist', 'index.html'))
    ? path.join(ROOT_DIR, 'dist')
    : ROOT_DIR;

  // Validate stream keys upfront for live RTMP targets (unless --no-chrome OBS mode)
  if (!options.noChrome) {
    if ((target === 'youtube' || target === 'dual') && !env.YOUTUBE_STREAM_KEY) {
      throw new Error(
        `Missing YOUTUBE_STREAM_KEY. Run \`npm run auth:setup\` and add it to ${envPath}.`,
      );
    }
    if ((target === 'twitch' || target === 'dual') && !env.TWITCH_STREAM_KEY) {
      throw new Error(
        `Missing TWITCH_STREAM_KEY. Run \`npm run auth:setup\` and add it to ${envPath}.`,
      );
    }
  }

  const voteAggregator = createVoteAggregator();
  const brain = createStrategicBrain({
    mode: brainMode,
    model: options.model || env.AETHER_CODEX_MODEL || 'gpt-6.2-sol',
    ollamaModel: options.model || env.AETHER_OLLAMA_MODEL || 'llama3.2',
    timeoutMs: 3500,
    onLog: log,
  });

  const controlClients = new Set();
  const mediaClients = new Set();
  const replacedPipelines = new WeakSet();
  let ffmpegPipeline = null;
  let ffmpegRestarts = 0;
  let recyclingPromise = null;
  let pendingMediaChunks = [];
  let pendingMediaBytes = 0;
  const MAX_PENDING_MEDIA_BYTES = 48 * 1024 * 1024;
  let chromeProc = null;
  let chromeAlive = false;
  let chromeRestarts = 0;
  let chromeProfileDir = '';
  let durationTimer = null;
  let watchdogTimer = null;
  let shuttingDown = false;
  let mediaBytesReceived = 0;
  let mediaChunksReceived = 0;
  let lastMediaChunkAt = 0;
  let negotiatedMedia = {
    codec: 'auto',
    mimeType: '',
    width: winWidth,
    height: winHeight,
    fps,
    videoBitsPerSecond: 0,
  };
  let lastSnapshot = null;
  let lastSnapshotAt = 0;
  let runsCompleted = 0;
  let deciding = false;
  let lastDecisionAt = 0;
  let lastChoiceSignature = '';
  let lastBossName = '';
  const startedAt = Date.now();

  let youtubeChat = null;
  let twitchChat = null;

  function broadcastControl(payload) {
    for (const client of controlClients) {
      client.sendJson(payload);
    }
  }

  function relayChatReply(replyText) {
    if (!replyText) return;
    if (youtubeChat) {
      void youtubeChat.sendChat(replyText);
    }
    if (twitchChat) {
      twitchChat.sendChat(replyText);
    }
  }

  function ensureFfmpegStarted() {
    if (options.noChrome || shuttingDown) return null;
    if (ffmpegPipeline && !ffmpegPipeline.getStats().closed) return ffmpegPipeline;
    const detectedCodec = negotiatedMedia.codec || 'auto';
    let spawnedPipe = null;
    spawnedPipe = spawnFfmpegPipeline({
      target,
      outFile: options.out,
      youtubeKey: env.YOUTUBE_STREAM_KEY || '',
      twitchKey: env.TWITCH_STREAM_KEY || '',
      youtubeRtmpBase: env.YOUTUBE_RTMP_URL || undefined,
      resolution,
      twitchResolution,
      twitchBitrate,
      fps,
      bitrate: options.bitrate || undefined,
      audioBitrate: options.audioBitrate || '160k',
      inputFormat: 'webm',
      inputCodec: detectedCodec,
      fallbackSilentAudio: Boolean(options.silentAudio),
      encoder: options.encoder || (process.platform === 'darwin' ? 'h264_videotoolbox' : 'libx264'),
      ffmpegPath: env.FFMPEG_PATH || undefined,
      onLog: (line) => log(`[ffmpeg] ${line}`),
      onExit: ({ code, signal }) => {
        if (shuttingDown || (spawnedPipe && replacedPipelines.has(spawnedPipe))) return;
        log(`[watchdog] FFmpeg exited unexpectedly (code=${code}, signal=${signal}); requesting fresh capture header & restart...`);
        if (ffmpegPipeline === spawnedPipe) {
          ffmpegPipeline = null;
        }
        ffmpegRestarts += 1;
        broadcastControl({ type: 'restart_capture', reason: 'ffmpeg_restarted' });
      },
    });
    ffmpegPipeline = spawnedPipe;
    log(`[ffmpeg] Pipeline started (${target}, inputCodec=${detectedCodec}, res=${resolution}): ${ffmpegPipeline.binary} ${ffmpegPipeline.args.join(' ')}`);
    return ffmpegPipeline;
  }

  function recycleFfmpegPipeline(reason = 'media_session_reset') {
    if (!ffmpegPipeline) return null;
    const stale = ffmpegPipeline;
    ffmpegPipeline = null;
    replacedPipelines.add(stale);
    log(`[ffmpeg] Recycling pipeline cleanly (${reason}) so next WebM session starts at DTS=0...`);
    const p = stale
      .stop(2000)
      .catch(() => null)
      .finally(() => {
        if (recyclingPromise === p) {
          recyclingPromise = null;
          if (!shuttingDown && pendingMediaChunks.length > 0) {
            const queued = pendingMediaChunks;
            pendingMediaChunks = [];
            pendingMediaBytes = 0;
            const fresh = ensureFfmpegStarted();
            if (fresh) {
              for (const chunk of queued) {
                fresh.writeChunk(chunk);
              }
            }
          }
        }
      });
    recyclingPromise = p;
    return p;
  }

  function enqueueMediaChunk(buf) {
    if (shuttingDown || !buf || buf.length === 0) return;
    // Never pipe a brand-new WebM/EBML stream (DTS=0) into an already-used FFmpeg stdin
    if (
      ffmpegPipeline &&
      !ffmpegPipeline.getStats().closed &&
      ffmpegPipeline.getStats().chunksWritten > 0 &&
      isEbmlHeader(buf)
    ) {
      pendingMediaChunks = [buf];
      pendingMediaBytes = buf.length;
      recycleFfmpegPipeline('new_ebml_header_detected');
      return;
    }
    if (recyclingPromise) {
      if (isEbmlHeader(buf)) {
        pendingMediaChunks = [buf];
        pendingMediaBytes = buf.length;
        return;
      }
      if (pendingMediaBytes + buf.length <= MAX_PENDING_MEDIA_BYTES) {
        pendingMediaChunks.push(buf);
        pendingMediaBytes += buf.length;
      }
      return;
    }
    const pipe = ensureFfmpegStarted();
    pipe?.writeChunk(buf);
  }

  async function processSnapshot(snapshot, { forceVoteReeval = false } = {}) {
    if (!snapshot || typeof snapshot !== 'object' || shuttingDown) return;
    lastSnapshot = snapshot;
    lastSnapshotAt = Date.now();
    if (deciding) return;

    const status = String(snapshot.status || 'playing');
    const isChoiceModal = status === 'upgrade_draft' || status === 'anomaly_event';
    const pendingIds = status === 'anomaly_event'
      ? (snapshot.pendingAnomaly?.id || '')
      : (Array.isArray(snapshot.pendingUpgrades)
          ? snapshot.pendingUpgrades.map((u) => u?.id || '').join(',')
          : '');
    const rerollsCount = snapshot.player?.rerolls ?? snapshot.rerolls ?? '';
    const banishesCount = snapshot.player?.banishes ?? snapshot.banishes ?? '';
    const choiceSignature = isChoiceModal
      ? `${status}:${snapshot.wave || 0}:${pendingIds}:${rerollsCount}:${banishesCount}`
      : '';

    const bossName = snapshot.boss?.name || '';
    const bossChanged = Boolean(bossName && bossName !== lastBossName);
    const now = Date.now();

    if (isChoiceModal) {
      if (!forceVoteReeval && choiceSignature && choiceSignature === lastChoiceSignature) {
        return;
      }
    } else {
      lastChoiceSignature = '';
      if (!forceVoteReeval && !bossChanged && now - lastDecisionAt < 5000) {
        return;
      }
    }

    deciding = true;
    try {
      const voteSummary = voteAggregator.getSummary();
      const decision = await brain.decide(snapshot, voteSummary);
      lastDecisionAt = Date.now();
      if (bossChanged) lastBossName = bossName;
      if (isChoiceModal) lastChoiceSignature = choiceSignature;

      broadcastControl({
        type: 'decision',
        source: decision.source,
        latencyMs: decision.latencyMs,
        posture: decision.posture,
        action: decision.action,
        kind: decision.action?.kind || null,
        index: decision.action?.index ?? null,
        commentary: decision.commentary,
        reason: decision.reason,
        votes: voteSummary,
      });

      if (decision.chatReply) {
        relayChatReply(decision.chatReply);
      }
    } catch (err) {
      log(`[brain] Decision error: ${err?.message || String(err)}`);
    } finally {
      deciding = false;
    }
  }

  function handleIncomingChatMessage(msg) {
    const command = parseChatCommand(msg.text);
    let votes = voteAggregator.getSummary();
    if (command) {
      const recorded = voteAggregator.recordVote({
        platform: msg.platform,
        userId: msg.authorId || msg.author,
        command,
      });
      votes = recorded.summary;
    }

    broadcastControl({
      type: 'chat',
      platform: msg.platform,
      user: msg.author,
      author: msg.author,
      text: msg.text,
      command,
      votes: votes.counts,
      voteSummary: votes,
    });
    broadcastControl({
      type: 'votes',
      votes: votes.counts,
      voteSummary: votes,
    });

    if (command) {
      if (command.kind === 'event' && command.eventId) {
        broadcastControl({
          type: 'world_event',
          eventId: command.eventId,
          command: command.command,
          label: command.label,
          user: msg.author,
          platform: msg.platform,
        });
      } else if (command.kind === 'posture') {
        lastDecisionAt = 0;
        if (lastSnapshot) {
          void processSnapshot(lastSnapshot, { forceVoteReeval: true });
        }
      } else if (
        (command.kind === 'pick' || command.kind === 'reroll' || command.kind === 'banish')
      ) {
        broadcastControl({
          type: 'live_vote',
          command,
          user: msg.author,
          platform: msg.platform,
          votes: votes.counts,
          voteSummary: votes,
        });
        if (
          lastSnapshot &&
          (lastSnapshot.status === 'upgrade_draft' || lastSnapshot.status === 'anomaly_event')
        ) {
          lastChoiceSignature = '';
          void processSnapshot(lastSnapshot, { forceVoteReeval: true });
        }
      }
    }
  }

  // HTTP Static File & Health Server (loopback-only)
  const server = http.createServer((req, res) => {
    if (!isLoopbackAddress(req.socket.remoteAddress)) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Forbidden: loopback only');
      return;
    }

    let reqUrl;
    try {
      reqUrl = new URL(req.url || '/', `http://127.0.0.1:${options.port || 8795}`);
    } catch {
      res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Bad Request');
      return;
    }

    if (reqUrl.pathname === '/health') {
      const uptimeSec = Math.max(1, Math.round((Date.now() - startedAt) / 1000));
      const ffStats = ffmpegPipeline ? ffmpegPipeline.getStats() : null;
      const lastChunkAgeMs = lastMediaChunkAt > 0 ? Date.now() - lastMediaChunkAt : null;
      const lastSnapshotAgeMs = lastSnapshotAt > 0 ? Date.now() - lastSnapshotAt : null;
      const alerts = [];

      if (!options.noChrome && !chromeAlive && uptimeSec > 5) {
        alerts.push('chrome_not_running');
      }
      if (!options.noChrome && lastChunkAgeMs !== null && lastChunkAgeMs > 10000) {
        alerts.push(`media_stalled_${Math.round(lastChunkAgeMs / 1000)}s`);
      }
      if (!options.noChrome && ffStats && ffStats.closed) {
        alerts.push(`ffmpeg_closed_code_${ffStats.exitCode}`);
      }
      if (ffStats?.progress?.speed !== null && ffStats?.progress?.speed < 0.9) {
        alerts.push(`ffmpeg_slow_${ffStats.progress.speed}x`);
      }
      const nonMonotonicDts = ffStats?.nonMonotonicDtsCount || 0;
      const outTimeStallMs = ffStats?.outTimeStallMs || 0;
      if (nonMonotonicDts > 5) {
        alerts.push(`ffmpeg_non_monotonic_dts_${nonMonotonicDts}`);
      }
      if (!options.noChrome && uptimeSec > 15 && outTimeStallMs > 15000) {
        alerts.push(`ffmpeg_output_stalled_${Math.round(outTimeStallMs / 1000)}s`);
      }
      if (youtubeChat?.getStatus?.().apiDisabled) {
        alerts.push('youtube_data_api_v3_disabled');
      }
      if (twitchChat?.getStatus?.().readOnly) {
        alerts.push('twitch_chat_read_only_mode');
      }

      const healthy = options.noChrome
        ? !shuttingDown
        : !shuttingDown &&
          (uptimeSec < 12 ||
            (chromeAlive &&
              mediaClients.size > 0 &&
              Boolean(ffStats && !ffStats.closed) &&
              nonMonotonicDts <= 5 &&
              (uptimeSec <= 15 || outTimeStallMs <= 15000) &&
              (lastChunkAgeMs === null || lastChunkAgeMs < 15000)));

      const health = {
        ok: healthy,
        target,
        resolution,
        twitchResolution: target === 'dual' && winHeight > 1080 ? twitchResolution : resolution,
        brain: brainMode,
        serveDir: path.relative(ROOT_DIR, serveDir) || '.',
        uptimeSec,
        controlClients: controlClients.size,
        mediaClients: mediaClients.size,
        mediaBytesReceived,
        mediaChunksReceived,
        media: {
          ...negotiatedMedia,
          avgMbps: Number(((mediaBytesReceived * 8) / uptimeSec / 1e6).toFixed(2)),
          lastChunkAgeMs,
        },
        game: lastSnapshot
          ? {
              status: lastSnapshot.status,
              wave: lastSnapshot.wave,
              loopCount: lastSnapshot.loopCount,
              biome: lastSnapshot.biome?.name || null,
              score: lastSnapshot.score,
              kills: lastSnapshot.kills,
              hp: lastSnapshot.player?.hp,
              maxHp: lastSnapshot.player?.maxHp,
              aegisShield: lastSnapshot.player?.aegisShield,
              combo: lastSnapshot.player?.combo,
              rerolls: lastSnapshot.player?.rerolls,
              banishes: lastSnapshot.player?.banishes,
              posture: lastSnapshot.ai?.posture || null,
              runNumber: lastSnapshot.runNumber,
              runsCompleted,
              bestWave: lastSnapshot.bestWave,
              bestScore: lastSnapshot.bestScore,
              browserFps: lastSnapshot.perf?.fps ?? null,
              simMs: lastSnapshot.perf?.simMs ?? null,
              renderMs: lastSnapshot.perf?.renderMs ?? null,
              tick: lastSnapshot.tick,
              lastSnapshotAgeMs,
            }
          : null,
        watchdogs: {
          chromeAlive,
          chromeRestarts,
          ffmpegRestarts,
        },
        ffmpeg: ffStats,
        youtubeChat: youtubeChat ? youtubeChat.getStatus() : { running: false },
        twitchChat: twitchChat ? twitchChat.getStatus() : { running: false },
        votes: voteAggregator.getSummary(),
        alerts,
      };
      res.writeHead(healthy ? 200 : 503, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.end(JSON.stringify(health));
      return;
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Method Not Allowed');
      return;
    }

    let pathname;
    try {
      pathname = decodeURIComponent(reqUrl.pathname);
    } catch {
      res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Bad Request');
      return;
    }
    if (pathname === '/') pathname = '/index.html';

    const resolved = path.resolve(serveDir, `.${pathname}`);
    const rel = path.relative(serveDir, resolved);
    if (rel.startsWith('..') || path.isAbsolute(rel)) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Forbidden');
      return;
    }

    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
      return;
    }

    const ext = path.extname(resolved).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';
    res.writeHead(200, {
      'Content-Type': contentType,
      'Cache-Control': 'no-cache',
    });

    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    const readStream = fs.createReadStream(resolved);
    readStream.on('error', () => {
      if (!res.headersSent) {
        res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Internal Server Error');
      } else {
        res.destroy();
      }
    });
    readStream.pipe(res);
  });

  // RFC 6455 WebSocket Upgrade Handler (/control and /media)
  server.on('upgrade', (req, socket, head) => {
    socket.on('error', () => {
      try {
        socket.destroy();
      } catch {
        // Ignore
      }
    });

    if (!isLoopbackAddress(socket.remoteAddress)) {
      socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
      socket.destroy();
      return;
    }

    const actualPort = server.address()?.port;
    const originHeader = req.headers.origin;
    if (originHeader !== undefined) {
      const allowedOrigins = new Set([
        `http://127.0.0.1:${actualPort}`,
        `http://localhost:${actualPort}`,
      ]);
      if (options.url) {
        try {
          allowedOrigins.add(new URL(options.url).origin);
        } catch {
          // Ignore unparseable custom URL
        }
      }
      if (!allowedOrigins.has(String(originHeader))) {
        socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
        socket.destroy();
        return;
      }
    }

    const upgradeHeader = String(req.headers.upgrade || '').toLowerCase();
    const wsKey = req.headers['sec-websocket-key'];
    if (upgradeHeader !== 'websocket' || !wsKey) {
      socket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
      socket.destroy();
      return;
    }

    let reqUrl;
    try {
      reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
    } catch {
      socket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
      socket.destroy();
      return;
    }
    const route = reqUrl.pathname;
    const isMediaRoute = route === '/media' || route.endsWith('/media');
    const isControlRoute = !isMediaRoute && (route === '/control' || route === '/ws' || route === '/');

    if (!isMediaRoute && !isControlRoute) {
      socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
      socket.destroy();
      return;
    }

    const acceptKey = computeWebSocketAccept(wsKey);
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\n' +
      'Upgrade: websocket\r\n' +
      'Connection: Upgrade\r\n' +
      `Sec-WebSocket-Accept: ${acceptKey}\r\n\r\n`,
    );

    if (isMediaRoute) {
      const client = attachWebSocketClient(socket, head, {
        maxPayloadBytes: 16 * 1024 * 1024,
        onMessage: (opcode, payload) => {
          if (shuttingDown) return;
          if (opcode === 0x2 && payload.length > 0) {
            mediaBytesReceived += payload.length;
            mediaChunksReceived += 1;
            lastMediaChunkAt = Date.now();
            enqueueMediaChunk(payload);
          } else if (opcode === 0x1) {
            // Optional base64 JSON media chunk fallback
            try {
              const parsed = JSON.parse(payload.toString('utf8'));
              if (parsed?.data && typeof parsed.data === 'string') {
                const bin = Buffer.from(parsed.data, 'base64');
                mediaBytesReceived += bin.length;
                mediaChunksReceived += 1;
                lastMediaChunkAt = Date.now();
                enqueueMediaChunk(bin);
              }
            } catch {
              // Ignore non-JSON control text on /media
            }
          }
        },
        onClose: () => {
          mediaClients.delete(client);
          log(`[ws:/media] MediaRecorder client disconnected (${mediaChunksReceived} chunks, ${(mediaBytesReceived / 1024).toFixed(1)} KiB).`);
          if (!shuttingDown && mediaClients.size === 0 && ffmpegPipeline && !ffmpegPipeline.getStats().closed) {
            pendingMediaChunks = [];
            pendingMediaBytes = 0;
            recycleFfmpegPipeline('media_ws_disconnected');
          }
        },
      });
      mediaClients.add(client);
      log('[ws:/media] MediaRecorder stream connected (awaiting first chunk / media_init codec).');
      return;
    }

    // /control (or /ws alias) JSON bridge
    const client = attachWebSocketClient(socket, head, {
      maxPayloadBytes: 512 * 1024,
      onMessage: (opcode, payload) => {
        if (opcode !== 0x1) return;
        let msg;
        try {
          msg = JSON.parse(payload.toString('utf8'));
        } catch {
          return;
        }
        if (!msg || typeof msg !== 'object') return;

        if (msg.type === 'ping') {
          client.sendJson({ type: 'pong', ts: Date.now() });
          return;
        }

        if (msg.type === 'hello' || msg.type === 'ready' || msg.type === 'init') {
          if (msg.codec) {
            negotiatedMedia = {
              codec: String(msg.codec).toLowerCase(),
              mimeType: String(msg.mimeType || ''),
              width: Number(msg.resolution?.w) || Number(msg.width) || winWidth,
              height: Number(msg.resolution?.h) || Number(msg.height) || winHeight,
              fps: Number(msg.fps) || fps,
              videoBitsPerSecond: Number(msg.videoBitsPerSecond) || 0,
            };
            log(
              `[ws:/control] Handshake capture codec=${negotiatedMedia.codec} ` +
              `(${negotiatedMedia.width}×${negotiatedMedia.height}@${negotiatedMedia.fps}fps, ${negotiatedMedia.mimeType || 'default'})`,
            );
          }
          client.sendJson({
            type: 'studio_ready',
            target,
            brain: brainMode,
            votes: voteAggregator.getSummary(),
            mediaUrl: options.noChrome ? null : `ws://127.0.0.1:${actualPort}/media`,
          });
          return;
        }

        if (msg.type === 'media_init') {
          negotiatedMedia = {
            codec: String(msg.codec || 'auto').toLowerCase(),
            mimeType: String(msg.mimeType || ''),
            width: Number(msg.width) || winWidth,
            height: Number(msg.height) || winHeight,
            fps: Number(msg.fps) || fps,
            videoBitsPerSecond: Number(msg.videoBitsPerSecond) || 0,
          };
          log(
            `[ws:/control] Negotiated capture: ${negotiatedMedia.width}×${negotiatedMedia.height}@${negotiatedMedia.fps}fps ` +
            `codec=${negotiatedMedia.codec} (${negotiatedMedia.mimeType || 'default'})`,
          );
          return;
        }

        if (msg.type === 'chat' && typeof msg.text === 'string') {
          handleIncomingChatMessage({
            platform: msg.platform || 'local',
            author: msg.author || 'Viewer',
            authorId: msg.authorId || msg.author || 'local-viewer',
            text: msg.text,
          });
          return;
        }

        if (msg.type === 'event') {
          if (msg.eventType === 'game_over') {
            runsCompleted += 1;
          }
          if (msg.eventType === 'run_start' || msg.eventType === 'game_over') {
            lastChoiceSignature = '';
            lastBossName = '';
          }
          return;
        }

        if (msg.type === 'draft_resolved' || msg.type === 'anomaly_resolved') {
          voteAggregator.resetDraftVotes();
          lastChoiceSignature = '';
          const cleared = voteAggregator.getSummary();
          broadcastControl({ type: 'chat', votes: cleared.counts, voteSummary: cleared });
          broadcastControl({ type: 'votes', votes: cleared.counts, voteSummary: cleared });
          return;
        }

        // Only route snapshot/telemetry/draft/anomaly payloads into Brain 2
        const SNAPSHOT_TYPES = new Set([
          'snapshot',
          'state',
          'telemetry',
          'broadcast_snapshot',
          'draft_request',
          'draft_prompt',
          'upgrade_draft',
          'anomaly_prompt',
          'anomaly_event',
        ]);
        if (msg.type !== undefined && !SNAPSHOT_TYPES.has(String(msg.type))) {
          return;
        }

        const snapshot = msg.snapshot || msg.payload || msg.data || msg;
        if (snapshot && typeof snapshot === 'object') {
          void processSnapshot(snapshot);
        }
      },
      onClose: () => {
        controlClients.delete(client);
        log('[ws:/control] Broadcast HUD disconnected.');
      },
    });

    controlClients.add(client);
    log('[ws:/control] Broadcast HUD connected.');
    client.sendJson({
      type: 'studio_ready',
      target,
      brain: brainMode,
      votes: voteAggregator.getSummary(),
      mediaUrl: options.noChrome ? null : `ws://127.0.0.1:${actualPort}/media`,
    });
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port ?? 8795, '127.0.0.1', resolve);
  });

  const actualPort = server.address().port;
  const baseOrigin = `http://127.0.0.1:${actualPort}`;
  const studioUrl = buildBroadcastPageUrl(
    baseOrigin,
    options.url,
    actualPort,
    fps,
    resolution,
    options.noChrome,
  );

  log(`AETHER RIFT v2.0 Broadcast Studio online at ${baseOrigin} (serving ${serveDir})`);
  log(`Target: ${target.toUpperCase()} | Brain 2: ${brainMode.toUpperCase()} | Resolution: ${resolution}@${fps}fps | Env: ${loadedFromFile ? envPath : 'process.env only'}`);

  // Start YouTube & Twitch Chat Bridges when credentials are configured
  if (!options.noChat) {
    if (env.YOUTUBE_CLIENT_ID && env.YOUTUBE_CLIENT_SECRET && env.YOUTUBE_REFRESH_TOKEN) {
      youtubeChat = createYouTubeChatBridge({
        clientId: env.YOUTUBE_CLIENT_ID,
        clientSecret: env.YOUTUBE_CLIENT_SECRET,
        refreshToken: env.YOUTUBE_REFRESH_TOKEN,
        broadcastId: env.YOUTUBE_BROADCAST_ID || '',
        onMessage: handleIncomingChatMessage,
        onLog: log,
      });
      void youtubeChat.start();
    } else {
      log('[youtube-chat] Idle (YOUTUBE_CLIENT_ID/SECRET/REFRESH_TOKEN not configured).');
    }

    if (env.TWITCH_CHANNEL) {
      twitchChat = createTwitchChatBridge({
        username: env.TWITCH_BOT_USERNAME || '',
        oauthToken: env.TWITCH_OAUTH_TOKEN || '',
        channel: env.TWITCH_CHANNEL,
        onMessage: handleIncomingChatMessage,
        onLog: log,
      });
      twitchChat.start();
    } else {
      log('[twitch-chat] Idle (TWITCH_CHANNEL not configured).');
    }
  }

  // Launch headless/headed Google Chrome unless --no-chrome (OBS Browser Source mode)
  function spawnChromeStudio() {
    if (options.noChrome || shuttingDown) return;
    const chromePath = env.CHROME_PATH || DEFAULT_CHROME_PATH;
    if (!fs.existsSync(chromePath)) {
      throw new Error(`Google Chrome binary not found at "${chromePath}". Set CHROME_PATH or use --no-chrome.`);
    }

    if (!chromeProfileDir) {
      chromeProfileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-rift-chrome-'));
    }
    const isDarwin = process.platform === 'darwin';
    const chromeArgs = [
      ...(options.headed ? [] : ['--headless=new']),
      '--mute-audio',
      '--autoplay-policy=no-user-gesture-required',
      '--force-device-scale-factor=1',
      `--window-size=${winWidth},${winHeight + 100}`,
      ...(isDarwin
        ? ['--enable-gpu', '--use-gl=angle', '--use-angle=metal', '--ignore-gpu-blocklist']
        : ['--use-gl=angle', '--enable-unsafe-swiftshader']),
      '--disable-background-timer-throttling',
      '--disable-renderer-backgrounding',
      '--disable-backgrounding-occluded-windows',
      '--no-first-run',
      '--no-default-browser-check',
      `--user-data-dir=${chromeProfileDir}`,
      studioUrl,
    ];

    log(`[chrome] Launching ${options.headed ? 'headed' : 'headless'} studio (${isDarwin ? 'Metal GPU' : 'ANGLE'}) -> ${studioUrl}`);
    chromeProc = spawn(chromePath, chromeArgs, {
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    chromeAlive = true;

    chromeProc.stderr.on('data', (chunk) => {
      const text = chunk.toString('utf8');
      for (const line of text.split(/\r?\n/)) {
        if (/FATAL|ERROR:.*gpu|CONSOLE/i.test(line)) {
          log(`[chrome] ${line.trim().slice(0, 180)}`);
        }
      }
    });

    const spawnedProc = chromeProc;
    spawnedProc.on('exit', (code, signal) => {
      if (chromeProc === spawnedProc) {
        chromeAlive = false;
        chromeProc = null;
      }
      if (!shuttingDown) {
        chromeRestarts += 1;
        log(`[watchdog] Chrome exited unexpectedly (code=${code}, signal=${signal}); respawning in 3s...`);
        const t = setTimeout(() => {
          if (!shuttingDown) {
            try {
              spawnChromeStudio();
            } catch (err) {
              log(`[watchdog] Chrome respawn failed: ${err?.message || String(err)}`);
            }
          }
        }, 3000);
        t.unref?.();
      }
    });
  }

  if (options.noChrome) {
    log('[obs-mode] --no-chrome active. Point OBS Browser Source to:');
    log(`  ${studioUrl}`);
  } else {
    spawnChromeStudio();
    // Stalled-media & DTS-corruption watchdog: auto-heals frozen Chrome capture or stalled FFmpeg muxers
    watchdogTimer = setInterval(() => {
      if (shuttingDown || !chromeAlive) return;
      if (lastMediaChunkAt > 0 && Date.now() - lastMediaChunkAt > 25000) {
        log('[watchdog] Media stream stalled > 25s; cycling FFmpeg & Chrome cleanly...');
        lastMediaChunkAt = Date.now();
        pendingMediaChunks = [];
        pendingMediaBytes = 0;
        recycleFfmpegPipeline('media_stall_watchdog');
        try {
          chromeProc?.kill('SIGTERM');
        } catch {
          // Ignore
        }
        return;
      }
      if (ffmpegPipeline && !ffmpegPipeline.getStats().closed) {
        const st = ffmpegPipeline.getStats();
        if (st.nonMonotonicDtsCount > 10 || (st.chunksWritten > 20 && st.outTimeStallMs > 20000)) {
          log(
            `[watchdog] FFmpeg DTS corruption or output stall detected ` +
            `(nonMonotonic=${st.nonMonotonicDtsCount}, outStall=${Math.round(st.outTimeStallMs / 1000)}s); ` +
            `recycling FFmpeg & requesting fresh capture header...`,
          );
          ffmpegRestarts += 1;
          pendingMediaChunks = [];
          pendingMediaBytes = 0;
          recycleFfmpegPipeline('watchdog_dts_or_stall');
          broadcastControl({ type: 'restart_capture', reason: 'ffmpeg_dts_recovery' });
        }
      }
    }, 5000);
    watchdogTimer.unref?.();
  }

  async function shutdown(reason = 'shutdown') {
    if (shuttingDown) return;
    shuttingDown = true;
    log(`Shutting down Broadcast Studio (${reason})...`);

    if (watchdogTimer) {
      clearInterval(watchdogTimer);
      watchdogTimer = null;
    }

    if (durationTimer) {
      clearTimeout(durationTimer);
      durationTimer = null;
    }

    // Notify browser clients to flush MediaRecorder cleanly before closing sockets
    broadcastControl({ type: 'stop_capture', reason });
    await new Promise((r) => setTimeout(r, 350));

    for (const c of controlClients) c.close(1000, reason);
    for (const m of mediaClients) m.close(1000, reason);
    controlClients.clear();
    mediaClients.clear();

    if (youtubeChat) {
      youtubeChat.stop();
      youtubeChat = null;
    }
    if (twitchChat) {
      twitchChat.stop();
      twitchChat = null;
    }

    if (chromeProc) {
      const cp = chromeProc;
      chromeProc = null;
      try {
        cp.kill('SIGTERM');
      } catch {
        // Ignore
      }
      await new Promise((resolve) => {
        const t = setTimeout(() => {
          try {
            cp.kill('SIGKILL');
          } catch {
            // Ignore
          }
          resolve();
        }, 2500);
        t.unref?.();
        cp.once('exit', () => {
          clearTimeout(t);
          resolve();
        });
      });
    }

    if (ffmpegPipeline) {
      const pipe = ffmpegPipeline;
      ffmpegPipeline = null;
      const res = await pipe.stop(7000);
      log(
        `[ffmpeg] Stopped (code=${res?.code ?? 'n/a'}, chunks=${res?.chunksWritten ?? 0}, ` +
        `bytes=${res?.bytesWritten ?? 0}).`,
      );
      if (target === 'local' && options.out && fs.existsSync(options.out)) {
        const sizeKb = (fs.statSync(options.out).size / 1024).toFixed(1);
        log(`[local] Saved MP4 recording: ${options.out} (${sizeKb} KiB)`);
      }
    }

    await brain.dispose();

    await new Promise((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections?.();
    });

    if (chromeProfileDir) {
      try {
        fs.rmSync(chromeProfileDir, { recursive: true, force: true });
      } catch {
        // Ignore cleanup race
      }
      chromeProfileDir = '';
    }

    log('Broadcast Studio cleanly stopped.');
  }

  if (options.duration) {
    log(`Auto-stop timer armed for ${options.duration}s.`);
    durationTimer = setTimeout(async () => {
      await shutdown(`duration ${options.duration}s reached`);
      if (options.exitOnStop) {
        process.exit(0);
      }
    }, options.duration * 1000);
  }

  return {
    port: actualPort,
    origin: baseOrigin,
    studioUrl,
    shutdown,
  };
}

const isMain =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  let cliOpts;
  try {
    cliOpts = parseCliArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`[stream_server] ${err.message}\nUse --help for usage.`);
    process.exit(1);
  }

  if (cliOpts.help) {
    printHelp();
    process.exit(0);
  }

  startBroadcastStudio({ ...cliOpts, exitOnStop: true })
    .then((studio) => {
      const handleSignal = (sig) => {
        studio.shutdown(sig).finally(() => process.exit(0));
      };
      process.once('SIGINT', () => handleSignal('SIGINT'));
      process.once('SIGTERM', () => handleSignal('SIGTERM'));
    })
    .catch((err) => {
      console.error(`[stream_server] Fatal startup error: ${err?.message || String(err)}`);
      process.exit(1);
    });
}
