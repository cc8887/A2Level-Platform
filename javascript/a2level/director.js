/**
 * A2Level v0.1 Stream Directors:
 *  1. MockStreamDirector: realistic token-by-token streaming simulator with:
 *     - 'standard' mode: rich Nintendo-paced beats showcasing all 17 morphemes + adaptive difficulty
 *     - 'chaos' mode: intentionally emits messy/illegal LLM outputs to stress-test the parser & repair loop live
 *     - triggerStall(): simulates LLM network stall to test elastic slowdown & emergency fallback bridge
 *  2. LLMStreamDirector: real SSE streaming adapter for OpenAI-compatible & Gemini endpoints.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.A2LevelDirector = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const A2LEVEL_SYSTEM_PROMPT = `You are the live AI Level Director for an auto-scrolling Super Mario Bros game using the A2Level v0.1 JSONL protocol.
CRITICAL OUTPUT RULES:
- Output ONLY compact JSON Lines (one JSON object per line). No markdown fences, no commentary.
- Coordinate system: X advances automatically rightward via Frontier Cursor whenever you emit ground/gap/bridge. Y increases UPWARD: y=0 abyss, y=2 standard floor, y=11 ceiling.
- Mario physics: maxJumpH=4.2 tiles, flat safe gap <= 4 tiles, step-up <= 3 tiles, Big Mario height = 2 tiles.

CATALOG (17 morphemes):
Main Terrain (advances cursorX):
- {"op":"terrain","kind":"ground","w":2..16,"y":1..5}
- {"op":"terrain","kind":"gap","w":2..4} (up to 7 ONLY if bridged by moving_platform/crumble_bridge or preceded by spring)
- {"op":"terrain","kind":"bridge","w":3..10,"y":2..7}

Overlays (relative dx from start of current main terrain):
- {"op":"terrain","kind":"platform","dx":int,"y":floorY+3..9,"w":2..8,"oneWay":true}
- {"op":"terrain","kind":"bricks","dx":int,"y":floorY+3..4,"w":1..6}
- {"op":"terrain","kind":"stairs","dx":int,"h":2..4,"dir":"up"|"down"} (for dir="down" keep h<=3)
- {"op":"terrain","kind":"pipe","dx":int,"h":2..3,"piranha":true|false}
- {"op":"enemy","kind":"goomba","dx":int,"dir":-1|1,"edgeTurn":true|false}
- {"op":"enemy","kind":"koopa","dx":int,"dir":-1|1,"edgeTurn":true}
- {"op":"enemy","kind":"piranha","dx":int} (prefer terrain.pipe with piranha:true; piranha MUST sit on a pipe above ground)
- {"op":"enemy","kind":"paratroopa","dx":int,"y":5..8,"axis":"v"|"h","amp":1..2.5,"period":2..3.5}
- {"op":"mech","kind":"mystery","dx":int,"y":floorY+3,"drop":"coin"|"mushroom"|"fire"|"1up"|"smart"}
- {"op":"mech","kind":"coin_line"|"coin_arc","dx":int,"y":int,"count":3..6}
- {"op":"mech","kind":"moving_platform","dx":int,"y":3..7,"w":2..4,"axis":"x"|"y","amp":1.5..3,"period":2.5..4}
- {"op":"mech","kind":"crumble_bridge","dx":int,"y":2..6,"w":3..5,"delayMs":450}
- {"op":"mech","kind":"spring","dx":int,"power":1.4..1.7}
- {"op":"mech","kind":"firebar","dx":int,"y":3..6,"len":3..5,"speed":1.2..2.1,"dir":1|-1}

Control:
- {"op":"state","scrollSpeed":1.8..3.8,"theme":"overworld"|"underground","banner":"SHORT TEXT"}
- {"op":"beatEnd","beatId":int,"tag":"short_tag"}

Design ONE coherent playable beat (~22-30 tiles total) ending with beatEnd. Respect recentRepairs hints strictly!`;

  /**
   * Build a rich set of handcrafted Nintendo-paced beat generators for MockStreamDirector.
   */
  function buildStandardBeat(beatIndex, payload) {
    const player = payload.player || { state: 'small', recentHits: 0 };
    const frontier = payload.frontier || { exitY: 2, theme: 'overworld', scrollSpeed: 2.5 };
    const needsPowerup = player.state === 'small' || (player.recentHits || 0) > 0;
    const dropItem = needsPowerup ? 'smart' : 'coin';
    const lines = [];

    if (beatIndex === 0) {
      lines.push(JSON.stringify({ op: 'sessionInit', v: '0.1', theme: 'overworld', scrollSpeed: 2.4 }));
    }

    const pattern = beatIndex % 6;

    if (pattern === 0) {
      // Beat 0: Classic Mushroom + Goomba + Pipe w/ Piranha + Coin Arc Jump
      lines.push(
        JSON.stringify({ op: 'terrain', kind: 'ground', w: 9, y: 2 }),
        JSON.stringify({ op: 'mech', kind: 'mystery', dx: 2, y: 5, drop: 'smart' }),
        JSON.stringify({ op: 'terrain', kind: 'bricks', dx: 3, y: 5, w: 3 }),
        JSON.stringify({ op: 'enemy', kind: 'goomba', dx: 5, dir: -1 }),
        JSON.stringify({ op: 'terrain', kind: 'pipe', dx: 6, h: 2, piranha: beatIndex > 0 }),
        JSON.stringify({ op: 'terrain', kind: 'gap', w: 3 }),
        JSON.stringify({ op: 'mech', kind: 'coin_arc', dx: 0, y: 4.5, count: 3 }),
        JSON.stringify({ op: 'terrain', kind: 'ground', w: 9, y: 3 }),
        JSON.stringify({ op: 'enemy', kind: 'koopa', dx: 3, dir: -1, edgeTurn: true }),
        JSON.stringify({ op: 'enemy', kind: 'goomba', dx: 6, dir: -1 }),
        JSON.stringify({ op: 'mech', kind: 'mystery', dx: 4, y: 6, drop: 'coin' }),
        JSON.stringify({ op: 'beatEnd', beatId: beatIndex + 1, tag: 'classic_intro' })
      );
    } else if (pattern === 1) {
      // Beat 1: Crumble Bridge Dash + Spring Launch + Sky Coin Platform
      lines.push(
        JSON.stringify({ op: 'terrain', kind: 'ground', w: 6, y: 2 }),
        JSON.stringify({ op: 'mech', kind: 'spring', dx: 4, power: 1.55 }),
        JSON.stringify({ op: 'terrain', kind: 'gap', w: 5 }),
        JSON.stringify({ op: 'mech', kind: 'coin_arc', dx: 0, y: 6, count: 5 }),
        JSON.stringify({ op: 'terrain', kind: 'ground', w: 7, y: 3 }),
        JSON.stringify({ op: 'terrain', kind: 'platform', dx: 1, y: 6, w: 4, oneWay: true }),
        JSON.stringify({ op: 'mech', kind: 'coin_line', dx: 1, y: 7, count: 4 }),
        JSON.stringify({ op: 'enemy', kind: 'goomba', dx: 4, dir: -1 }),
        JSON.stringify({ op: 'terrain', kind: 'gap', w: 5 }),
        JSON.stringify({ op: 'mech', kind: 'crumble_bridge', dx: 0, y: 3, w: 5, delayMs: 460 }),
        JSON.stringify({ op: 'terrain', kind: 'ground', w: 6, y: 2 }),
        JSON.stringify({ op: 'mech', kind: 'mystery', dx: 2, y: 5, drop: dropItem }),
        JSON.stringify({ op: 'beatEnd', beatId: beatIndex + 1, tag: 'spring_and_crumble' })
      );
    } else if (pattern === 2) {
      // Beat 2: Moving Platform Chasm + Paratroopa Aerial Rhythm + Pipe Piranha
      lines.push(
        JSON.stringify({ op: 'terrain', kind: 'ground', w: 7, y: 2 }),
        JSON.stringify({ op: 'terrain', kind: 'pipe', dx: 2, h: 2, piranha: true }),
        JSON.stringify({ op: 'enemy', kind: 'koopa', dx: 5, dir: -1, edgeTurn: true }),
        JSON.stringify({ op: 'terrain', kind: 'gap', w: 6 }),
        JSON.stringify({ op: 'mech', kind: 'moving_platform', dx: 1, y: 3.5, w: 3, axis: 'x', amp: 1.6, period: 3.0 }),
        JSON.stringify({ op: 'enemy', kind: 'paratroopa', dx: 3, y: 6.8, axis: 'v', amp: 1.4, period: 2.8 }),
        JSON.stringify({ op: 'terrain', kind: 'ground', w: 8, y: 3 }),
        JSON.stringify({ op: 'terrain', kind: 'bricks', dx: 2, y: 6, w: 4 }),
        JSON.stringify({ op: 'mech', kind: 'mystery', dx: 4, y: 6, drop: 'smart' }),
        JSON.stringify({ op: 'enemy', kind: 'goomba', dx: 5, dir: -1 }),
        JSON.stringify({ op: 'beatEnd', beatId: beatIndex + 1, tag: 'moving_platform_air' })
      );
    } else if (pattern === 3) {
      // Beat 3: Underground Shift + Firebar Gauntlet + Stairs!
      const nextTheme = frontier.theme === 'overworld' ? 'underground' : 'overworld';
      lines.push(
        JSON.stringify({ op: 'state', theme: nextTheme, scrollSpeed: Math.min(3.1, (frontier.scrollSpeed || 2.5) + 0.25), banner: nextTheme === 'underground' ? 'UNDERGROUND!' : 'OVERWORLD!' }),
        JSON.stringify({ op: 'terrain', kind: 'ground', w: 10, y: 2 }),
        JSON.stringify({ op: 'terrain', kind: 'stairs', dx: 1, h: 3, dir: 'up' }),
        JSON.stringify({ op: 'mech', kind: 'firebar', dx: 6, y: 4, len: 4, speed: 1.5, dir: 1 }),
        JSON.stringify({ op: 'mech', kind: 'coin_arc', dx: 5, y: 7, count: 3 }),
        JSON.stringify({ op: 'terrain', kind: 'bridge', w: 7, y: 4 }),
        JSON.stringify({ op: 'enemy', kind: 'koopa', dx: 3, dir: -1, edgeTurn: true }),
        JSON.stringify({ op: 'mech', kind: 'coin_line', dx: 1, y: 6, count: 5 }),
        JSON.stringify({ op: 'terrain', kind: 'ground', w: 7, y: 2 }),
        JSON.stringify({ op: 'mech', kind: 'mystery', dx: 3, y: 5, drop: '1up' }),
        JSON.stringify({ op: 'beatEnd', beatId: beatIndex + 1, tag: 'firebar_bridge' })
      );
    } else if (pattern === 4) {
      // Beat 4: Double Pipe Piranha Canyon + Vertical Elevator + High Road
      lines.push(
        JSON.stringify({ op: 'terrain', kind: 'ground', w: 10, y: 2 }),
        JSON.stringify({ op: 'terrain', kind: 'pipe', dx: 1, h: 2, piranha: true }),
        JSON.stringify({ op: 'mech', kind: 'mystery', dx: 4, y: 5, drop: dropItem }),
        JSON.stringify({ op: 'terrain', kind: 'pipe', dx: 6, h: 3, piranha: true }),
        JSON.stringify({ op: 'terrain', kind: 'gap', w: 5 }),
        JSON.stringify({ op: 'mech', kind: 'moving_platform', dx: 1, y: 4.5, w: 3, axis: 'y', amp: 1.8, period: 3.1 }),
        JSON.stringify({ op: 'mech', kind: 'coin_line', dx: 1, y: 7, count: 3 }),
        JSON.stringify({ op: 'terrain', kind: 'ground', w: 8, y: 4 }),
        JSON.stringify({ op: 'enemy', kind: 'goomba', dx: 2, dir: -1 }),
        JSON.stringify({ op: 'enemy', kind: 'koopa', dx: 5, dir: -1, edgeTurn: true }),
        JSON.stringify({ op: 'terrain', kind: 'stairs', dx: 5, h: 3, dir: 'down' }),
        JSON.stringify({ op: 'beatEnd', beatId: beatIndex + 1, tag: 'piranha_elevator' })
      );
    } else {
      // Beat 5: Fast Crumble + Firebar + Spring Finale Loop
      lines.push(
        JSON.stringify({ op: 'state', scrollSpeed: 2.6, banner: 'SPEED FLOW!' }),
        JSON.stringify({ op: 'terrain', kind: 'ground', w: 8, y: 2 }),
        JSON.stringify({ op: 'mech', kind: 'firebar', dx: 3, y: 3, len: 3, speed: 1.65, dir: -1 }),
        JSON.stringify({ op: 'mech', kind: 'mystery', dx: 6, y: 5, drop: 'smart' }),
        JSON.stringify({ op: 'terrain', kind: 'gap', w: 4 }),
        JSON.stringify({ op: 'mech', kind: 'crumble_bridge', dx: 0, y: 3, w: 4, delayMs: 420 }),
        JSON.stringify({ op: 'enemy', kind: 'paratroopa', dx: 2, y: 6.5, axis: 'h', amp: 1.6, period: 2.8 }),
        JSON.stringify({ op: 'terrain', kind: 'ground', w: 8, y: 2 }),
        JSON.stringify({ op: 'terrain', kind: 'platform', dx: 2, y: 5, w: 4, oneWay: true }),
        JSON.stringify({ op: 'mech', kind: 'coin_line', dx: 2, y: 6, count: 4 }),
        JSON.stringify({ op: 'enemy', kind: 'goomba', dx: 3, dir: -1 }),
        JSON.stringify({ op: 'enemy', kind: 'koopa', dx: 6, dir: -1, edgeTurn: true }),
        JSON.stringify({ op: 'beatEnd', beatId: beatIndex + 1, tag: 'combo_gauntlet' })
      );
    }

    return lines;
  }

  /**
   * Intentionally buggy/chaotic LLM outputs to visibly showcase the strict parser,
   * 17-morpheme fallbacks, and semantic teach-back self-healing live!
   */
  function buildChaosBeat(beatIndex, payload) {
    const recentCodes = new Set((payload.recentRepairs || []).map((r) => r.code));
    const lines = [];

    if (beatIndex === 0) {
      lines.push('好的！马上为你实时生成一段超刺激马里奥关卡：');
      lines.push('```jsonl');
      lines.push(JSON.stringify({ op: 'sessionInit', v: '0.1', theme: 'overworld', scrollSpeed: 2.4 }));
    }

    const cycle = beatIndex % 3;
    if (cycle === 0) {
      lines.push(
        // Trailing comma + alias + standalone piranha without pipe + low bricks!
        "{op: 'terrain', kind: 'floor', width: 9, y: 2,}",
        // If LLM hasn't been taught yet, emit orphan piranha; once taught, still test another mistake
        recentCodes.has('PIRANHA_NO_HOST_PIPE')
          ? JSON.stringify({ op: 'terrain', kind: 'pipe', dx: 3, h: 4, piranha: true })
          : JSON.stringify({ op: 'enemy', kind: 'piranha_plant', dx: 3, y: 2 }),
        JSON.stringify({ op: 'terrain', kind: 'bricks', dx: 6, y: 3, w: 3 }), // Too low! -> lifted to y=5
        JSON.stringify({ op: 'enemy', kind: 'goombas', dx: 7, y: 9 }), // Floating! -> snapped down
        // Bare wide gap w=6 -> parser auto-bridges!
        JSON.stringify({ op: 'terrain', kind: 'hole', width: 6 }),
        JSON.stringify({ op: 'enemy', kind: 'goomba', dx: 3, y: 2 }), // Abyss goomba -> converted to paratroopa!
        JSON.stringify({ op: 'terrain', kind: 'ground', w: 7, y: 2 }),
        JSON.stringify({ op: 'mech', kind: 'question_block', dx: 3, y: 2, reward: 'powerup' }), // Too low -> lifted!
        JSON.stringify({ op: 'beatEnd', beatId: beatIndex + 1, tag: 'chaos_piranha_abyss' })
      );
      if (beatIndex === 0) lines.push('```');
    } else if (cycle === 1) {
      lines.push(
        // Double consecutive gap + spring dropped inside gap + hyper-fast firebar!
        JSON.stringify({ op: 'terrain', kind: 'ground', w: 6, y: 2 }),
        JSON.stringify({ op: 'terrain', kind: 'gap', w: 3 }),
        JSON.stringify({ op: 'terrain', kind: 'gap', w: 5 }), // Double gap! -> inserts 3-tile island!
        JSON.stringify({ op: 'mech', kind: 'spring', dx: 2, power: 3.5 }), // In gap -> moves to left lip + clamps power!
        JSON.stringify({ op: 'terrain', kind: 'ground', w: 9, y: 2 }),
        JSON.stringify({ op: 'mech', kind: 'fire_bar', dx: 3, y: 4, len: 5, speed: 9.5 }), // Speed clamped to 2.4!
        JSON.stringify({ op: 'terrain', kind: 'stairs', dx: 5, h: 4, dir: 'down' }), // Anti-crush clamped to h=3!
        JSON.stringify({ op: 'mech', kind: 'coins', dx: 1, y: 1, count: 4 }), // Underground coins -> lifted!
        JSON.stringify({ op: 'beatEnd', beatId: beatIndex + 1, tag: 'chaos_doublegap_spring' })
      );
    } else {
      lines.push(
        // Piranha in a gap + overly tall step-up (dy=4 -> auto-spring!) + slow moving platform
        JSON.stringify({ op: 'terrain', kind: 'ground', w: 6, y: 1 }),
        JSON.stringify({ op: 'terrain', kind: 'bridge', w: 6, y: 5 }), // dy=4! -> auto-synthesizes spring!
        JSON.stringify({ op: 'enemy', kind: 'koopa_troopa', dx: 3, y: 9 }), // Floating -> snaps to bridge!
        JSON.stringify({ op: 'terrain', kind: 'gap', w: 6 }),
        JSON.stringify({ op: 'mech', kind: 'moving_platform', dx: 1, y: 3, w: 3, axis: 'x', amp: 2, period: 12 }), // Period clamped to 4.5s!
        JSON.stringify({ op: 'enemy', kind: 'piranha', dx: 4 }), // Piranha over gap -> foundation + pipe + piranha!
        JSON.stringify({ op: 'terrain', kind: 'ground', w: 6, y: 2 }),
        JSON.stringify({ op: 'beatEnd', beatId: beatIndex + 1, tag: 'chaos_cliff_piranha' })
      );
    }

    return lines;
  }

  /**
   * Token-by-token Mock Stream Director for instant browser playtesting & stress testing.
   */
  class MockStreamDirector {
    constructor(options = {}) {
      this.mode = options.mode || 'standard'; // 'standard' | 'chaos'
      this.tokensPerSec = options.tokensPerSec || 90;
      this.ttftMs = options.ttftMs || 120;
      this.beatIndex = 0;
      this.busy = false;
      this.stalledUntil = 0;
      this.aborted = false;
      this._timers = [];
      this.measuredTps = this.tokensPerSec;
    }

    reset() {
      this.abort();
      this.beatIndex = 0;
      this.busy = false;
      this.stalledUntil = 0;
      this.aborted = false;
    }

    abort() {
      this.aborted = true;
      for (const t of this._timers) clearTimeout(t);
      this._timers = [];
      this.busy = false;
    }

    setMode(mode) {
      this.mode = mode === 'chaos' ? 'chaos' : 'standard';
    }

    setTokensPerSec(tps) {
      this.tokensPerSec = Math.max(10, Math.min(300, Number(tps) || 90));
    }

    triggerStall(durationMs = 5000) {
      this.stalledUntil = Date.now() + durationMs;
    }

    isStalled() {
      return Date.now() < this.stalledUntil;
    }

    requestNextBeat(payload, { onTokenChunk, onComplete, onError }) {
      if (this.busy) return false;
      this.busy = true;
      this.aborted = false;

      const lines =
        this.mode === 'chaos'
          ? buildChaosBeat(this.beatIndex, payload)
          : buildStandardBeat(this.beatIndex, payload);
      this.beatIndex++;

      const fullText = lines.join('\n') + '\n';
      const chunkSize = 14; // ~3.5 tokens per streaming packet
      let pos = 0;
      const startTime = Date.now();
      let charsSent = 0;

      const scheduleNext = (delay) => {
        const tid = setTimeout(() => {
          if (this.aborted) return;

          // Respect simulated stall window
          const now = Date.now();
          if (now < this.stalledUntil) {
            scheduleNext(Math.min(250, this.stalledUntil - now));
            return;
          }

          if (pos >= fullText.length) {
            this.busy = false;
            const totalMs = Math.max(1, Date.now() - startTime);
            const tokens = Math.max(1, Math.round(charsSent / 3.8));
            const decodeSec = Math.max(0.05, (totalMs - this.ttftMs) / 1000);
            const decodeTps = Math.round(tokens / decodeSec);
            this.measuredTps = decodeTps;
            this.lastTtftMs = this.ttftMs;
            if (onComplete) {
              onComplete({
                beatIndex: this.beatIndex,
                chars: charsSent,
                tokens,
                ttftMs: this.ttftMs,
                decodeTps,
                totalMs,
              });
            }
            return;
          }

          const slice = fullText.slice(pos, pos + chunkSize);
          pos += slice.length;
          charsSent += slice.length;

          const elapsedSec = Math.max(0.05, (Date.now() - startTime) / 1000);
          this.measuredTps = Math.round(charsSent / 3.8 / elapsedSec);
          this.lastTtftMs = this.ttftMs;

          try {
            if (onTokenChunk) onTokenChunk(slice, this.measuredTps, this.ttftMs);
          } catch (err) {
            this.busy = false;
            if (onError) onError(err);
            return;
          }

          // Compute realistic jittered inter-packet delay based on tokensPerSec
          const tokensInSlice = slice.length / 3.8;
          const baseMs = (tokensInSlice / this.tokensPerSec) * 1000;
          const jitter = baseMs * (0.75 + Math.random() * 0.5);
          scheduleNext(Math.max(12, Math.round(jitter)));
        }, delay);
        this._timers.push(tid);
      };

      const initialWait = Math.max(this.ttftMs, Math.max(0, this.stalledUntil - Date.now()));
      scheduleNext(initialWait);
      return true;
    }
  }

  /**
   * Real LLM Streaming Adapter (OpenAI-compatible SSE or Gemini SSE).
   */
  class LLMStreamDirector {
    constructor(config = {}) {
      this.provider = config.provider || 'sglang'; // 'sglang' | 'openai' | 'gemini'
      this.endpoint = config.endpoint || '';
      this.apiKey = config.apiKey || '';
      this.model = config.model || 'Qwen/Qwen4-35B-A3B-FP8';
      this.disableThinking = config.disableThinking !== false;
      this.busy = false;
      this.controller = null;
      this.beatIndex = 0;
      this.measuredTps = 0;
      this.lastTtftMs = 0;
    }

    configure(cfg) {
      if (cfg.provider) this.provider = cfg.provider;
      if (cfg.endpoint !== undefined) this.endpoint = cfg.endpoint.trim();
      if (cfg.apiKey !== undefined) this.apiKey = cfg.apiKey.trim();
      if (cfg.model !== undefined && cfg.model.trim()) this.model = cfg.model.trim();
      if (cfg.disableThinking !== undefined) this.disableThinking = !!cfg.disableThinking;
    }

    _resolveEndpoint() {
      const raw = (this.endpoint || '').trim().replace(/\/+$/, '');
      if (this.provider === 'gemini') {
        const base =
          raw ||
          `https://generativelanguage.googleapis.com/v1beta/models/${this.model}:streamGenerateContent`;
        const sep = base.includes('?') ? '&' : '?';
        return `${base}${sep}alt=sse&key=${encodeURIComponent(this.apiKey)}`;
      }
      if (!raw) return '';
      if (raw.endsWith('/chat/completions')) return raw;
      if (raw.endsWith('/v1')) return `${raw}/chat/completions`;
      return `${raw}/v1/chat/completions`;
    }

    reset() {
      this.abort();
      this.beatIndex = 0;
      this.measuredTps = 0;
      this.lastTtftMs = 0;
    }

    abort() {
      if (this.controller) {
        try {
          this.controller.abort();
        } catch (_e) {}
        this.controller = null;
      }
      this.busy = false;
    }

    isStalled() {
      return false;
    }

    requestNextBeat(payload, { onTokenChunk, onComplete, onError }) {
      if (this.busy) return false;
      const url = this._resolveEndpoint();
      if (!url) {
        if (onError) onError(new Error('请先填写 SGLang / LLM Endpoint URL'));
        return false;
      }
      if (this.provider === 'gemini' && !this.apiKey) {
        if (onError) onError(new Error('Gemini 模式需要填写 API Key'));
        return false;
      }

      this.busy = true;
      this.beatIndex++;
      this.controller = new AbortController();

      const userPrompt =
        `Generate Beat #${this.beatIndex} (~24 tiles) as raw A2Level v0.1 JSONL lines ONLY.\n` +
        `Current Frontier & Player Snapshot:\n${JSON.stringify(payload)}`;

      this._streamRequest(url, userPrompt, { onTokenChunk, onComplete, onError });
      return true;
    }

    /**
     * Run a single-beat live latency & decode throughput probe against the configured endpoint.
     */
    async probeEndpoint(payload) {
      const url = this._resolveEndpoint();
      if (!url) throw new Error('请先填写 SGLang / LLM Endpoint URL');
      let fullText = '';
      let metrics = { ttftMs: 0, decodeTps: 0, totalMs: 0, tokens: 0 };
      const userPrompt =
        `Generate Beat #1 (~24 tiles) as raw A2Level v0.1 JSONL lines ONLY.\n` +
        `Current Frontier & Player Snapshot:\n${JSON.stringify(payload)}`;

      await new Promise((resolve, reject) => {
        this.busy = true;
        this.controller = new AbortController();
        this._streamRequest(url, userPrompt, {
          onTokenChunk: (delta) => {
            fullText += delta;
          },
          onComplete: (info) => {
            metrics = info;
            resolve();
          },
          onError: (err) => reject(err),
        });
      });
      return { url, text: fullText, ...metrics };
    }

    async _streamRequest(url, userPrompt, { onTokenChunk, onComplete, onError }) {
      const startTime = performance.now ? performance.now() : Date.now();
      let firstTokenAt = 0;
      let charsSent = 0;
      let usageCompletionTokens = 0;
      let inThinkBlock = false;
      let pendingTagBuf = '';

      try {
        let resp;
        if (this.provider === 'gemini') {
          resp = await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            signal: this.controller.signal,
            body: JSON.stringify({
              systemInstruction: { parts: [{ text: A2LEVEL_SYSTEM_PROMPT }] },
              contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
              generationConfig: { temperature: 0.75, maxOutputTokens: 700 },
            }),
          });
        } else {
          const body = {
            model: this.model,
            stream: true,
            stream_options: { include_usage: true },
            temperature: 0.7,
            max_tokens: 650,
            messages: [
              { role: 'system', content: A2LEVEL_SYSTEM_PROMPT },
              { role: 'user', content: userPrompt },
            ],
          };
          // Disable thinking for SGLang / Qwen4-35B-A3B to maximize JSONL streaming responsiveness
          if (this.provider === 'sglang' && this.disableThinking) {
            body.chat_template_kwargs = { enable_thinking: false };
          }
          resp = await fetch(url, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              ...(this.apiKey ? { Authorization: `Bearer ${this.apiKey}` } : {}),
            },
            signal: this.controller.signal,
            body: JSON.stringify(body),
          });
        }

        if (!resp.ok) {
          const errText = await resp.text().catch(() => '');
          throw new Error(`HTTP ${resp.status}: ${errText.slice(0, 180)}`);
        }

        const reader = resp.body.getReader();
        const decoder = new TextDecoder('utf-8');
        let sseBuf = '';

        const stripThinkDelta = (rawDelta) => {
          let s = pendingTagBuf + rawDelta;
          pendingTagBuf = '';
          let out = '';
          while (s.length > 0) {
            if (inThinkBlock) {
              const closeIdx = s.indexOf('</think>');
              if (closeIdx === -1) {
                pendingTagBuf = s.slice(-8);
                return out;
              }
              inThinkBlock = false;
              s = s.slice(closeIdx + 8);
            } else {
              const openIdx = s.indexOf('<think>');
              if (openIdx === -1) {
                // Keep tail in case '<think>' is split across packets
                const partial = s.lastIndexOf('<');
                if (partial !== -1 && s.length - partial < 7) {
                  out += s.slice(0, partial);
                  pendingTagBuf = s.slice(partial);
                } else {
                  out += s;
                }
                return out;
              }
              out += s.slice(0, openIdx);
              inThinkBlock = true;
              s = s.slice(openIdx + 7);
            }
          }
          return out;
        };

        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          sseBuf += decoder.decode(value, { stream: true });

          let nlIdx;
          while ((nlIdx = sseBuf.indexOf('\n')) !== -1) {
            const line = sseBuf.slice(0, nlIdx).trim();
            sseBuf = sseBuf.slice(nlIdx + 1);
            if (!line || !line.startsWith('data:')) continue;
            const dataStr = line.slice(5).trim();
            if (dataStr === '[DONE]') continue;

            try {
              const parsed = JSON.parse(dataStr);
              if (parsed?.usage?.completion_tokens) {
                usageCompletionTokens = parsed.usage.completion_tokens;
              }
              let delta = '';
              if (this.provider === 'gemini') {
                delta = parsed?.candidates?.[0]?.content?.parts?.[0]?.text || '';
              } else {
                delta = parsed?.choices?.[0]?.delta?.content || '';
              }
              if (delta) {
                const now = performance.now ? performance.now() : Date.now();
                const cleaned = stripThinkDelta(delta);
                if (cleaned) {
                  if (!firstTokenAt) {
                    firstTokenAt = now;
                    this.lastTtftMs = Math.round(firstTokenAt - startTime);
                  }
                  charsSent += cleaned.length;
                  const decodeSec = Math.max(0.05, (now - firstTokenAt) / 1000);
                  const estTokens = usageCompletionTokens || charsSent / 3.8;
                  this.measuredTps = Math.round(estTokens / decodeSec);
                  if (onTokenChunk) onTokenChunk(cleaned, this.measuredTps, this.lastTtftMs);
                }
              }
            } catch (_ignore) {}
          }
        }

        const endTime = performance.now ? performance.now() : Date.now();
        const totalMs = Math.round(endTime - startTime);
        const ttftMs = firstTokenAt ? Math.round(firstTokenAt - startTime) : totalMs;
        const decodeSec = Math.max(0.05, (endTime - (firstTokenAt || startTime)) / 1000);
        const tokens = usageCompletionTokens || Math.round(charsSent / 3.8);
        const decodeTps = Math.round(tokens / decodeSec);
        this.measuredTps = decodeTps;
        this.lastTtftMs = ttftMs;

        this.busy = false;
        this.controller = null;
        if (onComplete) {
          onComplete({ beatIndex: this.beatIndex, chars: charsSent, tokens, ttftMs, decodeTps, totalMs });
        }
      } catch (err) {
        this.busy = false;
        this.controller = null;
        if (err && err.name === 'AbortError') return;
        if (onError) onError(err);
      }
    }
  }

  return {
    A2LEVEL_SYSTEM_PROMPT,
    MockStreamDirector,
    LLMStreamDirector,
  };
});
