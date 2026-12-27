#!/usr/bin/env node
/**
 * A2Level v0.1 Headless Game Simulator & Model Server Benchmark CLI
 *
 * Designed to run directly on an LLM deployment server (e.g., AMD ROCm / NVIDIA CUDA + SGLang)
 * with ZERO browser/GUI dependencies and ZERO external npm packages (Node.js >= 18).
 *
 * Uses the exact same A2LevelRuntime (17-morpheme strict constraint parser, deterministic
 * fallbacks, Teach-Back self-healing loop) and strict constant-scroll camera watermarks
 * as the browser game.
 *
 * Quick start on model server:
 *   node scripts/a2level_headless.mjs
 *   node scripts/a2level_headless.mjs --endpoint http://127.0.0.1:30000
 *   node scripts/a2level_headless.mjs --endpoint https://your-host/v1 --model qwen4 --api-key sk-xxx
 *   node scripts/a2level_headless.mjs --mock --mock-tps 60   # Offline self-test
 */
import { createRequire } from 'node:module';
import fs from 'node:fs';

const require = createRequire(import.meta.url);
const { A2LevelRuntime } = require('../javascript/a2level/parser.js');
const { A2LEVEL_SYSTEM_PROMPT, MockStreamDirector } = require('../javascript/a2level/director.js');

const DEFAULT_GAME_SPEED = 2.5;
const LOW_WATERMARK = 18;
const ELASTIC_WATERMARK = 8;
const EMERGENCY_WATERMARK = 3;
const REFILL_TARGET = 18;

function printHelp() {
  console.log(`
A2Level v0.1 Headless Game Benchmark CLI (Server-Ready, Zero Dependencies)

Usage:
  node scripts/a2level_headless.mjs [options]

Options:
  --endpoint <url>       OpenAI-compatible base URL or /v1/chat/completions
                         (default: $SGLANG_ENDPOINT || http://127.0.0.1:30000)
  --model <id>           Model ID (default: auto-discovered from GET /v1/models)
  --api-key <key>        Bearer API key (default: $SGLANG_API_KEY || $OPENAI_API_KEY)
  --speeds <auto|csv>    Scroll speeds in tiles/s (default: auto, always includes 2.5)
                         Example: --speeds 1.0,2.5,3.5,5.0
  --default-speed <num>  Default game scroll speed to evaluate (default: 2.5)
  --duration <sec>       Seconds per speed tier (default: 16; --quick sets 12)
  --quick                Shortcut for faster iteration (--duration 12, 4-5 tiers)
  --max-tokens <num>     Max tokens per beat request (default: 650)
  --timeout-ms <ms>      Per-beat HTTP timeout in ms (default: 90000)
  --thinking             Enable model thinking (default: disabled via enable_thinking=false)
  --mock                 Run offline using simulated token stream (no LLM server needed)
  --mock-tps <num>       Simulated decode token/s in --mock mode (default: 60)
  --mock-ttft <ms>       Simulated warm TTFT in ms in --mock mode (default: 450)
  --mock-mode <std|chaos> Mock beat generator mode: standard or chaos (default: standard)
  --json-out <path>      Save full structured JSON report to file
  --md-out <path>        Save Markdown summary report to file
  --strict-default       Exit with code 2 if default speed (2.5 tiles/s) is not PASS
  -h, --help             Show this help message
`);
}

function parseArgs(argv) {
  const args = {
    endpoint: process.env.SGLANG_ENDPOINT || process.env.OPENAI_BASE_URL || 'http://127.0.0.1:30000',
    model: process.env.SGLANG_MODEL || '',
    apiKey: process.env.SGLANG_API_KEY || process.env.OPENAI_API_KEY || '',
    speedsMode: 'auto',
    speeds: [],
    defaultSpeed: DEFAULT_GAME_SPEED,
    durationSec: 16,
    explicitDuration: false,
    quick: false,
    maxTokens: 650,
    timeoutMs: 90000,
    thinking: false,
    mock: false,
    mockTps: 60,
    mockTtftMs: 450,
    mockMode: 'standard',
    jsonOut: '',
    mdOut: '',
    strictDefault: false,
    help: false,
  };

  for (let i = 2; i < argv.length; i++) {
    const k = argv[i];
    const v = argv[i + 1];
    if (k === '-h' || k === '--help') { args.help = true; }
    else if (k === '--endpoint' && v) { args.endpoint = v; i++; }
    else if (k === '--model' && v) { args.model = v; i++; }
    else if (k === '--api-key' && v) { args.apiKey = v; i++; }
    else if (k === '--speeds' && v) {
      if (v.trim().toLowerCase() === 'auto') {
        args.speedsMode = 'auto';
      } else {
        args.speedsMode = 'manual';
        args.speeds = v
          .split(',')
          .map((s) => Number(s.trim()))
          .filter((n) => Number.isFinite(n) && n > 0);
      }
      i++;
    }
    else if (k === '--default-speed' && v) { args.defaultSpeed = Math.max(0.5, Number(v) || DEFAULT_GAME_SPEED); i++; }
    else if (k === '--duration' && v) { args.durationSec = Math.max(6, Number(v) || 16); args.explicitDuration = true; i++; }
    else if (k === '--quick') { args.quick = true; if (!args.explicitDuration) args.durationSec = 12; }
    else if (k === '--max-tokens' && v) { args.maxTokens = Math.max(128, Number(v) || 650); i++; }
    else if (k === '--timeout-ms' && v) { args.timeoutMs = Math.max(10000, Number(v) || 90000); i++; }
    else if (k === '--thinking') { args.thinking = true; }
    else if (k === '--mock') { args.mock = true; }
    else if (k === '--mock-tps' && v) { args.mockTps = Math.max(5, Number(v) || 60); i++; }
    else if (k === '--mock-ttft' && v) { args.mockTtftMs = Math.max(10, Number(v) || 450); i++; }
    else if (k === '--mock-mode' && v) { args.mockMode = v === 'chaos' ? 'chaos' : 'standard'; i++; }
    else if (k === '--json-out' && v) { args.jsonOut = v; i++; }
    else if (k === '--md-out' && v) { args.mdOut = v; i++; }
    else if (k === '--strict-default') { args.strictDefault = true; }
  }
  return args;
}

