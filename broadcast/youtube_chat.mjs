#!/usr/bin/env node
/**
 * AETHER RIFT v2.0 — YouTube Data API v3 Live Chat Bridge, Command Parser & Vote Aggregator
 *
 * Zero external npm dependencies — uses native Node.js 24 `fetch`, `http`, and `crypto`.
 * Also exposes CLI `--auth` for guided loopback OAuth2 refresh_token generation into
 * `~/.config/aether-rift/stream.env` (strict mode `0600`, INV-SEC).
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_STREAM_ENV_PATH,
  loadStreamEnv,
  redactText,
} from './ffmpeg_pipeline.mjs';

const OAUTH_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const OAUTH_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const YT_API_BASE = 'https://www.googleapis.com/youtube/v3';
const YT_CHAT_SCOPE = 'https://www.googleapis.com/auth/youtube.force-ssl';

const WORLD_EVENT_ALIASES = Object.freeze({
  '!overdrive': { eventId: 'overdrive', command: '!overdrive', label: 'Overdrive Surge' },
  '!boost': { eventId: 'overdrive', command: '!overdrive', label: 'Overdrive Surge' },
  '!emp': { eventId: 'emp', command: '!emp', label: 'EMP Nova' },
  '!nova': { eventId: 'emp', command: '!emp', label: 'EMP Nova' },
  '!chrono': { eventId: 'chrono', command: '!chrono', label: 'Chrono Dilation' },
  '!slow': { eventId: 'chrono', command: '!chrono', label: 'Chrono Dilation' },
  '!meteor': { eventId: 'meteor', command: '!meteor', label: 'Comet Barrage' },
  '!comet': { eventId: 'meteor', command: '!meteor', label: 'Comet Barrage' },
  '!surge': { eventId: 'surge', command: '!surge', label: 'Hunter Surge' },
  '!chaos': { eventId: 'surge', command: '!surge', label: 'Hunter Surge' },
  '!aegis': { eventId: 'aegis', command: '!aegis', label: 'Aegis Repair Drop' },
  '!heal': { eventId: 'aegis', command: '!aegis', label: 'Aegis Repair Drop' },
  '!shield': { eventId: 'aegis', command: '!aegis', label: 'Aegis Repair Drop' },
});

const POSTURE_ALIASES = Object.freeze({
  '!aggro': { posture: 'AGGRESSIVE', command: '!aggro', label: 'Aggressive Posture' },
  '!aggressive': { posture: 'AGGRESSIVE', command: '!aggro', label: 'Aggressive Posture' },
  '!graze': { posture: 'GRAZE_FARM', command: '!graze', label: 'Graze Farm Posture' },
  '!grazefarm': { posture: 'GRAZE_FARM', command: '!graze', label: 'Graze Farm Posture' },
  '!graze_farm': { posture: 'GRAZE_FARM', command: '!graze', label: 'Graze Farm Posture' },
  '!survive': { posture: 'SURVIVE', command: '!survive', label: 'Survive Posture' },
  '!safe': { posture: 'SURVIVE', command: '!survive', label: 'Survive Posture' },
  '!boss': { posture: 'BOSS_BURST', command: '!boss', label: 'Boss Burst Posture' },
  '!bossburst': { posture: 'BOSS_BURST', command: '!boss', label: 'Boss Burst Posture' },
  '!burst': { posture: 'BOSS_BURST', command: '!boss', label: 'Boss Burst Posture' },
});

/**
 * Parses viewer chat commands shared across YouTube Live Chat and Twitch IRC.
 * Supported commands:
 *   !1 | !2 | !3           -> draft / anomaly pick (index 0..2)
 *   !reroll                -> reroll current upgrade draft
 *   !banish 1..3           -> banish draft card (index 0..2)
 *   !aggro                 -> switch AI posture to AGGRESSIVE
 *   !graze                 -> switch AI posture to GRAZE_FARM
 *   !survive               -> switch AI posture to SURVIVE
 *   !boss                  -> switch AI posture to BOSS_BURST
 *
 * Returns null for regular chat messages or out-of-range arguments.
 */
