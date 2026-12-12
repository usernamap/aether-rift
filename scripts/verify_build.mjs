#!/usr/bin/env node
/**
 * AETHER RIFT v2.0 — Build Verifier & Production Bundler
 *
 * 1. Recursively syntax-checks all .js / .mjs files (including `broadcast/*.mjs`) via `node --check`.
 * 2. Audits `src/engine/*` (including V2 `biomes.js`, `narrative.js`, `aiPilot.js`) for strict determinism:
 *    zero `Math.random(`, zero `Date.now(` (except `dailySeed.js`), zero `performance.now(`, zero DOM access.
 * 3. Verifies every relative static/dynamic ES module import resolves on disk.
 * 4. Scans source files for accidental secret / credential / stream-key leaks (INV-SEC).
 * 5. Copies the clean static production bundle into `dist/`, verifies all V2 engine modules &
 *    `sw.js` `CORE_ASSETS` match `dist/` 1:1, and prints `BUILD_METRICS_JSON:{...}`.
 */

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const DIST_DIR = path.join(ROOT_DIR, 'dist');
const ENGINE_DIR = path.join(ROOT_DIR, 'src', 'engine');
const BROADCAST_DIR = path.join(ROOT_DIR, 'broadcast');

const IGNORED_DIRS = new Set(['.git', 'dist', 'node_modules', '.cache']);
const TEXT_EXTENSIONS = new Set([
  '.js', '.mjs', '.cjs', '.html', '.css', '.json', '.webmanifest',
  '.yml', '.yaml', '.md', '.txt', '.sh', '.example',
]);

const REQUIRED_ENGINE_FILES = [
  'constants.js',
  'prng.js',
  'spatialHash.js',
  'physics.js',
  'entities.js',
  'biomes.js',
  'odyssey.js',
  'narrative.js',
  'upgrades.js',
  'waves.js',
  'boss.js',
  'simulation.js',
  'aiPilot.js',
  'replay.js',
  'dailySeed.js',
  'storage.js',
];

const REQUIRED_BROADCAST_FILES = [
  'ffmpeg_pipeline.mjs',
  'youtube_chat.mjs',
  'twitch_chat.mjs',
  'agent_brain.mjs',
  'stream_server.mjs',
];

// Build secret regexes dynamically so this verifier script never self-matches.
const SECRET_DETECTORS = [
  { name: 'OpenAI/Anthropic API key', regex: new RegExp('\\bs' + 'k-(?:proj-|ant-|live-)?[A-Za-z0-9_-]{20,}') },
  { name: 'GitHub token', regex: new RegExp('\\bg' + 'h[pousr]_[A-Za-z0-9]{20,}') },
  { name: 'GitHub fine-grained PAT', regex: new RegExp('\\bgithub_' + 'pat_[A-Za-z0-9_]{20,}') },
  { name: 'AWS access key', regex: new RegExp('\\bAK' + 'IA[0-9A-Z]{16}\\b') },
  { name: 'Google API key', regex: new RegExp('\\bAI' + 'za[0-9A-Za-z_-]{35}\\b') },
  { name: 'Slack token', regex: new RegExp('\\bxo' + 'x[baprs]-[0-9A-Za-z-]{10,}') },
  { name: 'Stripe live key', regex: new RegExp('\\b[sp]k_' + 'live_[A-Za-z0-9]{16,}') },
  { name: 'Twitch OAuth token', regex: new RegExp('\\boa' + 'uth:[a-z0-9]{20,}') },
  { name: 'YouTube live stream key URL', regex: new RegExp('rtmps?://a\\.rtmp\\.youtube\\.com/li' + 've2/(?!<|\\$|REDACTED)[A-Za-z0-9_-]{12,}') },
  { name: 'Twitch live stream key URL', regex: new RegExp('rtmp://live\\.twitch\\.tv/a' + 'pp/live_[A-Za-z0-9_-]{12,}') },
  { name: 'Private key header', regex: new RegExp('-----BEGIN [A-Z0-9 ]*' + 'PRIVATE KEY-----') },
];

const errors = [];

/**
 * Recursively walk a directory and return sorted absolute file paths.
 */
function walkFiles(dir, predicate = () => true) {
  const results = [];
  if (!fs.existsSync(dir)) return results;
  const entries = fs.readdirSync(dir, { withFileTypes: true })
    .sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    if (IGNORED_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(full, predicate));
    } else if (entry.isFile() && predicate(full, entry.name)) {
      results.push(full);
    }
  }
  return results;
}

