/**
 * AETHER RIFT v2.0 — Twitch IRC Live Chat Bridge over Native Node.js 24 WebSocket
 *
 * Zero external npm dependencies:
 * - Connects to `wss://irc-ws.chat.twitch.tv:443` via global `WebSocket`.
 * - Handles IRCv3 tags, `PASS`/`NICK`/`JOIN`, automatic `PING` -> `PONG`, `RECONNECT`,
 *   `PRIVMSG` command extraction (shared with `youtube_chat.mjs`), and rate-limited replies.
 * - Strict secret hygiene (INV-SEC): OAuth token is never logged.
 */

import { parseChatCommand } from './youtube_chat.mjs';
import { redactText } from './ffmpeg_pipeline.mjs';

export const TWITCH_IRC_WS_URL = 'wss://irc-ws.chat.twitch.tv:443';

/**
 * Unescapes IRCv3 tag values per IRCv3 Message Tags spec.
 */
function unescapeIrcTagValue(value) {
  if (!value) return '';
  let out = '';
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i];
    if (ch === '\\' && i + 1 < value.length) {
      const next = value[i + 1];
      if (next === ':') out += ';';
      else if (next === 's') out += ' ';
      else if (next === '\\') out += '\\';
      else if (next === 'r') out += '\r';
      else if (next === 'n') out += '\n';
      else out += next;
      i += 1;
    } else {
      out += ch;
    }
  }
  return out;
}

/**
 * Parses a single raw IRC / Twitch IRCv3 line into structured fields.
 * Supports `@tags :prefix COMMAND params :trailing text`.
 */
