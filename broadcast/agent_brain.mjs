/**
 * AETHER RIFT v2.0 — Strategic Brain 2 LLM Bridge (Heuristic | Bare-Metal Codex | Local Ollama)
 *
 * Zero external npm dependencies — pure Node.js 24 stdlib.
 * - `mode: 'heuristic'` : Instant 0-quota esports strategist combining viewer votes + synergy/HP math.
 * - `mode: 'codex'`     : Persistent bare-metal `codex app-server --listen stdio://` with stderr
 *                         drained to a temp file (eliminates the 64 KiB macOS pipe deadlock!),
 *                         strict `timeoutMs` fallback to heuristic, and clean teardown on `dispose()`.
 * - `mode: 'ollama'`    : Local `http://127.0.0.1:11434/api/generate` with strict `timeoutMs` fallback.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

const VALID_POSTURES = new Set(['AGGRESSIVE', 'GRAZE_FARM', 'SURVIVE', 'BOSS_BURST']);

const SYNERGY_PAIRS = Object.freeze([
  ['forked_plasma', 'ricochet_prism'],
  ['gravity_tether', 'void_anchor'],
  ['chrono_leech', 'grazing_nova'],
  ['overdrive_drones', 'arc_conduit'],
  ['phase_capacitor', 'kinetic_thruster'],
  ['hull_nanites', 'reactive_plating'],
]);

const SURVIVAL_CARD_IDS = new Set([
  'hull_nanites',
  'reactive_plating',
  'aegis_shroud',
  'asc_aegis_surge',
  'syn_immortal_chassis',
  'phase_capacitor',
]);

const DECISION_OUTPUT_SCHEMA = Object.freeze({
  type: 'object',
  additionalProperties: false,
  required: ['posture', 'actionKind', 'actionIndex', 'commentary', 'reason'],
  properties: {
    posture: {
      type: 'string',
      enum: ['AGGRESSIVE', 'GRAZE_FARM', 'SURVIVE', 'BOSS_BURST'],
    },
    actionKind: {
      type: 'string',
      enum: ['none', 'pick', 'reroll', 'banish', 'anomaly'],
    },
    actionIndex: {
      type: 'integer',
      minimum: 0,
      maximum: 2,
    },
    commentary: {
      type: 'string',
    },
    reason: {
      type: 'string',
    },
  },
});

const CODEX_SYSTEM_INSTRUCTIONS = [
  'You are VEX-9, the live esports strategic co-pilot for AETHER RIFT v2.0 (60 Hz bullet-hell roguelite).',
  'Respond ONLY with a compact JSON object matching the required output schema.',
  'Rules:',
  '- Honor viewer chat vote majority when safe (never take Glass Cannon Void Pact at 1 HP).',
  '- Always pick Tier-2 Overclock Synergies (tier=2) immediately when offered.',
  '- Choose SURVIVE posture when HP <= 1 without Aegis shield; BOSS_BURST during boss fights; GRAZE_FARM when Chrono < 45% and HP >= 3; otherwise AGGRESSIVE.',
  '- Keep `commentary` in punchy, exciting broadcast English under 120 characters.',
].join('\n');

function clampInt(val, min, max, fallback = min) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.trunc(n)));
}

function sanitizeLine(text, maxLen = 140) {
  return String(text || '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function isInfiniteAscensionCard(card) {
  if (!card || typeof card !== 'object') return false;
  return (
    card.tier === 3 ||
    Boolean(card.isInfinite) ||
    String(card.id || '').startsWith('asc_')
  );
}

/**
 * Extracts normalized snapshot state regardless of whether the browser sends nested or flat telemetry.
 */
