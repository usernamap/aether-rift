/**
 * AETHER RIFT v2.0 — FFmpeg Broadcast Encoding & Multi-Platform RTMP Pipeline
 *
 * Zero external npm dependencies — pure Node.js 24 stdlib + system FFmpeg.
 * Strict secret hygiene (INV-SEC): RTMP stream keys and OAuth tokens are ALWAYS
 * redacted to `<REDACTED>` in logs, errors, and returned diagnostics.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

export const DEFAULT_STREAM_ENV_PATH = path.join(
  os.homedir(),
  '.config',
  'aether-rift',
  'stream.env',
);

export const VALID_TARGETS = Object.freeze(['local', 'youtube', 'twitch', 'dual']);
export const YOUTUBE_RTMP_BASE = 'rtmp://a.rtmp.youtube.com/live2/';
export const YOUTUBE_RTMPS_BASE = 'rtmps://a.rtmps.youtube.com/live2/';
export const TWITCH_RTMP_BASE = 'rtmp://live.twitch.tv/app/';

/**
 * Redacts any non-empty secret string for safe logging (INV-SEC).
 */
export function maskSecret(value) {
  if (typeof value !== 'string' || value.trim().length === 0) return '';
  return '<REDACTED>';
}

/**
 * Scrubs RTMP stream keys, OAuth tokens, Bearer tokens, and explicit secret values
 * from any string prior to logging or error reporting.
 */