function normalizeEndpoints(raw) {
  const s = (raw || '').trim().replace(/\/+$/, '');
  if (!s) return { baseUrl: '', chatUrl: '', modelsUrl: '' };
  if (s.endsWith('/chat/completions')) {
    const v1Base = s.replace(/\/chat\/completions$/, '');
    return { baseUrl: v1Base, chatUrl: s, modelsUrl: `${v1Base}/models` };
  }
  if (s.endsWith('/v1')) {
    return { baseUrl: s, chatUrl: `${s}/chat/completions`, modelsUrl: `${s}/models` };
  }
  return { baseUrl: `${s}/v1`, chatUrl: `${s}/v1/chat/completions`, modelsUrl: `${s}/v1/models` };
}

function fmtPct(ratio) {
  return `${((Number(ratio) || 0) * 100).toFixed(1)}%`;
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function roundSpeed(v) {
  if (v < 2.0) return Math.max(0.4, Math.round(v * 10) / 10);
  if (v < 6.0) return Math.round(v * 2) / 2;
  return Math.round(v * 2) / 2;
}

/**
 * Build an adaptive speed ladder centered on the calibrated effective ceiling,
 * always including defaultSpeed (2.5 tiles/s).
 */
function buildAdaptiveSpeeds(effectiveCeiling, defaultSpeed, quick) {
  const base = Math.max(0.5, Math.min(18, effectiveCeiling || 2.5));
  const factors = quick ? [0.55, 0.8, 1.05, 1.35] : [0.55, 0.75, 0.95, 1.15, 1.4];
  const set = new Set([Number(defaultSpeed.toFixed(1))]);
  for (const f of factors) {
    const s = roundSpeed(base * f);
    if (s >= 0.4 && s <= 20) set.add(s);
  }
  const sorted = [...set].sort((a, b) => a - b);
  // Deduplicate speeds that are too close (< 0.15 tiles/s apart) while always keeping defaultSpeed
  const filtered = [];
  for (const s of sorted) {
    if (!filtered.length) {
      filtered.push(s);
      continue;
    }
    const prev = filtered[filtered.length - 1];
    if (Math.abs(s - prev) < 0.15) {
      if (Math.abs(s - defaultSpeed) < 0.01) {
        filtered[filtered.length - 1] = s;
      }
    } else {
      filtered.push(s);
    }
  }
  return filtered;
}

/**
 * Probe GET /v1/models to verify connectivity and auto-discover model ID & max_model_len.
 */
async function probeServer(modelsUrl, apiKey) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const t0 = performance.now();
    const resp = await fetch(modelsUrl, {
      method: 'GET',
      headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : {},
      signal: controller.signal,
    });
    const probeMs = Math.round(performance.now() - t0);
    if (!resp.ok) {
      const txt = await resp.text().catch(() => '');
      throw new Error(`GET ${modelsUrl} -> HTTP ${resp.status}: ${txt.slice(0, 160)}`);
    }
    const data = await resp.json();
    const first = Array.isArray(data?.data) ? data.data[0] : null;
    return {
      ok: true,
      probeMs,
      discoveredModel: first?.id || '',
      maxModelLen: first?.max_model_len || null,
      ownedBy: first?.owned_by || 'unknown',
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Stream a single beat from an OpenAI-compatible SSE endpoint.
 */
async function streamLiveBeat(chatUrl, args, beatIndex, payload, onChunk) {
  const userPrompt =
    `Generate Beat #${beatIndex} (~24 tiles) as raw A2Level v0.1 JSONL lines ONLY.\n` +
    `Current Frontier & Player Snapshot:\n${JSON.stringify(payload)}`;

  const body = {
    model: args.model,
    stream: true,
    stream_options: { include_usage: true },
    temperature: 0.7,
    max_tokens: args.maxTokens,
    messages: [
      { role: 'system', content: A2LEVEL_SYSTEM_PROMPT },
      { role: 'user', content: userPrompt },
    ],
  };
  if (!args.thinking) {
    body.chat_template_kwargs = { enable_thinking: false };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), args.timeoutMs);
  const t0 = performance.now();
  let tFirst = 0;
  let chars = 0;
  let usageTokens = 0;

  try {
    const resp = await fetch(chatUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(args.apiKey ? { Authorization: `Bearer ${args.apiKey}` } : {}),
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });

    if (!resp.ok) {
      const errBody = await resp.text().catch(() => '');
      throw new Error(`HTTP ${resp.status}: ${errBody.slice(0, 200)}`);
    }

    const reader = resp.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let sseBuf = '';

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      sseBuf += decoder.decode(value, { stream: true });

      let nl;
      while ((nl = sseBuf.indexOf('\n')) !== -1) {
        const line = sseBuf.slice(0, nl).trim();
        sseBuf = sseBuf.slice(nl + 1);
        if (!line || !line.startsWith('data:')) continue;
        const dataStr = line.slice(5).trim();
        if (dataStr === '[DONE]') continue;
        try {
          const parsed = JSON.parse(dataStr);
          if (parsed?.usage?.completion_tokens) usageTokens = parsed.usage.completion_tokens;
          const delta = parsed?.choices?.[0]?.delta?.content || '';
          if (delta) {
            const now = performance.now();
            if (!tFirst) tFirst = now;
            chars += delta.length;
            onChunk(delta, now);
          }
        } catch (_ignore) {}
      }
    }
  } finally {
    clearTimeout(timer);
  }

  const tEnd = performance.now();
  const ttftMs = Math.round((tFirst || tEnd) - t0);
  const totalMs = Math.round(tEnd - t0);
  const decodeSec = Math.max(0.05, (tEnd - (tFirst || t0)) / 1000);
  const tokens = usageTokens || Math.round(chars / 3.8);
  const decodeTps = tokens / decodeSec;

  return { beatIndex, ttftMs, totalMs, tokens, decodeTps };
}