export function parseChatCommand(text) {
  if (typeof text !== 'string') return null;
  const trimmed = text.trim();
  if (!trimmed.startsWith('!')) return null;

  const tokens = trimmed.split(/\s+/);
  const head = tokens[0].toLowerCase().replace(/[.,;:!?]+$/, '');
  const arg = (tokens[1] || '').toLowerCase().replace(/[.,;:!?]+$/, '');

  // !1, !2, !3
  if (head === '!1' || head === '!2' || head === '!3') {
    const slot = Number(head.slice(1));
    return {
      kind: 'pick',
      type: 'pick',
      index: slot - 1,
      command: head,
      label: `Choice ${slot}`,
      raw: trimmed,
    };
  }

  // !reroll
  if (head === '!reroll') {
    return {
      kind: 'reroll',
      type: 'reroll',
      index: null,
      command: '!reroll',
      label: 'Reroll Draft',
      raw: trimmed,
    };
  }

  // !banish 1..3 or !banish1..3
  if (head === '!banish') {
    if (arg === '1' || arg === '2' || arg === '3') {
      const slot = Number(arg);
      return {
        kind: 'banish',
        type: 'banish',
        index: slot - 1,
        command: `!banish ${slot}`,
        label: `Banish ${slot}`,
        raw: trimmed,
      };
    }
    return null;
  }

  const compactBanish = /^!banish([123])$/.exec(head);
  if (compactBanish) {
    const slot = Number(compactBanish[1]);
    return {
      kind: 'banish',
      type: 'banish',
      index: slot - 1,
      command: `!banish ${slot}`,
      label: `Banish ${slot}`,
      raw: trimmed,
    };
  }

  // Posture votes: !aggro, !graze, !survive, !boss
  const postureEntry = POSTURE_ALIASES[head];
  if (postureEntry) {
    return {
      kind: 'posture',
      type: 'posture',
      posture: postureEntry.posture,
      index: null,
      command: postureEntry.command,
      label: postureEntry.label,
      raw: trimmed,
    };
  }

  // Real-time non-interruptive world events: !overdrive, !emp, !chrono, !meteor, !surge, !aegis
  const eventEntry = WORLD_EVENT_ALIASES[head];
  if (eventEntry) {
    return {
      kind: 'event',
      type: 'event',
      eventId: eventEntry.eventId,
      index: null,
      command: eventEntry.command,
      label: eventEntry.label,
      raw: trimmed,
    };
  }

  return null;
}

/**
 * Deduplicating cross-platform viewer vote aggregator (YouTube + Twitch).
 * Each viewer holds at most one active draft vote and one active posture vote;
 * re-voting updates their selection cleanly without vote stuffing.
 */
