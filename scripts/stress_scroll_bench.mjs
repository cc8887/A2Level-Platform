#!/usr/bin/env node
/**
 * A2Level v0.1 Real-Time Multi-Speed Scroll Stress Benchmark
 *
 * Simulates God-Flight + Invincible + Strict Constant-Scroll (no 0.45x elastic slowdown)
 * against a live SGLang / OpenAI-compatible SSE endpoint (or offline mock), feeding tokens
 * into the real A2LevelRuntime incrementally in wall-clock time.
 *
 * Usage:
 *   node scripts/stress_scroll_bench.mjs \
 *     --endpoint https://xxxx.trycloudflare.com \
 *     --model ultimaterex/Qwen4-35B-A3B-W4A16-AutoRound \
 *     --gpu-bw 300 \
 *     --speeds 2.0,2.5,3.0,3.5,4.0,4.5,5.0 \
 *     --duration 18
 */
import { createRequire } from 'node:module';
import fs from 'node:fs';

const require = createRequire(import.meta.url);
const { A2LevelRuntime } = require('../javascript/a2level/parser.js');
const { A2LEVEL_SYSTEM_PROMPT } = require('../javascript/a2level/director.js');

const W7900D_BW_GBS = 864;
const LOW_WATERMARK = 18;
const ELASTIC_WATERMARK = 8;
const EMERGENCY_WATERMARK = 3;
const REFILL_TARGET = 16;

function parseArgs(argv) {
  const args = {
    endpoint: process.env.SGLANG_ENDPOINT || '',
    model: process.env.SGLANG_MODEL || 'ultimaterex/Qwen4-35B-A3B-W4A16-AutoRound',
    apiKey: process.env.SGLANG_API_KEY || '',
    speeds: [2.0, 2.5, 3.0, 3.5, 4.0, 4.5, 5.0],
    durationSec: 18,
    gpuBw: 300,
    thinking: false,
    jsonOut: '',
  };
  for (let i = 2; i < argv.length; i++) {
    const k = argv[i];
    const v = argv[i + 1];
    if (k === '--endpoint' && v) { args.endpoint = v; i++; }
    else if (k === '--model' && v) { args.model = v; i++; }
    else if (k === '--api-key' && v) { args.apiKey = v; i++; }
    else if (k === '--speeds' && v) {
      args.speeds = v.split(',').map((s) => Number(s.trim())).filter((n) => Number.isFinite(n) && n > 0);
      i++;
    }
    else if (k === '--duration' && v) { args.durationSec = Math.max(6, Number(v) || 18); i++; }
    else if (k === '--gpu-bw' && v) { args.gpuBw = Math.max(100, Number(v) || 300); i++; }
    else if (k === '--json-out' && v) { args.jsonOut = v; i++; }
    else if (k === '--thinking') { args.thinking = true; }
  }
  return args;
}

function normalizeUrl(raw) {
  const s = (raw || '').trim().replace(/\/+$/, '');
  if (!s) return '';
  if (s.endsWith('/chat/completions')) return s;
  if (s.endsWith('/v1')) return `${s}/chat/completions`;
  return `${s}/v1/chat/completions`;
}

function fmtPct(ratio) {
  return `${((Number(ratio) || 0) * 100).toFixed(1)}%`;
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

/**
 * Stream a single beat from SGLang/OpenAI SSE endpoint, calling onChunk(delta) as tokens arrive.
 */
async function streamBeat(url, args, beatIndex, payload, onChunk) {
  const userPrompt =
    `Generate Beat #${beatIndex} (~24 tiles) as raw A2Level v0.1 JSONL lines ONLY.\n` +
    `Current Frontier & Player Snapshot:\n${JSON.stringify(payload)}`;

  const body = {
    model: args.model,
    stream: true,
    stream_options: { include_usage: true },
    temperature: 0.7,
    max_tokens: 650,
    messages: [
      { role: 'system', content: A2LEVEL_SYSTEM_PROMPT },
      { role: 'user', content: userPrompt },
    ],
  };
  if (!args.thinking) {
    body.chat_template_kwargs = { enable_thinking: false };
  }

  const t0 = performance.now();
  let tFirst = 0;
  let chars = 0;
  let usageTokens = 0;

  const resp = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(args.apiKey ? { Authorization: `Bearer ${args.apiKey}` } : {}),
    },
    body: JSON.stringify(body),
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
          if (!tFirst) tFirst = performance.now();
          chars += delta.length;
          onChunk(delta);
        }
      } catch (_ignore) {}
    }
  }

  const tEnd = performance.now();
  const ttftMs = Math.round((tFirst || tEnd) - t0);
  const totalMs = Math.round(tEnd - t0);
  const decodeSec = Math.max(0.05, (tEnd - (tFirst || t0)) / 1000);
  const tokens = usageTokens || Math.round(chars / 3.8);
  const decodeTps = tokens / decodeSec;

  return { beatIndex, ttftMs, totalMs, tokens, decodeTps };
}