/**
 * Offline mock streamer simulating configurable tok/s and TTFT using MockStreamDirector beats.
 */
function createMockStreamer(args) {
  const mockDirector = new MockStreamDirector({ mode: args.mockMode, charsPerSec: 1e6, ttftMs: 1 });
  return async function streamMockBeat(beatIndex, payload, onChunk) {
    // Capture full mock JSONL text via a fast in-memory pass
    const text = await new Promise((resolve) => {
      let acc = '';
      mockDirector.charsPerSec = 1000000;
      mockDirector.ttftMs = 1;
      mockDirector.requestNextBeat(payload, {
        onTokenChunk: (chunk) => { acc += chunk; },
        onComplete: () => resolve(acc),
        onError: () => resolve(acc),
      });
    });

    const t0 = performance.now();
    await sleep(args.mockTtftMs);
    const tFirst = performance.now();

    const estTokens = Math.max(1, Math.round(text.length / 3.8));
    const targetDecodeMs = (estTokens / args.mockTps) * 1000;
    const stepMs = 40;
    const steps = Math.max(1, Math.round(targetDecodeMs / stepMs));
    const chunkSize = Math.max(1, Math.ceil(text.length / steps));

    for (let pos = 0; pos < text.length; pos += chunkSize) {
      const slice = text.slice(pos, pos + chunkSize);
      onChunk(slice, performance.now());
      if (pos + chunkSize < text.length) {
        await sleep(stepMs);
      }
    }

    const tEnd = performance.now();
    const ttftMs = Math.round(tFirst - t0);
    const totalMs = Math.round(tEnd - t0);
    const decodeSec = Math.max(0.05, (tEnd - tFirst) / 1000);
    return {
      beatIndex,
      ttftMs,
      totalMs,
      tokens: estTokens,
      decodeTps: estTokens / decodeSec,
    };
  };
}