export function redactText(text, extraSecrets = []) {
  if (typeof text !== 'string' || text.length === 0) return '';
  let out = text;

  if (Array.isArray(extraSecrets)) {
    for (const secret of extraSecrets) {
      if (typeof secret === 'string' && secret.trim().length >= 4) {
        out = out.split(secret).join('<REDACTED>');
      }
    }
  }

  // Mask YouTube & Twitch ingest keys (works inside single URLs and -f tee muxer specs)
  out = out.replace(/(rtmps?:\/\/[^/\s|"'[\]]+\/live2\/)([^/\s|"'[\]]+)/gi, '$1<REDACTED>');
  out = out.replace(/(rtmps?:\/\/[^/\s|"'[\]]+\/app\/)([^/\s|"'[\]]+)/gi, '$1<REDACTED>');

  // Mask OAuth / Bearer / query credentials
  out = out.replace(/\boauth:[A-Za-z0-9_-]+/gi, 'oauth:<REDACTED>');
  out = out.replace(/(\bBearer\s+)[A-Za-z0-9._~+/=-]+/gi, '$1<REDACTED>');
  out = out.replace(/([?&](?:access_token|refresh_token|client_secret|key)=)([^&\s]+)/gi, '$1<REDACTED>');

  return out;
}

/**
 * Returns a new argument array with all RTMP stream keys and sensitive credentials masked.
 */
export function redactFfmpegArgs(args, extraSecrets = []) {
  if (!Array.isArray(args)) return [];
  return args.map((arg) => redactText(String(arg), extraSecrets));
}

/**
 * Pure `.env` parser supporting comments, optional `export ` prefix, and quoted values.
 */
export function parseEnvContent(content) {
  const parsed = {};
  if (typeof content !== 'string') return parsed;
  const lines = content.split(/\r?\n/);
  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const withoutExport = trimmed.startsWith('export ')
      ? trimmed.slice(7).trim()
      : trimmed;
    const eqIdx = withoutExport.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = withoutExport.slice(0, eqIdx).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;

    let value = withoutExport.slice(eqIdx + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
      (value.startsWith("'") && value.endsWith("'") && value.length >= 2)
    ) {
      const quote = value[0];
      value = value.slice(1, -1);
      if (quote === '"') {
        value = value
          .replace(/\\n/g, '\n')
          .replace(/\\r/g, '\r')
          .replace(/\\"/g, '"')
          .replace(/\\\\/g, '\\');
      }
    } else {
      // Strip inline comment only when preceded by whitespace
      const hashIdx = value.search(/\s+#/);
      if (hashIdx >= 0) {
        value = value.slice(0, hashIdx).trim();
      }
    }

    if (value.length > 0) {
      parsed[key] = value;
    }
  }
  return parsed;
}

/**
 * Loads broadcast credentials from `~/.config/aether-rift/stream.env` merged with `process.env`
 * (`process.env` takes precedence). Never logs secret values.
 */
export function loadStreamEnv(envPath = DEFAULT_STREAM_ENV_PATH, baseEnv = process.env) {
  let fileVars = {};
  let loadedFromFile = false;
  let insecurePermissions = false;

  try {
    if (envPath && fs.existsSync(envPath)) {
      const stat = fs.statSync(envPath);
      if (stat.isFile()) {
        // Check POSIX permissions (group/other bits should be zero: mode 0600)
        if ((stat.mode & 0o077) !== 0) {
          insecurePermissions = true;
        }
        const raw = fs.readFileSync(envPath, 'utf8');
        fileVars = parseEnvContent(raw);
        loadedFromFile = true;
      }
    }
  } catch {
    loadedFromFile = false;
  }

  const merged = { ...fileVars };
  if (baseEnv && typeof baseEnv === 'object') {
    for (const [k, v] of Object.entries(baseEnv)) {
      if (typeof v === 'string' && v.trim().length > 0) {
        merged[k] = v;
      }
    }
  }

  return {
    env: merged,
    envPath,
    loadedFromFile,
    insecurePermissions,
  };
}

/**
 * Computes a 2x VBV buffer size matching a bitrate token like `4500k` or `6M`.
 */
function computeBufsize(bitrate) {
  const str = String(bitrate || '4500k').trim();
  const match = /^(\d+(?:\.\d+)?)([kKmM]?)$/.exec(str);
  if (!match) return '9000k';
  const num = Number(match[1]);
  const unit = match[2] || '';
  return `${Math.round(num * 2)}${unit}`;
}

/**
 * Resolves the FFmpeg executable path cleanly on macOS (Homebrew first) or POSIX PATH.
 */
export function resolveFfmpegBinary(customPath) {
  const candidates = [
    customPath,
    process.env.FFMPEG_PATH,
    '/opt/homebrew/bin/ffmpeg',
    '/usr/local/bin/ffmpeg',
  ].filter(Boolean);

  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate)) return candidate;
    } catch {
      // Ignore stat error and continue fallback chain
    }
  }
  return 'ffmpeg';
}

/**
 * Builds deterministic, spec-compliant FFmpeg arguments for local MP4 recording,
 * YouTube Live RTMPS, Twitch Live RTMP, or single-encode Dual-Platform `-f tee`.
 */
export function buildFfmpegArgs({
  target = 'local',
  outFile = '/tmp/aether-rift-preview.mp4',
  youtubeKey = '',
  twitchKey = '',
  youtubeRtmpBase = YOUTUBE_RTMP_BASE,
  resolution = '1280x720',
  fps = 60,
  bitrate,
  audioBitrate = '128k',
  inputFormat = 'webm',
  fallbackSilentAudio = false,
  encoder = 'libx264',
  preset = 'veryfast',
  loglevel = 'warning',
} = {}) {
  const normalizedTarget = String(target).toLowerCase();
  if (!VALID_TARGETS.includes(normalizedTarget)) {
    throw new Error(
      `Invalid FFmpeg target "${normalizedTarget}". Expected one of: ${VALID_TARGETS.join(', ')}`,
    );
  }

  const resMatch = /^(\d{3,4})x(\d{3,4})$/.exec(String(resolution));
  if (!resMatch) {
    throw new Error(`Invalid resolution "${resolution}". Expected WxH (e.g. 1280x720 or 1920x1080).`);
  }
  const height = Number(resMatch[2]);

  const numericFps = Number(fps);
  if (!Number.isFinite(numericFps) || numericFps < 1 || numericFps > 120) {
    throw new Error(`Invalid fps "${fps}". Expected finite number in 1..120.`);
  }

  const cleanYoutubeKey = typeof youtubeKey === 'string' ? youtubeKey.trim() : '';
  const cleanTwitchKey = typeof twitchKey === 'string' ? twitchKey.trim() : '';
  const SAFE_STREAM_KEY_RE = /^[A-Za-z0-9_.-]+$/;
  const SAFE_YT_BASE_RE = /^rtmps?:\/\/[A-Za-z0-9.-]+(?::\d{2,5})?\/live2\/$/;
  const cleanYoutubeBase = typeof youtubeRtmpBase === 'string' ? youtubeRtmpBase.trim() : YOUTUBE_RTMP_BASE;
  if (!SAFE_YT_BASE_RE.test(cleanYoutubeBase)) {
    throw new Error('Invalid youtubeRtmpBase: expected rtmp(s)://<host>/live2/.');
  }

  if (cleanYoutubeKey && !SAFE_STREAM_KEY_RE.test(cleanYoutubeKey)) {
    throw new Error('Invalid YOUTUBE_STREAM_KEY format: disallowed characters detected (expected [A-Za-z0-9_.-]+).');
  }
  if (cleanTwitchKey && !SAFE_STREAM_KEY_RE.test(cleanTwitchKey)) {
    throw new Error('Invalid TWITCH_STREAM_KEY format: disallowed characters detected (expected [A-Za-z0-9_.-]+).');
  }

  if ((normalizedTarget === 'youtube' || normalizedTarget === 'dual') && !cleanYoutubeKey) {
    throw new Error('Missing YOUTUBE_STREAM_KEY for YouTube broadcast target.');
  }
  if ((normalizedTarget === 'twitch' || normalizedTarget === 'dual') && !cleanTwitchKey) {
    throw new Error('Missing TWITCH_STREAM_KEY for Twitch broadcast target.');
  }
  if (normalizedTarget === 'local' && (!outFile || typeof outFile !== 'string')) {
    throw new Error('Missing outFile path for local MP4 target.');
  }

  const effectiveBitrate = bitrate || (height >= 1080 ? '6000k' : '4500k');
  const bufsize = computeBufsize(effectiveBitrate);
  const gop = Math.max(1, Math.round(numericFps * 2)); // Exact 2-second keyframe interval (120 @ 60fps)
  const isLive = normalizedTarget !== 'local';

  const args = [
    '-hide_banner',
    '-loglevel',
    String(loglevel),
    '-y',
    '-fflags',
    '+genpts',
  ];

  if (inputFormat && inputFormat !== 'auto') {
    args.push('-f', String(inputFormat));
  }
  args.push('-i', 'pipe:0');

  if (fallbackSilentAudio) {
    args.push(
      '-f',
      'lavfi',
      '-i',
      'anullsrc=channel_layout=stereo:sample_rate=48000',
    );
  }

  // Video encoder configuration
  if (encoder === 'h264_videotoolbox') {
    args.push(
      '-c:v',
      'h264_videotoolbox',
      '-realtime',
      '1',
      '-pix_fmt',
      'yuv420p',
      '-r',
      String(numericFps),
      '-g',
      String(gop),
      '-s',
      String(resolution),
      '-b:v',
      String(effectiveBitrate),
      '-maxrate',
      String(effectiveBitrate),
      '-bufsize',
      bufsize,
    );
  } else {
    args.push(
      '-c:v',
      'libx264',
      '-preset',
      String(preset),
    );
    if (isLive) {
      args.push('-tune', 'zerolatency');
    }
    args.push(
      '-pix_fmt',
      'yuv420p',
      '-r',
      String(numericFps),
      '-g',
      String(gop),
      '-keyint_min',
      String(gop),
    );
    if (isLive) {
      args.push('-sc_threshold', '0');
    }
    args.push(
      '-s',
      String(resolution),
      '-b:v',
      String(effectiveBitrate),
      '-maxrate',
      String(effectiveBitrate),
      '-bufsize',
      bufsize,
    );
  }

  // Audio encoder configuration (YouTube & Twitch Live spec: AAC 48 kHz stereo 128 kbps)
  args.push(
    '-c:a',
    'aac',
    '-b:a',
    String(audioBitrate),
    '-ar',
    '48000',
    '-ac',
    '2',
  );

  // Target-specific muxing & stream maps
  if (normalizedTarget === 'local') {
    if (fallbackSilentAudio) {
      args.push('-map', '0:v:0', '-map', '1:a:0', '-shortest');
    } else {
      args.push('-map', '0:v:0', '-map', '0:a:0?');
    }
    args.push('-movflags', '+faststart', '-f', 'mp4', outFile);
  } else if (normalizedTarget === 'youtube') {
    if (fallbackSilentAudio) {
      args.push('-map', '0:v:0', '-map', '1:a:0', '-shortest');
    } else {
      args.push('-map', '0:v:0', '-map', '0:a:0');
    }
    args.push(
      '-flvflags',
      'no_duration_filesize',
      '-f',
      'flv',
      `${cleanYoutubeBase}${cleanYoutubeKey}`,
    );
  } else if (normalizedTarget === 'twitch') {
    if (fallbackSilentAudio) {
      args.push('-map', '0:v:0', '-map', '1:a:0', '-shortest');
    } else {
      args.push('-map', '0:v:0', '-map', '0:a:0');
    }
    args.push(
      '-flvflags',
      'no_duration_filesize',
      '-f',
      'flv',
      `${TWITCH_RTMP_BASE}${cleanTwitchKey}`,
    );
  } else if (normalizedTarget === 'dual') {
    // Single H.264 + AAC encode fanned out to BOTH YouTube Live & Twitch Live via -f tee.
    // `+global_header` ensures SPS/PPS and AAC AudioSpecificConfig are written into each FLV slave.
    const teeTarget =
      `[f=flv:onfail=ignore]${cleanYoutubeBase}${cleanYoutubeKey}|` +
      `[f=flv:onfail=ignore]${TWITCH_RTMP_BASE}${cleanTwitchKey}`;
    args.push(
      '-flags',
      '+global_header',
      '-map',
      '0:v',
      '-map',
      fallbackSilentAudio ? '1:a' : '0:a',
    );
    if (fallbackSilentAudio) {
      args.push('-shortest');
    }
    args.push('-f', 'tee', teeTarget);
  }

  return args;
}

/**
 * Spawns the configured FFmpeg process with redacted stderr logging and graceful stdin finalization.
 */
export function spawnFfmpegPipeline(opts = {}) {
  const trimmedYt = typeof opts.youtubeKey === 'string' ? opts.youtubeKey.trim() : '';
  const trimmedTw = typeof opts.twitchKey === 'string' ? opts.twitchKey.trim() : '';
  const secrets = [trimmedYt, trimmedTw].filter(Boolean);
  const rawArgs = buildFfmpegArgs(opts);
  const safeArgs = redactFfmpegArgs(rawArgs, secrets);
  const ffmpegBin = resolveFfmpegBinary(opts.ffmpegPath);

  if (opts.target === 'local' && opts.outFile) {
    fs.mkdirSync(path.dirname(path.resolve(opts.outFile)), { recursive: true });
  }

  const proc = spawn(ffmpegBin, rawArgs, {
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  let bytesWritten = 0;
  let chunksWritten = 0;
  let closed = false;
  let exitCode = null;
  let exitSignal = null;
  const recentLogs = [];

  const pushLog = (line) => {
    const clean = redactText(line.trim(), secrets);
    if (!clean) return;
    recentLogs.push(clean);
    if (recentLogs.length > 40) recentLogs.shift();
    if (typeof opts.onLog === 'function') {
      opts.onLog(clean);
    }
  };

  let stderrBuf = '';
  proc.stderr.on('data', (chunk) => {
    stderrBuf += chunk.toString('utf8');
    const lines = stderrBuf.split(/\r?\n/);
    stderrBuf = lines.pop() ?? '';
    for (const line of lines) pushLog(line);
  });

  proc.stdin.on('error', (err) => {
    if (err && (err.code === 'EPIPE' || err.code === 'ERR_STREAM_DESTROYED')) {
      closed = true;
      return;
    }
    pushLog(`ffmpeg stdin error: ${err?.message || String(err)}`);
  });

  const exitPromise = new Promise((resolve) => {
    proc.on('close', (code, signal) => {
      if (stderrBuf.trim()) {
        pushLog(stderrBuf);
        stderrBuf = '';
      }
      closed = true;
      exitCode = code;
      exitSignal = signal;
      resolve({ code, signal, bytesWritten, chunksWritten, recentLogs: [...recentLogs] });
    });
    proc.on('error', (err) => {
      closed = true;
      pushLog(`ffmpeg spawn error: ${err?.message || String(err)}`);
      resolve({ code: -1, signal: null, error: err, bytesWritten, chunksWritten, recentLogs: [...recentLogs] });
    });
  });

  function writeChunk(buffer) {
    if (closed || !proc.stdin || proc.stdin.destroyed || !proc.stdin.writable) {
      return false;
    }
    const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
    if (buf.length === 0) return true;
    try {
      bytesWritten += buf.length;
      chunksWritten += 1;
      return proc.stdin.write(buf);
    } catch {
      return false;
    }
  }

  async function stop(timeoutMs = 6000) {
    if (!closed && proc.stdin && !proc.stdin.destroyed) {
      try {
        proc.stdin.end();
      } catch {
        // Ignore stream already closed
      }
    }

    let timer;
    const timeoutPromise = new Promise((resolve) => {
      timer = setTimeout(() => resolve({ timedOut: true }), timeoutMs);
      timer.unref?.();
    });

    const result = await Promise.race([exitPromise, timeoutPromise]);
    clearTimeout(timer);

    if (result && result.timedOut) {
      try {
        proc.kill('SIGTERM');
      } catch {
        // Ignore already exited
      }
      const killTimer = setTimeout(() => {
        try {
          proc.kill('SIGKILL');
        } catch {
          // Ignore already exited
        }
      }, 1500);
      killTimer.unref?.();
      const finalResult = await exitPromise;
      clearTimeout(killTimer);
      return finalResult;
    }

    return result;
  }

  return {
    proc,
    stdin: proc.stdin,
    binary: ffmpegBin,
    args: safeArgs,
    writeChunk,
    stop,
    waitForExit: () => exitPromise,
    getStats: () => ({
      closed,
      exitCode,
      exitSignal,
      bytesWritten,
      chunksWritten,
      recentLogs: [...recentLogs],
    }),
  };
}