function normalizeSnapshot(snapshot = {}) {
  const s = snapshot && typeof snapshot === 'object' ? snapshot : {};
  const player = s.player && typeof s.player === 'object' ? s.player : {};
  const hp = Number.isFinite(s.hp) ? s.hp : (Number.isFinite(player.hp) ? player.hp : 5);
  const maxHp = Number.isFinite(s.maxHp) ? s.maxHp : (Number.isFinite(player.maxHp) ? player.maxHp : 5);
  const aegisShield = Number.isFinite(s.aegisShield)
    ? s.aegisShield
    : (Number.isFinite(player.aegisShield) ? player.aegisShield : 0);
  const chrono = Number.isFinite(s.chrono) ? s.chrono : (Number.isFinite(player.chrono) ? player.chrono : 50);
  const wave = Number.isFinite(s.wave) ? s.wave : 1;
  const loopCount = Number.isFinite(s.loopCount) ? s.loopCount : 1;
  const status = String(s.status || 'playing');
  const score = Number.isFinite(s.score) ? s.score : 0;
  const biomeName =
    (typeof s.biome === 'string' ? s.biome : s.biome?.name) ||
    s.biomeName ||
    'ACCRETION RIM';
  const boss = s.boss && typeof s.boss === 'object' ? s.boss : null;
  const dangerLevel = Number.isFinite(s.dangerLevel)
    ? s.dangerLevel
    : (Number.isFinite(s.aiTelemetry?.dangerLevel) ? s.aiTelemetry.dangerLevel : 0.25);
  const rerolls = Number.isFinite(s.rerolls)
    ? s.rerolls
    : (Number.isFinite(player.rerolls) ? player.rerolls : 0);
  const banishes = Number.isFinite(s.banishes)
    ? s.banishes
    : (Number.isFinite(player.banishes) ? player.banishes : 0);
  const upgrades = s.upgrades || player.upgrades || {};
  const synergies = Array.isArray(s.synergies)
    ? s.synergies
    : (Array.isArray(player.synergies) ? player.synergies : []);
  const pendingUpgrades = Array.isArray(s.pendingUpgrades) ? s.pendingUpgrades : [];
  const pendingAnomaly = s.pendingAnomaly && typeof s.pendingAnomaly === 'object'
    ? s.pendingAnomaly
    : null;

  return {
    status,
    wave,
    loopCount,
    score,
    biomeName,
    hp,
    maxHp,
    aegisShield,
    chrono,
    boss,
    dangerLevel,
    rerolls,
    banishes,
    upgrades,
    synergies,
    pendingUpgrades,
    pendingAnomaly,
  };
}

/**
 * Evaluates a single upgrade card for the zero-quota heuristic strategist.
 */
function scoreUpgradeCard(card, state) {
  if (!card || typeof card !== 'object') return -999;
  const id = String(card.id || '');
  const tier = Number(card.tier) || (
    id.startsWith('syn_') ? 2 : id.startsWith('asc_') ? 3 : id.startsWith('pact_') ? 4 : 1
  );

  let score = 50;

  // Tier-2 Overclock Synergies are game-defining power spikes
  if (tier === 2) {
    return 1000;
  }

  // Tier-4 Void Pacts: strong when healthy, dangerous when critical
  if (tier === 4) {
    if (id === 'pact_glass_cannon' && state.hp <= 2) return -150;
    return state.hp >= 3 ? 92 : 20;
  }

  // Tier-3 Infinite Ascensions: dependable high-wave scaling
  if (tier === 3) {
    if (id === 'asc_aegis_surge' && state.hp <= 2) return 220;
    return 98;
  }

  // Survival boost when hull is low
  if (state.hp <= 2 && SURVIVAL_CARD_IDS.has(id)) {
    score += 140;
  }

  // Synergy pair completion awareness
  const owned = state.upgrades || {};
  for (const [a, b] of SYNERGY_PAIRS) {
    if (id === a && (owned[b] || 0) > 0) score += 85 + (owned[b] || 0) * 20;
    if (id === b && (owned[a] || 0) > 0) score += 85 + (owned[a] || 0) * 20;
  }

  // Progressing a card closer to maxStacks unlocks Tier-2 Overclock Synergies faster
  const currentStacks = Number(owned[id] || card.stacks || 0);
  if (currentStacks > 0) {
    score += 24 * currentStacks;
  }

  // Rarity tie-breaker
  if (card.rarity === 'EPIC') score += 22;
  else if (card.rarity === 'RARE') score += 12;

  return score;
}

/**
 * Zero-quota deterministic-style strategic advisor for instant Brain 2 decisions.
 */