const REGEX_PREFIX_KEYWORDS = new Set([
  'return', 'case', 'throw', 'in', 'of', 'typeof', 'void', 'delete',
  'new', 'yield', 'await', 'else', 'do', 'instanceof',
]);

/**
 * Strip JS single-line and multi-line comments while respecting string literals,
 * template literals, and RegExp literals (including [...] character classes).
 */
function stripJsComments(source) {
  let out = '';
  let i = 0;
  const n = source.length;
  let prevTokenType = 'punct'; // 'ident' | 'value' | 'punct'
  let prevIdent = '';

  while (i < n) {
    const ch = source[i];
    const next = source[i + 1];

    // Line comment
    if (ch === '/' && next === '/') {
      i += 2;
      while (i < n && source[i] !== '\n') i += 1;
      continue;
    }

    // Block comment (preserve newlines for accurate line numbers)
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < n && !(source[i] === '*' && source[i + 1] === '/')) {
        if (source[i] === '\n') out += '\n';
        i += 1;
      }
      i += 2;
      continue;
    }

    // String or template literal
    if (ch === '"' || ch === "'" || ch === '`') {
      const quote = ch;
      out += ch;
      i += 1;
      while (i < n) {
        const c = source[i];
        out += c;
        if (c === '\\' && i + 1 < n) {
          out += source[i + 1];
          i += 2;
          continue;
        }
        if (c === quote) {
          i += 1;
          break;
        }
        i += 1;
      }
      prevTokenType = 'value';
      prevIdent = '';
      continue;
    }

    // RegExp literal vs division operator
    if (ch === '/') {
      const canStartRegex =
        prevTokenType === 'punct' ||
        (prevTokenType === 'ident' && REGEX_PREFIX_KEYWORDS.has(prevIdent));
      if (canStartRegex) {
        out += ch;
        i += 1;
        let inCharClass = false;
        while (i < n) {
          const c = source[i];
          out += c;
          if (c === '\\' && i + 1 < n) {
            out += source[i + 1];
            i += 2;
            continue;
          }
          if (c === '[') {
            inCharClass = true;
          } else if (c === ']') {
            inCharClass = false;
          } else if (c === '/' && !inCharClass) {
            i += 1;
            while (i < n && /[a-z]/i.test(source[i])) {
              out += source[i];
              i += 1;
            }
            break;
          } else if (c === '\n') {
            i += 1;
            break;
          }
          i += 1;
        }
        prevTokenType = 'value';
        prevIdent = '';
        continue;
      }
    }

    // Identifiers / keywords
    if (/[A-Za-z_$]/.test(ch)) {
      const start = i;
      while (i < n && /[A-Za-z0-9_$]/.test(source[i])) i += 1;
      const word = source.slice(start, i);
      out += word;
      prevTokenType = 'ident';
      prevIdent = word;
      continue;
    }

    // Numbers
    if (/[0-9]/.test(ch)) {
      const start = i;
      while (i < n && /[0-9a-fA-FxXoObB._eE]/.test(source[i])) i += 1;
      out += source.slice(start, i);
      prevTokenType = 'value';
      prevIdent = '';
      continue;
    }

    // Whitespace preserves prevTokenType
    if (/\s/.test(ch)) {
      out += ch;
      i += 1;
      continue;
    }

    // Punctuation
    out += ch;
    if (ch === ')' || ch === ']') {
      prevTokenType = 'value';
    } else {
      prevTokenType = 'punct';
    }
    prevIdent = '';
    i += 1;
  }

  return out;
}

/**
 * Compute 1-based line number from character index.
 */
function lineOf(text, index) {
  let line = 1;
  for (let i = 0; i < index; i += 1) {
    if (text[i] === '\n') line += 1;
  }
  return line;
}

/**
 * Step 1: Recursively syntax-check all .js / .mjs files via `node --check`,
 * including explicit verification that all V2 `broadcast/*.mjs` scripts exist and parse cleanly.
 */