function renderMarkdownReport(report) {
  const { meta, kpi, stageResults, overallQuality } = report;
  const def = kpi.defaultSpeedPerformance;
  const lines = [
    `# A2Level v0.1 Headless Benchmark Report`,
    ``,
    `- **Endpoint**: \`${meta.endpoint}\``,
    `- **Model**: \`${meta.model}\`${meta.maxModelLen ? ` (max_model_len=${meta.maxModelLen})` : ''}`,
    `- **Mode**: ${meta.mock ? `Offline Mock (${meta.mockTps} tok/s)` : `Live OpenAI/SGLang SSE`} | Thinking: ${meta.thinking ? 'ON' : 'OFF'}`,
    `- **Timestamp**: ${meta.timestamp}`,
    ``,
    `## 5 项核心指标摘要`,
    ``,
    `| 核心指标 | 实测结果 | 说明 |`,
    `| --- | --- | --- |`,
    `| **1. Decode 吞吐 (\`token/s\`)** | **\`${kpi.decodeTps} tok/s\`** | ITL \`${kpi.itlMs} ms/tok\`，冷启动 TTFT \`${kpi.coldTtftMs} ms\`，热态 TTFT \`${kpi.warmTtftMs} ms\` |`,
    `| **2. 默认游戏速度 (\`${meta.defaultSpeed} tiles/s\`) 表现** | **\`${def ? def.verdict : 'N/A'}\`** | ${def ? `AI 生成 \`${def.aiGenTilesPerSec} t/s\`，最低缓冲 \`${def.minBuf}t\`，饥饿 \`${def.starvationSec}s\`，紧急垫路桥 \`${def.emergencyBridges}\` 次` : '未测试'} |`,
    `| **3. 理论赛道供给上限** | **\`${kpi.effectiveCeilingTilesPerSec} tiles/s\`**（含 TTFT） | 纯 Decode 上限 \`${kpi.pureDecodeCeilingTilesPerSec} tiles/s\`，赛道密度 \`${kpi.avgTokPerTile} tok/tile\` |`,
    `| **4. 最高可持续卷轴速度** | **\`${kpi.maxSustainableSpeedTilesPerSec} tiles/s\`**（PASS） | 零紧急垫路桥上限 \`${kpi.maxZeroFallbackSpeedTilesPerSec} tiles/s\` |`,
    `| **5. 端侧语义兼容修复率** | **\`${fmtPct(kpi.clientRepairRate)}\`**（${overallQuality.aiRepaired}/${overallQuality.aiOpsTotal}） | 不含 \`${overallQuality.fallbacks}\` 次垫路桥；JSON 硬错 \`${fmtPct(kpi.jsonParseErrorRate)}\`，严格语法错 \`${fmtPct(kpi.jsonSyntaxErrorRate)}\`，直采率 \`${fmtPct(kpi.directAcceptRate)}\` |`,
    ``,
    `## 分档卷轴阶梯压测明细（严格恒速，无 0.45x 弹性减速）`,
    ``,
    `| 卷轴速度 (t/s) | AI 生成 (t/s) | 最低缓冲 | 缓冲净变化 | 饥饿时长 | 紧急垫路桥 | Decode (tok/s) | TTFT (ms) | 修复率 | 判定 |`,
    `| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | :---: |`,
  ];

  for (const r of stageResults) {
    const netStr = `${r.netBufDelta >= 0 ? '+' : ''}${r.netBufDelta}t`;
    const speedLabel = Math.abs(r.speedTilesPerSec - meta.defaultSpeed) < 0.01
      ? `**${r.speedTilesPerSec} (默认)**`
      : `${r.speedTilesPerSec}`;
    lines.push(
      `| ${speedLabel} | ${r.aiGenTilesPerSec} | ${r.minBuf}t | ${netStr} | ${r.starvationSec}s | ${r.emergencyBridges} | ${r.decodeTps} | ${r.ttftMs} | ${r.clientRepair} | **${r.verdict}** |`
    );
  }

  if (overallQuality.topRepairCodes?.length) {
    lines.push('', '## Top 端侧修复 / 丢弃码', '');
    for (const item of overallQuality.topRepairCodes.slice(0, 6)) {
      lines.push(`- \`${item.code}\`: ${item.count} 次 (${fmtPct(item.ratio)})`);
    }
  }

  return lines.join('\n') + '\n';
}

