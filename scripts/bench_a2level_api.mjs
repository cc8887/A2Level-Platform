#!/usr/bin/env node
/**
 * A2Level v0.1 Live API Throughput & Parser Compliance Benchmark
 *
 * Usage:
 *   node scripts/bench_a2level_api.mjs \
 *     --endpoint https://xxxx.trycloudflare.com/v1/chat/completions \
 *     --model Qwen/Qwen4-35B-A3B-FP8 \
 *     --beats 5 \
 *     --gpu-bw 2039
 *
 * Measures:
 *   - Beat #1 Cold TTFT vs Beat #2..N RadixAttention Prefix-Cached TTFT
 *   - Pure Decode tok/s & W7900D (864 GB/s) Bandwidth-Normalized tok/s
 *   - Effective Mario Track Speed (tiles/s) vs 2.5 tiles/s scroll speed
 *   - Real A2LevelRuntime parse stats (ACCEPTED / REPAIRED / DROPPED)
 */
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { A2LevelRuntime } = require('../javascript/a2level/parser.js');
const { A2LEVEL_SYSTEM_PROMPT } = require('../javascript/a2level/director.js');

const W7900D_BW_GBS = 864;

function parseArgs(argv) {
  const args = {
    endpoint: process.env.SGLANG_ENDPOINT || '',
    model: process.env.SGLANG_MODEL || 'Qwen/Qwen4-35B-A3B-FP8',
    apiKey: process.env.SGLANG_API_KEY || '',
    beats: 5,
    gpuBw: 2039, // Default A100-80GB bandwidth (GB/s); pass 864 for native W7900D
    thinking: false,
  };
  for (let i = 2; i < argv.length; i++) {
    const k = argv[i];
    const v = argv[i + 1];
    if (k === '--endpoint' && v) { args.endpoint = v; i++; }
    else if (k === '--model' && v) { args.model = v; i++; }
    else if (k === '--api-key' && v) { args.apiKey = v; i++; }
    else if (k === '--beats' && v) { args.beats = Math.max(1, Number(v) || 5); i++; }
    else if (k === '--gpu-bw' && v) { args.gpuBw = Math.max(100, Number(v) || 864); i++; }
    else if (k === '--thinking') { args.thinking = true; }
  }
  return args;
}

function normalizeUrl(raw) {
  const s = raw.trim().replace(/\/+$/, '');
  if (!s) return '';
  if (s.endsWith('/chat/completions')) return s;
  if (s.endsWith('/v1')) return `${s}/chat/completions`;
  return `${s}/v1/chat/completions`;
}

async function runBeat(url, args, beatIndex, payload) {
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
  let text = '';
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
          text += delta;
        }
      } catch (_ignore) {}
    }
  }

  const tEnd = performance.now();
  const ttftMs = Math.round((tFirst || tEnd) - t0);
  const totalMs = Math.round(tEnd - t0);
  const decodeSec = Math.max(0.05, (tEnd - (tFirst || t0)) / 1000);
  const tokens = usageTokens || Math.round(text.length / 3.8);
  const decodeTps = tokens / decodeSec;

  return { text, ttftMs, totalMs, tokens, decodeTps };
}

async function main() {
  const args = parseArgs(process.argv);
  const url = normalizeUrl(args.endpoint);
  if (!url) {
    console.error('Error: --endpoint is required (e.g. https://xxxx.trycloudflare.com/v1/chat/completions)');
    process.exit(1);
  }

  const bwRatio = W7900D_BW_GBS / args.gpuBw;
  console.log(`\n=== A2Level v0.1 SGLang Live Benchmark ===`);
  console.log(`Endpoint : ${url}`);
  console.log(`Model    : ${args.model}`);
  console.log(`Thinking : ${args.thinking ? 'ON' : 'OFF (low-latency)'}`);
  console.log(`GPU BW   : ${args.gpuBw} GB/s  ->  W7900D (864 GB/s) scale = ${bwRatio.toFixed(3)}x\n`);

  const rt = new A2LevelRuntime();
  const rows = [];

  for (let b = 1; b <= args.beats; b++) {
    const payload = rt.buildNeedMoreTrackPayload();
    const beforeX = rt.cursorX;
    const beforeStats = { ...rt.stats };

    const res = await runBeat(url, args, b, payload);
    rt.feedChunk(res.text + '\n');
    rt.flush(true);

    const tiles = rt.cursorX - beforeX;
    const acc = rt.stats.accepted - beforeStats.accepted;
    const rep = rt.stats.repaired - beforeStats.repaired;
    const drp = rt.stats.dropped - beforeStats.dropped;
    const tilesPerSec = tiles / Math.max(0.1, res.totalMs / 1000);
    const w7900EstTps = res.decodeTps * bwRatio;

    rows.push({
      beat: b,
      ttftMs: res.ttftMs,
      tokens: res.tokens,
      decodeTps: Number(res.decodeTps.toFixed(1)),
      w7900EstTps: Number(w7900EstTps.toFixed(1)),
      tiles,
      tilesPerSec: Number(tilesPerSec.toFixed(1)),
      parsed: `${acc}ok/${rep}fix/${drp}drop`,
    });
  }

  console.table(rows);

  const avgTps = rows.reduce((s, r) => s + r.decodeTps, 0) / rows.length;
  const avgW7900 = avgTps * bwRatio;
  const warmTtfts = rows.slice(1).map((r) => r.ttftMs);
  const avgWarmTtft = warmTtfts.length
    ? Math.round(warmTtfts.reduce((s, x) => s + x, 0) / warmTtfts.length)
    : rows[0].ttftMs;
  const avgTilesSec = rows.reduce((s, r) => s + r.tilesPerSec, 0) / rows.length;

  console.log('\n=== Summary ===');
  console.log(`Cold TTFT (Beat #1)           : ${rows[0].ttftMs} ms`);
  console.log(`Warm TTFT (RadixAttention)    : ${avgWarmTtft} ms`);
  console.log(`Measured Decode Throughput    : ${avgTps.toFixed(1)} tok/s`);
  console.log(`Projected W7900D Throughput   : ~${avgW7900.toFixed(1)} tok/s (bandwidth-scaled)`);
  console.log(`Effective Track Generation    : ${avgTilesSec.toFixed(1)} tiles/s (vs 2.5 tiles/s scroll => ${(avgTilesSec / 2.5).toFixed(1)}x margin)`);
  console.log(`Total Parser Stats            :`, rt.stats);
  console.log(`Top Teach-Back Hints          :`, rt.getTeachBackSummary(3));
}

main().catch((err) => {
  console.error('\nBenchmark failed:', err.message);
  process.exit(1);
});