export function decideHeuristic(snapshot = {}, voteSummary = null) {
  const started = Date.now();
  const state = normalizeSnapshot(snapshot);
  const criticalHp = state.hp <= 1 && state.aegisShield <= 0;

  // 1. Determine optimal combat posture (honoring chat majority unless survival-critical)
  let posture = 'AGGRESSIVE';
  let postureReason = 'Sustained offensive pressure across active sector.';
  let viewerPostureHonored = false;

  if (criticalHp || (state.maxHp > 0 && state.hp / state.maxHp <= 0.22 && state.aegisShield === 0)) {
    posture = 'SURVIVE';
    postureReason = `Hull critical (${state.hp}/${state.maxHp}) — maximizing dodge margin.`;
  } else if (voteSummary?.postureWinner && voteSummary.postureWinner.votes >= 1) {
    const candidate = voteSummary.postureWinner.posture;
    if (VALID_POSTURES.has(candidate)) {
      posture = candidate;
      viewerPostureHonored = true;
      postureReason = `Chat consensus (${voteSummary.postureWinner.votes} vote${voteSummary.postureWinner.votes > 1 ? 's' : ''}) locked ${candidate}.`;
    }
  } else if (state.boss) {
    posture = 'BOSS_BURST';
    postureReason = `Boss encounter (${state.boss.name || 'APEX ENTITY'}) — Chrono burst window engaged.`;
  } else if (state.chrono < 45 && state.hp >= 3) {
    posture = 'GRAZE_FARM';
    postureReason = `Chrono gauge at ${Math.round(state.chrono)}% — farming tight projectile grazes.`;
  }

  // 2. Decide Upgrade Draft or Sector Anomaly action if currently paused on a choice
  let action = null;
  let commentary = '';
  let chatReply = null;

  if (state.status === 'upgrade_draft' && state.pendingUpgrades.length > 0) {
    const winner = voteSummary?.draftWinner;
    const cardCount = state.pendingUpgrades.length;

    if (winner && winner.votes >= 1) {
      if (winner.kind === 'pick' && winner.index >= 0 && winner.index < cardCount) {
        const chosen = state.pendingUpgrades[winner.index];
        action = { kind: 'pick', index: winner.index };
        commentary = `Chat takes #${winner.index + 1} ${chosen?.name || 'Module'} (${winner.votes}v) — locking build!`;
        chatReply = `Chat voted ${winner.command} -> Equipping ${chosen?.name || `Choice ${winner.index + 1}`}!`;
      } else if (winner.kind === 'reroll') {
        if (state.rerolls > 0) {
          action = { kind: 'reroll', index: 0 };
          commentary = `Chat triggers REROLL (${winner.votes}v) — spinning fresh Rift modules!`;
          chatReply = `Chat voted !reroll -> Cycling the upgrade draft!`;
        } else {
          commentary = `Chat called !reroll (0 charges left) — locking best available upgrade!`;
        }
      } else if (
        winner.kind === 'banish' &&
        state.banishes > 0 &&
        winner.index >= 0 &&
        winner.index < cardCount &&
        !isInfiniteAscensionCard(state.pendingUpgrades[winner.index])
      ) {
        const banished = state.pendingUpgrades[winner.index];
        action = { kind: 'banish', index: winner.index };
        commentary = `Chat banishes ${banished?.name || `slot ${winner.index + 1}`} from the Rift pool!`;
        chatReply = `Chat voted !banish ${winner.index + 1} -> Purged ${banished?.name || 'module'}!`;
      }
    }

    if (!action) {
      let bestIdx = 0;
      let bestScore = -Infinity;
      for (let i = 0; i < cardCount; i += 1) {
        const s = scoreUpgradeCard(state.pendingUpgrades[i], state);
        if (s > bestScore) {
          bestScore = s;
          bestIdx = i;
        }
      }
      const bestCard = state.pendingUpgrades[bestIdx];
      action = { kind: 'pick', index: bestIdx };
      if (bestCard?.tier === 2 || String(bestCard?.id || '').startsWith('syn_')) {
        commentary = `OVERCLOCK SYNERGY ONLINE: ${bestCard.name}! Brace for annihilation!`;
        chatReply = `OVERCLOCK SYNERGY UNLOCKED: ${bestCard.name}!`;
      } else if (bestCard?.tier === 3 || String(bestCard?.id || '').startsWith('asc_')) {
        commentary = `Infinite Ascension scaling: ${bestCard.name} stacked on Wave ${state.wave}!`;
      } else {
        commentary = `Drafting ${bestCard?.name || `Choice ${bestIdx + 1}`} to accelerate Loop ${state.loopCount} DPS.`;
      }
    }
  } else if (state.status === 'anomaly_event' && state.pendingAnomaly?.choices?.length > 0) {
    const choices = state.pendingAnomaly.choices;
    const winner = voteSummary?.draftWinner;
    let chosenIdx = state.hp <= 2 ? 0 : (choices.length > 1 ? 1 : 0);

    // Heuristic preference: if HP is low, pick the choice mentioning hull/heal/aegis/shield
    if (state.hp <= 2) {
      const safeIdx = choices.findIndex((c) =>
        /hull|heal|restore|aegis|shield/i.test(`${c?.label || ''} ${c?.effectSummary || ''}`),
      );
      if (safeIdx >= 0) chosenIdx = safeIdx;
    }

    if (winner?.kind === 'pick' && winner.index >= 0 && winner.index < choices.length) {
      chosenIdx = winner.index;
      const chosen = choices[chosenIdx];
      commentary = `Chat resolves Anomaly "${state.pendingAnomaly.title || 'Rift Signal'}" -> ${chosen?.label || `Option ${chosenIdx + 1}`}!`;
      chatReply = `Anomaly resolved by chat (${winner.command}): ${chosen?.label || `Option ${chosenIdx + 1}`}!`;
    } else {
      const chosen = choices[chosenIdx];
      commentary = `Sector Anomaly "${state.pendingAnomaly.title || 'Rift Signal'}": committing to ${chosen?.label || `Option ${chosenIdx + 1}`}.`;
    }

    action = { kind: 'anomaly', index: chosenIdx };
  } else {
    // Live combat commentary
    if (viewerPostureHonored) {
      commentary = `Chat commands ${posture.replace('_', ' ')} on Wave ${state.wave} (${state.biomeName})!`;
    } else if (state.boss) {
      const bossName = state.boss.name || 'APEX BOSS';
      const phase = state.boss.phase ? ` Phase ${state.boss.phase}` : '';
      commentary = `${bossName}${phase} engaged — weaving bullet curtains at 60 Hz!`;
    } else if (criticalHp) {
      commentary = `CLUTCH ALERT: 1 HP left on Wave ${state.wave}! Zero-margin evasion active!`;
    } else if (state.dangerLevel > 0.72) {
      commentary = `Extreme bullet density in ${state.biomeName} — Chrono-Shift & Phase-Dash ready!`;
    } else {
      commentary = `Loop ${state.loopCount} · Wave ${state.wave} (${state.biomeName}) — ${posture.replace('_', ' ')} tempo locked.`;
    }
  }

  return {
    source: 'heuristic',
    latencyMs: Math.max(0, Date.now() - started),
    posture,
    action,
    commentary: sanitizeLine(commentary, 140),
    reason: sanitizeLine(postureReason, 160),
    chatReply: chatReply ? sanitizeLine(chatReply, 180) : null,
  };
}