async function main() {
  const args = parseArgs(process.argv);
  if (args.help) {
    printHelp();
    process.exit(0);
  }

  const ep = normalizeEndpoints(args.endpoint);
  let serverMeta = { discoveredModel: args.model || 'mock-qwen4', maxModelLen: null, ownedBy: 'mock', probeMs: 0 };

  console.log('\n======================================================================');
  console.log('  A2Level v0.1 Headless Game Benchmark (Server-Ready / Zero-GUI)');
  console.log('======================================================================');

  if (!args.mock) {
    try {
      serverMeta = await probeServer(ep.modelsUrl, args.apiKey);
      if (!args.model) {
        args.model = serverMeta.discoveredModel;
      }
      if (!args.model) {
        throw new Error('No model returned by /v1/models and --model was not specified.');
      }
      console.log(`Endpoint  : ${ep.chatUrl} (probe ${serverMeta.probeMs}ms, owned_by=${serverMeta.ownedBy})`);
      console.log(`Model     : ${args.model}${serverMeta.maxModelLen ? ` (max_model_len=${serverMeta.maxModelLen})` : ''}`);
    } catch (err) {
      console.error(`\n[ERROR] Failed to connect to ${ep.modelsUrl}: ${err.message}`);
      console.error('Tip: Pass --endpoint http://127.0.0.1:30000 or use --mock for offline self-test.');
      process.exit(1);
    }
  } else {
    args.model = args.model || `mock-${args.mockMode}-${args.mockTps}tps`;
    console.log(`Endpoint  : OFFLINE MOCK (${args.mockMode}, ${args.mockTps} tok/s, TTFT=${args.mockTtftMs}ms)`);
    console.log(`Model     : ${args.model}`);
  }
  console.log(`Config    : duration=${args.durationSec}s/stage | defaultSpeed=${args.defaultSpeed} tiles/s | thinking=${args.thinking ? 'ON' : 'OFF'}`);

  const mockStreamer = args.mock ? createMockStreamer(args) : null;
  const rt = new A2LevelRuntime({ initialRunwayWidth: 12, initialGroundY: 2 });

  let camRightX = 12;
  let beatIndex = 0;
  let inFlight = null;
  let totalEmergencyTiles = 0;
  let beatErrors = 0;
  const allBeats = [];
  let activeStage = null;

  function startBeatIfIdle() {
    if (inFlight) return;
    beatIndex++;
    const idx = beatIndex;
    rt.setCameraRightX(camRightX);
    const payload = rt.buildNeedMoreTrackPayload();
    const startCursorX = rt.cursorX;
    const startEmergTiles = totalEmergencyTiles;

    const onChunk = (delta, now) => {
      rt.feedChunk(delta);
      if (activeStage) {
        activeStage.chunkChars += delta.length;
        if (!activeStage.firstChunkMs) activeStage.firstChunkMs = now;
        activeStage.lastChunkMs = now;
      }
    };

    const reqPromise = args.mock
      ? mockStreamer(idx, payload, onChunk)
      : streamLiveBeat(ep.chatUrl, args, idx, payload, onChunk);

    inFlight = reqPromise
      .then((info) => {
        rt.flush(true);
        const aiTiles = Math.max(0, rt.cursorX - startCursorX - (totalEmergencyTiles - startEmergTiles));
        const beatRec = {
          ...info,
          aiTiles,
          tilesPerSec: Number((aiTiles / Math.max(0.1, info.totalMs / 1000)).toFixed(2)),
          tokPerTile: aiTiles > 0 ? Number((info.tokens / aiTiles).toFixed(2)) : 0,
        };
        allBeats.push(beatRec);
        if (activeStage) activeStage.beats.push(beatRec);
      })
      .catch((err) => {
        beatErrors++;
        console.error(`[Beat #${idx} ERROR] ${err.message}`);
      })
      .finally(() => {
        inFlight = null;
      });
  }

  async function runCalibrationBeat(label) {
    const beforeLen = allBeats.length;
    startBeatIfIdle();
    while (inFlight) await sleep(50);
    const rec = allBeats.length > beforeLen ? allBeats[allBeats.length - 1] : null;
    if (rec) {
      console.log(
        `[${label}] Beat #${rec.beatIndex}: ${rec.tokens} tok -> ${rec.aiTiles} tiles | ` +
        `decode=${rec.decodeTps.toFixed(1)} tok/s | TTFT=${rec.ttftMs}ms | eff=${rec.tilesPerSec} t/s`
      );
    }
    return rec;
  }

  // Phase 1: Warmup + Calibration (Beat #1 cold + Beat #2 warm for accurate prefix-cached ceiling)
  console.log('\n--- Phase 1: Warmup & Speed Calibration ---');
  const coldBeat = await runCalibrationBeat('Calib-Cold');
  if (!coldBeat) {
    console.error('[FATAL] Warmup beat failed; aborting benchmark.');
    process.exit(1);
  }
  const warmBeat = await runCalibrationBeat('Calib-Warm');
  const densityBeats = warmBeat ? [coldBeat, warmBeat] : [coldBeat];
  const speedBeat = warmBeat || coldBeat;
  const calTokensTotal = densityBeats.reduce((a, b) => a + b.tokens, 0);
  const calTilesTotal = densityBeats.reduce((a, b) => a + b.aiTiles, 0);
  const calAvgTokens = calTokensTotal / densityBeats.length;
  const calAvgTiles = calTilesTotal / densityBeats.length;
  const calDecodeTps = speedBeat.decodeTps;
  const calWarmTtft = speedBeat.ttftMs;
  const calTokPerTile = calTilesTotal > 0 ? calTokensTotal / calTilesTotal : 14.5;
  const calWarmBeatSec = calWarmTtft / 1000 + (calDecodeTps > 0 ? calAvgTokens / calDecodeTps : 1);
  const calEffCeiling = calWarmBeatSec > 0 ? calAvgTiles / calWarmBeatSec : 1.0;

  // Determine speed ladder
  const speeds = args.speedsMode === 'auto'
    ? buildAdaptiveSpeeds(calEffCeiling, args.defaultSpeed, args.quick)
    : [...new Set([...args.speeds, args.defaultSpeed])].sort((a, b) => a - b);

  console.log(
    `[Calibrated] warmDecode=${calDecodeTps.toFixed(1)} tok/s | density=${calTokPerTile.toFixed(2)} tok/tile | ` +
    `estCeiling=${calEffCeiling.toFixed(2)} tiles/s`
  );
  console.log(`[Speed Ladder] [${speeds.join(', ')}] tiles/s (${args.speedsMode}, always includes default ${args.defaultSpeed})\n`);

  async function refillBuffer(targetTiles = REFILL_TARGET, label = 'Refill') {
    const tStart = performance.now();
    while (rt.cursorX - camRightX < targetTiles) {
      startBeatIfIdle();
      await sleep(80);
      if ((performance.now() - tStart) / 1000 > 60) break;
    }
    while (inFlight) await sleep(50);
    if (rt.cursorX - camRightX > 22) {
      camRightX = rt.cursorX - 20;
    }
    const buf = (rt.cursorX - camRightX).toFixed(1);
    const sec = ((performance.now() - tStart) / 1000).toFixed(1);
    if (label) {
      console.log(`[${label}] buffer ready: ${buf} tiles (${sec}s, cursorX=${rt.cursorX})`);
    }
  }

  // Align camera for Stage 1
  if (rt.cursorX - camRightX > 22) {
    camRightX = rt.cursorX - 20;
  } else if (rt.cursorX - camRightX < REFILL_TARGET) {
    await refillBuffer(REFILL_TARGET, 'Align');
  }

  console.log('--- Phase 2: Strict Constant-Scroll Stress Sweep ---');
  const stageResults = [];

  for (let si = 0; si < speeds.length; si++) {
    const speed = speeds[si];

    if (si > 0) {
      while (inFlight) await sleep(50);
      if (rt.cursorX - camRightX < REFILL_TARGET) {
        await refillBuffer(REFILL_TARGET, `Refill->${speed.toFixed(1)}t/s`);
      } else if (rt.cursorX - camRightX > 22) {
        camRightX = rt.cursorX - 20;
      }
    }

    const startBuf = rt.cursorX - camRightX;
    const stage = {
      speed,
      startCursorX: rt.cursorX,
      startCamRightX: camRightX,
      startBuf,
      minBuf: startBuf,
      endBuf: startBuf,
      starvationSec: 0,
      emergencyBridges: 0,
      emergencyTiles: 0,
      statsBefore: rt.getStatsSnapshot(),
      beats: [],
      chunkChars: 0,
      firstChunkMs: 0,
      lastChunkMs: 0,
    };
    activeStage = stage;

    const stageStart = performance.now();
    let prevTick = stageStart;

    while (true) {
      await sleep(50);
      const now = performance.now();
      const dt = (now - prevTick) / 1000;
      prevTick = now;

      // Strict constant scroll (God-Flight + Invincible, NO 0.45x elastic slowdown)
      camRightX += speed * dt;
      rt.setCameraRightX(camRightX);
      let buf = rt.cursorX - camRightX;

      if (buf < EMERGENCY_WATERMARK) {
        rt.injectEmergencyBridge(6);
        totalEmergencyTiles += 6;
        stage.emergencyBridges++;
        stage.emergencyTiles += 6;
        buf = rt.cursorX - camRightX;
      }
      if (buf < ELASTIC_WATERMARK) {
        stage.starvationSec += dt;
      }
      if (buf < stage.minBuf) stage.minBuf = buf;
      stage.endBuf = buf;

      if (buf < LOW_WATERMARK) {
        startBeatIfIdle();
      }

      if ((now - stageStart) / 1000 >= args.durationSec) {
        break;
      }
    }

    activeStage = null;
    const elapsedSec = (performance.now() - stageStart) / 1000;
    const aiGeneratedTiles = Math.max(0, rt.cursorX - stage.startCursorX - stage.emergencyTiles);
    const genTilesPerSec = aiGeneratedTiles / elapsedSec;
    const netBufferDelta = stage.endBuf - stage.startBuf;

    let stageDecodeTps = 0;
    if (stage.beats.length) {
      stageDecodeTps = stage.beats.reduce((a, b) => a + b.decodeTps, 0) / stage.beats.length;
    } else if (stage.chunkChars > 20 && stage.lastChunkMs > stage.firstChunkMs + 200) {
      // Accurate live streaming estimate when a slow beat spans stage boundaries
      stageDecodeTps = (stage.chunkChars / 3.8) / ((stage.lastChunkMs - stage.firstChunkMs) / 1000);
    } else if (allBeats.length) {
      stageDecodeTps = allBeats[allBeats.length - 1].decodeTps;
    }

    const stageTtftMs = stage.beats.length
      ? Math.round(stage.beats.reduce((a, b) => a + b.ttftMs, 0) / stage.beats.length)
      : allBeats.length
      ? allBeats[allBeats.length - 1].ttftMs
      : 0;

    const qDelta = A2LevelRuntime.computeQualityDelta(stage.statsBefore, rt.getStatsSnapshot());

    let verdict = 'PASS';
    if (stage.emergencyBridges > 0) {
      verdict = 'STARVED';
    } else if (stage.minBuf < 5.0 || netBufferDelta < -4.5) {
      verdict = 'MARGINAL';
    }

    const row = {
      speedTilesPerSec: speed,
      isDefaultSpeed: Math.abs(speed - args.defaultSpeed) < 0.01,
      durationSec: Number(elapsedSec.toFixed(1)),
      startBuf: Number(stage.startBuf.toFixed(1)),
      minBuf: Number(stage.minBuf.toFixed(1)),
      endBuf: Number(stage.endBuf.toFixed(1)),
      netBufDelta: Number(netBufferDelta.toFixed(1)),
      aiGenTilesPerSec: Number(genTilesPerSec.toFixed(2)),
      beatsDone: stage.beats.length,
      decodeTps: Number(stageDecodeTps.toFixed(1)),
      ttftMs: stageTtftMs,
      starvationSec: Number(stage.starvationSec.toFixed(1)),
      emergencyBridges: stage.emergencyBridges,
      jsonParseErr: fmtPct(qDelta.jsonParseErrorRate),
      jsonSyntaxErr: fmtPct(qDelta.jsonSyntaxErrorRate),
      clientRepair: fmtPct(qDelta.clientRepairRate),
      verdict,
    };
    stageResults.push(row);

    const defTag = row.isDefaultSpeed ? ' [DEFAULT]' : '';
    console.log(
      `[Stage ${si + 1}/${speeds.length}] ${speed.toFixed(1)} t/s${defTag} -> ` +
      `gen=${row.aiGenTilesPerSec} t/s | minBuf=${row.minBuf}t | net=${row.netBufDelta >= 0 ? '+' : ''}${row.netBufDelta}t | ` +
      `emerg=${row.emergencyBridges} | decode=${row.decodeTps} tok/s | repair=${row.clientRepair} | ${row.verdict}`
    );
  }

  // Drain last in-flight beat cleanly so overall quality metrics include all streamed ops
  while (inFlight) await sleep(50);

  const overallQuality = rt.getQualityMetrics(10);
  const validBeats = allBeats.filter((b) => b.aiTiles > 0 && b.tokens > 0);
  const warmBeats = validBeats.slice(1);
  const totalTokens = validBeats.reduce((a, b) => a + b.tokens, 0);
  const totalAiTiles = validBeats.reduce((a, b) => a + b.aiTiles, 0);
  const avgTokPerTile = totalAiTiles > 0 ? totalTokens / totalAiTiles : 14.5;
  const avgBeatTiles = validBeats.length ? totalAiTiles / validBeats.length : 25;
  const avgBeatTokens = validBeats.length ? totalTokens / validBeats.length : avgBeatTiles * avgTokPerTile;

  const avgDecodeTps = validBeats.length
    ? validBeats.reduce((a, b) => a + b.decodeTps, 0) / validBeats.length
    : 0;
  const itlMs = avgDecodeTps > 0 ? 1000 / avgDecodeTps : 0;
  const coldTtftMs = validBeats[0]?.ttftMs || 0;
  const avgWarmTtftMs = warmBeats.length
    ? warmBeats.reduce((a, b) => a + b.ttftMs, 0) / warmBeats.length
    : coldTtftMs;

  const pureDecodeCeiling = avgTokPerTile > 0 ? avgDecodeTps / avgTokPerTile : 0;
  const warmBeatSec = avgWarmTtftMs / 1000 + (avgDecodeTps > 0 ? avgBeatTokens / avgDecodeTps : 0);
  const effectiveCeiling = warmBeatSec > 0 ? avgBeatTiles / warmBeatSec : 0;

  const passStages = stageResults.filter((r) => r.verdict === 'PASS');
  const zeroFallbackStages = stageResults.filter((r) => r.emergencyBridges === 0);
  const maxSustainableSpeed = passStages.length ? Math.max(...passStages.map((r) => r.speedTilesPerSec)) : 0;
  const maxZeroFallbackSpeed = zeroFallbackStages.length
    ? Math.max(...zeroFallbackStages.map((r) => r.speedTilesPerSec))
    : 0;
  const defaultStage = stageResults.find((r) => r.isDefaultSpeed) || null;

  const report = {
    meta: {
      timestamp: new Date().toISOString(),
      endpoint: args.mock ? 'offline://mock' : ep.chatUrl,
      model: args.model,
      maxModelLen: serverMeta.maxModelLen,
      ownedBy: serverMeta.ownedBy,
      mock: args.mock,
      mockTps: args.mock ? args.mockTps : null,
      thinking: args.thinking,
      defaultSpeed: args.defaultSpeed,
      durationSec: args.durationSec,
      totalBeats: allBeats.length,
      beatErrors,
    },
    kpi: {
      decodeTps: Number(avgDecodeTps.toFixed(1)),
      itlMs: Number(itlMs.toFixed(1)),
      coldTtftMs: Math.round(coldTtftMs),
      warmTtftMs: Math.round(avgWarmTtftMs),
      avgBeatTokens: Number(avgBeatTokens.toFixed(1)),
      avgBeatTiles: Number(avgBeatTiles.toFixed(1)),
      avgTokPerTile: Number(avgTokPerTile.toFixed(2)),
      pureDecodeCeilingTilesPerSec: Number(pureDecodeCeiling.toFixed(2)),
      effectiveCeilingTilesPerSec: Number(effectiveCeiling.toFixed(2)),
      maxSustainableSpeedTilesPerSec: maxSustainableSpeed,
      maxZeroFallbackSpeedTilesPerSec: maxZeroFallbackSpeed,
      defaultSpeedPerformance: defaultStage
        ? {
            speedTilesPerSec: defaultStage.speedTilesPerSec,
            verdict: defaultStage.verdict,
            aiGenTilesPerSec: defaultStage.aiGenTilesPerSec,
            minBuf: defaultStage.minBuf,
            netBufDelta: defaultStage.netBufDelta,
            starvationSec: defaultStage.starvationSec,
            emergencyBridges: defaultStage.emergencyBridges,
          }
        : null,
      clientRepairRate: overallQuality.clientRepairRate,
      clientDropRate: overallQuality.clientDropRate,
      clientInterventionRate: overallQuality.clientInterventionRate,
      directAcceptRate: overallQuality.directAcceptRate,
      jsonParseErrorRate: overallQuality.jsonParseErrorRate,
      jsonSyntaxErrorRate: overallQuality.jsonSyntaxErrorRate,
    },
    overallQuality,
    stageResults,
    allBeats,
  };

  console.log('\n======================================================================');
  console.log('  A2Level Headless 5 项核心压测指标汇总');
  console.log('======================================================================');
  console.log(`  1. Decode 吞吐 (token/s)        : ${report.kpi.decodeTps} tok/s (ITL ${report.kpi.itlMs} ms/tok | Warm TTFT ${report.kpi.warmTtftMs} ms | Cold ${report.kpi.coldTtftMs} ms)`);
  if (defaultStage) {
    console.log(
      `  2. 默认游戏速度 (${args.defaultSpeed} tiles/s)  : ${defaultStage.verdict} ` +
      `(AI生成 ${defaultStage.aiGenTilesPerSec} t/s | 最低缓冲 ${defaultStage.minBuf}t | 饥饿 ${defaultStage.starvationSec}s | 紧急垫路桥 ${defaultStage.emergencyBridges} 次)`
    );
  }
  console.log(`  3. 理论赛道供给上限             : ${report.kpi.effectiveCeilingTilesPerSec} tiles/s (含TTFT) | ${report.kpi.pureDecodeCeilingTilesPerSec} tiles/s (纯Decode) | 密度 ${report.kpi.avgTokPerTile} tok/tile`);
  console.log(`  4. 最高可持续卷轴速度           : ${report.kpi.maxSustainableSpeedTilesPerSec} tiles/s (PASS) | 零垫路桥上限 ${report.kpi.maxZeroFallbackSpeedTilesPerSec} tiles/s`);
  console.log(
    `  5. 端侧语义兼容修复率           : ${fmtPct(overallQuality.clientRepairRate)} (${overallQuality.aiRepaired}/${overallQuality.aiOpsTotal}, 不含 ${overallQuality.fallbacks} 次垫路桥) | ` +
    `JSON硬错 ${fmtPct(overallQuality.jsonParseErrorRate)} | 语法错 ${fmtPct(overallQuality.jsonSyntaxErrorRate)} | 直采 ${fmtPct(overallQuality.directAcceptRate)}`
  );
  console.log('======================================================================\n');

  if (overallQuality.topRepairCodes?.length) {
    console.log('Top 端侧修复/丢弃码:', overallQuality.topRepairCodes.slice(0, 5));
  }

  if (args.jsonOut) {
    fs.writeFileSync(args.jsonOut, JSON.stringify(report, null, 2), 'utf8');
    console.log(`Saved JSON report -> ${args.jsonOut}`);
  }
  if (args.mdOut) {
    fs.writeFileSync(args.mdOut, renderMarkdownReport(report), 'utf8');
    console.log(`Saved Markdown report -> ${args.mdOut}`);
  }

  if (args.strictDefault && (!defaultStage || defaultStage.verdict !== 'PASS')) {
    console.error(`[STRICT] Default speed (${args.defaultSpeed} tiles/s) verdict is ${defaultStage?.verdict || 'UNKNOWN'} (expected PASS).`);
    process.exit(2);
  }
}

main().catch((err) => {
  console.error('\n[FATAL] Headless benchmark failed:', err);
  process.exit(1);
});