function checkSyntax(jsFiles) {
  for (const file of jsFiles) {
    try {
      execFileSync(process.execPath, ['--check', file], {
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (err) {
      const rel = path.relative(ROOT_DIR, file);
      const stderr = err.stderr ? err.stderr.toString('utf8').trim() : err.message;
      errors.push(`[SYNTAX] ${rel}: ${stderr}`);
    }
  }

  let broadcastChecked = 0;
  for (const name of REQUIRED_BROADCAST_FILES) {
    const full = path.join(BROADCAST_DIR, name);
    if (!fs.existsSync(full) || !fs.statSync(full).isFile()) {
      errors.push(`[BROADCAST] Missing required broadcast module: broadcast/${name}`);
    } else {
      broadcastChecked += 1;
    }
  }

  return broadcastChecked;
}

/**
 * Step 2: Scan src/engine/* (including V2 biomes.js, narrative.js, aiPilot.js) for determinism violations.
 */
function auditEngineDeterminism() {
  if (!fs.existsSync(ENGINE_DIR)) {
    errors.push('[DETERMINISM] Missing directory src/engine/');
    return 0;
  }

  for (const name of REQUIRED_ENGINE_FILES) {
    const full = path.join(ENGINE_DIR, name);
    if (!fs.existsSync(full) || !fs.statSync(full).isFile()) {
      errors.push(`[DETERMINISM] Missing required V2 engine module: src/engine/${name}`);
    }
  }

  const engineFiles = walkFiles(ENGINE_DIR, (full) => full.endsWith('.js') || full.endsWith('.mjs'));
  if (engineFiles.length === 0) {
    errors.push('[DETERMINISM] No engine files found in src/engine/');
    return 0;
  }

  for (const file of engineFiles) {
    const rel = path.relative(ROOT_DIR, file);
    const basename = path.basename(file);
    const raw = fs.readFileSync(file, 'utf8');
    const code = stripJsComments(raw);

    const mathRandomMatch = /\bMath\s*\.\s*random\s*\(/.exec(code);
    if (mathRandomMatch) {
      errors.push(`[DETERMINISM] Forbidden Math.random() in ${rel}:${lineOf(code, mathRandomMatch.index)}`);
    }

    if (basename !== 'dailySeed.js') {
      const dateNowMatch = /\bDate\s*\.\s*now\s*\(/.exec(code);
      if (dateNowMatch) {
        errors.push(`[DETERMINISM] Forbidden Date.now() in ${rel}:${lineOf(code, dateNowMatch.index)}`);
      }
    }

    const perfNowMatch = /\bperformance\s*\.\s*now\s*\(/.exec(code);
    if (perfNowMatch) {
      errors.push(`[DETERMINISM] Forbidden performance.now() in ${rel}:${lineOf(code, perfNowMatch.index)}`);
    }

    const domMatch = /\b(?:window|document)\s*\./.exec(code);
    if (domMatch) {
      errors.push(`[DETERMINISM] Forbidden DOM access (${domMatch[0]}) in ${rel}:${lineOf(code, domMatch.index)}`);
    }
  }

  return engineFiles.length;
}

/**
 * Step 3: Verify every relative import/export specifier resolves to a real file.
 */
function verifyRelativeImports(jsFiles) {
  let verifiedCount = 0;
  const staticImportRe = /^\s*import\s+(?:[^;'"]+\s+from\s+)?['"](\.[^'"]+)['"]/gm;
  const staticExportRe = /^\s*export\s+(?:\*(?:\s+as\s+[\w$]+)?|\{[^};'"]*\})\s+from\s+['"](\.[^'"]+)['"]/gm;
  const dynamicImportRe = /\bimport\s*\(\s*['"](\.[^'"]+)['"]\s*\)/g;

  for (const file of jsFiles) {
    const rel = path.relative(ROOT_DIR, file);
    const raw = fs.readFileSync(file, 'utf8');
    const code = stripJsComments(raw);
    const dir = path.dirname(file);

    for (const regex of [staticImportRe, staticExportRe, dynamicImportRe]) {
      regex.lastIndex = 0;
      let match;
      while ((match = regex.exec(code)) !== null) {
        const specifier = match[1];
        const cleanSpec = specifier.split('?')[0].split('#')[0];
        const resolved = path.resolve(dir, cleanSpec);
        verifiedCount += 1;
        if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
          errors.push(
            `[IMPORT] Broken relative import "${specifier}" in ${rel}:${lineOf(code, match.index)} -> ${path.relative(ROOT_DIR, resolved)}`,
          );
        }
      }
    }
  }

  return verifiedCount;
}

/**
 * Step 4: Scan workspace text files for accidental secret leaks.
 */
function scanForSecrets() {
  const allFiles = walkFiles(ROOT_DIR, (full, name) => {
    const ext = path.extname(name).toLowerCase();
    return TEXT_EXTENSIONS.has(ext) || name === '.nojekyll' || name === '.env.example';
  });

  for (const file of allFiles) {
    if (path.resolve(file) === path.resolve(__filename)) continue;
    const rel = path.relative(ROOT_DIR, file);
    const content = fs.readFileSync(file, 'utf8');
    for (const detector of SECRET_DETECTORS) {
      const m = detector.regex.exec(content);
      if (m) {
        errors.push(`[SECRET] Potential ${detector.name} detected in ${rel}:${lineOf(content, m.index)}`);
      }
    }
  }

  return allFiles.length;
}

/**
 * Copy a file or directory recursively into dst, skipping hidden junk except .nojekyll.
 */
function copyRecursive(src, dst) {
  const stat = fs.statSync(src);
  if (stat.isDirectory()) {
    fs.mkdirSync(dst, { recursive: true });
    const entries = fs.readdirSync(src, { withFileTypes: true })
      .sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (entry.name === '.DS_Store' || entry.name === 'Thumbs.db') continue;
      copyRecursive(path.join(src, entry.name), path.join(dst, entry.name));
    }
  } else {
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(src, dst);
  }
}

/**
 * Extracts and validates `CORE_ASSETS` from `dist/sw.js` against `dist/` files 1:1.
 */
function verifyServiceWorkerCoreAssets(distFiles) {
  const swPath = path.join(DIST_DIR, 'sw.js');
  if (!fs.existsSync(swPath)) {
    errors.push('[SW] Missing dist/sw.js');
    return 0;
  }

  const swRaw = fs.readFileSync(swPath, 'utf8');
  const swCode = stripJsComments(swRaw);
  const blockMatch = /\bconst\s+CORE_ASSETS\s*=\s*\[([\s\S]*?)\]\s*;/.exec(swCode);
  if (!blockMatch) {
    errors.push('[SW] Could not locate `const CORE_ASSETS = [...]` in sw.js');
    return 0;
  }

  const literalRe = /['"]([^'"]+)['"]/g;
  const declared = [];
  const seen = new Set();
  let m;
  while ((m = literalRe.exec(blockMatch[1])) !== null) {
    const entry = m[1];
    if (seen.has(entry)) {
      errors.push(`[SW] Duplicate CORE_ASSETS entry in sw.js: "${entry}"`);
    }
    seen.add(entry);
    declared.push(entry);
  }

  if (declared.length === 0) {
    errors.push('[SW] CORE_ASSETS in sw.js is empty');
    return 0;
  }

  const distPathSet = new Set(distFiles.map((f) => f.path));
  const coveredDistPaths = new Set();

  for (const entry of declared) {
    if (entry === './') {
      if (!distPathSet.has('index.html')) {
        errors.push('[SW] CORE_ASSETS includes "./" but dist/index.html is missing');
      }
      coveredDistPaths.add('index.html');
      continue;
    }

    if (!entry.startsWith('./')) {
      errors.push(`[SW] CORE_ASSETS entry must use relative "./" path for subpath safety: "${entry}"`);
      continue;
    }

    const rel = entry.slice(2);
    if (!distPathSet.has(rel)) {
      errors.push(`[SW] CORE_ASSETS entry "${entry}" does not exist in dist/`);
    } else {
      coveredDistPaths.add(rel);
    }
  }

  // Ensure every runtime production file in dist/ (excluding sw.js & .nojekyll) is precached
  const cacheableExtensions = new Set(['.html', '.css', '.js', '.mjs', '.webmanifest']);
  for (const file of distFiles) {
    if (file.path === 'sw.js' || file.path === '.nojekyll') continue;
    const ext = path.extname(file.path).toLowerCase();
    if (!cacheableExtensions.has(ext)) continue;
    if (!coveredDistPaths.has(file.path)) {
      errors.push(`[SW] Production asset "dist/${file.path}" is missing from sw.js CORE_ASSETS`);
    }
  }

  return declared.length;
}

/**
 * Step 5: Assemble production site cleanly into dist/ and verify contents.
 */
function assembleDist() {
  const requiredEntries = [
    { rel: 'index.html', type: 'file' },
    { rel: 'styles', type: 'dir' },
    { rel: 'src', type: 'dir' },
    { rel: 'sw.js', type: 'file' },
    { rel: 'manifest.webmanifest', type: 'file' },
  ];

  fs.rmSync(DIST_DIR, { recursive: true, force: true });
  fs.mkdirSync(DIST_DIR, { recursive: true });

  for (const item of requiredEntries) {
    const srcPath = path.join(ROOT_DIR, item.rel);
    const dstPath = path.join(DIST_DIR, item.rel);
    if (!fs.existsSync(srcPath)) {
      errors.push(`[BUNDLE] Missing required production asset: ${item.rel}`);
      continue;
    }
    const st = fs.statSync(srcPath);
    if (item.type === 'dir' && !st.isDirectory()) {
      errors.push(`[BUNDLE] Expected directory for ${item.rel}`);
      continue;
    }
    if (item.type === 'file' && !st.isFile()) {
      errors.push(`[BUNDLE] Expected file for ${item.rel}`);
      continue;
    }
    copyRecursive(srcPath, dstPath);
  }

  // Copy .nojekyll if present at repo root, otherwise emit empty dist/.nojekyll for GitHub Pages.
  const rootNoJekyll = path.join(ROOT_DIR, '.nojekyll');
  const distNoJekyll = path.join(DIST_DIR, '.nojekyll');
  if (fs.existsSync(rootNoJekyll) && fs.statSync(rootNoJekyll).isFile()) {
    fs.copyFileSync(rootNoJekyll, distNoJekyll);
  } else {
    fs.writeFileSync(distNoJekyll, '', 'utf8');
  }

  // Validate manifest.webmanifest is valid JSON.
  const distManifest = path.join(DIST_DIR, 'manifest.webmanifest');
  if (fs.existsSync(distManifest)) {
    try {
      JSON.parse(fs.readFileSync(distManifest, 'utf8'));
    } catch (err) {
      errors.push(`[BUNDLE] Invalid JSON in manifest.webmanifest: ${err.message}`);
    }
  }

  // Verify all required outputs (including V2 engine modules) exist in dist/.
  const requiredInDist = [
    'index.html',
    'styles',
    'src',
    'sw.js',
    'manifest.webmanifest',
    '.nojekyll',
    ...REQUIRED_ENGINE_FILES.map((name) => `src/engine/${name}`),
  ];
  for (const rel of requiredInDist) {
    if (!fs.existsSync(path.join(DIST_DIR, rel))) {
      errors.push(`[BUNDLE] Missing expected output in dist/: ${rel}`);
    }
  }

  // Gather dist metrics.
  const distFiles = [];
  function collectDist(dir) {
    const entries = fs.readdirSync(dir, { withFileTypes: true })
      .sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        collectDist(full);
      } else if (entry.isFile()) {
        const size = fs.statSync(full).size;
        distFiles.push({
          path: path.relative(DIST_DIR, full).split(path.sep).join('/'),
          bytes: size,
        });
      }
    }
  }
  collectDist(DIST_DIR);

  const swCoreAssetCount = verifyServiceWorkerCoreAssets(distFiles);
  const totalBytes = distFiles.reduce((acc, f) => acc + f.bytes, 0);
  return { fileCount: distFiles.length, totalBytes, distFiles, swCoreAssetCount };
}

function main() {
  const jsFiles = walkFiles(ROOT_DIR, (full) => full.endsWith('.js') || full.endsWith('.mjs'));

  const broadcastFilesChecked = checkSyntax(jsFiles);
  const engineFileCount = auditEngineDeterminism();
  const verifiedImports = verifyRelativeImports(jsFiles);
  const scannedSecretFiles = scanForSecrets();
  const bundle = assembleDist();

  if (errors.length > 0) {
    fs.rmSync(DIST_DIR, { recursive: true, force: true });
    console.error(`Build verification FAILED with ${errors.length} error(s):`);
    for (const err of errors) {
      console.error(`  - ${err}`);
    }
    process.exit(1);
  }

  const metrics = {
    status: 'ok',
    checkedJsFiles: jsFiles.length,
    broadcastFilesChecked,
    engineFilesAudited: engineFileCount,
    verifiedRelativeImports: verifiedImports,
    secretScannedFiles: scannedSecretFiles,
    swCoreAssetCount: bundle.swCoreAssetCount,
    distFileCount: bundle.fileCount,
    distTotalBytes: bundle.totalBytes,
    distFiles: bundle.distFiles.map((f) => f.path),
  };

  console.log(`BUILD_METRICS_JSON:${JSON.stringify(metrics)}`);
}

main();