/**
 * Formats a compact prompt payload for Codex or Ollama Strategic Brain 2.
 */
function buildLlmPrompt(snapshot, voteSummary) {
  const state = normalizeSnapshot(snapshot);
  const compact = {
    status: state.status,
    wave: state.wave,
    loopCount: state.loopCount,
    biome: state.biomeName,
    score: state.score,
    hp: state.hp,
    maxHp: state.maxHp,
    aegisShield: state.aegisShield,
    chrono: Math.round(state.chrono),
    dangerLevel: Number(state.dangerLevel.toFixed(2)),
    rerolls: state.rerolls,
    banishes: state.banishes,
    synergies: state.synergies,
    boss: state.boss
      ? {
          name: state.boss.name,
          phase: state.boss.phase,
          hpPct: state.boss.maxHp > 0 ? Math.round((state.boss.hp / state.boss.maxHp) * 100) : null,
        }
      : null,
    pendingUpgrades: state.pendingUpgrades.map((c, idx) => ({
      index: idx,
      id: c.id,
      name: c.name,
      tier: c.tier,
      rarity: c.rarity,
      stacks: c.stacks,
      maxStacks: c.maxStacks,
    })),
    pendingAnomaly: state.pendingAnomaly
      ? {
          title: state.pendingAnomaly.title,
          choices: (state.pendingAnomaly.choices || []).map((c, idx) => ({
            index: idx,
            label: c.label,
            effectSummary: c.effectSummary,
          })),
        }
      : null,
    chatVotes: voteSummary
      ? {
          draftWinner: voteSummary.draftWinner,
          postureWinner: voteSummary.postureWinner,
          totalVotes: voteSummary.totalVotes,
        }
      : null,
  };

  return (
    `${CODEX_SYSTEM_INSTRUCTIONS}\n\n` +
    `GAME_STATE_JSON:\n${JSON.stringify(compact)}\n\n` +
    `Return ONLY valid JSON: {"posture":"AGGRESSIVE|GRAZE_FARM|SURVIVE|BOSS_BURST","actionKind":"none|pick|reroll|banish|anomaly","actionIndex":0,"commentary":"...","reason":"..."}`
  );
}