async function main() {
  const args = parseArgs(process.argv);
  const url = normalizeUrl(args.endpoint);
  if (!url) {
    console.error('Error: --endpoint is required');
    process.exit(1);
  }

  const bwRatio = W7900D_BW_GBS / args.gpuBw;
  console.log(`\n=== A2Level v0.1 Real-Time Multi-Speed Scroll Stress Benchmark ===`);
  console.log(`Endpoint  : ${url}`);
  console.log(`Model     : ${args.model}`);
  console.log(`Speeds    : [${args.speeds.join(', ')}] tiles/s (${args.durationSec}s / stage, strict constant scroll)`);
  console.log(`GPU BW    : ${args.gpuBw} GB/s -> W7900D (864 GB/s) BW ratio = ${bwRatio.toFixed(2)}x\n`);

  const rt = new A2LevelRuntime({ initialRunwayWidth: 12, initialGroundY: 2 });
  let camRightX = 12; // starts at frontier right after 12-tile runway
  let beatIndex = 0;
  let inFlight = null;
  let totalEmergencyTiles = 0;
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

    inFlight = streamBeat(url, args, idx, payload, (delta) => {
      rt.feedChunk(delta);
    })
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
        console.error(`[Beat #${idx} ERROR] ${err.message}`);
      })
      .finally(() => {
        inFlight = null;
      });
  }

  async function refillBuffer(targetTiles = REFILL_TARGET, label = 'Refill') {
    const tStart = performance.now();
    while (rt.cursorX - camRightX < targetTiles) {
      startBeatIfIdle();
      await sleep(80);
      if ((performance.now() - tStart) / 1000 > 45) break;
    }
    // Wait for in-flight beat to settle if nearly done, or keep steady buffer >= target
    while (inFlight && rt.cursorX - camRightX < targetTiles + 4) {
      await sleep(50);
    }
    const buf = (rt.cursorX - camRightX).toFixed(1);
    const sec = ((performance.now() - tStart) / 1000).toFixed(1);
    console.log(`[${label}] buffer ready: ${buf} tiles (${sec}s, cursorX=${rt.cursorX})`);
  }

  // Initial warmup beat to establish fair starting buffer & warm prefix cache
  await refillBuffer(REFILL_TARGET, 'Warmup');
  // Ensure any initial in-flight finishes so Stage 0 starts cleanly
  while (inFlight) await sleep(50);
  // Align camera so buffer starts around 20 tiles (healthy cruising start)
  if (rt.cursorX - camRightX > 22) {
    camRightX = rt.cursorX - 20;
  }

  const stageResults = [];

  for (let si = 0; si < args.speeds.length; si++) {
    const speed = args.speeds[si];

    if (si > 0) {
      // Wait for any tail beat and refill buffer so each speed tier starts fairly at ~18-22 tiles
      while (inFlight) await sleep(50);
      if (rt.cursorX - camRightX < REFILL_TARGET) {
        await refillBuffer(REFILL_TARGET, `Refill->${speed.toFixed(1)}t/s`);
        while (inFlight) await sleep(50);
      }
      if (rt.cursorX - camRightX > 22) {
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
    };
    activeStage = stage;

    const stageStart = performance.now();
    let prevTick = stageStart;

    while (true) {
      await sleep(50);
      const now = performance.now();
      const dt = (now - prevTick) / 1000;
      prevTick = now;

      // Strict constant scroll — NO elastic 0.45x slowdown!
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
    const consumedTiles = camRightX - stage.startCamRightX;
    const aiGeneratedTiles = Math.max(0, rt.cursorX - stage.startCursorX - stage.emergencyTiles);
    const genTilesPerSec = aiGeneratedTiles / elapsedSec;
    const netBufferDelta = stage.endBuf - stage.startBuf;

    const avgDecodeTps = stage.beats.length
      ? stage.beats.reduce((a, b) => a + b.decodeTps, 0) / stage.beats.length
      : allBeats.length
      ? allBeats[allBeats.length - 1].decodeTps
      : 0;
    const avgTtftMs = stage.beats.length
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
      durationSec: Number(elapsedSec.toFixed(1)),
      startBuf: Number(stage.startBuf.toFixed(1)),
      minBuf: Number(stage.minBuf.toFixed(1)),
      endBuf: Number(stage.endBuf.toFixed(1)),
      netBufDelta: Number(netBufferDelta.toFixed(1)),
      aiGenTilesPerSec: Number(genTilesPerSec.toFixed(2)),
      beatsDone: stage.beats.length,
      decodeTps: Number(avgDecodeTps.toFixed(1)),
      ttftMs: avgTtftMs,
      starvationSec: Number(stage.starvationSec.toFixed(1)),
      emergencyBridges: stage.emergencyBridges,
      jsonParseErr: fmtPct(qDelta.jsonParseErrorRate),
      jsonSyntaxErr: fmtPct(qDelta.jsonSyntaxErrorRate),
      clientRepair: fmtPct(qDelta.clientRepairRate),
      verdict,
    };
    stageResults.push(row);
    console.log(
      `[Stage ${si + 1}/${args.speeds.length}] ${speed.toFixed(1)} t/s -> gen=${row.aiGenTilesPerSec} t/s | minBuf=${row.minBuf}t | net=${row.netBufDelta >= 0 ? '+' : ''}${row.netBufDelta}t | emerg=${row.emergencyBridges} | decode=${row.decodeTps} tok/s | TTFT=${row.ttftMs}ms | verdict=${row.verdict}`
    );
  }

  // Drain last in-flight beat cleanly
  while (inFlight) await sleep(50);

  console.log('\n=== Per-Speed Stress Sweep Results ===');
  console.table(stageResults);

  const overallQuality = rt.getQualityMetrics(10);
  const warmBeats = allBeats.slice(1);
  const validBeats = allBeats.filter((b) => b.aiTiles > 0 && b.tokens > 0);
  const totalTokens = validBeats.reduce((a, b) => a + b.tokens, 0);
  const totalAiTiles = validBeats.reduce((a, b) => a + b.aiTiles, 0);
  const avgTokPerTile = totalAiTiles > 0 ? totalTokens / totalAiTiles : 14.5;
  const avgBeatTiles = validBeats.length ? totalAiTiles / validBeats.length : 25;
  const avgBeatTokens = validBeats.length ? totalTokens / validBeats.length : avgBeatTiles * avgTokPerTile;

  const avgDecodeTps = validBeats.length
    ? validBeats.reduce((a, b) => a + b.decodeTps, 0) / validBeats.length
    : 0;
  const avgWarmTtftMs = warmBeats.length
    ? warmBeats.reduce((a, b) => a + b.ttftMs, 0) / warmBeats.length
    : allBeats[0]?.ttftMs || 0;

  const pureDecodeCeiling = avgTokPerTile > 0 ? avgDecodeTps / avgTokPerTile : 0;
  const warmBeatSec = avgWarmTtftMs / 1000 + (avgDecodeTps > 0 ? avgBeatTokens / avgDecodeTps : 0);
  const effectiveCeiling = warmBeatSec > 0 ? avgBeatTiles / warmBeatSec : 0;

  const passStages = stageResults.filter((r) => r.verdict === 'PASS');
  const zeroFallbackStages = stageResults.filter((r) => r.emergencyBridges === 0);
  const maxSustainableSpeed = passStages.length ? Math.max(...passStages.map((r) => r.speedTilesPerSec)) : 0;
  const maxZeroFallbackSpeed = zeroFallbackStages.length
    ? Math.max(...zeroFallbackStages.map((r) => r.speedTilesPerSec))
    : 0;

  // AMD W7900D projection:
  // Conservative ROCm scaling (~2.0x-2.4x over L4 paged-experts, since W7900D 48GB holds full 20GB W4A16 resident + 864 vs 300 GB/s)
  const w7900ConsTps = avgDecodeTps * 2.2;
  const w7900PeakTps = avgDecodeTps * bwRatio;
  const w7900ConsTtftMs = Math.max(180, avgWarmTtftMs * 0.45);
  const w7900ConsCeiling = avgBeatTiles / (w7900ConsTtftMs / 1000 + avgBeatTokens / Math.max(1, w7900ConsTps));
  const w7900PeakCeiling = avgBeatTiles / (w7900ConsTtftMs / 1000 + avgBeatTokens / Math.max(1, w7900PeakTps));

  const summary = {
    totalBeats: allBeats.length,
    avgDecodeTps: Number(avgDecodeTps.toFixed(1)),
    coldTtftMs: allBeats[0]?.ttftMs || 0,
    avgWarmTtftMs: Math.round(avgWarmTtftMs),
    avgBeatTokens: Number(avgBeatTokens.toFixed(1)),
    avgBeatTiles: Number(avgBeatTiles.toFixed(1)),
    avgTokPerTile: Number(avgTokPerTile.toFixed(2)),
    pureDecodeCeilingTilesPerSec: Number(pureDecodeCeiling.toFixed(2)),
    effectiveCeilingTilesPerSec: Number(effectiveCeiling.toFixed(2)),
    maxSustainableSpeedTilesPerSec: maxSustainableSpeed,
    maxZeroFallbackSpeedTilesPerSec: maxZeroFallbackSpeed,
    w7900dProjectedDecodeTps: `${w7900ConsTps.toFixed(0)}~${w7900PeakTps.toFixed(0)} tok/s`,
    w7900dProjectedMaxScrollTilesPerSec: `${w7900ConsCeiling.toFixed(1)}~${w7900PeakCeiling.toFixed(1)} tiles/s`,
    overallQuality,
  };

  console.log('\n=== Overall Stress Test & Quality Summary ===');
  console.log(`Total Beats Completed              : ${summary.totalBeats}`);
  console.log(`Measured Decode Throughput         : ${summary.avgDecodeTps} tok/s (Warm TTFT: ${summary.avgWarmTtftMs} ms, Cold: ${summary.coldTtftMs} ms)`);
  console.log(`Track Density                      : ${summary.avgBeatTokens} tok / ${summary.avgBeatTiles} tiles (${summary.avgTokPerTile} tok/tile)`);
  console.log(`Theoretical Ceiling (Pure Decode)  : ${summary.pureDecodeCeilingTilesPerSec} tiles/s`);
  console.log(`Theoretical Ceiling (With TTFT)    : ${summary.effectiveCeilingTilesPerSec} tiles/s`);
  console.log(`Measured Max Sustainable Speed     : ${summary.maxSustainableSpeedTilesPerSec} tiles/s (PASS) | Zero-Bridge Max: ${summary.maxZeroFallbackSpeedTilesPerSec} tiles/s`);
  console.log(`Projected AMD W7900D (48G/864GBs)  : ${summary.w7900dProjectedDecodeTps} -> Max Scroll ~${summary.w7900dProjectedMaxScrollTilesPerSec}`);
  console.log('');
  console.log(`AI JSON Hard Parse Error Rate      : ${fmtPct(overallQuality.jsonParseErrorRate)} (${overallQuality.jsonParseFailed}/${overallQuality.jsonAttempted})`);
  console.log(`AI JSON Strict Syntax Error Rate   : ${fmtPct(overallQuality.jsonSyntaxErrorRate)} (${overallQuality.jsonSyntaxErrors}/${overallQuality.jsonAttempted}, syntax-repaired=${overallQuality.jsonSyntaxRepaired})`);
  console.log(`AI JSON Format Defect Rate (+Fence): ${fmtPct(overallQuality.jsonFormatDefectRate)} (fences=${overallQuality.lexFenceStripped})`);
  console.log(`Client Compatibility Repair Rate   : ${fmtPct(overallQuality.clientRepairRate)} (${overallQuality.aiRepaired}/${overallQuality.aiOpsTotal}, excludes ${overallQuality.fallbacks} emergency bridges)`);
  console.log(`Client Total Intervention Rate     : ${fmtPct(overallQuality.clientInterventionRate)} (repaired=${overallQuality.aiRepaired}, dropped=${overallQuality.aiDropped}, direct-accept=${fmtPct(overallQuality.directAcceptRate)})`);
  console.log(`Top Repair / Drop Codes            :`, overallQuality.topRepairCodes);

  if (args.jsonOut) {
    fs.writeFileSync(
      args.jsonOut,
      JSON.stringify({ args, summary, stageResults, allBeats }, null, 2),
      'utf8'
    );
    console.log(`\nSaved JSON report -> ${args.jsonOut}`);
  }
}

main().catch((err) => {
  console.error('\nStress benchmark failed:', err);
  process.exit(1);
});