export function createVoteAggregator({ postureWindowMs = 45000 } = {}) {
  const draftVotesByUser = new Map(); // userKey -> { kind, index, timestamp }
  const postureVotesByUser = new Map(); // userKey -> { posture, timestamp }

  function pruneExpiredPostures(now) {
    if (!Number.isFinite(postureWindowMs) || postureWindowMs <= 0) return;
    for (const [key, entry] of postureVotesByUser.entries()) {
      if (now - entry.timestamp > postureWindowMs) {
        postureVotesByUser.delete(key);
      }
    }
  }

  function normalizeRecordArgs(first, second, third) {
    if (first && typeof first === 'object' && !Array.isArray(first)) {
      const platform = String(first.platform || 'chat').toLowerCase();
      const user = String(first.userId || first.authorId || first.user || first.author || 'anon').toLowerCase();
      const cmd = typeof first.command === 'string'
        ? parseChatCommand(first.command)
        : (first.command || (typeof first.text === 'string' ? parseChatCommand(first.text) : null));
      const now = Number.isFinite(first.now) ? first.now : Date.now();
      return { userKey: `${platform}:${user}`, cmd, now };
    }

    const userKey = String(first || 'chat:anon').toLowerCase();
    const cmd = typeof second === 'string' ? parseChatCommand(second) : second;
    const now = Number.isFinite(third) ? third : Date.now();
    return { userKey, cmd, now };
  }

  function getSummary(now = Date.now()) {
    pruneExpiredPostures(now);

    const pick = [0, 0, 0];
    let reroll = 0;
    const banish = [0, 0, 0];

    for (const vote of draftVotesByUser.values()) {
      if (vote.kind === 'pick' && vote.index >= 0 && vote.index <= 2) {
        pick[vote.index] += 1;
      } else if (vote.kind === 'reroll') {
        reroll += 1;
      } else if (vote.kind === 'banish' && vote.index >= 0 && vote.index <= 2) {
        banish[vote.index] += 1;
      }
    }

    const totalDraftVotes =
      pick[0] + pick[1] + pick[2] + reroll + banish[0] + banish[1] + banish[2];

    // Determine winning draft command deterministically (picks break ties before reroll/banish)
    const draftCandidates = [
      { kind: 'pick', index: 0, command: '!1', votes: pick[0] },
      { kind: 'pick', index: 1, command: '!2', votes: pick[1] },
      { kind: 'pick', index: 2, command: '!3', votes: pick[2] },
      { kind: 'reroll', index: null, command: '!reroll', votes: reroll },
      { kind: 'banish', index: 0, command: '!banish 1', votes: banish[0] },
      { kind: 'banish', index: 1, command: '!banish 2', votes: banish[1] },
      { kind: 'banish', index: 2, command: '!banish 3', votes: banish[2] },
    ];
    let draftWinner = null;
    for (const cand of draftCandidates) {
      if (cand.votes <= 0) continue;
      if (!draftWinner || cand.votes > draftWinner.votes) {
        draftWinner = {
          kind: cand.kind,
          index: cand.index,
          command: cand.command,
          votes: cand.votes,
          share: totalDraftVotes > 0 ? Number((cand.votes / totalDraftVotes).toFixed(3)) : 0,
        };
      }
    }

    const posture = {
      AGGRESSIVE: 0,
      GRAZE_FARM: 0,
      SURVIVE: 0,
      BOSS_BURST: 0,
    };
    for (const vote of postureVotesByUser.values()) {
      if (Object.hasOwn(posture, vote.posture)) {
        posture[vote.posture] += 1;
      }
    }

    const totalPostureVotes =
      posture.AGGRESSIVE + posture.GRAZE_FARM + posture.SURVIVE + posture.BOSS_BURST;

    let postureWinner = null;
    for (const [name, votes] of Object.entries(posture)) {
      if (votes <= 0) continue;
      if (!postureWinner || votes > postureWinner.votes) {
        postureWinner = {
          posture: name,
          votes,
          share: totalPostureVotes > 0 ? Number((votes / totalPostureVotes).toFixed(3)) : 0,
        };
      }
    }

    const uniqueVoters = new Set([
      ...draftVotesByUser.keys(),
      ...postureVotesByUser.keys(),
    ]);

    return {
      totalDraftVotes,
      totalPostureVotes,
      totalVotes: totalDraftVotes + totalPostureVotes,
      recentVoters: uniqueVoters.size,
      draft: {
        pick,
        reroll,
        banish,
      },
      draftWinner,
      posture,
      postureWinner,
      counts: {
        '!1': pick[0],
        '!2': pick[1],
        '!3': pick[2],
        '!reroll': reroll,
        '!banish 1': banish[0],
        '!banish 2': banish[1],
        '!banish 3': banish[2],
        '!aggro': posture.AGGRESSIVE,
        '!graze': posture.GRAZE_FARM,
        '!survive': posture.SURVIVE,
        '!boss': posture.BOSS_BURST,
      },
    };
  }

  function recordVote(first, second, third) {
    const { userKey, cmd, now } = normalizeRecordArgs(first, second, third);
    if (!cmd || !cmd.kind) {
      return { accepted: false, command: null, summary: getSummary(now) };
    }

    if (cmd.kind === 'posture' && cmd.posture) {
      postureVotesByUser.set(userKey, { posture: cmd.posture, timestamp: now });
      return { accepted: true, command: cmd, summary: getSummary(now) };
    }

    if (cmd.kind === 'pick' || cmd.kind === 'reroll' || cmd.kind === 'banish') {
      draftVotesByUser.set(userKey, {
        kind: cmd.kind,
        index: cmd.index ?? null,
        timestamp: now,
      });
      return { accepted: true, command: cmd, summary: getSummary(now) };
    }

    return { accepted: false, command: null, summary: getSummary(now) };
  }

  function resetDraftVotes() {
    draftVotesByUser.clear();
  }

  function resetPostureVotes() {
    postureVotesByUser.clear();
  }

  function reset() {
    draftVotesByUser.clear();
    postureVotesByUser.clear();
  }

  return {
    recordVote,
    getSummary,
    resetDraftVotes,
    resetPostureVotes,
    reset,
  };
}