/**
 * Parses and validates LLM JSON text against live game state, falling back cleanly when malformed.
 */
function parseAndValidateLlmResponse(rawText, snapshot, source, startedMs) {
  const text = String(rawText || '').trim();
  if (!text) return null;

  let jsonStr = text;
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(text);
  if (fenced) {
    jsonStr = fenced[1].trim();
  } else {
    const startIdx = text.indexOf('{');
    const endIdx = text.lastIndexOf('}');
    if (startIdx >= 0 && endIdx > startIdx) {
      jsonStr = text.slice(startIdx, endIdx + 1);
    }
  }

  let parsed;
  try {
    parsed = JSON.parse(jsonStr);
  } catch {
    return null;
  }

  if (!parsed || typeof parsed !== 'object') return null;

  const state = normalizeSnapshot(snapshot);
  const posture = VALID_POSTURES.has(parsed.posture) ? parsed.posture : 'AGGRESSIVE';

  let action = null;
  const rawKind = String(parsed.actionKind || parsed.action?.kind || 'none').toLowerCase();
  const rawIdx = parsed.actionIndex ?? parsed.action?.index ?? 0;

  if (state.status === 'upgrade_draft' && state.pendingUpgrades.length > 0) {
    const maxIdx = state.pendingUpgrades.length - 1;
    if (rawKind === 'reroll' && state.rerolls > 0) {
      action = { kind: 'reroll', index: 0 };
    } else if (rawKind === 'banish' && state.banishes > 0) {
      const idx = clampInt(rawIdx, 0, maxIdx, 0);
      if (isInfiniteAscensionCard(state.pendingUpgrades[idx])) {
        return null;
      }
      action = { kind: 'banish', index: idx };
    } else if (rawKind === 'pick') {
      action = { kind: 'pick', index: clampInt(rawIdx, 0, maxIdx, 0) };
    }
  } else if (state.status === 'anomaly_event' && state.pendingAnomaly?.choices?.length > 0) {
    const maxIdx = state.pendingAnomaly.choices.length - 1;
    if (rawKind === 'anomaly' || rawKind === 'pick') {
      action = { kind: 'anomaly', index: clampInt(rawIdx, 0, maxIdx, 0) };
    }
  }

  const commentary = sanitizeLine(parsed.commentary, 140);
  if (!commentary) return null;

  return {
    source,
    latencyMs: Math.max(0, Date.now() - startedMs),
    posture,
    action,
    commentary,
    reason: sanitizeLine(parsed.reason || `${source} strategic call`, 160),
    chatReply: action ? sanitizeLine(commentary, 180) : null,
  };
}

/**
 * Persistent bare-metal `codex app-server --listen stdio://` adapter.
 * CRITICAL: Redirects child stderr directly to a temporary log file descriptor so
 * macOS's 64 KiB pipe buffer can NEVER deadlock the long-running broadcast server.
 */
