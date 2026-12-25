/**
 * A2Level v0.1 Strict Streaming Parser, Per-Morpheme Constraint Engine & Semantic Repair Loop
 * Dual-compatible with Browser (window.A2LevelParser) and Node.js (module.exports).
 *
 * Design principles:
 *  1. Never crash on malformed LLM streams (Stage 0 Lexer + brace framing + alias normalization).
 *  2. Maintain a sliding-window 2D occupancy grid + deferred staging span commit (Stage 1).
 *  3. Enforce strict physical & spatial invariants for all 17 morphemes with deterministic fallbacks (Stage 2).
 *  4. Run a global reachability safety net and emit structured teach-back hints for LLM self-healing (Stage 3).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.A2LevelParser = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const DEFAULT_PHYSICS = Object.freeze({
    tilePx: 48,
    viewportCols: 20,
    viewportRows: 12,
    runSpeed: 7.5,
    scrollSpeed: 2.5,
    maxJumpH: 4.2,
    safeGapFlat: 4,
    safeGapBridged: 8,
    safeStepUp: 3,
    maxCeilingY: 11,
    safeStartX: 12,
    enemySafeStartX: 14,
  });

  const PRIORITY = Object.freeze({
    MAIN_TERRAIN: 0,
    STRUCTURE: 1, // pipe, stairs
    MECH: 2, // spring, moving_platform, crumble_bridge, firebar, mystery
    AUX_TERRAIN: 3, // platform, bricks
    ENEMY: 4, // piranha, goomba, koopa, paratroopa
    COLLECTIBLE: 5, // coin_line, coin_arc
  });

  const MAIN_TERRAIN_KINDS = new Set(['ground', 'gap', 'bridge']);
  const AUX_TERRAIN_KINDS = new Set(['platform', 'bricks', 'stairs', 'pipe']);
  const ENEMY_KINDS = new Set(['goomba', 'koopa', 'piranha', 'paratroopa']);
  const MECH_KINDS = new Set([
    'mystery',
    'coin_line',
    'coin_arc',
    'moving_platform',
    'crumble_bridge',
    'spring',
    'firebar',
  ]);
  const CONTROL_OPS = new Set(['sessionInit', 'state', 'beatEnd']);

  const KIND_ALIASES = {
    // Terrain
    floor: 'ground',
    flat: 'ground',
    land: 'ground',
    solid: 'ground',
    hole: 'gap',
    pit: 'gap',
    chasm: 'gap',
    abyss: 'gap',
    wood_bridge: 'bridge',
    sky_bridge: 'bridge',
    floating_platform: 'platform',
    ledge: 'platform',
    plat: 'platform',
    brick: 'bricks',
    brick_row: 'bricks',
    blocks: 'bricks',
    stair: 'stairs',
    staircase: 'stairs',
    steps: 'stairs',
    tube: 'pipe',
    warp_pipe: 'pipe',
    green_pipe: 'pipe',
    // Enemy
    goombas: 'goomba',
    chestnut: 'goomba',
    mushroom_enemy: 'goomba',
    turtle: 'koopa',
    koopas: 'koopa',
    koopa_troopa: 'koopa',
    piranha_plant: 'piranha',
    plant: 'piranha',
    chomper: 'piranha',
    flower_enemy: 'piranha',
    flying_koopa: 'paratroopa',
    winged_koopa: 'paratroopa',
    fly_koopa: 'paratroopa',
    fly_turtle: 'paratroopa',
    // Mech
    question: 'mystery',
    question_block: 'mystery',
    mistery: 'mystery',
    mystery_block: 'mystery',
    qblock: 'mystery',
    coins: 'coin_line',
    coin: 'coin_line',
    coin_row: 'coin_line',
    coins_arc: 'coin_arc',
    arc_coins: 'coin_arc',
    moving: 'moving_platform',
    move_platform: 'moving_platform',
    elevator: 'moving_platform',
    lift: 'moving_platform',
    crumble: 'crumble_bridge',
    falling_bridge: 'crumble_bridge',
    donut_bridge: 'crumble_bridge',
    trampoline: 'spring',
    bounce: 'spring',
    jump_pad: 'spring',
    fire_bar: 'firebar',
    fire_wheel: 'firebar',
    fire_chain: 'firebar',
    rotating_fire: 'firebar',
  };

  const DROP_ALIASES = {
    coin: 'coin',
    coins: 'coin',
    gold: 'coin',
    mushroom: 'mushroom',
    super_mushroom: 'mushroom',
    big: 'mushroom',
    fire: 'fire',
    flower: 'fire',
    fire_flower: 'fire',
    fireflower: 'fire',
    '1up': '1up',
    oneup: '1up',
    life: '1up',
    live_mushroom: '1up',
    smart: 'smart',
    powerup: 'smart',
  };

  function clamp(val, min, max) {
    return Math.max(min, Math.min(max, val));
  }

  function toNum(v, fallback) {
    if (typeof v === 'number' && Number.isFinite(v)) return v;
    if (typeof v === 'string' && v.trim() !== '') {
      const n = Number(v.trim());
      if (Number.isFinite(n)) return n;
    }
    return fallback;
  }

  function toInt(v, fallback) {
    const n = toNum(v, NaN);
    return Number.isFinite(n) ? Math.round(n) : fallback;
  }

  function toBool(v, fallback) {
    if (typeof v === 'boolean') return v;
    if (typeof v === 'string') {
      const s = v.trim().toLowerCase();
      if (s === 'true' || s === '1' || s === 'yes') return true;
      if (s === 'false' || s === '0' || s === 'no') return false;
    }
    if (typeof v === 'number') return v !== 0;
    return fallback;
  }

  const MINOR_REPAIR_CODES = new Set([
    'LEX_FENCE_STRIPPED',
    'LEX_ALIAS_NORMALIZED',
    'LEX_JSON_REPAIRED',
    'PARAM_DEFAULTED',
    'PARAM_CLAMPED',
  ]);

  function pickPrimaryCode(reasons) {
    if (!reasons || reasons.length === 0) return 'OK';
    for (const r of reasons) {
      if (!MINOR_REPAIR_CODES.has(r)) return r;
    }
    return reasons[0];
  }

  /**
   * Stage 0: Tolerant JSON object extractor from messy LLM token streams.
   * Handles markdown fences, SSE `data:` prefixes, chatter text, single quotes,
   * unquoted keys, trailing commas, and adjacent `{...}{...}` objects.
   */
  class StreamJsonLexer {
    constructor() {
      this.buffer = '';
      this.totalChars = 0;
      this.estimatedTokens = 0;
      this.pendingFenceStripped = false;
    }

    reset() {
      this.buffer = '';
      this.totalChars = 0;
      this.estimatedTokens = 0;
      this.pendingFenceStripped = false;
    }

    feed(chunk) {
      if (typeof chunk !== 'string' || chunk.length === 0) return [];
      this.totalChars += chunk.length;
      this.estimatedTokens = Math.ceil(this.totalChars / 3.8);
      this.buffer += chunk;
      return this._extractCompleteObjects(false);
    }

    flush() {
      return this._extractCompleteObjects(true);
    }

    _extractCompleteObjects(isFinal) {
      const results = [];
      let i = 0;
      const buf = this.buffer;
      let lastConsumed = 0;

      while (i < buf.length) {
        // Find next '{'
        const start = buf.indexOf('{', i);
        if (start === -1) {
          // Discard non-JSON chatter up to last newline (or all on flush)
          if (isFinal) {
            if (/```/.test(buf.slice(lastConsumed))) this.pendingFenceStripped = true;
            lastConsumed = buf.length;
          } else {
            const nl = buf.lastIndexOf('\n');
            if (nl !== -1) {
              if (/```/.test(buf.slice(lastConsumed, nl + 1))) this.pendingFenceStripped = true;
              lastConsumed = nl + 1;
            }
          }
          break;
        }

        // Check if text before '{' (or previous discarded chunk) contained a markdown fence
        const prefix = buf.slice(lastConsumed, start);
        const strippedFence = this.pendingFenceStripped || /```/.test(prefix);

        // Scan matching closing '}' respecting quoted strings
        let depth = 0;
        let inString = false;
        let quoteChar = '';
        let escaped = false;
        let end = -1;

        for (let j = start; j < buf.length; j++) {
          const ch = buf[j];
          if (inString) {
            if (escaped) {
              escaped = false;
            } else if (ch === '\\') {
              escaped = true;
            } else if (ch === quoteChar) {
              inString = false;
            }
            continue;
          }

          if (ch === '"' || ch === "'") {
            inString = true;
            quoteChar = ch;
          } else if (ch === '{') {
            depth++;
          } else if (ch === '}') {
            depth--;
            if (depth === 0) {
              end = j;
              break;
            }
          }
        }

        if (end === -1) {
          // Incomplete JSON object: wait for more chunks unless final flush
          if (strippedFence) this.pendingFenceStripped = true;
          if (isFinal) {
            const rawTail = buf.slice(start).trim();
            if (rawTail.length > 0) {
              const repaired = this._tryParseTolerant(rawTail + '}');
              if (repaired.obj && typeof repaired.obj === 'object' && !Array.isArray(repaired.obj)) {
                this.pendingFenceStripped = false;
                results.push({
                  rawText: rawTail,
                  obj: repaired.obj,
                  lexNotes: [
                    ...(strippedFence ? ['LEX_FENCE_STRIPPED'] : []),
                    'LEX_JSON_REPAIRED',
                  ],
                });
              } else {
                this.pendingFenceStripped = false;
                results.push({
                  rawText: rawTail,
                  obj: null,
                  error: repaired.error || 'Truncated JSON object at end of stream',
                  lexNotes: [
                    ...(strippedFence ? ['LEX_FENCE_STRIPPED'] : []),
                    'LEX_PARSE_FAILED',
                  ],
                });
              }
            }
            lastConsumed = buf.length;
          } else {
            // Keep from `start` onwards in buffer
            lastConsumed = start;
          }
          break;
        }

        const rawText = buf.slice(start, end + 1);
        const parsed = this._tryParseTolerant(rawText);
        const notes = [];
        if (strippedFence) {
          notes.push('LEX_FENCE_STRIPPED');
          this.pendingFenceStripped = false;
        }
        if (parsed.repaired) notes.push('LEX_JSON_REPAIRED');

        if (parsed.obj && typeof parsed.obj === 'object' && !Array.isArray(parsed.obj)) {
          results.push({ rawText, obj: parsed.obj, lexNotes: notes });
        } else {
          results.push({
            rawText,
            obj: null,
            error: parsed.error || 'Malformed JSON object',
            lexNotes: [...notes, 'LEX_PARSE_FAILED'],
          });
        }

        lastConsumed = end + 1;
        i = end + 1;
      }

      this.buffer = buf.slice(lastConsumed);
      return results;
    }

    _tryParseTolerant(raw) {
      try {
        return { obj: JSON.parse(raw), repaired: false };
      } catch (_e1) {
        // Attempt common LLM JSON fixes:
        // 1. Remove trailing commas before } or ]
        // 2. Replace single quotes with double quotes
        // 3. Quote unquoted object keys
        try {
          let fixed = raw
            .replace(/,\s*([}\]])/g, '$1')
            .replace(/'([^'\\]*(?:\\.[^'\\]*)*)'/g, '"$1"')
            .replace(/([{,]\s*)([a-zA-Z_][a-zA-Z0-9_]*)(\s*:)/g, '$1"$2"$3');
          return { obj: JSON.parse(fixed), repaired: true };
        } catch (e2) {
          return { obj: null, repaired: false, error: e2.message };
        }
      }
    }
  }

  /**
   * 2D Semantic Occupancy Grid + Column Surface Profile
   */
  class OccupancyGrid {
    constructor(maxRows = 12) {
      this.maxRows = maxRows;
      this.columns = new Map(); // colX -> { floorTopY, mainKind, cells: Map<y, entry>, surfaces: [] }
      this.pipes = []; // { id, x, baseY, h, topY, hasPiranha }
      this.firebars = []; // { id, x, y, len }
      this.enemies = []; // { id, x, y, kind }
    }

    reset() {
      this.columns.clear();
      this.pipes = [];
      this.firebars = [];
      this.enemies = [];
    }

    pruneBefore(minX) {
      for (const x of this.columns.keys()) {
        if (x < minX) this.columns.delete(x);
      }
      this.pipes = this.pipes.filter((p) => p.x + 2 >= minX);
      this.firebars = this.firebars.filter((f) => f.x + 4 >= minX);
      this.enemies = this.enemies.filter((e) => e.x >= minX);
    }

    _ensureCol(x) {
      const ix = Math.round(x);
      let col = this.columns.get(ix);
      if (!col) {
        col = {
          floorTopY: null,
          mainKind: 'gap',
          cells: new Map(),
          surfaces: [],
        };
        this.columns.set(ix, col);
      }
      return col;
    }

    getCol(x) {
      return this.columns.get(Math.round(x)) || null;
    }

    getFloorTopY(x) {
      const col = this.getCol(x);
      return col ? col.floorTopY : null;
    }

    isSolidGround(x) {
      const col = this.getCol(x);
      return !!(col && col.mainKind === 'ground' && col.floorTopY !== null && col.floorTopY >= 1);
    }

    getCell(x, y) {
      const col = this.getCol(x);
      if (!col) return null;
      return col.cells.get(Math.round(y)) || null;
    }

    setCell(x, y, entry) {
      const col = this._ensureCol(x);
      col.cells.set(Math.round(y), entry);
    }

    clearCell(x, y) {
      const col = this.getCol(x);
      if (col) col.cells.delete(Math.round(y));
    }

    addSurface(x, y, kind, id, oneWay = false) {
      const col = this._ensureCol(x);
      col.surfaces.push({ y, kind, id, oneWay });
      col.surfaces.sort((a, b) => a.y - b.y);
    }

    markGroundSpan(startX, w, y, id) {
      for (let cx = startX; cx < startX + w; cx++) {
        const col = this._ensureCol(cx);
        col.floorTopY = y;
        col.mainKind = 'ground';
        for (let cy = 0; cy < y; cy++) {
          col.cells.set(cy, { type: 'ground', id, priority: PRIORITY.MAIN_TERRAIN });
        }
        this.addSurface(cx, y, 'ground', id, false);
      }
    }

    markGapSpan(startX, w) {
      for (let cx = startX; cx < startX + w; cx++) {
        const col = this._ensureCol(cx);
        col.floorTopY = null;
        col.mainKind = 'gap';
      }
    }

    markBridgeSpan(startX, w, y, id) {
      for (let cx = startX; cx < startX + w; cx++) {
        const col = this._ensureCol(cx);
        col.floorTopY = null;
        col.mainKind = 'bridge';
        col.cells.set(y - 1, { type: 'bridge', id, priority: PRIORITY.MAIN_TERRAIN, oneWay: true });
        this.addSurface(cx, y, 'bridge', id, true);
      }
    }

    /**
     * Find highest standable surface top Y at column x that is <= fromY (or highest overall if fromY omitted).
     */
    findSurfaceBelow(x, fromY) {
      const col = this.getCol(x);
      if (!col || col.surfaces.length === 0) return null;
      if (fromY === null || fromY === undefined) {
        // Default to lowest main floor surface (ground/bridge), or lowest available surface
        const groundSurf = col.surfaces.find((s) => s.kind === 'ground' || s.kind === 'bridge');
        return groundSurf ? groundSurf.y : col.surfaces[0].y;
      }
      let best = null;
      for (const s of col.surfaces) {
        if (s.y <= fromY + 0.5) {
          best = s.y;
        }
      }
      if (best !== null) return best;
      // If requested Y is below all surfaces (e.g., buried inside floor/pipe), return lowest surface >= fromY
      return col.surfaces[0].y;
    }

    /**
     * Highest solid obstacle top at column x (ground, pipe, stairs, bricks, platform).
     */
    getHighestSurface(x) {
      const col = this.getCol(x);
      if (!col || col.surfaces.length === 0) return null;
      return col.surfaces[col.surfaces.length - 1].y;
    }

    isOccupiedSolid(x, y, maxPriority = PRIORITY.AUX_TERRAIN) {
      const cell = this.getCell(x, y);
      if (!cell) return false;
      return cell.priority <= maxPriority;
    }

    countEnemiesNear(x, windowTiles = 8) {
      const half = windowTiles / 2;
      let count = 0;
      for (const e of this.enemies) {
        if (e.kind !== 'piranha' && Math.abs(e.x - x) <= half) count++;
      }
      return count;
    }

    findNearestPipe(x, radius = 2, onlyFree = true) {
      let best = null;
      let bestDist = Infinity;
      for (const p of this.pipes) {
        if (onlyFree && p.hasPiranha) continue;
        const centerDist = Math.min(Math.abs(p.x - x), Math.abs(p.x + 1 - x));
        if (centerDist <= radius && centerDist < bestDist) {
          best = p;
          bestDist = centerDist;
        }
      }
      return best;
    }

    hasFirebarWithin(x, minDist = 4) {
      return this.firebars.some((f) => Math.abs(f.x - x) < minDist);
    }

    hasPipeWithin(x, minGap = 2) {
      // New pipe occupies [x, x+1]; existing pipe occupies [p.x, p.x+1]
      return this.pipes.some((p) => {
        const rightGap = x - (p.x + 2);
        const leftGap = p.x - (x + 2);
        return rightGap < minGap && leftGap < minGap;
      });
    }
  }

  /**
   * Main A2Level Streaming Runtime (Parser + Constraint Engine + Semantic Repair Loop)
   */
  class A2LevelRuntime {
    constructor(options = {}) {
      this.physics = Object.assign({}, DEFAULT_PHYSICS, options.physics || {});
      this.onCommit = typeof options.onCommit === 'function' ? options.onCommit : null;
      this.onDiagnostic = typeof options.onDiagnostic === 'function' ? options.onDiagnostic : null;
      this.onStateChange = typeof options.onStateChange === 'function' ? options.onStateChange : null;

      this.lexer = new StreamJsonLexer();
      this.grid = new OccupancyGrid(this.physics.viewportRows);

      this.reset(options.initialRunwayWidth || this.physics.safeStartX, options.initialGroundY || 2);
    }

    reset(runwayWidth = this.physics.safeStartX, groundY = 2) {
      this.lexer.reset();
      this.grid.reset();

      this.seq = 0;
      this.entityIdCounter = 0;
      this.sessionInitialized = false;
      this.theme = 'overworld';
      this.scrollSpeed = this.physics.scrollSpeed;
      this.cameraRightX = this.physics.viewportCols;
      this.playerContext = {
        x: 3,
        y: groundY,
        state: 'small',
        coins: 0,
        recentHits: 0,
        avgHeight: groundY,
      };

      // Seed safe starting runway [0 .. runwayWidth)
      this.cursorX = 0;
      this.exitY = groundY;
      this.preGapY = groundY;
      this.lastCommittedMain = {
        kind: 'ground',
        startX: 0,
        endX: runwayWidth,
        w: runwayWidth,
        y: groundY,
        bridged: false,
      };
      this.grid.markGroundSpan(0, runwayWidth, groundY, 'runway_start');
      this.cursorX = runwayWidth;

      this.stagedSpan = null;
      this.diagnostics = [];
      this.repairHistogram = new Map(); // code -> { count, hint } (teach-back sliding histogram)
      this.repairCodeCounts = new Map(); // code -> total AI repair/drop count across session
      this.stats = {
        totalParsed: 0,
        accepted: 0,
        repaired: 0,
        dropped: 0,
        fallbacks: 0,
        beatsCompleted: 0,
        // Pure AI JSON & client-side compatibility counters (excludes emergency starvation bridges)
        aiOpsTotal: 0,
        aiAccepted: 0,
        aiRepaired: 0,
        aiDropped: 0,
        jsonAttempted: 0,
        jsonStrictOk: 0,
        jsonSyntaxRepaired: 0,
        jsonParseFailed: 0,
        jsonWithAnyLexDefect: 0,
        lexFenceStripped: 0,
        lexAliasNormalized: 0,
      };
    }

    static computeQualityMetrics(stats, repairCodeCounts = null, topN = 5) {
      const s = stats || {};
      const jsonAttempted = Math.max(0, s.jsonAttempted || 0);
      const jsonParseFailed = Math.max(0, s.jsonParseFailed || 0);
      const jsonSyntaxRepaired = Math.max(0, s.jsonSyntaxRepaired || 0);
      const jsonStrictOk = Math.max(0, s.jsonStrictOk || 0);
      const jsonWithAnyLexDefect = Math.max(0, s.jsonWithAnyLexDefect || 0);
      const lexFenceStripped = Math.max(0, s.lexFenceStripped || 0);
      const lexAliasNormalized = Math.max(0, s.lexAliasNormalized || 0);

      const aiOpsTotal = Math.max(0, s.aiOpsTotal || 0);
      const aiAccepted = Math.max(0, s.aiAccepted || 0);
      const aiRepaired = Math.max(0, s.aiRepaired || 0);
      const aiDropped = Math.max(0, s.aiDropped || 0);
      const fallbacks = Math.max(0, s.fallbacks || 0);

      const jsonSyntaxErrors = jsonParseFailed + jsonSyntaxRepaired;
      const clientIntervened = aiRepaired + aiDropped;

      const rate = (num, den) => (den > 0 ? Number((num / den).toFixed(4)) : 0);

      let topRepairCodes = [];
      if (repairCodeCounts && typeof repairCodeCounts.entries === 'function') {
        topRepairCodes = Array.from(repairCodeCounts.entries())
          .map(([code, count]) => ({
            code,
            count,
            ratio: rate(count, aiOpsTotal || 1),
          }))
          .sort((a, b) => b.count - a.count)
          .slice(0, topN);
      }

      return {
        jsonAttempted,
        jsonStrictOk,
        jsonSyntaxRepaired,
        jsonParseFailed,
        jsonSyntaxErrors,
        jsonWithAnyLexDefect,
        lexFenceStripped,
        lexAliasNormalized,
        // JSON error rates:
        // - jsonParseErrorRate: hard unparseable/truncated JSON dropped at Stage 0
        // - jsonSyntaxErrorRate: strict JSON.parse() failures (hard fail + syntax-repaired)
        // - jsonFormatDefectRate: any lexical defect (hard fail + syntax-repaired + markdown fence)
        jsonParseErrorRate: rate(jsonParseFailed, jsonAttempted),
        jsonSyntaxErrorRate: rate(jsonSyntaxErrors, jsonAttempted),
        jsonFormatDefectRate: rate(jsonWithAnyLexDefect, jsonAttempted),
        // Client-side compatibility & repair rates (excluding starvation emergency bridges):
        aiOpsTotal,
        aiAccepted,
        aiRepaired,
        aiDropped,
        clientIntervened,
        fallbacks,
        clientRepairRate: rate(aiRepaired, aiOpsTotal),
        clientDropRate: rate(aiDropped, aiOpsTotal),
        clientInterventionRate: rate(clientIntervened, aiOpsTotal),
        directAcceptRate: rate(aiAccepted, aiOpsTotal),
        topRepairCodes,
      };
    }

    static computeQualityDelta(beforeStats, afterStats) {
      const b = beforeStats || {};
      const a = afterStats || {};
      const keys = [
        'totalParsed',
        'accepted',
        'repaired',
        'dropped',
        'fallbacks',
        'beatsCompleted',
        'aiOpsTotal',
        'aiAccepted',
        'aiRepaired',
        'aiDropped',
        'jsonAttempted',
        'jsonStrictOk',
        'jsonSyntaxRepaired',
        'jsonParseFailed',
        'jsonWithAnyLexDefect',
        'lexFenceStripped',
        'lexAliasNormalized',
      ];
      const delta = {};
      for (const k of keys) {
        delta[k] = Math.max(0, (a[k] || 0) - (b[k] || 0));
      }
      return A2LevelRuntime.computeQualityMetrics(delta, null, 0);
    }

    getStatsSnapshot() {
      return Object.assign({}, this.stats);
    }

    getQualityMetrics(topN = 5) {
      return A2LevelRuntime.computeQualityMetrics(this.stats, this.repairCodeCounts, topN);
    }

    _nextId(prefix) {
      this.entityIdCounter++;
      return `${prefix}_${this.entityIdCounter}`;
    }

    setCameraRightX(x) {
      this.cameraRightX = x;
      this.grid.pruneBefore(Math.floor(x - this.physics.viewportCols - 8));
    }

    setPlayerContext(ctx) {
      Object.assign(this.playerContext, ctx);
    }

    getFrontier() {
      return {
        cursorX: this.cursorX,
        exitY: this.exitY,
        bufferTiles: Math.max(0, Number((this.cursorX - this.cameraRightX).toFixed(1))),
        scrollSpeed: Number(this.scrollSpeed.toFixed(2)),
        theme: this.theme,
      };
    }

    /**
     * Build upstream `needMoreTrack` payload including top-3 deduplicated LLM self-healing hints.
     */
    buildNeedMoreTrackPayload() {
      return {
        event: 'needMoreTrack',
        frontier: this.getFrontier(),
        player: Object.assign({}, this.playerContext),
        recentRepairs: this.getTeachBackSummary(3),
      };
    }

    getTeachBackSummary(limit = 3) {
      const entries = [];
      for (const [code, info] of this.repairHistogram.entries()) {
        entries.push({ code, count: info.count, hint: info.hint });
      }
      entries.sort((a, b) => b.count - a.count);
      return entries.slice(0, limit);
    }

    clearTeachBackHistogram() {
      this.repairHistogram.clear();
    }

    /**
     * Feed raw streaming chunk (tokens / lines) from LLM or Mock Director.
     * Returns array of commit batches triggered during this chunk.
     */
    feedChunk(chunk) {
      const tokens = this.lexer.feed(chunk);
      const commits = [];
      for (const item of tokens) {
        const res = this._processLexedItem(item);
        if (res && res.length) commits.push(...res);
      }
      return commits;
    }

    /**
     * Feed a single pre-parsed JSON object or JSON line string directly (great for manual debug injection).
     */
    feedMessage(msgOrLine) {
      if (typeof msgOrLine === 'string') {
        const c1 = this.feedChunk(msgOrLine + '\n');
        const c2 = this.flush(false);
        return [...c1, ...c2];
      }
      if (msgOrLine && typeof msgOrLine === 'object') {
        return this._processLexedItem({
          rawText: JSON.stringify(msgOrLine),
          obj: msgOrLine,
          lexNotes: [],
        });
      }
      return [];
    }

    /**
     * Flush lexer buffer and optionally commit any staged span waiting for overlays.
     */
    flush(commitStaged = true) {
      const commits = [];
      const tail = this.lexer.flush();
      for (const item of tail) {
        const res = this._processLexedItem(item);
        if (res && res.length) commits.push(...res);
      }
      if (commitStaged && this.stagedSpan) {
        const batch = this._commitStagedSpan();
        if (batch) commits.push(batch);
      }
      return commits;
    }

    /**
     * Emergency fail-safe: called when buffer drops below critical watermark (< 3 tiles).
     * Guarantees continuous safe ground without blocking on LLM.
     */
    injectEmergencyBridge(width = 6) {
      const commits = this.flush(true);
      const safeW = clamp(toInt(width, 6), 4, 10);
      const safeY = clamp(this.exitY || 2, 2, 4);
      const startX = this.cursorX;
      const id = this._nextId('fallback_ground');

      this.grid.markGroundSpan(startX, safeW, safeY, id);
      this.cursorX += safeW;
      this.exitY = safeY;
      this.preGapY = safeY;
      this.lastCommittedMain = {
        kind: 'ground',
        startX,
        endX: this.cursorX,
        w: safeW,
        y: safeY,
        bridged: false,
      };

      const entity = {
        id,
        op: 'terrain',
        kind: 'ground',
        x: startX,
        w: safeW,
        y: safeY,
        theme: this.theme,
        synthetic: true,
        emergency: true,
      };

      this.stats.fallbacks++;
      const diag = this._recordDiagnostic({
        status: 'REPAIRED',
        code: 'FALLBACK_EMERGENCY_TRACK',
        op: 'terrain',
        kind: 'ground',
        raw: null,
        action: `EMERGENCY_BRIDGE(x=${startX}, w=${safeW}, y=${safeY})`,
        resolved: [entity],
        hintForLLM: `客户端因缓冲见底已应急续铺 ground(x=${startX}..${this.cursorX}, y=${safeY})，请直接从新 cursorX=${this.cursorX} 续写。`,
        isEmergencyFallback: true,
      });

      const batch = {
        span: this.lastCommittedMain,
        entities: [entity],
        diagnostics: [diag],
        emergency: true,
      };
      if (this.onCommit) this.onCommit(batch);
      commits.push(batch);
      return {
        batch,
        fallbackEvent: {
          event: 'fallbackUsed',
          frontier: this.getFrontier(),
          inserted: { x: startX, w: safeW, y: safeY },
        },
      };
    }

    _recordDiagnostic(d) {
      this.seq++;
      const {
        isEmergencyFallback = false,
        nonPrimaryOp = false,
        forceAiRepaired = false,
        upgradesSpanDiag = null,
        ...publicFields
      } = d || {};

      const diag = Object.assign(
        {
          seq: this.seq,
          timestamp: Date.now(),
          status: 'ACCEPTED',
          code: 'OK',
          op: '',
          kind: '',
          raw: null,
          action: '',
          resolved: [],
          hintForLLM: '',
        },
        publicFields
      );

      this.diagnostics.push(diag);
      if (this.diagnostics.length > 120) this.diagnostics.shift();

      if (diag.status === 'ACCEPTED') this.stats.accepted++;
      else if (diag.status === 'REPAIRED') this.stats.repaired++;
      else if (diag.status === 'DROPPED') this.stats.dropped++;

      const emergency = isEmergencyFallback || diag.code === 'FALLBACK_EMERGENCY_TRACK';
      if (!emergency) {
        if (nonPrimaryOp) {
          if (diag.status !== 'ACCEPTED' && diag.code && diag.code !== 'OK') {
            this.repairCodeCounts.set(diag.code, (this.repairCodeCounts.get(diag.code) || 0) + 1);
          }
          if (upgradesSpanDiag && upgradesSpanDiag._aiCountedAs === 'ACCEPTED') {
            this.stats.aiAccepted = Math.max(0, this.stats.aiAccepted - 1);
            this.stats.aiRepaired++;
            upgradesSpanDiag._aiCountedAs = 'REPAIRED';
          }
        } else {
          this.stats.aiOpsTotal++;
          const effectiveStatus =
            diag.status === 'ACCEPTED' && forceAiRepaired ? 'REPAIRED' : diag.status;
          if (effectiveStatus === 'ACCEPTED') this.stats.aiAccepted++;
          else if (effectiveStatus === 'REPAIRED') this.stats.aiRepaired++;
          else if (effectiveStatus === 'DROPPED') this.stats.aiDropped++;
          Object.defineProperty(diag, '_aiCountedAs', {
            value: effectiveStatus,
            writable: true,
            enumerable: false,
          });
          if (effectiveStatus !== 'ACCEPTED' && diag.code && diag.code !== 'OK') {
            this.repairCodeCounts.set(diag.code, (this.repairCodeCounts.get(diag.code) || 0) + 1);
          }
        }
      }

      if (diag.status !== 'ACCEPTED' && diag.hintForLLM && !emergency) {
        const existing = this.repairHistogram.get(diag.code);
        if (existing) {
          existing.count++;
          existing.hint = diag.hintForLLM;
        } else {
          this.repairHistogram.set(diag.code, { count: 1, hint: diag.hintForLLM });
        }
      }

      if (this.onDiagnostic) this.onDiagnostic(diag);
      return diag;
    }

    /**
     * Stage 0.5: Normalize field & kind aliases and infer missing `op`.
     */
    _normalizeMessage(rawObj, lexNotes) {
      const notes = [...lexNotes];
      const msg = Object.assign({}, rawObj);

      // Normalize `op`
      if (!msg.op && (msg.type || msg.action || msg.cmd)) {
        msg.op = msg.type || msg.action || msg.cmd;
        notes.push('LEX_ALIAS_NORMALIZED');
      }

      // Normalize `kind`
      if (typeof msg.kind === 'string') {
        const lower = msg.kind.trim().toLowerCase().replace(/[\s-]+/g, '_');
        if (KIND_ALIASES[lower]) {
          msg.kind = KIND_ALIASES[lower];
          notes.push('LEX_ALIAS_NORMALIZED');
        } else {
          msg.kind = lower;
        }
      } else if (typeof msg.op === 'string' && !CONTROL_OPS.has(msg.op)) {
        // Sometimes LLM writes {"op":"ground","w":6} or {"op":"goomba","dx":4}
        const opLower = msg.op.trim().toLowerCase().replace(/[\s-]+/g, '_');
        const resolvedKind = KIND_ALIASES[opLower] || opLower;
        if (
          MAIN_TERRAIN_KINDS.has(resolvedKind) ||
          AUX_TERRAIN_KINDS.has(resolvedKind) ||
          ENEMY_KINDS.has(resolvedKind) ||
          MECH_KINDS.has(resolvedKind)
        ) {
          msg.kind = resolvedKind;
          msg.op = undefined;
          notes.push('LEX_ALIAS_NORMALIZED');
        }
      }

      // Infer `op` from `kind` if missing or wrong category
      if (msg.kind) {
        if (MAIN_TERRAIN_KINDS.has(msg.kind) || AUX_TERRAIN_KINDS.has(msg.kind)) {
          if (msg.op !== 'terrain') {
            msg.op = 'terrain';
            notes.push('LEX_ALIAS_NORMALIZED');
          }
        } else if (ENEMY_KINDS.has(msg.kind)) {
          if (msg.op !== 'enemy') {
            msg.op = 'enemy';
            notes.push('LEX_ALIAS_NORMALIZED');
          }
        } else if (MECH_KINDS.has(msg.kind)) {
          if (msg.op !== 'mech') {
            msg.op = 'mech';
            notes.push('LEX_ALIAS_NORMALIZED');
          }
        }
      }

      // Normalize op casing for control ops
      if (typeof msg.op === 'string') {
        const opLower = msg.op.trim().toLowerCase();
        if (opLower === 'sessioninit' || opLower === 'init' || opLower === 'session_init') {
          if (msg.op !== 'sessionInit') notes.push('LEX_ALIAS_NORMALIZED');
          msg.op = 'sessionInit';
        } else if (opLower === 'beatend' || opLower === 'beat_end' || opLower === 'endbeat') {
          if (msg.op !== 'beatEnd') notes.push('LEX_ALIAS_NORMALIZED');
          msg.op = 'beatEnd';
        } else if (opLower === 'state' || opLower === 'updatestate') {
          if (msg.op !== 'state') notes.push('LEX_ALIAS_NORMALIZED');
          msg.op = 'state';
        }
      }

      // Normalize common property aliases
      const propAliases = [
        ['width', 'w'],
        ['height', 'h'],
        ['length', 'len'],
        ['offsetX', 'dx'],
        ['offset', 'dx'],
        ['at', 'dx'],
        ['reward', 'drop'],
        ['item', 'drop'],
        ['content', 'drop'],
        ['delay', 'delayMs'],
        ['direction', 'dir'],
        ['amplitude', 'amp'],
        ['hasPiranha', 'piranha'],
      ];
      for (const [alias, canonical] of propAliases) {
        if (msg[canonical] === undefined && msg[alias] !== undefined) {
          msg[canonical] = msg[alias];
          notes.push('LEX_ALIAS_NORMALIZED');
        }
      }

      // Handle unknown kind graceful downgrade
      if (
        msg.op === 'enemy' &&
        !ENEMY_KINDS.has(msg.kind)
      ) {
        msg.kind = 'goomba';
        notes.push('LEX_UNKNOWN_KIND');
      } else if (
        msg.op === 'terrain' &&
        !MAIN_TERRAIN_KINDS.has(msg.kind) &&
        !AUX_TERRAIN_KINDS.has(msg.kind)
      ) {
        msg.kind = msg.w && !msg.dx ? 'ground' : 'platform';
        notes.push('LEX_UNKNOWN_KIND');
      } else if (msg.op === 'mech' && !MECH_KINDS.has(msg.kind)) {
        msg.kind = 'mystery';
        notes.push('LEX_UNKNOWN_KIND');
      }

      return { msg, notes: Array.from(new Set(notes)) };
    }

    _processLexedItem(item) {
      this.stats.totalParsed++;
      this.stats.jsonAttempted++;
      const rawLexNotes = Array.isArray(item.lexNotes) ? item.lexNotes : [];
      const hasFenceStrip = rawLexNotes.includes('LEX_FENCE_STRIPPED');
      const hasSyntaxRepair = rawLexNotes.includes('LEX_JSON_REPAIRED');
      if (hasFenceStrip) this.stats.lexFenceStripped++;

      if (!item.obj) {
        this.stats.jsonParseFailed++;
        this.stats.jsonWithAnyLexDefect++;
        this._recordDiagnostic({
          status: 'DROPPED',
          code: 'LEX_PARSE_FAILED',
          raw: item.rawText,
          action: 'DROP_MALFORMED_JSON',
          hintForLLM: '请严格输出单行合法 JSONL 对象，不要截断或包含非法语法。',
        });
        return [];
      }

      if (hasSyntaxRepair) {
        this.stats.jsonSyntaxRepaired++;
      } else {
        this.stats.jsonStrictOk++;
      }
      if (hasSyntaxRepair || hasFenceStrip) {
        this.stats.jsonWithAnyLexDefect++;
      }

      const { msg, notes } = this._normalizeMessage(item.obj, rawLexNotes);
      if (notes.includes('LEX_ALIAS_NORMALIZED')) {
        this.stats.lexAliasNormalized++;
      }
      const commits = [];

      // Control operations
      if (msg.op === 'sessionInit') {
        this._handleSessionInit(msg, item.obj, notes);
        return commits;
      }
      if (msg.op === 'state') {
        this._handleState(msg, item.obj, notes);
        return commits;
      }
      if (msg.op === 'beatEnd') {
        if (this.stagedSpan) {
          const b = this._commitStagedSpan();
          if (b) commits.push(b);
        }
        this.stats.beatsCompleted++;
        this._recordDiagnostic({
          status: notes.length ? 'REPAIRED' : 'ACCEPTED',
          code: notes[0] || 'OK',
          op: 'beatEnd',
          kind: msg.tag || 'beat',
          raw: item.obj,
          action: `BEAT_END(#${this.stats.beatsCompleted}, cursorX=${this.cursorX}, exitY=${this.exitY})`,
        });
        return commits;
      }

      // Main advancing terrain
      if (msg.op === 'terrain' && MAIN_TERRAIN_KINDS.has(msg.kind)) {
        if (this.stagedSpan) {
          const b = this._commitStagedSpan();
          if (b) commits.push(b);
        }
        const preCommits = this._stageMainTerrain(msg, item.obj, notes);
        if (preCommits.length) commits.push(...preCommits);
        return commits;
      }

      // Overlay (aux terrain, enemy, mech)
      if (
        (msg.op === 'terrain' && AUX_TERRAIN_KINDS.has(msg.kind)) ||
        msg.op === 'enemy' ||
        msg.op === 'mech'
      ) {
        if (!this.stagedSpan) {
          // Attach to last committed main span as an immediate micro-span
          const spanRef = this.lastCommittedMain;
          const microDiagnostics = [];
          const microEntities = this._resolveOverlay(msg, item.obj, notes, spanRef, microDiagnostics);
          if (microEntities.length) {
            const batch = {
              span: spanRef,
              entities: microEntities,
              diagnostics: microDiagnostics,
            };
            if (this.onCommit) this.onCommit(batch);
            commits.push(batch);
          }
        } else {
          this.stagedSpan.overlays.push({ msg, raw: item.obj, notes });
        }
        return commits;
      }

      this._recordDiagnostic({
        status: 'DROPPED',
        code: 'UNKNOWN_OP',
        op: String(msg.op || ''),
        kind: String(msg.kind || ''),
        raw: item.obj,
        action: 'DROP_UNKNOWN_OP',
        hintForLLM: '仅允许 op 为 terrain / enemy / mech / state / sessionInit / beatEnd。',
      });
      return commits;
    }

    _handleSessionInit(msg, raw, notes) {
      if (this.sessionInitialized) {
        this._handleState(msg, raw, [...notes, 'DUPLICATE_SESSION_INIT']);
        return;
      }
      this.sessionInitialized = true;
      const repaired = [...notes];
      const theme = msg.theme === 'underground' ? 'underground' : 'overworld';
      if (msg.theme && msg.theme !== 'overworld' && msg.theme !== 'underground') {
        repaired.push('PARAM_CLAMPED');
      }
      const rawSpeed = toNum(msg.scrollSpeed, this.physics.scrollSpeed);
      const speed = clamp(rawSpeed, 1.5, 4.0);
      if (msg.scrollSpeed !== undefined && speed !== rawSpeed) {
        repaired.push('PARAM_CLAMPED');
      }
      this.theme = theme;
      this.scrollSpeed = speed;

      const statePayload = { theme: this.theme, scrollSpeed: this.scrollSpeed, isInit: true };
      if (this.onStateChange) this.onStateChange(statePayload);

      this._recordDiagnostic({
        status: repaired.length ? 'REPAIRED' : 'ACCEPTED',
        code: repaired[0] || 'OK',
        op: 'sessionInit',
        kind: theme,
        raw,
        action: `SESSION_INIT(theme=${theme}, scrollSpeed=${speed})`,
        resolved: [statePayload],
        hintForLLM: repaired.includes('PARAM_CLAMPED')
          ? 'sessionInit 仅支持 theme=overworld|underground，scrollSpeed 范围 [1.5, 4.0]。'
          : '',
      });
    }

    _handleState(msg, raw, notes) {
      const repaired = [...notes];
      const patch = {};

      if (msg.theme !== undefined) {
        if (msg.theme === 'overworld' || msg.theme === 'underground') {
          this.theme = msg.theme;
          patch.theme = msg.theme;
        } else {
          repaired.push('PARAM_CLAMPED');
        }
      }

      if (msg.scrollSpeed !== undefined) {
        const req = toNum(msg.scrollSpeed, this.scrollSpeed);
        const clampedAbs = clamp(req, 1.2, 4.5);
        const maxStep = 0.8;
        const smooth = clamp(clampedAbs, this.scrollSpeed - maxStep, this.scrollSpeed + maxStep);
        if (Math.abs(smooth - req) > 0.01) {
          repaired.push('PARAM_CLAMPED');
        }
        this.scrollSpeed = Number(smooth.toFixed(2));
        patch.scrollSpeed = this.scrollSpeed;
      }

      if (typeof msg.banner === 'string') {
        const cleanBanner = msg.banner.trim().slice(0, 24);
        if (cleanBanner.length < msg.banner.trim().length) repaired.push('PARAM_CLAMPED');
        patch.banner = cleanBanner;
      }

      if (this.onStateChange && Object.keys(patch).length > 0) {
        this.onStateChange(patch);
      }

      this._recordDiagnostic({
        status: repaired.length ? 'REPAIRED' : 'ACCEPTED',
        code: repaired[0] || 'OK',
        op: 'state',
        kind: 'state',
        raw,
        action: `STATE_UPDATE(${JSON.stringify(patch)})`,
        resolved: [patch],
        hintForLLM: repaired.includes('PARAM_CLAMPED')
          ? 'state.scrollSpeed 范围 [1.2, 4.5] 且单次变化不超过 ±0.8。'
          : '',
      });
    }

    /**
     * Stage 1 + 2A: Validate and stage an advancing main terrain span (`ground`, `gap`, `bridge`).
     */
    _stageMainTerrain(msg, raw, notes) {
      const preCommits = [];
      const prev = this.lastCommittedMain;
      let kind = msg.kind;
      const reasons = [...notes];
      const hints = [];

      // Rule: No gap inside starting safe runway
      if (kind === 'gap' && this.cursorX < this.physics.safeStartX) {
        kind = 'ground';
        reasons.push('GAP_IN_SAFE_START');
        hints.push(`起跑保护区 x < ${this.physics.safeStartX} 禁止生成 gap，已自动转为 ground。`);
      }

      // Rule: No double consecutive gap -> insert a synthetic ground island first!
      let doubleGapSeparated = false;
      if (kind === 'gap' && prev && prev.kind === 'gap') {
        doubleGapSeparated = true;
        const islandW = 3;
        const islandY = clamp(this.preGapY || 2, 2, 5);
        const islandStart = this.cursorX;
        const islandId = this._nextId('syn_ground');
        this.grid.markGroundSpan(islandStart, islandW, islandY, islandId);
        this.cursorX += islandW;
        this.exitY = islandY;
        this.preGapY = islandY;
        const islandEntity = {
          id: islandId,
          op: 'terrain',
          kind: 'ground',
          x: islandStart,
          w: islandW,
          y: islandY,
          theme: this.theme,
          synthetic: true,
        };
        this.lastCommittedMain = {
          kind: 'ground',
          startX: islandStart,
          endX: this.cursorX,
          w: islandW,
          y: islandY,
          bridged: false,
        };
        const diag = this._recordDiagnostic({
          status: 'REPAIRED',
          code: 'DOUBLE_GAP_SEPARATED',
          op: 'terrain',
          kind: 'gap',
          raw,
          action: `INSERT_ISLAND(x=${islandStart}, w=${islandW}, y=${islandY})`,
          resolved: [islandEntity],
          hintForLLM: '禁止连续下发两个 gap；已在两坑间自动插入 3 格过渡地面。',
          nonPrimaryOp: true,
        });
        const batch = {
          span: this.lastCommittedMain,
          entities: [islandEntity],
          diagnostics: [diag],
        };
        if (this.onCommit) this.onCommit(batch);
        preCommits.push(batch);
      }

      const startX = this.cursorX;
      const id = msg.id || this._nextId(kind);
      const prevSpan = this.lastCommittedMain;
      const syntheticPreEntities = [];

      if (kind === 'gap') {
        const rawW = toInt(msg.w, 3);
        const w = clamp(rawW, 2, this.physics.safeGapBridged);
        if (msg.w === undefined) reasons.push('PARAM_DEFAULTED');
        else if (w !== rawW) {
          reasons.push('PARAM_CLAMPED');
          hints.push(`gap 宽度必须在 [2, ${this.physics.safeGapBridged}]（无桥接时 <= 4）。`);
        }
        this.grid.markGapSpan(startX, w);
        this.cursorX += w;

        this.stagedSpan = {
          id,
          kind: 'gap',
          startX,
          endX: startX + w,
          w,
          y: this.preGapY,
          raw,
          reasons,
          hints,
          overlays: [],
          syntheticPreEntities,
          bridged: false,
          hadSecondaryRepair: doubleGapSeparated,
        };
        return preCommits;
      }

      // `ground` or `bridge`
      const minW = kind === 'bridge' ? 3 : 2;
      const maxW = kind === 'bridge' ? 10 : 16;
      const defaultW = kind === 'bridge' ? 5 : 6;
      const rawW = toInt(msg.w, defaultW);
      const w = clamp(rawW, minW, maxW);
      if (msg.w === undefined) reasons.push('PARAM_DEFAULTED');
      else if (w !== rawW) {
        reasons.push('PARAM_CLAMPED');
        hints.push(`${kind} 宽度 w 需在 [${minW}, ${maxW}] 之间。`);
      }

      const minY = kind === 'bridge' ? 2 : 1;
      const maxY = kind === 'bridge' ? 7 : 5;
      const defaultY = clamp(this.exitY || 2, minY, maxY);
      const rawY = toInt(msg.y, defaultY);
      let y = clamp(rawY, minY, maxY);
      if (msg.y !== undefined && y !== rawY) {
        reasons.push('PARAM_CLAMPED');
        hints.push(`${kind} 高度 y 需在 [${minY}, ${maxY}] 之间（留足顶部净空）。`);
      }

      // Check vertical jump reachability from previous main span
      if (prevSpan && prevSpan.kind === 'gap') {
        const dy = y - this.preGapY;
        const maxAllowedDy = prevSpan.bridged ? 3 : prevSpan.w >= 4 ? 1 : 2;
        if (dy > maxAllowedDy) {
          const oldY = y;
          y = clamp(this.preGapY + maxAllowedDy, minY, maxY);
          reasons.push('CLIFF_AFTER_GAP_CLAMPED');
          hints.push(
            `跨坑着陆高度差过大（gapW=${prevSpan.w}, dy=${dy}），已将落脚面从 y=${oldY} 降至 y=${y}。`
          );
        }
      } else if (prevSpan) {
        const dy = y - this.exitY;
        if (dy > this.physics.safeStepUp) {
          // If dy is 4..5 and previous ground has room, synthesize a launch spring at startX - 2!
          const springX = startX - 2;
          const canPlaceSpring =
            dy <= 5 &&
            prevSpan.w >= 3 &&
            this.grid.isSolidGround(springX) &&
            !this.grid.isOccupiedSolid(springX, this.exitY, PRIORITY.MECH);
          if (canPlaceSpring) {
            const springId = this._nextId('syn_spring');
            const springEnt = {
              id: springId,
              op: 'mech',
              kind: 'spring',
              x: springX,
              y: this.exitY,
              power: 1.55,
              synthetic: true,
            };
            this.grid.setCell(springX, this.exitY, {
              type: 'spring',
              id: springId,
              priority: PRIORITY.MECH,
            });
            syntheticPreEntities.push(springEnt);
            reasons.push('STEP_UP_SPRING_ADDED');
            hints.push(
              `高差 dy=${dy} 超过单跳极限（3 格），已在 x=${springX} 自动补放弹簧辅助登高。`
            );
          } else {
            const oldY = y;
            y = clamp(this.exitY + this.physics.safeStepUp, minY, maxY);
            reasons.push('STEP_UP_CLAMPED');
            hints.push(`相邻地面高差不能超过 3 格（y=${oldY} -> y=${y}）。`);
          }
        }
      }

      if (kind === 'ground') {
        this.grid.markGroundSpan(startX, w, y, id);
      } else {
        this.grid.markBridgeSpan(startX, w, y, id);
      }

      this.cursorX += w;
      this.exitY = y;
      this.preGapY = y;

      this.stagedSpan = {
        id,
        kind,
        startX,
        endX: startX + w,
        w,
        y,
        theme: msg.theme === 'underground' || msg.theme === 'overworld' ? msg.theme : this.theme,
        raw,
        reasons,
        hints,
        overlays: [],
        syntheticPreEntities,
        bridged: false,
      };
      return preCommits;
    }

    /**
     * Stage 2B + 2C: Commit staged span, sort overlays by collision priority,
     * validate every morpheme, perform deferred wide-gap check and global reachability check.
     */
    _commitStagedSpan() {
      const span = this.stagedSpan;
      if (!span) return null;
      this.stagedSpan = null;

      const entities = [];
      const diagnostics = [];

      // Emit synthetic helper entities created when staging (e.g., auto-spring before high cliff)
      for (const preEnt of span.syntheticPreEntities) {
        entities.push(preEnt);
      }

      // Emit the main terrain entity
      const mainEntity = {
        id: span.id,
        op: 'terrain',
        kind: span.kind,
        x: span.startX,
        w: span.w,
        y: span.y,
        theme: span.theme || this.theme,
      };
      entities.push(mainEntity);

      // Record diagnostic for the main terrain itself
      const mainDiag = this._recordDiagnostic({
        status: span.reasons.length ? 'REPAIRED' : 'ACCEPTED',
        code: pickPrimaryCode(span.reasons),
        codes: span.reasons,
        op: 'terrain',
        kind: span.kind,
        raw: span.raw,
        action: `${span.kind.toUpperCase()}(x=${span.startX}, w=${span.w}, y=${span.y})`,
        resolved: [mainEntity, ...span.syntheticPreEntities],
        hintForLLM: span.hints.join(' '),
        forceAiRepaired: Boolean(span.hadSecondaryRepair),
      });
      diagnostics.push(mainDiag);

      // Sort overlays by collision priority (P1 -> P5) while preserving relative order inside same priority
      const sortedOverlays = span.overlays
        .map((ov, idx) => ({ ov, idx, prio: this._getOverlayPriority(ov.msg) }))
        .sort((a, b) => a.prio - b.prio || a.idx - b.idx);

      for (const item of sortedOverlays) {
        const resolved = this._resolveOverlay(
          item.ov.msg,
          item.ov.raw,
          item.ov.notes,
          span,
          diagnostics
        );
        entities.push(...resolved);
      }

      // Deferred Wide-Gap Validation & Global Reachability Safety Net
      if (span.kind === 'gap') {
        const bridgeMechs = entities.filter(
          (e) =>
            e.kind === 'moving_platform' ||
            e.kind === 'crumble_bridge' ||
            e.kind === 'platform' ||
            e.kind === 'bricks'
        );
        const hasLaunchSpring =
          this.grid.getCell(span.startX - 1, this.preGapY)?.type === 'spring' ||
          this.grid.getCell(span.startX - 2, this.preGapY)?.type === 'spring';

        span.bridged = bridgeMechs.length > 0 || hasLaunchSpring;

        const maxSafe = span.bridged
          ? hasLaunchSpring && bridgeMechs.length === 0
            ? 6
            : this.physics.safeGapBridged
          : this.physics.safeGapFlat;

        if (span.w > maxSafe) {
          // Do NOT shift cursorX; synthesize stepping platform(s) inside the gap!
          const stepY = clamp(this.preGapY || 2, 2, 6);
          const segments = Math.ceil(span.w / 4);
          const synthesized = [];
          for (let s = 1; s < segments; s++) {
            const px = span.startX + Math.round((span.w * s) / segments) - 1;
            const platId = this._nextId('syn_step');
            const plat = {
              id: platId,
              op: 'terrain',
              kind: 'platform',
              x: px,
              y: stepY,
              w: 2,
              oneWay: true,
              synthetic: true,
            };
            for (let cx = px; cx < px + 2; cx++) {
              this.grid.setCell(cx, stepY - 1, {
                type: 'platform',
                id: platId,
                priority: PRIORITY.AUX_TERRAIN,
                oneWay: true,
              });
              this.grid.addSurface(cx, stepY, 'platform', platId, true);
            }
            entities.push(plat);
            synthesized.push(plat);
          }
          span.bridged = true;

          const bridgeDiag = this._recordDiagnostic({
            status: 'REPAIRED',
            code: 'UNREACHABLE_AUTO_BRIDGED',
            op: 'terrain',
            kind: 'gap',
            raw: span.raw,
            action: `SYNTHESIZE_GAP_STEPPING_PLATFORMS(gapW=${span.w}, count=${synthesized.length})`,
            resolved: synthesized,
            hintForLLM: `裸坑宽度 w=${span.w} 超过单跳安全极限（${maxSafe} 格）；已在坑中自动架设单向垫脚板。宽坑请搭配 moving_platform 或 crumble_bridge。`,
            nonPrimaryOp: true,
            upgradesSpanDiag: mainDiag,
          });
          diagnostics.push(bridgeDiag);
        }
      }

      this.lastCommittedMain = {
        kind: span.kind,
        startX: span.startX,
        endX: span.endX,
        w: span.w,
        y: span.y,
        bridged: span.bridged,
      };

      const batch = {
        span: this.lastCommittedMain,
        entities,
        diagnostics,
      };
      if (this.onCommit) this.onCommit(batch);
      return batch;
    }

    _getOverlayPriority(msg) {
      if (msg.kind === 'pipe' || msg.kind === 'stairs') return PRIORITY.STRUCTURE;
      if (
        msg.kind === 'spring' ||
        msg.kind === 'moving_platform' ||
        msg.kind === 'crumble_bridge' ||
        msg.kind === 'firebar' ||
        msg.kind === 'mystery'
      ) {
        return PRIORITY.MECH;
      }
      if (msg.kind === 'platform' || msg.kind === 'bricks') return PRIORITY.AUX_TERRAIN;
      if (ENEMY_KINDS.has(msg.kind)) return PRIORITY.ENEMY;
      return PRIORITY.COLLECTIBLE;
    }

    /**
     * Resolve relative `dx` or absolute `x` against active span.
     */
    _resolveX(msg, span, reasons) {
      if (msg.x !== undefined && Number.isFinite(toNum(msg.x, NaN))) {
        const absX = Math.round(toNum(msg.x, span.startX));
        // Clamp wildly distant coordinates back into active span window
        if (absX < span.startX - 4 || absX > span.endX + 4) {
          reasons.push('PARAM_CLAMPED');
          return clamp(absX, span.startX, Math.max(span.startX, span.endX - 1));
        }
        return absX;
      }
      if (msg.dx === undefined) {
        reasons.push('PARAM_DEFAULTED');
        return span.startX + Math.floor(span.w / 2);
      }
      const rawDx = toInt(msg.dx, 0);
      const clampedDx = clamp(rawDx, -2, span.w + 2);
      if (clampedDx !== rawDx) reasons.push('PARAM_CLAMPED');
      return span.startX + clampedDx;
    }

    /**
     * Stage 2: Per-morpheme strict constraint & deterministic fallback dispatcher.
     */
    _resolveOverlay(msg, raw, notes, span, diagnostics) {
      switch (msg.kind) {
        case 'pipe':
          return this._constrainPipe(msg, raw, notes, span, diagnostics);
        case 'stairs':
          return this._constrainStairs(msg, raw, notes, span, diagnostics);
        case 'platform':
          return this._constrainPlatform(msg, raw, notes, span, diagnostics);
        case 'bricks':
          return this._constrainBricks(msg, raw, notes, span, diagnostics);
        case 'goomba':
        case 'koopa':
          return this._constrainGroundEnemy(msg, raw, notes, span, diagnostics);
        case 'piranha':
          return this._constrainPiranha(msg, raw, notes, span, diagnostics);
        case 'paratroopa':
          return this._constrainParatroopa(msg, raw, notes, span, diagnostics);
        case 'mystery':
          return this._constrainMystery(msg, raw, notes, span, diagnostics);
        case 'coin_line':
        case 'coin_arc':
          return this._constrainCoins(msg, raw, notes, span, diagnostics);
        case 'moving_platform':
          return this._constrainMovingPlatform(msg, raw, notes, span, diagnostics);
        case 'crumble_bridge':
          return this._constrainCrumbleBridge(msg, raw, notes, span, diagnostics);
        case 'spring':
          return this._constrainSpring(msg, raw, notes, span, diagnostics);
        case 'firebar':
          return this._constrainFirebar(msg, raw, notes, span, diagnostics);
        default:
          return [];
      }
    }

    // -------------------------------------------------------------------------
    // Individual Morpheme Constraint Engines (Strict + Fallback-First)
    // -------------------------------------------------------------------------

    _constrainPipe(msg, raw, notes, span, diagnostics) {
      const reasons = [...notes];
      const hints = [];
      let x = this._resolveX(msg, span, reasons);
      const rawH = toInt(msg.h, 2);
      const piranha = toBool(msg.piranha, false);
      let h = clamp(rawH, 2, 4);
      if (h !== rawH && msg.h !== undefined) reasons.push('PARAM_CLAMPED');

      // Anti-crush: clamp tall pipe under autoscroll (especially with piranha)
      if (piranha && h > 3) {
        h = 3;
        reasons.push('PIPE_TOO_TALL_CLAMPED');
        hints.push('带食人花的水管高度 h 不得超过 3，已钳制为 3。');
      } else if (h >= 4) {
        // Require a stepping surface nearby or clamp to 3
        const hasStepLeft =
          (this.grid.getHighestSurface(x - 1) || 0) > (this.grid.getFloorTopY(x) || 2) ||
          (this.grid.getHighestSurface(x - 2) || 0) > (this.grid.getFloorTopY(x) || 2);
        if (!hasStepLeft) {
          h = 3;
          reasons.push('PIPE_TOO_TALL_CLAMPED');
          hints.push('无前置垫脚台时，水管高度上限为 3 格以防强制卷轴挤死。');
        }
      }

      // Check 2-tile flat solid ground seating [x, x+1]
      const isFlatGroundAt = (px) => {
        const y0 = this.grid.getFloorTopY(px);
        const y1 = this.grid.getFloorTopY(px + 1);
        return (
          this.grid.isSolidGround(px) &&
          this.grid.isSolidGround(px + 1) &&
          y0 === y1 &&
          !this.grid.hasPipeWithin(px, 2)
        );
      };

      const synthesized = [];
      if (!isFlatGroundAt(x)) {
        // Fallback 1: Nudge within [-2, +2] to find flat solid ground with spacing
        const offsets = [-1, 1, -2, 2];
        let found = null;
        for (const off of offsets) {
          if (isFlatGroundAt(x + off)) {
            found = x + off;
            break;
          }
        }
        if (found !== null) {
          x = found;
          reasons.push('PIPE_SEATED_SHIFTED');
          hints.push('pipe 宽 2 格且必须完整坐落在平整实心地面上，并与其他水管保持至少 2 格间距。');
        } else if (!this.grid.hasPipeWithin(x, 2)) {
          // Fallback 2: Synthesize 2-tile solid foundation beneath pipe!
          const padY = clamp(this.exitY || 2, 2, 4);
          const padId = this._nextId('syn_pipe_pad');
          this.grid.markGroundSpan(x, 2, padY, padId);
          synthesized.push({
            id: padId,
            op: 'terrain',
            kind: 'ground',
            x,
            w: 2,
            y: padY,
            theme: this.theme,
            synthetic: true,
          });
          reasons.push('PIPE_FOUNDATION_SYNTHESIZED');
          hints.push(`pipe 不能悬空在深渊之上；已在 x=${x} 自动补建 2 格实心地基。`);
        } else {
          diagnostics.push(
            this._recordDiagnostic({
              status: 'DROPPED',
              code: 'PIPE_SPACING_CONFLICT',
              op: 'terrain',
              kind: 'pipe',
              raw,
              action: `DROP_CROWDED_PIPE(x=${x})`,
              hintForLLM: '相邻两个 pipe 之间需留至少 2 格间距。',
            })
          );
          return [];
        }
      }

      const baseY = this.grid.getFloorTopY(x) || 2;
      // Headroom check: top of pipe <= 8 (or <= 7 with piranha)
      const maxTopY = piranha ? 7 : 8;
      if (baseY + h > maxTopY) {
        h = Math.max(2, maxTopY - baseY);
        reasons.push('HEADROOM_LIFTED');
      }

      const pipeId = msg.id || this._nextId('pipe');
      const topY = baseY + h;
      for (let cx = x; cx < x + 2; cx++) {
        for (let cy = baseY; cy < topY; cy++) {
          this.grid.setCell(cx, cy, { type: 'pipe', id: pipeId, priority: PRIORITY.STRUCTURE });
        }
        this.grid.addSurface(cx, topY, 'pipe', pipeId, false);
        // Clear any low overhanging aux blocks within 3 tiles above pipe top
        const clearAbove = piranha ? 4 : 3;
        for (let cy = topY; cy < Math.min(this.physics.maxCeilingY, topY + clearAbove); cy++) {
          const cell = this.grid.getCell(cx, cy);
          if (cell && cell.priority >= PRIORITY.AUX_TERRAIN) {
            this.grid.clearCell(cx, cy);
          }
        }
      }

      const pipeRecord = { id: pipeId, x, baseY, h, topY, hasPiranha: piranha };
      this.grid.pipes.push(pipeRecord);

      const pipeEntity = {
        id: pipeId,
        op: 'terrain',
        kind: 'pipe',
        x,
        baseY,
        h,
        topY,
        piranha,
      };
      const out = [...synthesized, pipeEntity];

      if (piranha) {
        const piranhaEnt = {
          id: this._nextId('piranha'),
          op: 'enemy',
          kind: 'piranha',
          x: x + 1, // top center of 2-tile pipe [x, x+2]
          y: topY,
          hostPipeId: pipeId,
          period: clamp(toNum(msg.period, 2.8), 2.0, 4.5),
          phase: clamp(toNum(msg.phase, 0), 0, 1),
        };
        this.grid.enemies.push({ id: piranhaEnt.id, x: x + 1, y: topY, kind: 'piranha' });
        out.push(piranhaEnt);
      }

      diagnostics.push(
        this._recordDiagnostic({
          status: reasons.length ? 'REPAIRED' : 'ACCEPTED',
          code: pickPrimaryCode(reasons),
          codes: reasons,
          op: 'terrain',
          kind: 'pipe',
          raw,
          action: `PIPE(x=${x}, baseY=${baseY}, h=${h}, piranha=${piranha})`,
          resolved: out,
          hintForLLM: hints.join(' '),
        })
      );
      return out;
    }

    _constrainStairs(msg, raw, notes, span, diagnostics) {
      const reasons = [...notes];
      const hints = [];
      let x = this._resolveX(msg, span, reasons);
      const rawH = toInt(msg.h, 3);
      let h = clamp(rawH, 2, 4);
      if (msg.h !== undefined && h !== rawH) reasons.push('PARAM_CLAMPED');

      let dir = msg.dir === 'down' ? 'down' : 'up';
      if (msg.dir !== undefined && msg.dir !== 'up' && msg.dir !== 'down') {
        reasons.push('PARAM_CLAMPED');
      }

      // Anti-crush check for downward stairs (left side is a vertical wall of height `h`!)
      const leftApproachY = this.grid.getHighestSurface(x - 1) || this.grid.getFloorTopY(x) || 2;
      const baseYGuess = this.grid.getFloorTopY(x) || 2;
      if (dir === 'down' && h >= 4 && leftApproachY < baseYGuess + h - 2) {
        h = 3;
        reasons.push('DOWN_STAIRS_CLAMPED');
        hints.push('下行阶梯（dir="down"）左侧为垂直高墙，前方无高台衔接时高度上限为 3 格以防挤死。');
      }

      // Check solid flat ground across [x .. x+h-1]
      const fitsSolid = (sx, sh) => {
        const y0 = this.grid.getFloorTopY(sx);
        if (!this.grid.isSolidGround(sx) || y0 === null) return false;
        for (let i = 0; i < sh; i++) {
          if (!this.grid.isSolidGround(sx + i) || this.grid.getFloorTopY(sx + i) !== y0) {
            return false;
          }
          if (this.grid.isOccupiedSolid(sx + i, y0, PRIORITY.STRUCTURE)) return false;
        }
        return true;
      };

      const synthesized = [];
      if (!fitsSolid(x, h)) {
        let fixed = false;
        // Fallback 1: Nudge horizontally within current span
        for (const off of [-1, 1, -2, 2]) {
          if (fitsSolid(x + off, h)) {
            x += off;
            fixed = true;
            reasons.push('STAIRS_OVERHANG_FIXED');
            hints.push('stairs 必须完整坐落在实心地面上，已自动微调位置消除悬空。');
            break;
          }
        }
        // Fallback 2: Shrink h down to 2
        if (!fixed && h > 2) {
          for (let sh = h - 1; sh >= 2; sh--) {
            if (fitsSolid(x, sh)) {
              h = sh;
              fixed = true;
              reasons.push('STAIRS_OVERHANG_FIXED');
              hints.push('stairs 超出地面范围，已自动收缩阶数以防悬空。');
              break;
            }
          }
        }
        // Fallback 3: Synthesize supporting ground underneath overhanging steps
        if (!fixed) {
          const padY = clamp(this.grid.getFloorTopY(x) || this.exitY || 2, 2, 4);
          const padId = this._nextId('syn_stairs_pad');
          this.grid.markGroundSpan(x, h, padY, padId);
          synthesized.push({
            id: padId,
            op: 'terrain',
            kind: 'ground',
            x,
            w: h,
            y: padY,
            theme: this.theme,
            synthetic: true,
          });
          reasons.push('STAIRS_OVERHANG_FIXED');
          hints.push('stairs 不能建在深渊上，已自动在底部补建实心地基。');
        }
      }

      const baseY = this.grid.getFloorTopY(x) || 2;
      const stairsId = msg.id || this._nextId('stairs');

      for (let i = 0; i < h; i++) {
        const stepH = dir === 'up' ? i + 1 : h - i;
        const cx = x + i;
        for (let cy = baseY; cy < baseY + stepH; cy++) {
          this.grid.setCell(cx, cy, { type: 'stairs', id: stairsId, priority: PRIORITY.STRUCTURE });
        }
        this.grid.addSurface(cx, baseY + stepH, 'stairs', stairsId, false);
      }

      const entity = {
        id: stairsId,
        op: 'terrain',
        kind: 'stairs',
        x,
        baseY,
        h,
        dir,
      };
      const out = [...synthesized, entity];

      diagnostics.push(
        this._recordDiagnostic({
          status: reasons.length ? 'REPAIRED' : 'ACCEPTED',
          code: pickPrimaryCode(reasons),
          codes: reasons,
          op: 'terrain',
          kind: 'stairs',
          raw,
          action: `STAIRS(x=${x}, baseY=${baseY}, h=${h}, dir=${dir})`,
          resolved: out,
          hintForLLM: hints.join(' '),
        })
      );
      return out;
    }

    _constrainPlatform(msg, raw, notes, span, diagnostics) {
      const reasons = [...notes];
      const hints = [];
      const x = this._resolveX(msg, span, reasons);
      const rawW = toInt(msg.w, 3);
      let w = clamp(rawW, 2, 8);
      if (msg.w !== undefined && w !== rawW) reasons.push('PARAM_CLAMPED');
      const oneWay = toBool(msg.oneWay, true);

      // Compute local ground & lower surface across footprint
      let maxFloorY = null;
      for (let cx = x; cx < x + w; cx++) {
        const fy = this.grid.getFloorTopY(cx);
        if (fy !== null && (maxFloorY === null || fy > maxFloorY)) maxFloorY = fy;
      }

      const defaultY = maxFloorY !== null ? maxFloorY + 3 : clamp((this.preGapY || 2) + 1, 3, 6);
      let y = clamp(toInt(msg.y, defaultY), 3, 9);
      if (msg.y === undefined) reasons.push('PARAM_DEFAULTED');

      // Anti-crush headroom: if over solid ground, must be >= floorTopY + 3
      if (maxFloorY !== null && y < maxFloorY + 3) {
        y = clamp(maxFloorY + 3, 3, 9);
        reasons.push('HEADROOM_LIFTED');
        hints.push('platform 位于地面上方时需满足 y >= floorY + 3，避免卡住大马里奥。');
      }

      // Reachability: avoid unreachable sky platform (> 4 tiles above nearest lower surface)
      const refBaseY = maxFloorY !== null ? maxFloorY : this.preGapY || 2;
      if (y - refBaseY > 4) {
        // Check if an intermediate surface exists under footprint
        let hasIntermediate = false;
        for (let cx = x - 2; cx <= x + w + 1; cx++) {
          const top = this.grid.getHighestSurface(cx);
          if (top !== null && top >= y - 4 && top < y) hasIntermediate = true;
        }
        if (!hasIntermediate) {
          y = clamp(refBaseY + 3, 3, 9);
          reasons.push('PLATFORM_TOO_HIGH_LOWERED');
          hints.push('悬空 platform 无中继踏板时高度不可超过地面 +4 格，已自动下调。');
        }
      }

      // Trim cells colliding with higher-priority structures (pipes/stairs/springs)
      const validCols = [];
      for (let cx = x; cx < x + w; cx++) {
        if (!this.grid.isOccupiedSolid(cx, y - 1, PRIORITY.MECH)) {
          // Also keep 3-tile clear sky above pipes
          const blockedByPipe = this.grid.pipes.some(
            (p) => cx >= p.x && cx < p.x + 2 && y <= p.topY + (p.hasPiranha ? 4 : 3)
          );
          if (!blockedByPipe) validCols.push(cx);
        }
      }

      if (validCols.length < 2) {
        diagnostics.push(
          this._recordDiagnostic({
            status: 'DROPPED',
            code: 'OVERLAP_CONFLICT',
            op: 'terrain',
            kind: 'platform',
            raw,
            action: `DROP_BLOCKED_PLATFORM(x=${x}, y=${y})`,
            hintForLLM: 'platform 与水管或机关重叠，请错开水平位置或抬高。',
          })
        );
        return [];
      }

      const finalX = validCols[0];
      const finalW = validCols[validCols.length - 1] - finalX + 1;
      if (finalW !== w || finalX !== x) {
        reasons.push('OVERLAP_TRIMMED');
      }

      const id = msg.id || this._nextId('platform');
      for (let cx = finalX; cx < finalX + finalW; cx++) {
        this.grid.setCell(cx, y - 1, {
          type: 'platform',
          id,
          priority: PRIORITY.AUX_TERRAIN,
          oneWay,
        });
        this.grid.addSurface(cx, y, 'platform', id, oneWay);
      }

      const entity = {
        id,
        op: 'terrain',
        kind: 'platform',
        x: finalX,
        y,
        w: finalW,
        oneWay,
      };

      diagnostics.push(
        this._recordDiagnostic({
          status: reasons.length ? 'REPAIRED' : 'ACCEPTED',
          code: pickPrimaryCode(reasons),
          codes: reasons,
          op: 'terrain',
          kind: 'platform',
          raw,
          action: `PLATFORM(x=${finalX}, y=${y}, w=${finalW}, oneWay=${oneWay})`,
          resolved: [entity],
          hintForLLM: hints.join(' '),
        })
      );
      return [entity];
    }

    _constrainBricks(msg, raw, notes, span, diagnostics) {
      const reasons = [...notes];
      const hints = [];
      const x = this._resolveX(msg, span, reasons);
      const rawW = toInt(msg.w, 3);
      const w = clamp(rawW, 1, 6);
      if (msg.w !== undefined && w !== rawW) reasons.push('PARAM_CLAMPED');

      let maxFloorY = null;
      for (let cx = x; cx < x + w; cx++) {
        const fy = this.grid.getFloorTopY(cx);
        if (fy !== null && (maxFloorY === null || fy > maxFloorY)) maxFloorY = fy;
      }

      const baseRef = maxFloorY !== null ? maxFloorY : this.preGapY || 2;
      let y = clamp(toInt(msg.y, baseRef + 3), 3, 9);
      if (msg.y === undefined) reasons.push('PARAM_DEFAULTED');

      // Enforce bump-able headroom: >= floorTopY + 3
      if (maxFloorY !== null && y < maxFloorY + 3) {
        y = clamp(maxFloorY + 3, 3, 9);
        reasons.push('HEADROOM_LIFTED');
        hints.push('bricks 砖排需至少高出地面 3 格（y >= floorY + 3），确保大马里奥通行且可起跳顶撞。');
      }

      // Filter individual non-colliding tiles (keeps bricks around mystery blocks / pipes)
      const tiles = [];
      for (let cx = x; cx < x + w; cx++) {
        const cell = this.grid.getCell(cx, y - 1);
        const blockedByPipe = this.grid.pipes.some(
          (p) => cx >= p.x && cx < p.x + 2 && y <= p.topY + (p.hasPiranha ? 4 : 3)
        );
        let blockedBySpring = false;
        for (let cy = Math.max(0, y - 4); cy < y; cy++) {
          if (this.grid.getCell(cx, cy)?.type === 'spring') {
            blockedBySpring = true;
            break;
          }
        }
        if (!cell && !blockedByPipe && !blockedBySpring) {
          tiles.push(cx);
        }
      }

      if (tiles.length === 0) {
        diagnostics.push(
          this._recordDiagnostic({
            status: 'DROPPED',
            code: 'OVERLAP_CONFLICT',
            op: 'terrain',
            kind: 'bricks',
            raw,
            action: `DROP_BLOCKED_BRICKS(x=${x}, y=${y})`,
            hintForLLM: 'bricks 位置已被水管、问号块或弹簧弹道占用。',
          })
        );
        return [];
      }

      if (tiles.length < w) reasons.push('OVERLAP_TRIMMED');

      const id = msg.id || this._nextId('bricks');
      for (const cx of tiles) {
        this.grid.setCell(cx, y - 1, { type: 'bricks', id, priority: PRIORITY.AUX_TERRAIN });
        this.grid.addSurface(cx, y, 'bricks', id, false);
      }

      const entity = {
        id,
        op: 'terrain',
        kind: 'bricks',
        x: tiles[0],
        y,
        w: tiles.length,
        tiles,
      };

      diagnostics.push(
        this._recordDiagnostic({
          status: reasons.length ? 'REPAIRED' : 'ACCEPTED',
          code: pickPrimaryCode(reasons),
          codes: reasons,
          op: 'terrain',
          kind: 'bricks',
          raw,
          action: `BRICKS(tiles=[${tiles.join(',')}], y=${y})`,
          resolved: [entity],
          hintForLLM: hints.join(' '),
        })
      );
      return [entity];
    }

    _constrainGroundEnemy(msg, raw, notes, span, diagnostics) {
      const reasons = [...notes];
      const hints = [];
      const kind = msg.kind; // 'goomba' | 'koopa'
      let x = this._resolveX(msg, span, reasons);

      // Safe start zone & no spawn directly in player's face
      const minSafeX = Math.max(this.physics.enemySafeStartX, Math.ceil(this.cameraRightX + 1));
      if (x < this.physics.enemySafeStartX) {
        x = Math.max(this.physics.enemySafeStartX, span.startX + 1);
        reasons.push('SPAWN_TOO_CLOSE_SHIFTED');
        hints.push(`怪物不得生成在起跑保护区 x < ${this.physics.enemySafeStartX}。`);
      }

      // Density cap: max 3 ground/air enemies per 8-tile window
      if (this.grid.countEnemiesNear(x, 8) >= 3) {
        diagnostics.push(
          this._recordDiagnostic({
            status: 'DROPPED',
            code: 'ENEMY_DENSITY_CAP',
            op: 'enemy',
            kind,
            raw,
            action: `DROP_EXCESS_ENEMY(x=${x}, kind=${kind})`,
            hintForLLM: '每 8 格窗口内最多投放 3 只怪物，避免堆怪必死。',
          })
        );
        return [];
      }

      const reqY = msg.y !== undefined ? toInt(msg.y, null) : null;
      let surfY = this.grid.findSurfaceBelow(x, reqY);

      // Avoid spawning inside solid pipe/stairs -> lift to top or nudge sideways if pipe has piranha
      const pipeHere = this.grid.pipes.find((p) => x >= p.x && x < p.x + 2);
      if (pipeHere) {
        if (pipeHere.hasPiranha) {
          // Move off the piranha pipe!
          const nudged = this.grid.findSurfaceBelow(pipeHere.x + 2, null) !== null
            ? pipeHere.x + 2
            : pipeHere.x - 1;
          x = nudged;
          surfY = this.grid.findSurfaceBelow(x, null);
          reasons.push('ENEMY_PIPE_CONFLICT_SHIFTED');
          hints.push('陆地怪物不能刷在食人花水管口上，已自动移至水管旁地面。');
        } else {
          surfY = pipeHere.topY;
          if (reqY !== null && reqY !== surfY) reasons.push('ENTITY_FLOATING_SNAPPED');
        }
      }

      // Check if column is over an abyss (no standable surface!)
      if (surfY === null) {
        // Fallback 1: Nudge within [-2, +2] to nearest solid surface
        let foundX = null;
        let foundY = null;
        for (const off of [1, -1, 2, -2]) {
          const sy = this.grid.findSurfaceBelow(x + off, null);
          if (sy !== null && !this.grid.pipes.some((p) => x + off >= p.x && x + off < p.x + 2 && p.hasPiranha)) {
            foundX = x + off;
            foundY = sy;
            break;
          }
        }
        if (foundX !== null) {
          x = foundX;
          surfY = foundY;
          reasons.push('ENEMY_OVER_ABYSS_SHIFTED');
          hints.push(`${kind} 不能悬空刷在深渊上，已自动移至附近实心地面 x=${x}。`);
        } else {
          // Fallback 2: Semantic downgrade — convert ground enemy over wide gap to aerial `paratroopa`!
          const paraMsg = {
            op: 'enemy',
            kind: 'paratroopa',
            x,
            y: clamp((this.preGapY || 2) + 3, 4, 8),
            axis: 'v',
            amp: 1.5,
            period: 2.6,
          };
          reasons.push('ENEMY_ABYSS_TO_PARATROOPA');
          return this._constrainParatroopa(
            paraMsg,
            raw,
            reasons,
            span,
            diagnostics,
            `${kind} 位于宽深渊中央无落脚地，已自动语义转换为空中飞龟 paratroopa。`
          );
        }
      } else if (reqY !== null && Math.abs(reqY - surfY) > 0.5) {
        reasons.push('ENTITY_FLOATING_SNAPPED');
        hints.push(`${kind} 必须贴合地面/平台站立，已从 y=${reqY} 自动吸附至 y=${surfY}。`);
      }

      // Check headroom for koopa (needs 2 tiles above surface)
      const neededHeadroom = kind === 'koopa' ? 2 : 1;
      for (let h = 0; h < neededHeadroom; h++) {
        if (this.grid.isOccupiedSolid(x, surfY + h, PRIORITY.AUX_TERRAIN)) {
          const top = this.grid.getHighestSurface(x);
          if (top !== null && top <= 9) {
            surfY = top;
            reasons.push('ENTITY_EMBED_LIFTED');
          }
        }
      }

      const dir = toInt(msg.dir, -1) >= 0 ? 1 : -1;
      // Narrow platform safety: auto-enable edgeTurn if neighboring columns have no surface at surfY
      const hasLeftSupport = this.grid.findSurfaceBelow(x - 1, surfY) === surfY;
      const hasRightSupport = this.grid.findSurfaceBelow(x + 1, surfY) === surfY;
      const defaultEdgeTurn = kind === 'koopa' || !hasLeftSupport || !hasRightSupport;
      const edgeTurn = msg.edgeTurn !== undefined ? toBool(msg.edgeTurn, defaultEdgeTurn) : defaultEdgeTurn;

      const id = msg.id || this._nextId(kind);
      const entity = {
        id,
        op: 'enemy',
        kind,
        x,
        y: surfY,
        dir,
        edgeTurn,
        dormant: true,
      };
      this.grid.enemies.push({ id, x, y: surfY, kind });

      diagnostics.push(
        this._recordDiagnostic({
          status: reasons.length ? 'REPAIRED' : 'ACCEPTED',
          code: pickPrimaryCode(reasons),
          codes: reasons,
          op: 'enemy',
          kind,
          raw,
          action: `${kind.toUpperCase()}(x=${x}, y=${surfY}, dir=${dir}, edgeTurn=${edgeTurn})`,
          resolved: [entity],
          hintForLLM: hints.join(' '),
        })
      );
      return [entity];
    }

    /**
     * Piranha strict invariant:
     * MUST live inside top center of a Pipe, and that Pipe MUST sit firmly on solid ground (strictly above ground!).
     */
    _constrainPiranha(msg, raw, notes, span, diagnostics) {
      const reasons = [...notes];
      const hints = [];
      let x = this._resolveX(msg, span, reasons);
      const rawPeriod = toNum(msg.period, 2.8);
      const period = clamp(rawPeriod, 2.0, 4.5);
      if (msg.period !== undefined && period !== rawPeriod) reasons.push('PARAM_CLAMPED');
      const phase = clamp(toNum(msg.phase, 0), 0, 1);

      const synthesized = [];

      // Fallback 1: Snap to an existing free pipe within +-2 tiles
      let hostPipe = this.grid.findNearestPipe(x, 2, true);
      if (hostPipe) {
        if (x < hostPipe.x || x > hostPipe.x + 1) {
          reasons.push('PIRANHA_SNAPPED_TO_PIPE');
          hints.push('piranha 已自动吸附至附近现存水管顶口。推荐直接在 terrain.pipe 中设 piranha:true。');
        }
        hostPipe.hasPiranha = true;
      } else {
        // Fallback 2: Synthesize a host pipe firmly seated on solid ground (or foundation+pipe over gap)
        let pipeX = x;
        const canPlacePipeAt = (px) =>
          this.grid.isSolidGround(px) &&
          this.grid.isSolidGround(px + 1) &&
          this.grid.getFloorTopY(px) === this.grid.getFloorTopY(px + 1) &&
          !this.grid.hasPipeWithin(px, 1);

        if (!canPlacePipeAt(pipeX)) {
          let nudged = null;
          for (const off of [-1, 1, -2, 2]) {
            if (canPlacePipeAt(pipeX + off)) {
              nudged = pipeX + off;
              break;
            }
          }
          if (nudged !== null) {
            pipeX = nudged;
          } else if (this.grid.hasPipeWithin(pipeX, 1)) {
            diagnostics.push(
              this._recordDiagnostic({
                status: 'DROPPED',
                code: 'PIPE_SPACING_CONFLICT',
                op: 'enemy',
                kind: 'piranha',
                raw,
                action: `DROP_CROWDED_PIRANHA(x=${pipeX})`,
                hintForLLM: '此处水管已存在食人花且无空间补建新水管，请间隔至少 2 格。',
              })
            );
            return [];
          } else {
            // Fallback 3: Over a gap -> synthesize 2-tile ground pillar so pipe & piranha are strictly above ground!
            const padY = clamp(this.preGapY || 2, 2, 4);
            const padId = this._nextId('syn_piranha_ground');
            this.grid.markGroundSpan(pipeX, 2, padY, padId);
            synthesized.push({
              id: padId,
              op: 'terrain',
              kind: 'ground',
              x: pipeX,
              w: 2,
              y: padY,
              theme: this.theme,
              synthetic: true,
            });
          }
        }

        const baseY = Math.max(1, this.grid.getFloorTopY(pipeX) || 2);
        const h = 2;
        const topY = baseY + h;
        const pipeId = this._nextId('syn_pipe');
        for (let cx = pipeX; cx < pipeX + 2; cx++) {
          for (let cy = baseY; cy < topY; cy++) {
            this.grid.setCell(cx, cy, { type: 'pipe', id: pipeId, priority: PRIORITY.STRUCTURE });
          }
          this.grid.addSurface(cx, topY, 'pipe', pipeId, false);
          // Clear overhead 4 tiles so Mario can jump over extended piranha
          for (let cy = topY; cy < Math.min(this.physics.maxCeilingY, topY + 4); cy++) {
            const cell = this.grid.getCell(cx, cy);
            if (cell && cell.priority >= PRIORITY.AUX_TERRAIN) this.grid.clearCell(cx, cy);
          }
        }
        hostPipe = { id: pipeId, x: pipeX, baseY, h, topY, hasPiranha: true };
        this.grid.pipes.push(hostPipe);
        synthesized.push({
          id: pipeId,
          op: 'terrain',
          kind: 'pipe',
          x: pipeX,
          baseY,
          h,
          topY,
          piranha: true,
          synthetic: true,
        });

        reasons.push('PIRANHA_NO_HOST_PIPE');
        hints.push(
          `piranha 必须寄生在地面之上的 pipe 顶部；已在 x=${pipeX} 自动补建 h=2 水管（baseY=${baseY}, topY=${topY}）。后续请直接用 terrain.pipe 的 piranha:true 属性。`
        );
      }

      const id = msg.id || this._nextId('piranha');
      const piranhaEntity = {
        id,
        op: 'enemy',
        kind: 'piranha',
        x: hostPipe.x + 1,
        y: hostPipe.topY,
        hostPipeId: hostPipe.id,
        period,
        phase,
        dormant: true,
      };
      this.grid.enemies.push({ id, x: hostPipe.x + 1, y: hostPipe.topY, kind: 'piranha' });

      const out = [...synthesized, piranhaEntity];
      diagnostics.push(
        this._recordDiagnostic({
          status: reasons.length ? 'REPAIRED' : 'ACCEPTED',
          code: pickPrimaryCode(reasons),
          codes: reasons,
          op: 'enemy',
          kind: 'piranha',
          raw,
          action: `PIRANHA(host=${hostPipe.id}, x=${piranhaEntity.x}, y=${piranhaEntity.y})`,
          resolved: out,
          hintForLLM: hints.join(' '),
        })
      );
      return out;
    }

    _constrainParatroopa(msg, raw, notes, span, diagnostics, extraHint = '') {
      const reasons = [...notes];
      const hints = extraHint ? [extraHint] : [];
      let x = this._resolveX(msg, span, reasons);

      if (x < this.physics.enemySafeStartX) {
        x = Math.max(this.physics.enemySafeStartX, span.startX + 1);
        reasons.push('SPAWN_TOO_CLOSE_SHIFTED');
      }

      if (this.grid.countEnemiesNear(x, 8) >= 3) {
        diagnostics.push(
          this._recordDiagnostic({
            status: 'DROPPED',
            code: 'ENEMY_DENSITY_CAP',
            op: 'enemy',
            kind: 'paratroopa',
            raw,
            action: `DROP_EXCESS_PARATROOPA(x=${x})`,
            hintForLLM: '每 8 格窗口内最多 3 只怪物。',
          })
        );
        return [];
      }

      const axis = msg.axis === 'h' ? 'h' : 'v';
      let amp = clamp(toNum(msg.amp, 1.8), 1.0, 3.0);
      const period = clamp(toNum(msg.period, 2.6), 1.8, 4.0);

      // Compute highest ground/structure under sweep so paratroopa never clips into terrain
      let highestSolid = 1;
      const checkRadius = axis === 'h' ? Math.ceil(amp) : 1;
      for (let cx = x - checkRadius; cx <= x + checkRadius; cx++) {
        const top = this.grid.getHighestSurface(cx);
        if (top !== null && top > highestSolid) highestSolid = top;
      }

      const minCenterY = highestSolid + (axis === 'v' ? amp : 0) + 1.5;
      const maxCenterY = 10.5 - (axis === 'v' ? amp : 0);
      let y = toNum(msg.y, Math.max(5, highestSolid + 3));

      if (minCenterY > maxCenterY) {
        // Shrink amplitude to fit cleanly in sky corridor
        amp = Math.max(1.0, (10.5 - highestSolid - 1.5) / 2);
        y = highestSolid + 1.5 + amp;
        reasons.push('AIR_ENEMY_CLEARANCE_ADJUSTED');
        hints.push('paratroopa 巡航包络不得穿模入地或飞出屏幕顶部，已自动调整高度与振幅。');
      } else if (y < minCenterY || y > maxCenterY) {
        y = clamp(y, minCenterY, maxCenterY);
        reasons.push('AIR_ENEMY_CLEARANCE_ADJUSTED');
        hints.push('paratroopa 巡航包络不得穿模入地或飞出屏幕顶部，已自动调整高度。');
      }

      y = Number(y.toFixed(1));
      amp = Number(amp.toFixed(1));

      const id = msg.id || this._nextId('paratroopa');
      const entity = {
        id,
        op: 'enemy',
        kind: 'paratroopa',
        x,
        y,
        axis,
        amp,
        period,
        dormant: true,
      };
      this.grid.enemies.push({ id, x, y, kind: 'paratroopa' });

      diagnostics.push(
        this._recordDiagnostic({
          status: reasons.length ? 'REPAIRED' : 'ACCEPTED',
          code: pickPrimaryCode(reasons),
          codes: reasons,
          op: 'enemy',
          kind: 'paratroopa',
          raw,
          action: `PARATROOPA(x=${x}, y=${y}, axis=${axis}, amp=${amp})`,
          resolved: [entity],
          hintForLLM: hints.join(' '),
        })
      );
      return [entity];
    }

    _constrainMystery(msg, raw, notes, span, diagnostics) {
      const reasons = [...notes];
      const hints = [];
      let x = this._resolveX(msg, span, reasons);

      const rawDrop = typeof msg.drop === 'string' ? msg.drop.trim().toLowerCase() : 'coin';
      let drop = DROP_ALIASES[rawDrop];
      if (!drop) {
        drop = 'coin';
        if (msg.drop !== undefined) reasons.push('PARAM_CLAMPED');
      }

      // Smart powerup progression: if already big/fire and asked for mushroom, upgrade to fire
      if (drop === 'smart') {
        drop = this.playerContext.state === 'small' ? 'mushroom' : 'fire';
      }

      const surfY = this.grid.findSurfaceBelow(x, null);
      const baseY = surfY !== null ? surfY : this.preGapY || 2;
      let y = toInt(msg.y, baseY + 3);
      if (msg.y === undefined) reasons.push('PARAM_DEFAULTED');

      // Must be bumpable from below (baseY + 3 .. baseY + 4) and below ceiling
      if (y < baseY + 3) {
        y = clamp(baseY + 3, 4, 9);
        reasons.push('HEADROOM_LIFTED');
        hints.push('mystery 问号块需位于地面/平台上方 3~4 格以便玩家顶撞。');
      } else if (y > 9) {
        y = 9;
        reasons.push('PARAM_CLAMPED');
      }

      // Avoid overlapping pipe or existing mech at (x, y-1)
      if (this.grid.isOccupiedSolid(x, y - 1, PRIORITY.MECH)) {
        if (!this.grid.isOccupiedSolid(x + 1, y - 1, PRIORITY.MECH)) {
          x += 1;
          reasons.push('OVERLAP_SHIFTED');
        } else {
          diagnostics.push(
            this._recordDiagnostic({
              status: 'DROPPED',
              code: 'OVERLAP_CONFLICT',
              op: 'mech',
              kind: 'mystery',
              raw,
              action: `DROP_OVERLAPPING_MYSTERY(x=${x}, y=${y})`,
              hintForLLM: 'mystery 问号块与已有水管或机关位置重叠。',
            })
          );
          return [];
        }
      }

      // Ensure 1 clear tile directly above mystery block so powerup can pop out freely
      const aboveCell = this.grid.getCell(x, y);
      if (aboveCell && aboveCell.priority >= PRIORITY.AUX_TERRAIN) {
        this.grid.clearCell(x, y);
        reasons.push('MYSTERY_TOP_CLEARED');
      }

      const id = msg.id || this._nextId('mystery');
      this.grid.setCell(x, y - 1, { type: 'mystery', id, priority: PRIORITY.MECH });
      this.grid.addSurface(x, y, 'mystery', id, false);

      const entity = {
        id,
        op: 'mech',
        kind: 'mystery',
        x,
        y,
        drop,
      };

      diagnostics.push(
        this._recordDiagnostic({
          status: reasons.length ? 'REPAIRED' : 'ACCEPTED',
          code: pickPrimaryCode(reasons),
          codes: reasons,
          op: 'mech',
          kind: 'mystery',
          raw,
          action: `MYSTERY(x=${x}, y=${y}, drop=${drop})`,
          resolved: [entity],
          hintForLLM: hints.join(' '),
        })
      );
      return [entity];
    }

    _constrainCoins(msg, raw, notes, span, diagnostics) {
      const reasons = [...notes];
      const hints = [];
      const x = this._resolveX(msg, span, reasons);
      const shape = msg.kind === 'coin_arc' || msg.shape === 'arc' ? 'arc' : 'line';
      const rawCount = toInt(msg.count, shape === 'arc' ? 3 : 4);
      const count = clamp(rawCount, 2, 7);
      if (msg.count !== undefined && count !== rawCount) reasons.push('PARAM_CLAMPED');

      const baseRef = this.grid.getFloorTopY(x) ?? this.preGapY ?? 2;
      let baseY = toNum(msg.y, shape === 'arc' ? baseRef + 2.5 : baseRef + 2);
      if (span.kind === 'gap' && baseY < (this.preGapY || 2) + 1) {
        baseY = (this.preGapY || 2) + 2.5;
        reasons.push('COIN_ARC_FITTED');
      }
      baseY = clamp(baseY, 2, 10);

      const points = [];
      let liftedAny = false;
      const mid = (count - 1) / 2;

      for (let i = 0; i < count; i++) {
        const cx = x + i;
        let cy = baseY;
        if (shape === 'arc' && count >= 3) {
          const norm = (i - mid) / Math.max(1, mid); // -1 .. +1
          cy = baseY + (1 - norm * norm) * 1.6;
        }
        cy = clamp(Math.round(cy * 2) / 2, 2, 10.5);

        // Lift individual coin above any solid cell so coins never hide inside pipes/dirt
        const cell = this.grid.getCell(cx, Math.floor(cy));
        const floorY = this.grid.getFloorTopY(cx);
        if (cell || (floorY !== null && cy < floorY + 0.5)) {
          const top = this.grid.getHighestSurface(cx) || floorY || 2;
          cy = clamp(top + 1, 2, 10.5);
          liftedAny = true;
        }
        points.push({ x: cx, y: cy });
      }

      if (liftedAny) {
        reasons.push('COINS_LIFTED_ABOVE_SOLID');
        hints.push('金币不得埋入地面或水管内部，已自动抬升至表面上方。');
      }

      const id = msg.id || this._nextId(shape === 'arc' ? 'coin_arc' : 'coin_line');
      const entity = {
        id,
        op: 'mech',
        kind: shape === 'arc' ? 'coin_arc' : 'coin_line',
        shape,
        x,
        y: baseY,
        count,
        points,
      };

      diagnostics.push(
        this._recordDiagnostic({
          status: reasons.length ? 'REPAIRED' : 'ACCEPTED',
          code: pickPrimaryCode(reasons),
          codes: reasons,
          op: 'mech',
          kind: entity.kind,
          raw,
          action: `${entity.kind.toUpperCase()}(x=${x}, count=${count})`,
          resolved: [entity],
          hintForLLM: hints.join(' '),
        })
      );
      return [entity];
    }

    _constrainMovingPlatform(msg, raw, notes, span, diagnostics) {
      const reasons = [...notes];
      const hints = [];
      const x = this._resolveX(msg, span, reasons);
      const w = clamp(toInt(msg.w, 3), 2, 4);
      const axis = msg.axis === 'y' ? 'y' : 'x';
      let amp = clamp(toNum(msg.amp, 2.0), 1.0, 4.0);
      const rawPeriod = toNum(msg.period, 3.0);
      const period = clamp(rawPeriod, 2.2, 4.5);
      if (msg.period !== undefined && period !== rawPeriod) {
        reasons.push('PARAM_CLAMPED');
        hints.push('moving_platform 周期必须在 [2.2, 4.5] 秒内，避免卷轴将等待中的玩家挤死。');
      }
      const phase = clamp(toNum(msg.phase, 0), 0, 1);

      let y = toNum(msg.y, clamp((this.preGapY || 2) + 1, 3, 7));

      // Enforce sweep safety
      if (axis === 'y') {
        if (y - amp < 1.5) {
          y = 1.5 + amp;
          reasons.push('MOVING_PLATFORM_SWEEP_CLAMPED');
          hints.push('垂直 moving_platform 最低点不得低于 y=1.5（防掉深渊）。');
        }
        if (y + amp > 9.5) {
          y = 9.5 - amp;
          if (y - amp < 1.5) {
            amp = 2.0;
            y = 5.5;
          }
          reasons.push('MOVING_PLATFORM_SWEEP_CLAMPED');
        }
      } else {
        // Horizontal: make sure platform sits above ground if over ground, and within reachable height
        let maxFloor = null;
        for (let cx = Math.floor(x - amp); cx <= Math.ceil(x + w + amp); cx++) {
          const fy = this.grid.getFloorTopY(cx);
          if (fy !== null && (maxFloor === null || fy > maxFloor)) maxFloor = fy;
        }
        if (maxFloor !== null && y < maxFloor + 2) {
          y = clamp(maxFloor + 3, 3, 8.5);
          reasons.push('HEADROOM_LIFTED');
        }
        y = clamp(y, 2, 9);
      }

      // Entry reachability check from preGapY / exitY
      const entryRefY = this.preGapY || 2;
      const lowestY = axis === 'y' ? y - amp : y;
      if (lowestY > entryRefY + 3.5) {
        const diff = lowestY - (entryRefY + 3);
        y = clamp(y - diff, 2, 8.5);
        reasons.push('MOVING_PLATFORM_LOWERED');
        hints.push('moving_platform 入口过高，已自动下调至玩家可跳达范围内。');
      }

      const id = msg.id || this._nextId('moving_platform');
      // Register rough surface reachability across sweep range
      const sx0 = axis === 'x' ? Math.floor(x - amp) : x;
      const sx1 = axis === 'x' ? Math.ceil(x + w + amp) : x + w;
      for (let cx = sx0; cx < sx1; cx++) {
        this.grid.addSurface(cx, y, 'moving_platform', id, true);
      }

      const entity = {
        id,
        op: 'mech',
        kind: 'moving_platform',
        x,
        y: Number(y.toFixed(1)),
        w,
        axis,
        amp: Number(amp.toFixed(1)),
        period: Number(period.toFixed(2)),
        phase,
      };

      diagnostics.push(
        this._recordDiagnostic({
          status: reasons.length ? 'REPAIRED' : 'ACCEPTED',
          code: pickPrimaryCode(reasons),
          codes: reasons,
          op: 'mech',
          kind: 'moving_platform',
          raw,
          action: `MOVING_PLATFORM(x=${x}, y=${entity.y}, w=${w}, axis=${axis}, amp=${entity.amp})`,
          resolved: [entity],
          hintForLLM: hints.join(' '),
        })
      );
      return [entity];
    }

    _constrainCrumbleBridge(msg, raw, notes, span, diagnostics) {
      const reasons = [...notes];
      const hints = [];
      const x = this._resolveX(msg, span, reasons);
      const w = clamp(toInt(msg.w, Math.min(6, Math.max(2, span.w))), 2, 6);
      const rawDelay = toInt(msg.delayMs, 450);
      const delayMs = clamp(rawDelay, 350, 800);
      if (msg.delayMs !== undefined && delayMs !== rawDelay) reasons.push('PARAM_CLAMPED');

      let maxFloor = null;
      for (let cx = x; cx < x + w; cx++) {
        const fy = this.grid.getFloorTopY(cx);
        if (fy !== null && (maxFloor === null || fy > maxFloor)) maxFloor = fy;
      }

      let y = toInt(msg.y, maxFloor !== null ? maxFloor + 3 : this.preGapY || 2);
      if (maxFloor !== null && y <= maxFloor + 1) {
        y = clamp(maxFloor + 3, 3, 8);
        reasons.push('HEADROOM_LIFTED');
        hints.push('crumble_bridge 位于实心地面上方时需抬高至 floorY + 3，避免与地面重合。');
      }

      const entryRefY = this.preGapY || 2;
      if (y > entryRefY + 3) {
        y = clamp(entryRefY + 2, 2, 8);
        reasons.push('CRUMBLE_TOO_HIGH_LOWERED');
        hints.push('crumble_bridge 入口高度不可超过前段地面 +3 格。');
      }
      y = clamp(y, 2, 8);

      const id = msg.id || this._nextId('crumble_bridge');
      for (let cx = x; cx < x + w; cx++) {
        this.grid.setCell(cx, y - 1, {
          type: 'crumble_bridge',
          id,
          priority: PRIORITY.MECH,
          oneWay: true,
        });
        this.grid.addSurface(cx, y, 'crumble_bridge', id, true);
      }

      const entity = {
        id,
        op: 'mech',
        kind: 'crumble_bridge',
        x,
        y,
        w,
        delayMs,
      };

      diagnostics.push(
        this._recordDiagnostic({
          status: reasons.length ? 'REPAIRED' : 'ACCEPTED',
          code: pickPrimaryCode(reasons),
          codes: reasons,
          op: 'mech',
          kind: 'crumble_bridge',
          raw,
          action: `CRUMBLE_BRIDGE(x=${x}, y=${y}, w=${w}, delayMs=${delayMs})`,
          resolved: [entity],
          hintForLLM: hints.join(' '),
        })
      );
      return [entity];
    }

    _constrainSpring(msg, raw, notes, span, diagnostics) {
      const reasons = [...notes];
      const hints = [];
      let x = this._resolveX(msg, span, reasons);
      const rawPower = toNum(msg.power, 1.5);
      const power = clamp(rawPower, 1.3, 1.8);
      if (msg.power !== undefined && power !== rawPower) reasons.push('PARAM_CLAMPED');

      const synthesized = [];
      let surfY = this.grid.findSurfaceBelow(x, msg.y !== undefined ? toInt(msg.y, null) : null);

      // Spring MUST sit on solid ground/surface; if put inside a gap, snap to left lip of gap!
      if (surfY === null) {
        const leftLipX = span.startX - 1;
        const lipSurf = this.grid.findSurfaceBelow(leftLipX, null);
        if (lipSurf !== null && !this.grid.isOccupiedSolid(leftLipX, lipSurf, PRIORITY.MECH)) {
          x = leftLipX;
          surfY = lipSurf;
          reasons.push('SPRING_IN_GAP_MOVED');
          hints.push('spring 必须放置在实心地面或平台上；已自动移至深渊左沿起跳位。');
        } else {
          // Synthesize a 2-tile pad beneath the spring
          const padY = clamp(this.preGapY || 2, 2, 5);
          const padId = this._nextId('syn_spring_pad');
          const pad = {
            id: padId,
            op: 'terrain',
            kind: 'platform',
            x: x - 1,
            y: padY,
            w: 2,
            oneWay: true,
            synthetic: true,
          };
          for (let cx = x - 1; cx <= x; cx++) {
            this.grid.setCell(cx, padY - 1, {
              type: 'platform',
              id: padId,
              priority: PRIORITY.AUX_TERRAIN,
              oneWay: true,
            });
            this.grid.addSurface(cx, padY, 'platform', padId, true);
          }
          synthesized.push(pad);
          surfY = padY;
          reasons.push('SPRING_IN_GAP_MOVED');
          hints.push('spring 不能悬空在深渊中，已自动在下方补建承重平台。');
        }
      }

      // Avoid placing spring on top of a piranha pipe
      const piranhaPipe = this.grid.pipes.find((p) => p.hasPiranha && x >= p.x && x < p.x + 2);
      if (piranhaPipe) {
        x = piranhaPipe.x - 1;
        surfY = this.grid.findSurfaceBelow(x, null) || piranhaPipe.baseY;
        reasons.push('OVERLAP_SHIFTED');
      }

      // Clear 4 tiles directly above spring so Mario never bonks ceiling immediately on bounce!
      let clearedCeiling = false;
      for (let cy = surfY + 1; cy <= Math.min(this.physics.maxCeilingY, surfY + 4); cy++) {
        const cell = this.grid.getCell(x, cy);
        if (cell && cell.priority >= PRIORITY.AUX_TERRAIN) {
          this.grid.clearCell(x, cy);
          clearedCeiling = true;
        }
      }
      if (clearedCeiling) {
        reasons.push('SPRING_CEILING_CLEARED');
        hints.push('spring 正上方 4 格内不得有阻挡砖块，已自动清理弹射通道。');
      }

      const id = msg.id || this._nextId('spring');
      this.grid.setCell(x, surfY, { type: 'spring', id, priority: PRIORITY.MECH });

      const entity = {
        id,
        op: 'mech',
        kind: 'spring',
        x,
        y: surfY,
        power: Number(power.toFixed(2)),
      };
      const out = [...synthesized, entity];

      diagnostics.push(
        this._recordDiagnostic({
          status: reasons.length ? 'REPAIRED' : 'ACCEPTED',
          code: pickPrimaryCode(reasons),
          codes: reasons,
          op: 'mech',
          kind: 'spring',
          raw,
          action: `SPRING(x=${x}, y=${surfY}, power=${entity.power})`,
          resolved: out,
          hintForLLM: hints.join(' '),
        })
      );
      return out;
    }

    _constrainFirebar(msg, raw, notes, span, diagnostics) {
      const reasons = [...notes];
      const hints = [];
      let x = this._resolveX(msg, span, reasons);
      let len = clamp(toInt(msg.len, 4), 3, 5);
      const rawSpeed = toNum(msg.speed, 1.5);
      const speed = clamp(rawSpeed, 1.0, 2.4);
      if (msg.speed !== undefined && speed !== rawSpeed) {
        reasons.push('PARAM_CLAMPED');
        hints.push('firebar 转速 speed 需在 [1.0, 2.4] rad/s 之间以保证可躲避。');
      }
      const dir = toInt(msg.dir, 1) < 0 ? -1 : 1;

      if (x < this.physics.enemySafeStartX) {
        x = Math.max(this.physics.enemySafeStartX, span.startX + 1);
        reasons.push('SPAWN_TOO_CLOSE_SHIFTED');
      }

      // Spacing invariant: >= 4 tiles between adjacent firebar pivots
      if (this.grid.hasFirebarWithin(x, 4)) {
        if (!this.grid.hasFirebarWithin(x + 2, 4) && x + 2 < span.endX) {
          x += 2;
          reasons.push('FIREBAR_SPACING_SHIFTED');
          hints.push('相邻 firebar 转轴间距至少需要 4 格。');
        } else {
          diagnostics.push(
            this._recordDiagnostic({
              status: 'DROPPED',
              code: 'FIREBAR_TOO_CLOSE',
              op: 'mech',
              kind: 'firebar',
              raw,
              action: `DROP_CROWDED_FIREBAR(x=${x})`,
              hintForLLM: '相邻 firebar 转轴至少间隔 4 格，避免交叉封死路线。',
            })
          );
          return [];
        }
      }

      const floorY = this.grid.getFloorTopY(x) ?? this.preGapY ?? 2;
      let y = clamp(toInt(msg.y, floorY + 2), 2, 8);

      // Don't overlap pipe or mystery block
      if (this.grid.isOccupiedSolid(x, y - 1, PRIORITY.MECH)) {
        const top = this.grid.getHighestSurface(x) || y;
        y = clamp(top + 1, 2, 8);
        reasons.push('OVERLAP_SHIFTED');
      }

      // Dodgeable corridor check: ensure either overhead (>= 2.5) or underneath (>= 2.5) is passable
      const canDuckUnder = y - floorY >= 3.5;
      const canJumpOver = 11 - y >= 3;
      if (!canDuckUnder && !canJumpOver) {
        len = 3;
        y = clamp(floorY + 2, 2, 7);
        reasons.push('FIREBAR_CORRIDOR_CLEARED');
        hints.push('firebar 需保留上方或下方可躲避空间，已自动缩减火棒长度并调整高度。');
      }

      // Clear blocking overhead bricks directly above pivot if jumping over is needed
      if (!canDuckUnder) {
        for (let cy = y + 1; cy <= Math.min(this.physics.maxCeilingY, y + 3); cy++) {
          const cell = this.grid.getCell(x, cy);
          if (cell && cell.priority >= PRIORITY.AUX_TERRAIN) {
            this.grid.clearCell(x, cy);
            reasons.push('FIREBAR_CORRIDOR_CLEARED');
          }
        }
      }

      const id = msg.id || this._nextId('firebar');
      this.grid.setCell(x, y - 1, { type: 'firebar', id, priority: PRIORITY.MECH });
      this.grid.addSurface(x, y, 'firebar', id, false);
      this.grid.firebars.push({ id, x, y, len });

      const entity = {
        id,
        op: 'mech',
        kind: 'firebar',
        x,
        y,
        len,
        speed: Number(speed.toFixed(2)),
        dir,
      };

      diagnostics.push(
        this._recordDiagnostic({
          status: reasons.length ? 'REPAIRED' : 'ACCEPTED',
          code: pickPrimaryCode(reasons),
          codes: reasons,
          op: 'mech',
          kind: 'firebar',
          raw,
          action: `FIREBAR(x=${x}, y=${y}, len=${len}, speed=${entity.speed})`,
          resolved: [entity],
          hintForLLM: hints.join(' '),
        })
      );
      return [entity];
    }
  }

  return {
    DEFAULT_PHYSICS,
    PRIORITY,
    StreamJsonLexer,
    OccupancyGrid,
    A2LevelRuntime,
  };
});