/**
 * YouTube Data API v3 Live Chat bridge with OAuth2 token refresh, adaptive polling,
 * command extraction, and rate-limited AI commentary posting.
 */
export function createYouTubeChatBridge({
  clientId,
  clientSecret,
  refreshToken,
  broadcastId = '',
  liveChatId: initialLiveChatId = '',
  pollMinIntervalMs = 5000,
  idlePollIntervalMs = 12000,
  sendMinIntervalMs = 30000,
  fetchImpl = globalThis.fetch,
  onMessage,
  onCommand,
  onError,
  onLog,
} = {}) {
  const baseSecrets = [clientSecret, refreshToken].filter(Boolean);
  let recentTokens = [];
  const getSecrets = () => [...baseSecrets, ...recentTokens];
  let accessToken = '';
  let tokenExpiresAt = 0;
  let activeLiveChatId = initialLiveChatId || '';
  let nextPageToken = '';
  let running = false;
  let pollTimer = null;
  let lastSendAt = 0;
  let lastViewerMsgAt = 0;
  let initialPollDone = false;
  let consecutiveErrors = 0;
  let apiDisabledLogged = false;
  let apiDisabled = false;
  let quotaExhausted = false;
  const seenMessageIds = new Set();
  const recentSentTexts = new Set();

  const log = (msg) => {
    if (typeof onLog === 'function') {
      onLog(redactText(String(msg), getSecrets()));
    }
  };

  const reportError = (err) => {
    const safeMsg = redactText(err?.message || String(err), getSecrets());
    if (typeof onError === 'function') {
      onError(new Error(safeMsg));
    } else {
      log(`[youtube-chat] error: ${safeMsg}`);
    }
  };

  function rememberMessageId(id) {
    if (!id) return false;
    if (seenMessageIds.has(id)) return false;
    seenMessageIds.add(id);
    if (seenMessageIds.size > 2000) {
      const oldest = seenMessageIds.values().next().value;
      if (oldest) seenMessageIds.delete(oldest);
    }
    return true;
  }

  async function ensureAccessToken(forceRefresh = false) {
    if (!forceRefresh && accessToken && Date.now() < tokenExpiresAt - 60000) {
      return accessToken;
    }
    if (!clientId || !clientSecret || !refreshToken) {
      throw new Error('YouTube OAuth2 credentials incomplete (YOUTUBE_CLIENT_ID/SECRET/REFRESH_TOKEN).');
    }

    const body = new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: refreshToken,
      grant_type: 'refresh_token',
    });

    const res = await fetchImpl(OAUTH_TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
      signal: AbortSignal.timeout(10000),
    });

    if (!res.ok) {
      throw new Error(`YouTube OAuth token refresh failed with HTTP ${res.status}`);
    }

    const data = await res.json();
    if (!data?.access_token) {
      throw new Error('YouTube OAuth token refresh response missing access_token');
    }

    accessToken = data.access_token;
    recentTokens.push(accessToken);
    if (recentTokens.length > 2) recentTokens = recentTokens.slice(-2);
    const expiresSec = Number(data.expires_in) || 3500;
    tokenExpiresAt = Date.now() + expiresSec * 1000;
    return accessToken;
  }

  async function youtubeApi(endpoint, { method = 'GET', query = {}, body = null } = {}) {
    const token = await ensureAccessToken();
    const url = new URL(`${YT_API_BASE}/${endpoint}`);
    for (const [k, v] of Object.entries(query)) {
      if (v !== undefined && v !== null && String(v).length > 0) {
        url.searchParams.set(k, String(v));
      }
    }

    const headers = {
      Authorization: `Bearer ${token}`,
      Accept: 'application/json',
    };
    const fetchOpts = {
      method,
      headers,
      signal: AbortSignal.timeout(10000),
    };
    if (body !== null) {
      headers['Content-Type'] = 'application/json';
      fetchOpts.body = JSON.stringify(body);
    }

    let res = await fetchImpl(url.toString(), fetchOpts);
    if (res.status === 401) {
      const freshToken = await ensureAccessToken(true);
      fetchOpts.headers.Authorization = `Bearer ${freshToken}`;
      res = await fetchImpl(url.toString(), fetchOpts);
    }

    if (!res.ok) {
      const text = await res.text().catch(() => '');
      const safeBody = redactText(text.slice(0, 600), getSecrets());
      const err = new Error(`YouTube API ${endpoint} HTTP ${res.status}: ${safeBody.slice(0, 240)}`);
      err.status = res.status;
      err.rawBody = safeBody;
      throw err;
    }
    return res.json();
  }

  async function resolveLiveChatId() {
    if (activeLiveChatId) return activeLiveChatId;

    const query = broadcastId
      ? { part: 'snippet,status', id: broadcastId }
      : { part: 'snippet,status', broadcastStatus: 'active', broadcastType: 'all' };

    const data = await youtubeApi('liveBroadcasts', { query });
    const items = Array.isArray(data?.items) ? data.items : [];
    const chosen = items.find((item) => item?.snippet?.liveChatId);
    if (!chosen) {
      throw new Error(
        broadcastId
          ? `No active liveChatId found for broadcastId "${broadcastId}".`
          : 'No active YouTube Live broadcast found on this channel.',
      );
    }

    activeLiveChatId = chosen.snippet.liveChatId;
    log(`[youtube-chat] Attached to live broadcast "${chosen.snippet.title || chosen.id}"`);
    return activeLiveChatId;
  }

  async function pollOnce() {
    if (!running) return;
    let nextDelay = Math.max(2500, pollMinIntervalMs);

    try {
      const chatId = await resolveLiveChatId();
      const data = await youtubeApi('liveChat/messages', {
        query: {
          liveChatId: chatId,
          part: 'snippet,authorDetails',
          maxResults: 200,
          pageToken: nextPageToken,
        },
      });

      consecutiveErrors = 0;
      apiDisabled = false;
      apiDisabledLogged = false;
      quotaExhausted = false;
      if (data?.nextPageToken) {
        nextPageToken = data.nextPageToken;
      }
      const chatRecentlyActive = lastViewerMsgAt > 0 && Date.now() - lastViewerMsgAt < 180000;
      const baseFloor = chatRecentlyActive ? pollMinIntervalMs : Math.max(pollMinIntervalMs, idlePollIntervalMs);
      if (Number.isFinite(data?.pollingIntervalMillis)) {
        nextDelay = Math.max(baseFloor, Number(data.pollingIntervalMillis));
      } else {
        nextDelay = baseFloor;
      }

      const items = Array.isArray(data?.items) ? data.items : [];
      for (const item of items) {
        const msgId = item?.id || '';
        if (!rememberMessageId(msgId)) continue;

        // Skip backlog messages returned by the very first poll so stale chat votes aren't replayed.
        if (!initialPollDone) continue;

        const text =
          item?.snippet?.displayMessage ||
          item?.snippet?.textMessageDetails?.messageText ||
          '';
        if (!text) continue;
        // Skip our own bot replies echoed back by YouTube Live Chat
        if (recentSentTexts.has(text.trim())) continue;

        lastViewerMsgAt = Date.now();
        nextDelay = Math.max(pollMinIntervalMs, Number(data?.pollingIntervalMillis) || pollMinIntervalMs);

        const authorDetails = item?.authorDetails || {};
        const message = {
          platform: 'youtube',
          id: msgId,
          author: authorDetails.displayName || 'Viewer',
          authorId: authorDetails.channelId || authorDetails.displayName || msgId,
          text,
          publishedAt: item?.snippet?.publishedAt || new Date().toISOString(),
          isModerator: Boolean(authorDetails.isChatModerator),
          isOwner: Boolean(authorDetails.isChatOwner),
        };

        if (typeof onMessage === 'function') {
          onMessage(message);
        }

        const command = parseChatCommand(text);
        if (command && typeof onCommand === 'function') {
          onCommand({
            platform: 'youtube',
            author: message.author,
            authorId: message.authorId,
            text,
            command,
          });
        }
      }

      initialPollDone = true;
    } catch (err) {
      consecutiveErrors += 1;
      const bodyText = `${err?.rawBody || ''} ${err?.message || ''}`;
      const isApiDisabled =
        err?.status === 403 &&
        /has not been used in project|SERVICE_DISABLED|accessNotConfigured/i.test(bodyText);
      const isQuotaExceeded =
        err?.status === 403 && /quotaExceeded|dailyLimitExceeded/i.test(bodyText);

      if (isApiDisabled) {
        apiDisabled = true;
        if (!apiDisabledLogged) {
          apiDisabledLogged = true;
          const urlMatch = bodyText.match(/https:\/\/console\.developers\.google\.com\/[^\s"'\\]+/);
          const enableUrl = urlMatch
            ? urlMatch[0]
            : 'https://console.cloud.google.com/apis/library/youtube.googleapis.com';
          reportError(
            new Error(
              `YouTube Data API v3 is disabled on this GCP project. Enable it at ${enableUrl} (retrying quietly every 60s).`,
            ),
          );
        }
        nextDelay = 60000;
      } else if (isQuotaExceeded) {
        if (!quotaExhausted) {
          quotaExhausted = true;
          reportError(new Error('YouTube Data API v3 daily quota exceeded; backing off quietly to 15m intervals until reset.'));
        }
        nextDelay = 900000;
      } else {
        reportError(err);
        nextDelay = Math.min(30000, Math.max(pollMinIntervalMs, 3000 * consecutiveErrors));
      }
    }

    if (running) {
      pollTimer = setTimeout(() => {
        void pollOnce();
      }, nextDelay);
      pollTimer.unref?.();
    }
  }

  async function sendChat(text) {
    if (!running || !activeLiveChatId || quotaExhausted) return false;
    const clean = String(text || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 195);
    if (!clean) return false;

    const now = Date.now();
    if (now - lastSendAt < sendMinIntervalMs) {
      return false;
    }
    lastSendAt = now;
    recentSentTexts.add(clean);
    if (recentSentTexts.size > 20) {
      const oldest = recentSentTexts.values().next().value;
      if (oldest) recentSentTexts.delete(oldest);
    }

    try {
      await youtubeApi('liveChat/messages', {
        method: 'POST',
        query: { part: 'snippet' },
        body: {
          snippet: {
            liveChatId: activeLiveChatId,
            type: 'textMessageEvent',
            textMessageDetails: {
              messageText: clean,
            },
          },
        },
      });
      return true;
    } catch (err) {
      reportError(err);
      return false;
    }
  }

  async function start() {
    if (running) return;
    running = true;
    initialPollDone = false;
    log('[youtube-chat] Starting YouTube Live Chat bridge...');
    await pollOnce();
  }

  function stop() {
    running = false;
    if (pollTimer) {
      clearTimeout(pollTimer);
      pollTimer = null;
    }
  }

  return {
    start,
    stop,
    sendChat,
    pollOnce,
    getStatus: () => ({
      running,
      connected: running && Boolean(activeLiveChatId),
      hasLiveChatId: Boolean(activeLiveChatId),
      apiDisabled,
      quotaExhausted,
      consecutiveErrors,
    }),
  };
}

/**
 * Safely writes or updates a single KEY=VALUE entry in `~/.config/aether-rift/stream.env`
 * while preserving all other lines and enforcing `0700` dir / `0600` file permissions.
 */
function upsertEnvSecret(envPath, key, value) {
  const dir = path.dirname(envPath);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.chmodSync(dir, 0o700);

  let content = '';
  if (fs.existsSync(envPath)) {
    content = fs.readFileSync(envPath, 'utf8');
  }

  const lineRegex = new RegExp(`^\\s*(?:export\\s+)?${key}=.*$`, 'm');
  const escaped = value.includes(' ') || value.includes('#') ? `"${value}"` : value;
  const replacement = `${key}=${escaped}`;

  if (lineRegex.test(content)) {
    content = content.replace(lineRegex, replacement);
  } else {
    const suffix = content.length > 0 && !content.endsWith('\n') ? '\n' : '';
    content = `${content}${suffix}${replacement}\n`;
  }

  fs.writeFileSync(envPath, content, { encoding: 'utf8', mode: 0o600 });
  fs.chmodSync(envPath, 0o600);
}

/**
 * Interactive loopback OAuth2 helper:
 *   node broadcast/youtube_chat.mjs --auth [--port 8799]
 */
async function runOAuthCli(argv) {
  const portFlagIdx = argv.indexOf('--port');
  const requestedPort = portFlagIdx >= 0 ? Number(argv[portFlagIdx + 1]) || 8799 : 8799;

  const { env, envPath } = loadStreamEnv(DEFAULT_STREAM_ENV_PATH);
  const clientId = env.YOUTUBE_CLIENT_ID;
  const clientSecret = env.YOUTUBE_CLIENT_SECRET;

  if (!clientId || !clientSecret) {
    console.error(
      `Missing YOUTUBE_CLIENT_ID or YOUTUBE_CLIENT_SECRET.\n` +
      `Run \`npm run auth:setup\` first, paste your Google Cloud Desktop OAuth Client ID & Secret into:\n` +
      `  ${envPath}\n` +
      `Then re-run \`node broadcast/youtube_chat.mjs --auth\`.`,
    );
    process.exit(1);
  }

  const state = crypto.randomBytes(20).toString('hex');

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', `http://127.0.0.1:${requestedPort}`);
      if (url.pathname !== '/oauth2callback') {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not found');
        return;
      }

      const returnedState = url.searchParams.get('state');
      const code = url.searchParams.get('code');
      const errParam = url.searchParams.get('error');

      if (errParam) {
        res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end(`OAuth authorization declined: ${errParam}`);
        console.error(`[youtube-auth] Authorization error: ${errParam}`);
        server.close();
        process.exit(1);
      }

      if (!code || returnedState !== state) {
        res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Invalid OAuth callback state or missing code.');
        return;
      }

      const redirectUri = `http://127.0.0.1:${server.address().port}/oauth2callback`;
      const tokenRes = await fetch(OAUTH_TOKEN_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          code,
          client_id: clientId,
          client_secret: clientSecret,
          redirect_uri: redirectUri,
          grant_type: 'authorization_code',
        }).toString(),
        signal: AbortSignal.timeout(15000),
      });

      if (!tokenRes.ok) {
        throw new Error(`Token exchange failed with HTTP ${tokenRes.status}`);
      }

      const tokenData = await tokenRes.json();
      if (!tokenData.refresh_token) {
        throw new Error(
          'Google OAuth did not return a refresh_token. Revoke prior app consent at https://myaccount.google.com/permissions and retry.',
        );
      }

      upsertEnvSecret(envPath, 'YOUTUBE_REFRESH_TOKEN', tokenData.refresh_token);

      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(
        '<!doctype html><meta charset="utf-8"><title>AETHER RIFT YouTube Auth</title>' +
        '<body style="background:#050814;color:#38f9ff;font-family:monospace;padding:32px">' +
        '<h1>AETHER RIFT — YouTube OAuth Connected</h1>' +
        '<p>Refresh token stored securely in <code>~/.config/aether-rift/stream.env</code> (mode 0600). You may close this tab.</p>' +
        '</body>',
      );

      console.log(`[youtube-auth] Success! YOUTUBE_REFRESH_TOKEN saved to ${envPath} (chmod 0600, value redacted).`);
      server.close();
      process.exit(0);
    } catch (err) {
      const safeMsg = redactText(err?.message || String(err), [clientSecret]);
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(`OAuth exchange failed: ${safeMsg}`);
      console.error(`[youtube-auth] ${safeMsg}`);
      server.close();
      process.exit(1);
    }
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(requestedPort, '127.0.0.1', resolve);
  });

  const actualPort = server.address().port;
  const redirectUri = `http://127.0.0.1:${actualPort}/oauth2callback`;
  const authUrl = new URL(OAUTH_AUTH_URL);
  authUrl.searchParams.set('client_id', clientId);
  authUrl.searchParams.set('redirect_uri', redirectUri);
  authUrl.searchParams.set('response_type', 'code');
  authUrl.searchParams.set('scope', YT_CHAT_SCOPE);
  authUrl.searchParams.set('access_type', 'offline');
  authUrl.searchParams.set('prompt', 'consent');
  authUrl.searchParams.set('state', state);

  console.log('\n=== AETHER RIFT v2.0 — YouTube Live Chat OAuth2 Setup ===');
  console.log(`Listening on loopback callback: ${redirectUri}`);
  console.log('\nOpen this URL in your browser and authorize your streaming channel:\n');
  console.log(authUrl.toString());
  console.log('\nWaiting for Google OAuth2 callback... (Press Ctrl+C to cancel)\n');
}

const isMain =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  if (process.argv.includes('--auth')) {
    runOAuthCli(process.argv.slice(2)).catch((err) => {
      console.error(`[youtube-auth] Fatal error: ${err?.message || String(err)}`);
      process.exit(1);
    });
  } else {
    console.log(
      'Usage:\n  node broadcast/youtube_chat.mjs --auth [--port 8799]\n' +
      'Exchanges Google OAuth2 Desktop credentials for a YouTube Live Chat refresh token.',
    );
  }
}