function createCodexAppServerClient({
  codexBin = 'codex',
  model = 'gpt-6.2-sol',
  onLog,
}) {
  let proc = null;
  let stderrFd = null;
  let stderrPath = '';
  let threadId = null;
  let threadTurnCount = 0;
  const MAX_TURNS_PER_THREAD = 30;
  let initialized = false;
  let nextReqId = 1;
  let stdoutBuf = '';
  let activeTurn = null;
  const pendingRpc = new Map();

  const log = (msg) => {
    if (typeof onLog === 'function') onLog(`[brain:codex] ${msg}`);
  };

  function rejectAllPending(reason) {
    for (const entry of pendingRpc.values()) {
      clearTimeout(entry.timer);
      entry.reject(new Error(reason));
    }
    pendingRpc.clear();
    if (activeTurn) {
      const turn = activeTurn;
      activeTurn = null;
      turn.reject(new Error(reason));
    }
  }

  function handleJsonRpcMessage(msg) {
    if (!msg || typeof msg !== 'object') return;

    // Response to a client request
    if (msg.id !== undefined && pendingRpc.has(msg.id)) {
      const entry = pendingRpc.get(msg.id);
      pendingRpc.delete(msg.id);
      clearTimeout(entry.timer);
      if (msg.error) {
        entry.reject(new Error(msg.error.message || `JSON-RPC error ${msg.error.code}`));
      } else {
        entry.resolve(msg.result);
      }
      return;
    }

    // Server notifications during active turn
    if (typeof msg.method === 'string' && activeTurn) {
      const params = msg.params || {};
      if (msg.method === 'item/agentMessage/delta') {
        if (!params.threadId || params.threadId === threadId) {
          activeTurn.chunks.push(String(params.delta || ''));
        }
      } else if (msg.method === 'item/completed') {
        const item = params.item;
        if (item && (item.type === 'agentMessage' || item.type === 'agent_message')) {
          if (typeof item.text === 'string' && item.text.trim()) {
            activeTurn.finalText = item.text;
          }
        }
      } else if (msg.method === 'turn/completed') {
        if (!params.threadId || params.threadId === threadId) {
          const turn = activeTurn;
          activeTurn = null;
          const fullText = turn.finalText || turn.chunks.join('');
          turn.resolve(fullText);
        }
      } else if (msg.method === 'error') {
        const turn = activeTurn;
        activeTurn = null;
        turn.reject(new Error(params.message || params.error?.message || 'Codex turn error'));
      }
    }
  }

  function sendJsonRpc(payload) {
    if (!proc || !proc.stdin || proc.stdin.destroyed || !proc.stdin.writable) {
      throw new Error('Codex app-server stdin unavailable');
    }
    proc.stdin.write(`${JSON.stringify(payload)}\n`);
  }

  function request(method, params, timeoutMs = 4000) {
    return new Promise((resolve, reject) => {
      const id = nextReqId;
      nextReqId += 1;
      const timer = setTimeout(() => {
        pendingRpc.delete(id);
        reject(new Error(`Codex RPC "${method}" timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      timer.unref?.();

      pendingRpc.set(id, { resolve, reject, timer });
      try {
        sendJsonRpc({ jsonrpc: '2.0', id, method, params });
      } catch (err) {
        clearTimeout(timer);
        pendingRpc.delete(id);
        reject(err);
      }
    });
  }

  async function ensureReady(timeoutMs) {
    if (proc && initialized && threadId) return;

    try {
      // Drain stderr to a temp file so the 64 KiB macOS pipe buffer can never deadlock
      stderrPath = path.join(
        os.tmpdir(),
        `aether-rift-codex-${process.pid}-${Date.now()}.stderr.log`,
      );
      stderrFd = fs.openSync(stderrPath, 'a', 0o600);

      proc = spawn(codexBin, ['app-server', '--listen', 'stdio://'], {
        stdio: ['pipe', 'pipe', stderrFd],
        env: { ...process.env },
      });

      proc.stdin.on('error', (err) => {
        rejectAllPending(`Codex stdin error: ${err?.message || String(err)}`);
      });

      proc.stdout.on('data', (chunk) => {
        stdoutBuf += chunk.toString('utf8');
        const lines = stdoutBuf.split('\n');
        stdoutBuf = lines.pop() ?? '';
        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed) continue;
          try {
            handleJsonRpcMessage(JSON.parse(trimmed));
          } catch {
            // Ignore non-JSON diagnostic lines
          }
        }
      });

      proc.on('exit', (code, signal) => {
        initialized = false;
        threadId = null;
        proc = null;
        rejectAllPending(`Codex app-server exited (code=${code}, signal=${signal})`);
      });

      proc.on('error', (err) => {
        initialized = false;
        threadId = null;
        proc = null;
        rejectAllPending(`Codex app-server spawn failed: ${err.message}`);
      });

      const bootTimeout = Math.max(2500, timeoutMs);
      await request(
        'initialize',
        {
          clientInfo: { name: 'aether-rift-broadcast', version: '2.0.0' },
          capabilities: null,
        },
        bootTimeout,
      );
      sendJsonRpc({ jsonrpc: '2.0', method: 'initialized' });
      initialized = true;

      const started = await request(
        'thread/start',
        {
          model,
          approvalPolicy: 'never',
          sandbox: 'read-only',
          ephemeral: true,
          baseInstructions: CODEX_SYSTEM_INSTRUCTIONS,
        },
        bootTimeout,
      );

      threadId = started?.thread?.id || started?.threadId || null;
      threadTurnCount = 0;
      if (!threadId) {
        throw new Error('Codex thread/start returned no threadId');
      }
      log(`Persistent Codex app-server ready (model=${model})`);
    } catch (err) {
      await dispose();
      throw err;
    }
  }

  async function rotateThreadIfNeeded(timeoutMs) {
    if (!proc || !initialized || !threadId || threadTurnCount < MAX_TURNS_PER_THREAD) return;
    const oldId = threadId;
    try {
      await request('thread/archive', { threadId: oldId }, 600);
    } catch {
      // Best-effort archive
    }
    const started = await request(
      'thread/start',
      {
        model,
        approvalPolicy: 'never',
        sandbox: 'read-only',
        ephemeral: true,
        baseInstructions: CODEX_SYSTEM_INSTRUCTIONS,
      },
      Math.max(2000, timeoutMs),
    );
    const nextId = started?.thread?.id || started?.threadId || null;
    if (nextId) {
      threadId = nextId;
      threadTurnCount = 0;
      log(`Rotated persistent Codex thread after ${MAX_TURNS_PER_THREAD} turns.`);
    }
  }

  async function queryTurn(prompt, timeoutMs) {
    await ensureReady(timeoutMs);
    await rotateThreadIfNeeded(timeoutMs);
    threadTurnCount += 1;

    return new Promise((resolve, reject) => {
      let settled = false;
      let turnId = null;

      const finish = (fn, val) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (activeTurn && activeTurn.token === token) {
          activeTurn = null;
        }
        fn(val);
      };

      const token = Symbol('turn');
      const timer = setTimeout(() => {
        if (threadId && turnId) {
          try {
            sendJsonRpc({
              jsonrpc: '2.0',
              id: nextReqId++,
              method: 'turn/interrupt',
              params: { threadId, turnId },
            });
          } catch {
            // Best-effort interrupt
          }
        }
        finish(reject, new Error(`Codex turn timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      timer.unref?.();

      activeTurn = {
        token,
        chunks: [],
        finalText: '',
        resolve: (text) => finish(resolve, text),
        reject: (err) => finish(reject, err),
      };

      request(
        'turn/start',
        {
          threadId,
          model,
          approvalPolicy: 'never',
          input: [{ type: 'text', text: prompt, text_elements: [] }],
          outputSchema: DECISION_OUTPUT_SCHEMA,
        },
        timeoutMs,
      )
        .then((res) => {
          turnId = res?.turn?.id || res?.turnId || null;
        })
        .catch((err) => {
          finish(reject, err);
        });
    });
  }

  async function dispose() {
    rejectAllPending('Codex client disposed');

    if (proc && initialized && threadId) {
      try {
        await request('thread/archive', { threadId }, 400);
      } catch {
        // Best-effort cleanup
      }
    }

    if (proc) {
      const child = proc;
      proc = null;
      initialized = false;
      threadId = null;
      try {
        child.stdin?.end();
      } catch {
        // Ignore
      }
      try {
        child.kill('SIGTERM');
      } catch {
        // Ignore
      }
      const killTimer = setTimeout(() => {
        try {
          child.kill('SIGKILL');
        } catch {
          // Ignore
        }
      }, 800);
      killTimer.unref?.();
    }

    if (stderrFd !== null) {
      try {
        fs.closeSync(stderrFd);
      } catch {
        // Ignore
      }
      stderrFd = null;
    }

    if (stderrPath) {
      try {
        fs.rmSync(stderrPath, { force: true });
      } catch {
        // Ignore
      }
      stderrPath = '';
    }
  }

  return { queryTurn, dispose };
}

/**
 * Factory for AETHER RIFT v2.0 Strategic Brain 2.
 * Always guarantees a valid decision within `timeoutMs` via automatic heuristic fallback.
 */
export function createStrategicBrain({
  mode = 'heuristic',
  model = 'gpt-6.2-sol',
  ollamaModel = 'llama3.2',
  ollamaUrl = 'http://127.0.0.1:11434/api/generate',
  codexBin = 'codex',
  timeoutMs = 3500,
  fetchImpl = globalThis.fetch,
  onLog,
} = {}) {
  const normalizedMode = String(mode || 'heuristic').toLowerCase();
  const boundedTimeout = clampInt(timeoutMs, 300, 15000, 3500);
  const log = (msg) => {
    if (typeof onLog === 'function') onLog(msg);
  };

  let codexClient = null;
  if (normalizedMode === 'codex') {
    codexClient = createCodexAppServerClient({ codexBin, model, onLog });
  }

  async function decide(snapshot = {}, voteSummary = null) {
    const started = Date.now();

    if (normalizedMode === 'heuristic') {
      return decideHeuristic(snapshot, voteSummary);
    }

    const prompt = buildLlmPrompt(snapshot, voteSummary);

    if (normalizedMode === 'codex' && codexClient) {
      try {
        const raw = await codexClient.queryTurn(prompt, boundedTimeout);
        const validated = parseAndValidateLlmResponse(raw, snapshot, 'codex', started);
        if (validated) return validated;
        log('[brain:codex] Invalid JSON response; falling back to heuristic.');
      } catch (err) {
        log(`[brain:codex] Fallback to heuristic: ${err?.message || String(err)}`);
      }
      const fallback = decideHeuristic(snapshot, voteSummary);
      return {
        ...fallback,
        source: 'heuristic_fallback',
        latencyMs: Math.max(0, Date.now() - started),
      };
    }

    if (normalizedMode === 'ollama') {
      try {
        const res = await fetchImpl(ollamaUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            model: ollamaModel,
            prompt,
            format: 'json',
            stream: false,
            options: {
              temperature: 0.35,
              num_predict: 180,
            },
          }),
          signal: AbortSignal.timeout(boundedTimeout),
        });

        if (!res.ok) {
          throw new Error(`Ollama HTTP ${res.status}`);
        }
        const data = await res.json();
        const validated = parseAndValidateLlmResponse(
          data?.response || '',
          snapshot,
          'ollama',
          started,
        );
        if (validated) return validated;
        log('[brain:ollama] Invalid JSON response; falling back to heuristic.');
      } catch (err) {
        log(`[brain:ollama] Fallback to heuristic: ${err?.message || String(err)}`);
      }
      const fallback = decideHeuristic(snapshot, voteSummary);
      return {
        ...fallback,
        source: 'heuristic_fallback',
        latencyMs: Math.max(0, Date.now() - started),
      };
    }

    return decideHeuristic(snapshot, voteSummary);
  }

  async function dispose() {
    if (codexClient) {
      await codexClient.dispose();
      codexClient = null;
    }
  }

  return {
    mode: normalizedMode,
    decide,
    dispose,
  };
}