export function parseIrcLine(raw) {
  if (typeof raw !== 'string') return null;
  const line = raw.replace(/\r?\n$/, '');
  if (!line.trim()) return null;

  let cursor = 0;
  const tags = {};

  // Optional IRCv3 tags section (@key=val;key2=val2)
  if (line[cursor] === '@') {
    const spaceIdx = line.indexOf(' ', cursor);
    if (spaceIdx === -1) return null;
    const rawTags = line.slice(1, spaceIdx).split(';');
    for (const pair of rawTags) {
      if (!pair) continue;
      const eqIdx = pair.indexOf('=');
      if (eqIdx === -1) {
        tags[pair] = '';
      } else {
        const k = pair.slice(0, eqIdx);
        const v = unescapeIrcTagValue(pair.slice(eqIdx + 1));
        tags[k] = v;
      }
    }
    cursor = spaceIdx + 1;
    while (line[cursor] === ' ') cursor += 1;
  }

  // Optional prefix (:nick!user@host or :tmi.twitch.tv)
  let prefix = '';
  let nick = '';
  if (line[cursor] === ':') {
    const spaceIdx = line.indexOf(' ', cursor);
    if (spaceIdx === -1) return null;
    prefix = line.slice(cursor + 1, spaceIdx);
    const bangIdx = prefix.indexOf('!');
    nick = (bangIdx >= 0 ? prefix.slice(0, bangIdx) : prefix).toLowerCase();
    cursor = spaceIdx + 1;
    while (line[cursor] === ' ') cursor += 1;
  }

  // Command
  const nextSpace = line.indexOf(' ', cursor);
  let command = '';
  if (nextSpace === -1) {
    command = line.slice(cursor).toUpperCase();
    cursor = line.length;
  } else {
    command = line.slice(cursor, nextSpace).toUpperCase();
    cursor = nextSpace + 1;
  }

  // Params + optional trailing :text
  const params = [];
  let trailing = '';
  while (cursor < line.length) {
    while (line[cursor] === ' ') cursor += 1;
    if (cursor >= line.length) break;
    if (line[cursor] === ':') {
      trailing = line.slice(cursor + 1);
      params.push(trailing);
      break;
    }
    const sp = line.indexOf(' ', cursor);
    if (sp === -1) {
      params.push(line.slice(cursor));
      break;
    }
    params.push(line.slice(cursor, sp));
    cursor = sp + 1;
  }

  const isPrivmsg = command === 'PRIVMSG';
  const channel = isPrivmsg && params[0] ? params[0].replace(/^#/, '').toLowerCase() : null;
  const text = isPrivmsg ? (trailing || params[1] || '') : trailing;
  const author = tags['display-name'] || nick || 'Viewer';
  const authorId = tags['user-id'] || nick || author.toLowerCase();
  const badges = String(tags.badges || '');
  const isBroadcaster = badges.includes('broadcaster/');
  const isMod = tags.mod === '1' || badges.includes('moderator/') || isBroadcaster;

  return {
    raw: line,
    tags,
    prefix,
    nick,
    command,
    params,
    channel,
    text,
    author,
    authorId,
    isMod,
    isBroadcaster,
  };
}

/**
 * Creates a resilient Twitch IRC WebSocket bridge using Node 24's built-in global `WebSocket`.
 */
export function createTwitchChatBridge({
  username,
  oauthToken,
  channel,
  wsUrl = TWITCH_IRC_WS_URL,
  WebSocketImpl = globalThis.WebSocket,
  sendMinIntervalMs = 1800,
  reconnectDelayMs = 4000,
  onMessage,
  onCommand,
  onError,
  onLog,
} = {}) {
  const cleanUser = String(username || '').replace(/[\r\n\s]+/g, '').toLowerCase();
  const cleanChannel = String(channel || '').replace(/[\r\n\s]+/g, '').replace(/^#/, '').toLowerCase();
  const rawToken = String(oauthToken || '').replace(/[\r\n\s]+/g, '');
  const normalizedToken = rawToken
    ? (rawToken.startsWith('oauth:') ? rawToken : `oauth:${rawToken}`)
    : '';
  const secrets = [
    typeof oauthToken === 'string' ? oauthToken.trim() : '',
    rawToken,
    normalizedToken,
  ].filter(Boolean);

  let ws = null;
  let running = false;
  let connected = false;
  let joined = false;
  let anonymousReadOnly = false;
  let anonNick = '';
  let reconnectTimer = null;
  let reconnectAttempt = 0;
  let lastSendAt = 0;

  const log = (msg) => {
    if (typeof onLog === 'function') {
      onLog(redactText(String(msg), secrets));
    }
  };

  const reportError = (err) => {
    const safeMsg = redactText(err?.message || String(err), secrets);
    if (typeof onError === 'function') {
      onError(new Error(safeMsg));
    } else {
      log(`[twitch-chat] error: ${safeMsg}`);
    }
  };

  function rawSend(line) {
    if (!ws || ws.readyState !== 1) return false;
    try {
      ws.send(`${line}\r\n`);
      return true;
    } catch (err) {
      reportError(err);
      return false;
    }
  }

  function scheduleReconnect() {
    if (!running || reconnectTimer) return;
    reconnectAttempt += 1;
    const delay = Math.min(30000, reconnectDelayMs * Math.min(6, reconnectAttempt));
    log(`[twitch-chat] Reconnecting to #${cleanChannel} in ${Math.round(delay / 1000)}s...`);
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      if (running) connect();
    }, delay);
    reconnectTimer.unref?.();
  }

  function handleIncomingLine(rawLine) {
    const parsed = parseIrcLine(rawLine);
    if (!parsed) return;

    if (parsed.command === 'PING') {
      const payload = parsed.text || parsed.params[0] || 'tmi.twitch.tv';
      rawSend(`PONG :${payload}`);
      return;
    }

    if (parsed.command === '001') {
      joined = true;
      reconnectAttempt = 0;
      if (anonymousReadOnly) {
        log(`[twitch-chat] Connected in read-only mode (${anonNick}) on #${cleanChannel} (viewer votes active)`);
      } else {
        log(`[twitch-chat] Authenticated as ${cleanUser} in #${cleanChannel}`);
      }
      return;
    }

    if (parsed.command === 'RECONNECT') {
      log('[twitch-chat] Twitch requested RECONNECT; cycling WebSocket cleanly...');
      try {
        ws?.close(1000, 'Twitch RECONNECT');
      } catch {
        // Ignore
      }
      return;
    }

    if (parsed.command === 'NOTICE') {
      const notice = parsed.text || '';
      if (/login authentication failed|improperly formatted auth/i.test(notice)) {
        if (!anonymousReadOnly) {
          anonymousReadOnly = true;
          anonNick = `justinfan${10000 + Math.floor(Math.random() * 89999)}`;
          reconnectAttempt = 0;
          reportError(
            new Error(
              `Twitch IRC auth rejected (${notice}); switching to anonymous read-only mode (${anonNick}) on #${cleanChannel} so live viewer votes remain active. Refresh TWITCH_OAUTH_TOKEN (chat:read + chat:edit) to enable bot chat replies.`,
            ),
          );
          try {
            ws?.close(1000, 'Switching to anonymous read-only IRC');
          } catch {
            // Ignore close error
          }
        }
      } else if (notice) {
        log(`[twitch-chat] NOTICE: ${notice}`);
      }
      return;
    }

    if (parsed.command === 'PRIVMSG') {
      // Prevent bot feedback loop on our own authenticated chat replies
      if (!anonymousReadOnly && parsed.nick && parsed.nick === cleanUser) return;

      const message = {
        platform: 'twitch',
        id: parsed.tags.id || `tw-${Date.now()}`,
        channel: parsed.channel || cleanChannel,
        author: parsed.author,
        authorId: parsed.authorId,
        text: parsed.text,
        publishedAt: new Date().toISOString(),
        isModerator: parsed.isMod,
        isOwner: parsed.isBroadcaster,
      };

      if (typeof onMessage === 'function') {
        onMessage(message);
      }

      const command = parseChatCommand(parsed.text);
      if (command && typeof onCommand === 'function') {
        onCommand({
          platform: 'twitch',
          author: message.author,
          authorId: message.authorId,
          text: parsed.text,
          command,
        });
      }
    }
  }

  function connect() {
    if (!cleanChannel) {
      reportError(new Error('Twitch IRC channel missing (TWITCH_CHANNEL).'));
      return;
    }
    if (!anonymousReadOnly && (!cleanUser || !normalizedToken)) {
      anonymousReadOnly = true;
      anonNick = `justinfan${10000 + Math.floor(Math.random() * 89999)}`;
      log(`[twitch-chat] No Twitch OAuth token provided; connecting read-only (${anonNick}) to #${cleanChannel}`);
    }
    if (typeof WebSocketImpl !== 'function') {
      reportError(new Error('Global WebSocket is unavailable in this Node.js runtime (requires Node 22+).'));
      return;
    }

    try {
      ws = new WebSocketImpl(wsUrl);
    } catch (err) {
      reportError(err);
      scheduleReconnect();
      return;
    }

    ws.addEventListener('open', () => {
      connected = true;
      rawSend('CAP REQ :twitch.tv/tags twitch.tv/commands');
      if (anonymousReadOnly) {
        rawSend(`NICK ${anonNick || 'justinfan48291'}`);
      } else {
        rawSend(`PASS ${normalizedToken}`);
        rawSend(`NICK ${cleanUser}`);
      }
      rawSend(`JOIN #${cleanChannel}`);
    });

    ws.addEventListener('message', (event) => {
      const payload = typeof event.data === 'string'
        ? event.data
        : Buffer.from(event.data).toString('utf8');
      const lines = payload.split(/\r?\n/);
      for (const line of lines) {
        if (line.trim()) handleIncomingLine(line);
      }
    });

    ws.addEventListener('error', (event) => {
      const msg = event?.message || event?.error?.message || 'Twitch WebSocket error';
      reportError(new Error(msg));
    });

    ws.addEventListener('close', () => {
      connected = false;
      joined = false;
      ws = null;
      if (running) {
        scheduleReconnect();
      }
    });
  }

  function sendChat(text) {
    if (!running || !connected || !cleanChannel || anonymousReadOnly) return false;
    // Strip CR/LF strictly to prevent IRC command injection
    const clean = String(text || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 480);
    if (!clean) return false;

    const now = Date.now();
    if (now - lastSendAt < sendMinIntervalMs) {
      return false;
    }
    lastSendAt = now;
    return rawSend(`PRIVMSG #${cleanChannel} :${clean}`);
  }

  function start() {
    if (running) return;
    running = true;
    log(`[twitch-chat] Connecting to #${cleanChannel} as ${cleanUser}...`);
    connect();
  }

  function stop() {
    running = false;
    connected = false;
    joined = false;
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    if (ws) {
      try {
        ws.close(1000, 'Shutdown');
      } catch {
        // Ignore close error
      }
      ws = null;
    }
  }

  return {
    start,
    stop,
    sendChat,
    getStatus: () => ({
      running,
      connected,
      joined,
      readOnly: anonymousReadOnly,
      channel: cleanChannel,
    }),
  };
}
