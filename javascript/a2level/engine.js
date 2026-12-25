/**
 * A2Level Streaming Auto-Scroll Mario Engine (Phaser 3 Adapter)
 *
 * Refactors Super-Mario-Phaser from a static window-scaled map into:
 *  - Fixed deterministic 20x12 tile grid (TILE = 48px, 960x576 logical canvas, Scale.FIT)
 *  - Void-ahead start (12-tile runway + cyber-mist frontier at cursorX)
 *  - Forced auto-scroll camera with left-wall push & crush detection
 *  - Dynamic Phaser Group collisions + left-of-camera garbage collection
 *  - All 17 A2Level morphemes (reusing repo sprites/audio + crisp procedural NES pixel textures)
 *  - Visual highlight on parser-synthesized fallback structures ("AI FIX")
 *  - Dual-watermark buffer scheduler with elastic slowdown & emergency fallback bridge
 */
(function (root, factory) {
  root.A2LevelEngine = factory(root);
})(typeof self !== 'undefined' ? self : this, function (root) {
  'use strict';

  const TILE = 48; // 16px NES tile * 3
  const SCALE = 3;
  const COLS = 20;
  const ROWS = 12;
  const VIEW_W = COLS * TILE; // 960
  const VIEW_H = ROWS * TILE; // 576

  const GRAVITY = 36 * TILE; // 1728 px/s^2
  const RUN_SPEED = 7.5 * TILE; // 360 px/s
  const JUMP_VEL = -17.5 * TILE; // -840 px/s (peak ~4.25 tiles)
  const GOOMBA_SPEED = 2.0 * TILE;
  const KOOPA_SPEED = 2.2 * TILE;
  const SHELL_SPEED = 9.5 * TILE;
  const MUSHROOM_SPEED = 2.6 * TILE;

  const LOW_WATERMARK = 18;
  const ELASTIC_WATERMARK = 8;
  const EMERGENCY_WATERMARK = 3;

  function gridX(x) {
    return x * TILE;
  }

  function gridY(y) {
    return (ROWS - y) * TILE;
  }

  /**
   * Generate crisp 16x16 / 16x24 NES pixel-art textures for newly added mechanisms
   * so they blend seamlessly with Super-Mario-Phaser's original sprites.
   */
  function generateProceduralPixelTextures(scene) {
    // Helper to paint an ASCII pixel grid onto a Phaser CanvasTexture
    function makePixelTex(key, grid, palette) {
      if (scene.textures.exists(key)) return;
      const h = grid.length;
      const w = grid[0].length;
      const tex = scene.textures.createCanvas(key, w, h);
      const ctx = tex.getContext();
      for (let r = 0; r < h; r++) {
        for (let c = 0; c < w; c++) {
          const ch = grid[r][c];
          if (ch !== '.' && palette[ch]) {
            ctx.fillStyle = palette[ch];
            ctx.fillRect(c, r, 1, 1);
          }
        }
      }
      tex.refresh();
    }

    // 1. Piranha Plant (2 frames: mouth open & closed, 16x24)
    const piranhaPal = {
      R: '#e03020',
      W: '#ffffff',
      G: '#28a828',
      D: '#106010',
      L: '#68e048',
      B: '#181818',
    };
    makePixelTex(
      'piranha-open',
      [
        '...RR......RR...',
        '..RWWWR..RWWWR..',
        '.RWRRWW..WWRRWR.',
        '.RRRRW....WRRRR.',
        '.RWRR......RRWR.',
        '.RRRR......RRRR.',
        '..RRRR....RRRR..',
        '..RWRRR..RRRWR..',
        '...RRRRRRRRRR...',
        '....RWRRRRWR....',
        '.....DDDDDD.....',
        '....LGGGGGGD....',
        '..LLGGGGGGGGDD..',
        '.LGG.LGGGGD.GGD.',
        '.GD..LGGGGD..GD.',
        '.....LGGGGD.....',
        '....LLGGGGDD....',
        '..LLG.LGGD.GDD..',
        '.LGG..LGGD..GGD.',
        '..DD..LGGD..DD..',
        '......LGGD......',
        '......LGGD......',
        '......LGGD......',
        '......DDDD......',
      ],
      piranhaPal
    );
    makePixelTex(
      'piranha-closed',
      [
        '.....RR..RR.....',
        '....RWW..WWR....',
        '...RWRRRRRRWR...',
        '..RRRRWWWWWRRR..',
        '..RWRRWWWWWRWR..',
        '..RRRRRRRRRRRR..',
        '..RWRRRRRRRRWR..',
        '...RRRRRRRRRR...',
        '...RRWRRRRWRR...',
        '....RRRRRRRR....',
        '.....DDDDDD.....',
        '....LGGGGGGD....',
        '..LLGGGGGGGGDD..',
        '.LGG.LGGGGD.GGD.',
        '.GD..LGGGGD..GD.',
        '.....LGGGGD.....',
        '....LLGGGGDD....',
        '..LLG.LGGD.GDD..',
        '.LGG..LGGD..GGD.',
        '..DD..LGGD..DD..',
        '......LGGD......',
        '......LGGD......',
        '......LGGD......',
        '......DDDD......',
      ],
      piranhaPal
    );

    // 2. Spring Bounce Pad (16x16)
    const springPal = {
      R: '#e83820',
      O: '#ff8838',
      W: '#f8f8f8',
      S: '#98a0a8',
      D: '#383840',
    };
    makePixelTex(
      'spring-idle',
      [
        'DDDDDDDDDDDDDDDD',
        'DOOOOOOOOOOOOOOD',
        'DRRRRRRRRRRRRRRD',
        'DDDDDDDDDDDDDDDD',
        '...DWWWWWWWWWD..',
        '....DSSDDDDSSD..',
        '...DWWDDDDDDWWD.',
        '..DSSDDDDDDDDSSD',
        '...DWWWWWWWWWD..',
        '....DSSDDDDSSD..',
        '...DWWDDDDDDWWD.',
        '..DWWWWWWWWWWWD.',
        'DDDDDDDDDDDDDDDD',
        'DOOOOOOOOOOOOOOD',
        'DRRRRRRRRRRRRRRD',
        'DDDDDDDDDDDDDDDD',
      ],
      springPal
    );

    // 3. Wooden Sky Bridge (16x16)
    makePixelTex(
      'bridge-tile',
      [
        'DDDDDDDDDDDDDDDD',
        'LLLLLLLLLLLLLLLL',
        'BBBBBBBBBBBBBBBB',
        'BBDBBBBBBBBDBBBB',
        'BBBBBBBBBBBBBBBB',
        'DDDDDDDDDDDDDDDD',
        '..DD........DD..',
        '..DL........DL..',
        '..DD..DDDD..DD..',
        '....DD....DD....',
        '................',
        '................',
        '................',
        '................',
        '................',
        '................',
      ],
      { D: '#4a2510', L: '#f0b868', B: '#c07028' }
    );

    // 4. Moving Platform (16x8)
    makePixelTex(
      'moving-plat-tile',
      [
        'DDDDDDDDDDDDDDDD',
        'YYYYYYYYYYYYYYYY',
        'OOYOOYOOYOOYOOYO',
        'OOOOOOOOOOOOOOOO',
        'RRRRRRRRRRRRRRRR',
        'DDDDDDDDDDDDDDDD',
        '..DD........DD..',
        '................',
      ],
      { D: '#281810', Y: '#ffe066', O: '#f09020', R: '#b84010' }
    );

    // 5. Crumble Bridge (Donut-style cracked block, 16x16)
    makePixelTex(
      'crumble-tile',
      [
        'DDDDDDDDDDDDDDDD',
        'DLLLLLLLLLLLLLLD',
        'DLBBBBBBDBBBBBBD',
        'DLBBBBBD.DBBBBBD',
        'DLBBBBBDBBBBBDBD',
        'DLBBDBBBBBBBDBBD',
        'DLBBD.BBBBBD.BBD',
        'DLBBDBBBBBBBDBBD',
        'DLBBBBBBDBBBBBBD',
        'DLBBBBBD.DBBBBBD',
        'DLBBBBBBBBBBBBBD',
        'DDDDDDDDDDDDDDDD',
        '................',
        '................',
        '................',
        '................',
      ],
      { D: '#3a2214', L: '#ffd898', B: '#d89048' }
    );

    // 6. Winged Koopa badge (8x8)
    makePixelTex(
      'wing-sprite',
      [
        '...WWW..',
        '..WWWW..',
        '.WWWWW..',
        'WWWWWW..',
        'WWWSWW..',
        '.WSSW...',
        '..SS....',
        '........',
      ],
      { W: '#ffffff', S: '#b8d8ff' }
    );
  }

  class A2LevelGameController {
    constructor(options = {}) {
      this.parentId = options.parentId || 'game-canvas';
      this.onTelemetry = options.onTelemetry || null;
      this.onDiagnostic = options.onDiagnostic || null;
      this.onUpstreamEvent = options.onUpstreamEvent || null;
      this.onGameEvent = options.onGameEvent || null;
      this.onSweepUpdate = options.onSweepUpdate || null;

      this.runtime = new root.A2LevelParser.A2LevelRuntime({
        initialRunwayWidth: 12,
        initialGroundY: 2,
        onCommit: (batch) => this._handleCommitBatch(batch),
        onDiagnostic: (diag) => {
          if (this.onDiagnostic) this.onDiagnostic(diag);
        },
        onStateChange: (patch) => this._handleStatePatch(patch),
      });

      this.mockDirector = new root.A2LevelDirector.MockStreamDirector({
        mode: 'standard',
        tokensPerSec: 95,
      });
      this.llmDirector = new root.A2LevelDirector.LLMStreamDirector();
      this.directorKind = 'mock'; // 'mock' | 'llm'

      this.scene = null;
      this.game = null;
      this.pendingBatches = [];
      this.userScrollMultiplier = 1.0;
      this.muted = false;
      this.paused = false;
      this.lastError = '';
      this.measuredTps = 0;
      this.lastTtftMs = 0;

      // Test & stress-benchmark controls
      this.godFlightMode = false;
      this.strictScroll = false;
      this.lockBaseScrollSpeed = false;
      this.overrideScrollSpeed = null; // tiles/s when actively sweeping
      this.totalEmergencyTiles = 0;
      this.recentBeatHistory = []; // rolling beat metrics { tokens, aiTiles, decodeTps, ttftMs, totalMs }

      this.sweep = this._createEmptySweep();

      this._initPhaser();
    }

    _createEmptySweep() {
      return {
        active: false,
        phase: 'idle', // 'idle' | 'warmup' | 'testing' | 'refill' | 'completed' | 'stopped'
        speeds: [2.0, 2.5, 3.0, 3.5, 4.0, 4.5, 5.0],
        stageDurationSec: 15,
        stageIndex: -1,
        phaseElapsedSec: 0,
        currentStage: null,
        results: [],
        summary: null,
        startedAt: 0,
        finishedAt: 0,
      };
    }

    getActiveDirector() {
      return this.directorKind === 'llm' ? this.llmDirector : this.mockDirector;
    }

    setDirectorMode(mode) {
      if (mode === 'llm') {
        this.directorKind = 'llm';
      } else {
        this.directorKind = 'mock';
        this.mockDirector.setMode(mode === 'chaos' ? 'chaos' : 'standard');
      }
      this.lastError = '';
    }

    configureLLM(cfg) {
      this.llmDirector.configure(cfg);
    }

    async probeLLM() {
      const payload = this.runtime.buildNeedMoreTrackPayload();
      const res = await this.llmDirector.probeEndpoint(payload);
      this.measuredTps = res.decodeTps || 0;
      this.lastTtftMs = res.ttftMs || 0;
      return res;
    }

    setScrollMultiplier(mult) {
      this.userScrollMultiplier = Math.max(0.4, Math.min(4.0, Number(mult) || 1.0));
    }

    setGodFlightMode(enabled) {
      const next = !!enabled;
      if (this.godFlightMode === next) return this.godFlightMode;
      this.godFlightMode = next;
      if (this.scene && this.scene.ready && this.scene._applyGodFlightState) {
        this.scene._applyGodFlightState(next, true);
      }
      if (this.onGameEvent) {
        this.onGameEvent({ type: 'godFlightChanged', enabled: next });
      }
      return this.godFlightMode;
    }

    toggleGodFlightMode() {
      return this.setGodFlightMode(!this.godFlightMode);
    }

    setStrictScroll(enabled) {
      this.strictScroll = !!enabled;
      if (this.onGameEvent) {
        this.onGameEvent({ type: 'strictScrollChanged', enabled: this.strictScroll });
      }
      return this.strictScroll;
    }

    setMockTokensPerSec(tps) {
      this.mockDirector.setTokensPerSec(tps);
    }

    triggerStall(ms = 5000) {
      this.mockDirector.triggerStall(ms);
    }

    setMuted(muted) {
      this.muted = !!muted;
      if (this.scene && this.scene.sound) {
        this.scene.sound.mute = this.muted;
      }
    }

    togglePause() {
      if (!this.scene) return false;
      this.paused = !this.paused;
      if (this.paused) {
        this.scene.physics.pause();
        this.scene.tweens.pauseAll();
      } else {
        this.scene.physics.resume();
        this.scene.tweens.resumeAll();
      }
      return this.paused;
    }

    /**
     * Manual live injection from UI debugger: lets testers feed broken JSONL directly into the live game!
     */
    injectRawJsonl(text) {
      if (!text || !text.trim()) return;
      this.runtime.feedChunk(text + '\n');
      this.runtime.flush(true);
    }

    restart(options = {}) {
      if (!options.preserveSweep && this.sweep.active) {
        this.stopScrollSpeedSweep(true);
      }
      this.mockDirector.reset();
      this.llmDirector.reset();
      this.pendingBatches = [];
      this.paused = false;
      this.lastError = '';
      this.totalEmergencyTiles = 0;
      if (!options.preserveSweep) {
        this.overrideScrollSpeed = null;
        this.lockBaseScrollSpeed = false;
        this.recentBeatHistory = [];
      }
      this.runtime.reset(12, 2);
      if (this.scene) {
        this.scene.scene.restart();
      }
    }

    startRun() {
      if (this.scene && this.scene.beginAutoScroll) {
        this.scene.beginAutoScroll();
      }
    }

    /**
     * Automated Multi-Speed Scroll Stress Sweep:
     * Auto-enables God-Flight + Invincible + Strict Constant Scroll, warms up the buffer,
     * then tests each scroll speed sequentially to find the exact maximum sustainable scroll speed.
     */
    startScrollSpeedSweep(options = {}) {
      const speeds = Array.isArray(options.speeds) && options.speeds.length
        ? options.speeds.map((s) => Number(s)).filter((s) => Number.isFinite(s) && s > 0)
        : [2.0, 2.5, 3.0, 3.5, 4.0, 4.5, 5.0];
      const stageDurationSec = Math.max(5, Math.min(60, Number(options.stageDurationSec) || 14));

      this.setGodFlightMode(true);
      this.setStrictScroll(true);
      this.lockBaseScrollSpeed = true;
      this.overrideScrollSpeed = speeds[0];
      this.recentBeatHistory = [];

      this.sweep = {
        active: true,
        phase: 'warmup',
        speeds,
        stageDurationSec,
        stageIndex: 0,
        phaseElapsedSec: 0,
        currentStage: null,
        results: [],
        summary: null,
        startedAt: Date.now(),
        finishedAt: 0,
      };

      if (this.paused) this.togglePause();

      if (this.scene && this.scene.gameOver) {
        this.restart({ preserveSweep: true });
      } else if (this.scene && !this.scene.runActive) {
        this.scene.beginAutoScroll();
      } else if (this.scene && this.scene.ready) {
        this.scene._requestMoreTrackIfNeeded(false);
      }

      this._notifySweepUpdate();
      return this.getSweepSnapshot();
    }

    stopScrollSpeedSweep(aborted = true) {
      if (!this.sweep.active) return this.getSweepSnapshot();
      this.sweep.active = false;
      this.sweep.phase = aborted ? 'stopped' : 'completed';
      this.sweep.finishedAt = Date.now();
      this.sweep.currentStage = null;
      this.overrideScrollSpeed = null;
      this.lockBaseScrollSpeed = false;
      this.sweep.summary = this._computeSweepSummary();
      this._notifySweepUpdate();
      return this.getSweepSnapshot();
    }

    getSweepSnapshot() {
      const s = this.sweep;
      const cs = s.currentStage;
      return {
        active: s.active,
        phase: s.phase,
        speeds: [...s.speeds],
        stageDurationSec: s.stageDurationSec,
        stageIndex: s.stageIndex,
        totalStages: s.speeds.length,
        phaseElapsedSec: Number(s.phaseElapsedSec.toFixed(1)),
        currentSpeed: s.stageIndex >= 0 && s.stageIndex < s.speeds.length ? s.speeds[s.stageIndex] : null,
        currentStage: cs
          ? {
              targetSpeed: cs.targetSpeed,
              elapsedSec: Number(cs.elapsedSec.toFixed(1)),
              durationSec: s.stageDurationSec,
              minBufferTiles: Number(cs.minBufferTiles.toFixed(1)),
              endBufferTiles: Number(cs.endBufferTiles.toFixed(1)),
              emergencyBridges: cs.emergencyBridges,
              starvationSec: Number(cs.starvationSec.toFixed(1)),
              beatsCompleted: cs.beatMetrics.length,
            }
          : null,
        results: s.results.map((r) => Object.assign({}, r)),
        summary: s.summary ? Object.assign({}, s.summary) : null,
      };
    }

    _notifySweepUpdate() {
      if (this.onSweepUpdate) {
        this.onSweepUpdate(this.getSweepSnapshot());
      }
    }

    _onBeatCompleted(info, aiTiles) {
      const rec = {
        tokens: info && info.tokens ? info.tokens : 0,
        aiTiles: Math.max(0, aiTiles || 0),
        decodeTps: info && info.decodeTps ? info.decodeTps : this.measuredTps || 0,
        ttftMs: info && info.ttftMs ? info.ttftMs : this.lastTtftMs || 0,
        totalMs: info && info.totalMs ? info.totalMs : 0,
      };
      this.recentBeatHistory.push(rec);
      if (this.recentBeatHistory.length > 40) this.recentBeatHistory.shift();

      if (this.sweep.active && this.sweep.phase === 'testing' && this.sweep.currentStage) {
        this.sweep.currentStage.beatMetrics.push(rec);
      }
    }

    _recordSweepEmergency(tilesAdded = 6) {
      this.totalEmergencyTiles += tilesAdded;
      if (this.sweep.active && this.sweep.phase === 'testing' && this.sweep.currentStage) {
        this.sweep.currentStage.emergencyBridges++;
        this.sweep.currentStage.emergencyTiles += tilesAdded;
      }
    }

    _beginSweepStage(camRightTile, bufferTiles) {
      const targetSpeed = this.sweep.speeds[this.sweep.stageIndex];
      this.overrideScrollSpeed = targetSpeed;
      this.sweep.phase = 'testing';
      this.sweep.phaseElapsedSec = 0;
      this.sweep.currentStage = {
        targetSpeed,
        elapsedSec: 0,
        startCursorX: this.runtime.cursorX,
        startCamRightX: camRightTile,
        startBufferTiles: bufferTiles,
        minBufferTiles: bufferTiles,
        endBufferTiles: bufferTiles,
        starvationSec: 0,
        emergencyBridges: 0,
        emergencyTiles: 0,
        statsBefore: this.runtime.getStatsSnapshot(),
        beatMetrics: [],
      };
      if (this.scene && this.scene._showBanner) {
        this.scene._showBanner(
          `压测 [${this.sweep.stageIndex + 1}/${this.sweep.speeds.length}] · ${targetSpeed.toFixed(1)} 格/s`,
          '#38f6ff'
        );
      }
      this._notifySweepUpdate();
    }

    _finishSweepStage(camRightTile) {
      const st = this.sweep.currentStage;
      if (!st) return;

      const elapsed = Math.max(0.1, st.elapsedSec);
      const consumedTiles = Math.max(0, camRightTile - st.startCamRightX);
      const aiGeneratedTiles = Math.max(0, this.runtime.cursorX - st.startCursorX - st.emergencyTiles);
      const netBufferDelta = st.endBufferTiles - st.startBufferTiles;
      const genTilesPerSec = aiGeneratedTiles / elapsed;

      const beats = st.beatMetrics;
      const avgDecodeTps = beats.length
        ? Math.round(beats.reduce((a, b) => a + b.decodeTps, 0) / beats.length)
        : Math.round(this.measuredTps || 0);
      const avgTtftMs = beats.length
        ? Math.round(beats.reduce((a, b) => a + b.ttftMs, 0) / beats.length)
        : Math.round(this.lastTtftMs || 0);
      const stageTokens = beats.reduce((a, b) => a + b.tokens, 0);
      const stageBeatTiles = beats.reduce((a, b) => a + b.aiTiles, 0);
      const tokensPerTile = stageBeatTiles > 0 ? Number((stageTokens / stageBeatTiles).toFixed(1)) : 0;

      const qDelta = root.A2LevelParser.A2LevelRuntime.computeQualityDelta(
        st.statsBefore,
        this.runtime.getStatsSnapshot()
      );

      let verdict = 'PASS';
      if (st.emergencyBridges > 0) {
        verdict = 'STARVED';
      } else if (st.minBufferTiles < 5.0 || netBufferDelta < -4.5) {
        verdict = 'MARGINAL';
      }

      this.sweep.results.push({
        targetSpeed: st.targetSpeed,
        durationSec: Number(elapsed.toFixed(1)),
        consumedTiles: Number(consumedTiles.toFixed(1)),
        aiGeneratedTiles: Number(aiGeneratedTiles.toFixed(1)),
        genTilesPerSec: Number(genTilesPerSec.toFixed(2)),
        netBufferDelta: Number(netBufferDelta.toFixed(1)),
        minBufferTiles: Number(st.minBufferTiles.toFixed(1)),
        endBufferTiles: Number(st.endBufferTiles.toFixed(1)),
        starvationSec: Number(st.starvationSec.toFixed(1)),
        emergencyBridges: st.emergencyBridges,
        avgDecodeTps,
        avgTtftMs,
        beatsCompleted: beats.length,
        tokensPerTile,
        jsonParseErrorRate: qDelta.jsonParseErrorRate,
        jsonSyntaxErrorRate: qDelta.jsonSyntaxErrorRate,
        clientRepairRate: qDelta.clientRepairRate,
        clientInterventionRate: qDelta.clientInterventionRate,
        aiOps: qDelta.aiOpsTotal,
        verdict,
      });

      this.sweep.currentStage = null;
      this.sweep.stageIndex++;

      if (this.sweep.stageIndex >= this.sweep.speeds.length) {
        this.stopScrollSpeedSweep(false);
        if (this.scene && this.scene._showBanner) {
          const best = this.sweep.summary && this.sweep.summary.maxSustainableSpeed;
          this.scene._showBanner(
            best ? `压测完成 · 最高稳态 ${best.toFixed(1)} 格/s` : '压测完成 · 查看报告',
            '#34d399'
          );
        }
      } else {
        this.sweep.phase = 'refill';
        this.sweep.phaseElapsedSec = 0;
        this._notifySweepUpdate();
      }
    }

    _tickSweep(dt, camRightTile, bufferTiles) {
      if (!this.sweep.active) return;
      this.sweep.phaseElapsedSec += dt;

      if (this.sweep.phase === 'warmup') {
        // Wait until first beat builds at least 15 tiles of buffer (cap 35s for cold LLM)
        if (bufferTiles >= 15 || this.sweep.phaseElapsedSec >= 35) {
          this._beginSweepStage(camRightTile, bufferTiles);
        }
        return;
      }

      if (this.sweep.phase === 'refill') {
        // Refill buffer to >= 15 tiles between stages so each speed test starts cleanly (cap 14s)
        if (bufferTiles >= 15 || this.sweep.phaseElapsedSec >= 14) {
          this._beginSweepStage(camRightTile, bufferTiles);
        }
        return;
      }

      if (this.sweep.phase === 'testing' && this.sweep.currentStage) {
        const st = this.sweep.currentStage;
        st.elapsedSec += dt;
        st.minBufferTiles = Math.min(st.minBufferTiles, bufferTiles);
        st.endBufferTiles = bufferTiles;
        if (bufferTiles < ELASTIC_WATERMARK) {
          st.starvationSec += dt;
        }
        if (st.elapsedSec >= this.sweep.stageDurationSec) {
          this._finishSweepStage(camRightTile);
        }
      }
    }

    _computeSweepSummary() {
      const results = this.sweep.results;
      const passStages = results.filter((r) => r.verdict === 'PASS');
      const zeroFallbackStages = results.filter((r) => r.emergencyBridges === 0);
      const maxSustainableSpeed = passStages.length
        ? Math.max(...passStages.map((r) => r.targetSpeed))
        : 0;
      const maxZeroFallbackSpeed = zeroFallbackStages.length
        ? Math.max(...zeroFallbackStages.map((r) => r.targetSpeed))
        : 0;

      const validBeats = this.recentBeatHistory.filter((b) => b.aiTiles > 0 && b.tokens > 0);
      const totalTokens = validBeats.reduce((a, b) => a + b.tokens, 0);
      const totalTiles = validBeats.reduce((a, b) => a + b.aiTiles, 0);
      const avgTokPerTile = totalTiles > 0 ? Number((totalTokens / totalTiles).toFixed(2)) : 14.5;

      const tpsSamples = validBeats.length
        ? validBeats.map((b) => b.decodeTps)
        : results.map((r) => r.avgDecodeTps).filter((v) => v > 0);
      const avgDecodeTps = tpsSamples.length
        ? Math.round(tpsSamples.reduce((a, b) => a + b, 0) / tpsSamples.length)
        : Math.round(this.measuredTps || 0);

      const ttftSamples = validBeats.length
        ? validBeats.map((b) => b.ttftMs).filter((v) => v > 0)
        : results.map((r) => r.avgTtftMs).filter((v) => v > 0);
      const avgTtftMs = ttftSamples.length
        ? Math.round(ttftSamples.reduce((a, b) => a + b, 0) / ttftSamples.length)
        : Math.round(this.lastTtftMs || 0);

      // Theoretical ceiling accounts for both pure decode rate and per-beat TTFT overhead (~25 tiles/beat)
      const pureDecodeCeiling = avgTokPerTile > 0 ? Number((avgDecodeTps / avgTokPerTile).toFixed(2)) : 0;
      const avgBeatTiles = validBeats.length ? totalTiles / validBeats.length : 25;
      const avgBeatTokens = validBeats.length ? totalTokens / validBeats.length : avgBeatTiles * avgTokPerTile;
      const effectiveBeatSec = (avgTtftMs / 1000) + (avgDecodeTps > 0 ? avgBeatTokens / avgDecodeTps : 0);
      const effectiveCeiling = effectiveBeatSec > 0 ? Number((avgBeatTiles / effectiveBeatSec).toFixed(2)) : 0;

      return {
        maxSustainableSpeed,
        maxZeroFallbackSpeed,
        avgDecodeTps,
        avgTtftMs,
        avgTokPerTile,
        pureDecodeCeiling,
        effectiveCeiling,
        overallQuality: this.runtime.getQualityMetrics(5),
      };
    }

    _handleCommitBatch(batch) {
      if (this.scene && this.scene.ready) {
        this.scene.spawnBatch(batch);
      } else {
        this.pendingBatches.push(batch);
      }
    }

    _handleStatePatch(patch) {
      if (this.scene && this.scene.ready) {
        this.scene.applyStatePatch(patch);
      }
    }

    _initPhaser() {
      const controller = this;

      class A2LevelScene extends Phaser.Scene {
        constructor() {
          super({ key: 'A2LevelScene' });
        }

        preload() {
          // Entities
          this.load.spritesheet('mario', 'assets/entities/mario.png', { frameWidth: 18, frameHeight: 16 });
          this.load.spritesheet('mario-grown', 'assets/entities/mario-grown.png', { frameWidth: 18, frameHeight: 32 });
          this.load.spritesheet('mario-fire', 'assets/entities/mario-fire.png', { frameWidth: 18, frameHeight: 32 });
          this.load.spritesheet('goomba-overworld', 'assets/entities/overworld/goomba.png', { frameWidth: 16, frameHeight: 16 });
          this.load.spritesheet('goomba-underground', 'assets/entities/underground/goomba.png', { frameWidth: 16, frameHeight: 16 });
          this.load.spritesheet('koopa', 'assets/entities/koopa.png', { frameWidth: 16, frameHeight: 24 });
          this.load.spritesheet('shell', 'assets/entities/shell.png', { frameWidth: 16, frameHeight: 15 });
          this.load.spritesheet('fireball', 'assets/entities/fireball.png', { frameWidth: 8, frameHeight: 8 });
          this.load.spritesheet('fireball-explosion', 'assets/entities/fireball-explosion.png', { frameWidth: 16, frameHeight: 16 });

          // Blocks & ground (both themes loaded so live mid-run theme switches work seamlessly)
          this.load.image('floor-overworld', 'assets/scenery/overworld/floorbricks.png');
          this.load.image('floor-underground', 'assets/scenery/underground/floorbricks.png');
          this.load.image('block-overworld', 'assets/blocks/overworld/block.png');
          this.load.image('block-underground', 'assets/blocks/underground/block.png');
          this.load.image('empty-overworld', 'assets/blocks/overworld/emptyBlock.png');
          this.load.image('empty-underground', 'assets/blocks/underground/emptyBlock.png');
          this.load.image('immovable-overworld', 'assets/blocks/overworld/immovableBlock.png');
          this.load.image('immovable-underground', 'assets/blocks/underground/immovableBlock.png');
          this.load.spritesheet('mystery-overworld', 'assets/blocks/overworld/misteryBlock.png', { frameWidth: 16, frameHeight: 16 });
          this.load.spritesheet('mystery-underground', 'assets/blocks/underground/misteryBlock.png', { frameWidth: 16, frameHeight: 16 });
          this.load.spritesheet('debris-overworld', 'assets/blocks/overworld/brick-debris.png', { frameWidth: 8, frameHeight: 8 });
          this.load.spritesheet('debris-underground', 'assets/blocks/underground/brick-debris.png', { frameWidth: 8, frameHeight: 8 });

          // Pipes & scenery
          this.load.image('pipe-small', 'assets/scenery/vertical-small-tube.png');
          this.load.image('pipe-medium', 'assets/scenery/vertical-medium-tube.png');
          this.load.image('pipe-large', 'assets/scenery/vertical-large-tube.png.png');
          this.load.image('cloud1', 'assets/scenery/overworld/cloud1.png');
          this.load.image('cloud2', 'assets/scenery/overworld/cloud2.png');
          this.load.image('bush1', 'assets/scenery/overworld/bush1.png');
          this.load.image('bush2', 'assets/scenery/overworld/bush2.png');
          this.load.image('mountain1', 'assets/scenery/overworld/mountain1.png');
          this.load.image('mountain2', 'assets/scenery/overworld/mountain2.png');

          // Collectibles
          this.load.spritesheet('coin-pop', 'assets/collectibles/coin.png', { frameWidth: 16, frameHeight: 16 });
          this.load.spritesheet('ground-coin', 'assets/collectibles/underground/ground-coin.png', { frameWidth: 10, frameHeight: 14 });
          this.load.spritesheet('fire-flower', 'assets/collectibles/overworld/fire-flower.png', { frameWidth: 16, frameHeight: 16 });
          this.load.image('super-mushroom', 'assets/collectibles/super-mushroom.png');
          this.load.image('live-mushroom', 'assets/collectibles/live-mushroom.png');

          // Audio
          this.load.audio('overworld-music', 'assets/sound/music/overworld/theme.mp3');
          this.load.audio('underground-music', 'assets/sound/music/underground/theme.mp3');
          this.load.audio('gameover-music', 'assets/sound/music/gameover.mp3');
          this.load.audio('jumpsound', 'assets/sound/effects/jump.mp3');
          this.load.audio('coin-sfx', 'assets/sound/effects/coin.mp3');
          this.load.audio('powerup-appears', 'assets/sound/effects/powerup-appears.mp3');
          this.load.audio('consume-powerup', 'assets/sound/effects/consume-powerup.mp3');
          this.load.audio('powerdown', 'assets/sound/effects/powerdown.mp3');
          this.load.audio('goomba-stomp', 'assets/sound/effects/goomba-stomp.wav');
          this.load.audio('fireball-sfx', 'assets/sound/effects/fireball.mp3');
          this.load.audio('kick', 'assets/sound/effects/kick.mp3');
          this.load.audio('block-bump', 'assets/sound/effects/block-bump.wav');
          this.load.audio('break-block', 'assets/sound/effects/break-block.wav');
        }

        create() {
          controller.scene = this;
          this.ready = false;

          generateProceduralPixelTextures(this);
          this._createAnimations();
          this._initSounds();

          // Unlimited right world bounds for infinite streaming!
          this.physics.world.setBounds(0, -TILE * 4, 1e8, VIEW_H + TILE * 8);
          this.cameras.main.setBounds(0, 0, 1e8, VIEW_H);
          this.cameras.main.setBackgroundColor(0x6b8cff);

          // Game state
          this.currentTheme = 'overworld';
          this.runActive = false;
          this.gameOver = false;
          this.score = 0;
          this.coins = 0;
          this.lives = 3;
          this.playerState = 0; // 0=small, 1=big, 2=fire
          this.invulnerableUntil = 0;
          this.fireCooldownUntil = 0;
          this.coyoteUntil = 0;
          this.jumpBufferUntil = 0;
          this.jumpHeld = false;
          this.recentHits = 0;
          this.baseScrollSpeed = 2.5;
          this.effectiveScrollSpeed = 2.5;
          this.scrollStatus = 'READY';
          this.elapsedTime = 0;
          this.lastGcTime = 0;
          this.lastTelemetryTime = 0;
          this.lastNeedRequestTime = 0;
          this.flushIdleTimer = null;

          // Dynamic physics groups (Group-level colliders so newly streamed objects collide automatically!)
          this.solidGroup = this.physics.add.staticGroup();
          this.brickGroup = this.physics.add.staticGroup();
          this.mysteryGroup = this.physics.add.staticGroup();
          this.oneWayGroup = this.physics.add.staticGroup();
          this.crumbleGroup = this.physics.add.staticGroup();
          this.movingGroup = this.physics.add.group({ allowGravity: false, immovable: true });
          this.springGroup = this.physics.add.staticGroup();
          this.coinGroup = this.physics.add.staticGroup();
          this.enemyGroup = this.physics.add.group();
          this.shellGroup = this.physics.add.group();
          this.hazardGroup = this.physics.add.group({ allowGravity: false, immovable: true });
          this.powerupGroup = this.physics.add.group();
          this.fireballGroup = this.physics.add.group();

          // Custom update trackers
          this.movingPlatforms = [];
          this.piranhas = [];
          this.paratroopas = [];
          this.firebars = [];
          this.decorSprites = [];
          this.fixBadges = [];

          // Background Void Frontier Overlay (rendered dynamically at cursorX)
          this.frontierGraphics = this.add.graphics().setDepth(9);
          this.frontierLabel = this.add
            .text(0, 26, '⚡ AI FRONTIER', {
              fontFamily: 'monospace',
              fontSize: '13px',
              fontStyle: 'bold',
              color: '#38f6ff',
              backgroundColor: 'rgba(10,16,32,0.82)',
              padding: { x: 6, y: 3 },
            })
            .setDepth(10);

          // In-canvas retro HUD (fixed to camera)
          this._createCanvasHUD();

          // Create starting safe runway [0..12) at y=2 — beyond x=12 is pure void until streaming begins!
          this._spawnGround(0, 12, 2, 'overworld', false, false);
          this._spawnStartScenery();

          // Create Mario on the runway
          this._createPlayer();

          // Register Group-level collisions ONCE
          this._setupCollisions();

          // Keyboard controls (both Arrows and WASD + Space + Q/X/Shift)
          this.cursors = this.input.keyboard.createCursorKeys();
          this.keys = this.input.keyboard.addKeys({
            left: Phaser.Input.Keyboard.KeyCodes.A,
            right: Phaser.Input.Keyboard.KeyCodes.D,
            up: Phaser.Input.Keyboard.KeyCodes.W,
            down: Phaser.Input.Keyboard.KeyCodes.S,
            space: Phaser.Input.Keyboard.KeyCodes.SPACE,
            fireQ: Phaser.Input.Keyboard.KeyCodes.Q,
            fireX: Phaser.Input.Keyboard.KeyCodes.X,
            fireJ: Phaser.Input.Keyboard.KeyCodes.J,
            shift: Phaser.Input.Keyboard.KeyCodes.SHIFT,
            restart: Phaser.Input.Keyboard.KeyCodes.R,
            godMode: Phaser.Input.Keyboard.KeyCodes.G,
          });

          // Press Space / Right / D / W to launch the live streaming run!
          this.ready = true;
          if (controller.godFlightMode) {
            this._applyGodFlightState(true, false);
          }

          // Drain any queued batches
          while (controller.pendingBatches.length > 0) {
            this.spawnBatch(controller.pendingBatches.shift());
          }
          this._drawFrontierOverlay();

          if (controller.sweep.active) {
            this.beginAutoScroll();
          }
        }

        _createAnimations() {
          const safeAnim = (cfg) => {
            if (!this.anims.exists(cfg.key)) this.anims.create(cfg);
          };

          // Mario small / big / fire
          safeAnim({ key: 'mario-idle', frames: [{ key: 'mario', frame: 0 }] });
          safeAnim({ key: 'mario-run', frames: this.anims.generateFrameNumbers('mario', { start: 1, end: 3 }), frameRate: 12, repeat: -1 });
          safeAnim({ key: 'mario-hurt', frames: [{ key: 'mario', frame: 4 }] });
          safeAnim({ key: 'mario-jump', frames: [{ key: 'mario', frame: 5 }] });

          safeAnim({ key: 'big-idle', frames: [{ key: 'mario-grown', frame: 0 }] });
          safeAnim({ key: 'big-run', frames: this.anims.generateFrameNumbers('mario-grown', { start: 1, end: 3 }), frameRate: 12, repeat: -1 });
          safeAnim({ key: 'big-jump', frames: [{ key: 'mario-grown', frame: 5 }] });

          safeAnim({ key: 'fire-idle', frames: [{ key: 'mario-fire', frame: 0 }] });
          safeAnim({ key: 'fire-run', frames: this.anims.generateFrameNumbers('mario-fire', { start: 1, end: 3 }), frameRate: 12, repeat: -1 });
          safeAnim({ key: 'fire-jump', frames: [{ key: 'mario-fire', frame: 5 }] });

          // Enemies
          safeAnim({ key: 'goomba-overworld-walk', frames: this.anims.generateFrameNumbers('goomba-overworld', { start: 0, end: 1 }), frameRate: 7, repeat: -1 });
          safeAnim({ key: 'goomba-overworld-squashed', frames: [{ key: 'goomba-overworld', frame: 2 }] });
          safeAnim({ key: 'goomba-underground-walk', frames: this.anims.generateFrameNumbers('goomba-underground', { start: 0, end: 1 }), frameRate: 7, repeat: -1 });
          safeAnim({ key: 'goomba-underground-squashed', frames: [{ key: 'goomba-underground', frame: 2 }] });
          safeAnim({ key: 'koopa-walk', frames: this.anims.generateFrameNumbers('koopa', { start: 0, end: 1 }), frameRate: 7, repeat: -1 });
          safeAnim({ key: 'shell-spin', frames: this.anims.generateFrameNumbers('shell', { start: 0, end: 1 }), frameRate: 12, repeat: -1 });
          safeAnim({ key: 'piranha-bite', frames: [{ key: 'piranha-open' }, { key: 'piranha-closed' }], frameRate: 4, repeat: -1 });

          // Blocks & collectibles
          safeAnim({ key: 'mystery-overworld-idle', frames: this.anims.generateFrameNumbers('mystery-overworld', { start: 0, end: 2 }), frameRate: 5, repeat: -1 });
          safeAnim({ key: 'mystery-underground-idle', frames: this.anims.generateFrameNumbers('mystery-underground', { start: 0, end: 2 }), frameRate: 5, repeat: -1 });
          safeAnim({ key: 'ground-coin-spin', frames: this.anims.generateFrameNumbers('ground-coin', { start: 0, end: 2 }), frameRate: 6, repeat: -1 });
          safeAnim({ key: 'coin-pop-spin', frames: this.anims.generateFrameNumbers('coin-pop', { start: 0, end: 3 }), frameRate: 14, repeat: -1 });
          safeAnim({ key: 'fire-flower-idle', frames: this.anims.generateFrameNumbers('fire-flower', { start: 0, end: 3 }), frameRate: 10, repeat: -1 });
          safeAnim({ key: 'fireball-spin', frames: this.anims.generateFrameNumbers('fireball', { start: 0, end: 3 }), frameRate: 14, repeat: -1 });
          safeAnim({ key: 'fireball-boom', frames: this.anims.generateFrameNumbers('fireball-explosion', { start: 0, end: 2 }), frameRate: 18, repeat: 0 });
        }

        _initSounds() {
          const safeAdd = (key, vol) =>
            this.cache.audio.exists(key) ? this.sound.add(key, { volume: vol }) : null;
          this.sfx = {
            jump: safeAdd('jumpsound', 0.14),
            coin: safeAdd('coin-sfx', 0.18),
            powerupAppears: safeAdd('powerup-appears', 0.2),
            consume: safeAdd('consume-powerup', 0.22),
            powerdown: safeAdd('powerdown', 0.25),
            stomp: safeAdd('goomba-stomp', 0.45),
            fireball: safeAdd('fireball-sfx', 0.22),
            kick: safeAdd('kick', 0.24),
            bump: safeAdd('block-bump', 0.25),
            breakBlock: safeAdd('break-block', 0.35),
            gameover: safeAdd('gameover-music', 0.25),
          };
          this.bgmOverworld = safeAdd('overworld-music', 0.12);
          this.bgmUnderground = safeAdd('underground-music', 0.12);
          this.sound.mute = controller.muted;
        }

        _playSfx(name) {
          if (this.sfx && this.sfx[name]) {
            try {
              this.sfx[name].play();
            } catch (_e) {}
          }
        }

        _syncBgm() {
          if (this.gameOver || !this.runActive) return;
          if (this.currentTheme === 'underground') {
            if (this.bgmOverworld && this.bgmOverworld.isPlaying) this.bgmOverworld.stop();
            if (this.bgmUnderground && !this.bgmUnderground.isPlaying) {
              try { this.bgmUnderground.play({ loop: true }); } catch (_e) {}
            }
          } else {
            if (this.bgmUnderground && this.bgmUnderground.isPlaying) this.bgmUnderground.stop();
            if (this.bgmOverworld && !this.bgmOverworld.isPlaying) {
              try { this.bgmOverworld.play({ loop: true }); } catch (_e) {}
            }
          }
        }

        _createCanvasHUD() {
          const style = {
            fontFamily: '"Courier New", monospace',
            fontSize: '16px',
            fontStyle: 'bold',
            color: '#ffffff',
            stroke: '#101428',
            strokeThickness: 4,
          };
          this.hudScore = this.add.text(16, 12, 'SCORE 000000', style).setScrollFactor(0).setDepth(20);
          this.hudCoins = this.add.text(220, 12, 'COINS 00', style).setScrollFactor(0).setDepth(20);
          this.hudDist = this.add.text(370, 12, 'DIST 000m', style).setScrollFactor(0).setDepth(20);
          this.hudStatus = this.add
            .text(VIEW_W - 16, 12, 'VOID AHEAD · READY', {
              ...style,
              fontSize: '14px',
              color: '#5ef2ff',
            })
            .setOrigin(1, 0)
            .setScrollFactor(0)
            .setDepth(20);

          this.hudGodBadge = this.add
            .text(16, 36, '🛸 GOD FLIGHT · INVINCIBLE (G)', {
              fontFamily: '"Courier New", monospace',
              fontSize: '12px',
              fontStyle: 'bold',
              color: '#06131f',
              backgroundColor: '#5ef2ff',
              padding: { x: 8, y: 3 },
            })
            .setScrollFactor(0)
            .setDepth(21)
            .setVisible(false);

          this.hudSweepBanner = this.add
            .text(VIEW_W / 2, 36, '', {
              fontFamily: '"Courier New", monospace',
              fontSize: '13px',
              fontStyle: 'bold',
              color: '#fde68a',
              backgroundColor: 'rgba(15, 23, 42, 0.88)',
              padding: { x: 10, y: 3 },
            })
            .setOrigin(0.5, 0)
            .setScrollFactor(0)
            .setDepth(21)
            .setVisible(false);

          this.bannerText = this.add
            .text(VIEW_W / 2, 76, '', {
              fontFamily: '"Courier New", monospace',
              fontSize: '26px',
              fontStyle: 'bold',
              color: '#ffe048',
              stroke: '#101428',
              strokeThickness: 6,
            })
            .setOrigin(0.5)
            .setScrollFactor(0)
            .setDepth(22)
            .setAlpha(0);

          this.startPrompt = this.add
            .text(
              VIEW_W / 2,
              VIEW_H / 2 - 44,
              '前方本无路 · AI 实时流式造路\n按 [空格 / → / D] 或点击开始卷轴推进',
              {
                fontFamily: 'system-ui, -apple-system, sans-serif',
                fontSize: '22px',
                fontStyle: 'bold',
                color: '#ffffff',
                backgroundColor: 'rgba(12, 18, 36, 0.84)',
                padding: { x: 20, y: 14 },
                align: 'center',
              }
            )
            .setOrigin(0.5)
            .setScrollFactor(0)
            .setDepth(25)
            .setInteractive({ useHandCursor: true })
            .on('pointerdown', () => this.beginAutoScroll());

          this.gameOverOverlay = this.add.container(0, 0).setScrollFactor(0).setDepth(30).setVisible(false);
          const bg = this.add.rectangle(VIEW_W / 2, VIEW_H / 2, VIEW_W, VIEW_H, 0x080c18, 0.72);
          this.gameOverTitle = this.add
            .text(VIEW_W / 2, VIEW_H / 2 - 48, 'GAME OVER', {
              fontFamily: '"Courier New", monospace',
              fontSize: '42px',
              fontStyle: 'bold',
              color: '#ff5252',
              stroke: '#000000',
              strokeThickness: 6,
            })
            .setOrigin(0.5);
          this.gameOverReason = this.add
            .text(VIEW_W / 2, VIEW_H / 2 + 4, '', {
              fontFamily: 'system-ui, sans-serif',
              fontSize: '18px',
              color: '#e2e8f0',
            })
            .setOrigin(0.5);
          const retryBtn = this.add
            .text(VIEW_W / 2, VIEW_H / 2 + 64, '↻ 再来一局 (R)', {
              fontFamily: 'system-ui, sans-serif',
              fontSize: '20px',
              fontStyle: 'bold',
              color: '#0f172a',
              backgroundColor: '#38f6ff',
              padding: { x: 20, y: 10 },
            })
            .setOrigin(0.5)
            .setInteractive({ useHandCursor: true })
            .on('pointerdown', () => controller.restart());
          this.gameOverOverlay.add([bg, this.gameOverTitle, this.gameOverReason, retryBtn]);
        }

        _showBanner(text, color = '#ffe048') {
          if (!text) return;
          this.bannerText.setText(text).setColor(color).setAlpha(1).setScale(0.8);
          this.tweens.killTweensOf(this.bannerText);
          this.tweens.add({
            targets: this.bannerText,
            scale: 1.05,
            duration: 200,
            ease: 'Back.easeOut',
            onComplete: () => {
              this.tweens.add({
                targets: this.bannerText,
                alpha: 0,
                delay: 1300,
                duration: 450,
              });
            },
          });
        }

        _spawnStartScenery() {
          this.decorSprites.push(
            this.add.image(gridX(1.5), gridY(2), 'mountain1').setOrigin(0, 1).setScale(2.5).setDepth(0),
            this.add.image(gridX(7.5), gridY(2), 'bush1').setOrigin(0, 1).setScale(2.3).setDepth(0),
            this.add.image(gridX(3), gridY(9.6), 'cloud1').setOrigin(0, 0).setScale(0.6).setDepth(0),
            this.add.image(gridX(9.5), gridY(10.2), 'cloud2').setOrigin(0, 0).setScale(0.6).setDepth(0)
          );
        }

        _createPlayer() {
          this.player = this.physics.add
            .sprite(gridX(4), gridY(2) - 2, 'mario')
            .setOrigin(0.5, 1)
            .setScale(SCALE)
            .setDepth(6);
          this.player.body.setSize(12, 15).setOffset(3, 1);
          this.player.setMaxVelocity(RUN_SPEED * 1.15, 1250);
          this.player.facing = 1;
          this.player.anims.play('mario-idle');

          // God-Flight invincible aura & wing visuals (hidden in normal play)
          this.godAura = this.add.graphics().setDepth(5).setVisible(false);
          this.godWing = this.add.image(this.player.x - 14, this.player.y - 26, 'wing-sprite')
            .setScale(SCALE)
            .setDepth(7)
            .setVisible(false);
        }

        _applyGodFlightState(enabled, showBanner = true) {
          if (!this.player || !this.player.body) return;
          if (enabled) {
            this.player.body.setAllowGravity(false);
            this.player.setVelocity(0, 0);
            this.player.setMaxVelocity(RUN_SPEED * 2.6, RUN_SPEED * 2.0);
            if (this.godAura) this.godAura.setVisible(true);
            if (this.godWing) this.godWing.setVisible(true);
            if (this.hudGodBadge) this.hudGodBadge.setVisible(true);
            if (showBanner && !controller.sweep.active) {
              this._showBanner('🛸 飞行 + 无敌测试模式已开启', '#5ef2ff');
            }
          } else {
            this.player.body.setAllowGravity(true);
            this.player.setMaxVelocity(RUN_SPEED * 1.15, 1250);
            this.player.clearTint();
            if (this.godAura) {
              this.godAura.clear();
              this.godAura.setVisible(false);
            }
            if (this.godWing) this.godWing.setVisible(false);
            if (this.hudGodBadge) this.hudGodBadge.setVisible(false);
            if (showBanner) {
              this._showBanner('恢复正常物理模式', '#cbd5e1');
            }
          }
        }

        _updatePlayerHitbox() {
          if (this.playerState === 0) {
            this.player.setTexture('mario');
            this.player.body.setSize(12, 15).setOffset(3, 1);
          } else if (this.playerState === 1) {
            this.player.setTexture('mario-grown');
            this.player.body.setSize(12, 29).setOffset(3, 3);
          } else {
            this.player.setTexture('mario-fire');
            this.player.body.setSize(12, 29).setOffset(3, 3);
          }
        }

        _setupCollisions() {
          const allowNormalCollision = () => !controller.godFlightMode;

          // Player vs Terrain (pass-through when God-Flight test mode is active)
          this.physics.add.collider(this.player, this.solidGroup, null, allowNormalCollision);
          this.physics.add.collider(this.player, this.brickGroup, (p, b) => this._onHitBrick(p, b), allowNormalCollision);
          this.physics.add.collider(this.player, this.mysteryGroup, (p, m) => this._onHitMystery(p, m), allowNormalCollision);
          this.physics.add.collider(this.player, this.oneWayGroup, null, allowNormalCollision);
          this.physics.add.collider(this.player, this.crumbleGroup, (p, c) => this._onStepCrumble(p, c), allowNormalCollision);
          this.physics.add.collider(this.player, this.movingGroup, (p, m) => this._onRideMoving(p, m), allowNormalCollision);
          this.physics.add.collider(this.player, this.springGroup, (p, s) => this._onTouchSpring(p, s), allowNormalCollision);

          // Player vs Collectibles / Powerups / Enemies / Hazards
          this.physics.add.overlap(this.player, this.coinGroup, (p, c) => this._onCollectCoin(c));
          this.physics.add.overlap(this.player, this.powerupGroup, (p, item) => this._onCollectPowerup(item));
          this.physics.add.overlap(this.player, this.enemyGroup, (p, e) => this._onPlayerEnemyOverlap(p, e), allowNormalCollision);
          this.physics.add.overlap(this.player, this.shellGroup, (p, s) => this._onPlayerShellOverlap(p, s), allowNormalCollision);
          this.physics.add.overlap(this.player, this.hazardGroup, (p, h) => this._onPlayerHazard(h), allowNormalCollision);

          // Enemies & Powerups vs Terrain
          const worldSolids = [this.solidGroup, this.brickGroup, this.mysteryGroup, this.oneWayGroup, this.crumbleGroup];
          for (const g of worldSolids) {
            this.physics.add.collider(this.enemyGroup, g, (e, tile) => this._onEnemyWorldCollide(e, tile));
            this.physics.add.collider(this.shellGroup, g, (s) => this._onShellWorldCollide(s));
            this.physics.add.collider(this.powerupGroup, g);
            this.physics.add.collider(this.fireballGroup, g, (fb) => this._onFireballBounce(fb));
          }

          // Shells & Fireballs vs Enemies
          this.physics.add.overlap(this.shellGroup, this.enemyGroup, (shell, enemy) => this._onShellHitEnemy(shell, enemy));
          this.physics.add.overlap(this.fireballGroup, this.enemyGroup, (fb, enemy) => this._onFireballHitEnemy(fb, enemy));
          this.physics.add.collider(this.enemyGroup, this.enemyGroup);
        }

        beginAutoScroll() {
          if (this.runActive || this.gameOver) return;
          this.runActive = true;
          this.startPrompt.setVisible(false);
          this._syncBgm();
          this._showBanner(
            controller.sweep.active ? '🏁 启动多档卷轴压测 · 预热缓冲中...' : 'STREAMING WORLD...',
            '#38f6ff'
          );
          this._requestMoreTrackIfNeeded(true);
          if (controller.onGameEvent) controller.onGameEvent({ type: 'started' });
        }

        applyStatePatch(patch) {
          if (patch.theme && patch.theme !== this.currentTheme) {
            this.currentTheme = patch.theme;
            this.cameras.main.setBackgroundColor(patch.theme === 'underground' ? 0x0b0f1e : 0x6b8cff);
            this._syncBgm();
          }
          if (patch.scrollSpeed !== undefined && !controller.lockBaseScrollSpeed) {
            this.baseScrollSpeed = patch.scrollSpeed;
          }
          if (patch.banner && !controller.sweep.active) {
            this._showBanner(patch.banner);
          }
        }

        // ---------------------------------------------------------------------
        // Streaming Entity Instantiators (17 A2Level Morphemes)
        // ---------------------------------------------------------------------

        spawnBatch(batch) {
          if (!batch || !batch.entities) return;
          for (const ent of batch.entities) {
            this._spawnEntity(ent);
          }
          this._drawFrontierOverlay();
        }

        _syncBody(target) {
          if (!target || !target.body) return;
          if (typeof target.refreshBody === 'function') {
            target.refreshBody();
          } else if (typeof target.body.updateFromGameObject === 'function') {
            target.body.updateFromGameObject();
          }
        }

        _animateMaterialize(target, isSynthetic = false, badgeX = null, badgeY = null) {
          if (!target) return;
          const origY = target.y;
          target.y = origY - 22;
          target.alpha = 0.25;
          this.tweens.add({
            targets: target,
            y: origY,
            alpha: 1,
            duration: 220,
            ease: 'Back.easeOut',
            onComplete: () => {
              if (target.active && target.body && target.body.isStatic) {
                this._syncBody(target);
              }
            },
          });
          if (isSynthetic) {
            target.setTint(0x88f7ff);
            if (badgeX !== null && badgeY !== null) {
              const badge = this.add
                .text(badgeX, badgeY, 'AI FIX', {
                  fontFamily: 'monospace',
                  fontSize: '10px',
                  fontStyle: 'bold',
                  color: '#06131f',
                  backgroundColor: '#38f6ff',
                  padding: { x: 3, y: 1 },
                })
                .setOrigin(0.5, 1)
                .setDepth(11);
              this.fixBadges.push(badge);
            }
          }
        }

        _spawnEntity(ent) {
          const theme = ent.theme || this.currentTheme;
          switch (ent.kind) {
            case 'ground':
              this._spawnGround(ent.x, ent.w, ent.y, theme, true, !!ent.synthetic, !!ent.emergency);
              break;
            case 'gap':
              // Empty abyss; nothing solid to spawn
              break;
            case 'bridge':
              this._spawnBridge(ent.x, ent.w, ent.y, !!ent.synthetic);
              break;
            case 'platform':
              this._spawnPlatform(ent.x, ent.y, ent.w, ent.oneWay !== false, theme, !!ent.synthetic);
              break;
            case 'bricks':
              this._spawnBricks(ent.tiles || Array.from({ length: ent.w }, (_, i) => ent.x + i), ent.y, theme);
              break;
            case 'stairs':
              this._spawnStairs(ent.x, ent.baseY, ent.h, ent.dir, theme);
              break;
            case 'pipe':
              this._spawnPipe(ent.x, ent.baseY, ent.h, !!ent.synthetic);
              break;
            case 'goomba':
              this._spawnGoomba(ent.x, ent.y, ent.dir, ent.edgeTurn, theme);
              break;
            case 'koopa':
              this._spawnKoopa(ent.x, ent.y, ent.dir, ent.edgeTurn);
              break;
            case 'piranha':
              this._spawnPiranha(ent.x, ent.y, ent.period, ent.phase);
              break;
            case 'paratroopa':
              this._spawnParatroopa(ent.x, ent.y, ent.axis, ent.amp, ent.period);
              break;
            case 'mystery':
              this._spawnMystery(ent.x, ent.y, ent.drop, theme);
              break;
            case 'coin_line':
            case 'coin_arc':
              this._spawnCoins(ent.points || []);
              break;
            case 'moving_platform':
              this._spawnMovingPlatform(ent);
              break;
            case 'crumble_bridge':
              this._spawnCrumbleBridge(ent);
              break;
            case 'spring':
              this._spawnSpring(ent.x, ent.y, ent.power, !!ent.synthetic);
              break;
            case 'firebar':
              this._spawnFirebar(ent);
              break;
          }
        }

        _spawnGround(x, w, y, theme, animate = true, synthetic = false, emergency = false) {
          const tex = theme === 'underground' ? 'floor-underground' : 'floor-overworld';
          const px = gridX(x);
          const py = gridY(y);
          const pw = w * TILE;
          const ph = y * TILE;

          // Visual tileSprite
          const visual = this.add
            .tileSprite(px, py, pw / SCALE, ph / SCALE, tex)
            .setOrigin(0, 0)
            .setScale(SCALE)
            .setDepth(3);
          this.decorSprites.push(visual);

          // Static physics body matching exact ground rect
          const collider = this.add.rectangle(px + pw / 2, py + ph / 2, pw, ph, 0x000000, 0);
          this.solidGroup.add(collider);
          this._syncBody(collider);

          if (animate) {
            this._animateMaterialize(
              visual,
              synthetic,
              synthetic ? px + pw / 2 : null,
              synthetic ? py - 4 : null
            );
            if (emergency) {
              visual.setTint(0xffb74d);
              this._showBanner('⚡ EMERGENCY BRIDGE!', '#ffb74d');
            }
          }

          // Occasional subtle scenery props on overworld ground
          if (theme === 'overworld' && w >= 5 && x >= 12) {
            if (Math.random() < 0.6) {
              const cloud = this.add
                .image(px + Math.random() * pw, gridY(9.5 + Math.random() * 1.5), Math.random() < 0.5 ? 'cloud1' : 'cloud2')
                .setOrigin(0, 0)
                .setScale(0.55)
                .setDepth(0);
              this.decorSprites.push(cloud);
            }
            if (Math.random() < 0.55) {
              const prop = this.add
                .image(px + TILE, py, Math.random() < 0.5 ? 'bush1' : 'bush2')
                .setOrigin(0, 1)
                .setScale(2.2)
                .setDepth(0);
              this.decorSprites.push(prop);
            }
          }
        }

        _spawnBridge(x, w, y, synthetic) {
          for (let i = 0; i < w; i++) {
            const sp = this.oneWayGroup
              .create(gridX(x + i) + TILE / 2, gridY(y) + TILE / 2, 'bridge-tile')
              .setScale(SCALE)
              .setDepth(3);
            sp.refreshBody();
            sp.body.setSize(TILE, TILE * 0.45);
            sp.body.setOffset(0, 0);
            sp.body.checkCollision.down = false;
            sp.body.checkCollision.left = false;
            sp.body.checkCollision.right = false;
            this._animateMaterialize(sp, synthetic, i === Math.floor(w / 2) ? gridX(x + i) + TILE / 2 : null, gridY(y) - 4);
          }
        }

        _spawnPlatform(x, y, w, oneWay, theme, synthetic) {
          const tex = oneWay
            ? 'bridge-tile'
            : theme === 'underground'
            ? 'immovable-underground'
            : 'immovable-overworld';
          const group = oneWay ? this.oneWayGroup : this.solidGroup;
          for (let i = 0; i < w; i++) {
            const sp = group
              .create(gridX(x + i) + TILE / 2, gridY(y) + TILE / 2, tex)
              .setScale(SCALE)
              .setDepth(3);
            sp.refreshBody();
            if (oneWay) {
              sp.body.setSize(TILE, TILE * 0.45);
              sp.body.setOffset(0, 0);
              sp.body.checkCollision.down = false;
              sp.body.checkCollision.left = false;
              sp.body.checkCollision.right = false;
            }
            this._animateMaterialize(
              sp,
              synthetic,
              synthetic && i === Math.floor(w / 2) ? gridX(x + i) + TILE / 2 : null,
              gridY(y) - 4
            );
          }
        }

        _spawnBricks(tiles, y, theme) {
          const tex = theme === 'underground' ? 'block-underground' : 'block-overworld';
          for (const cx of tiles) {
            const sp = this.brickGroup
              .create(gridX(cx) + TILE / 2, gridY(y) + TILE / 2, tex)
              .setScale(SCALE)
              .setDepth(3);
            sp.theme = theme;
            sp.refreshBody();
            this._animateMaterialize(sp, false);
          }
        }

        _spawnStairs(x, baseY, h, dir, theme) {
          const tex = theme === 'underground' ? 'immovable-underground' : 'immovable-overworld';
          for (let i = 0; i < h; i++) {
            const stepH = dir === 'up' ? i + 1 : h - i;
            for (let row = 0; row < stepH; row++) {
              const blockTopY = baseY + row + 1;
              const sp = this.solidGroup
                .create(gridX(x + i) + TILE / 2, gridY(blockTopY) + TILE / 2, tex)
                .setScale(SCALE)
                .setDepth(3);
              sp.refreshBody();
              this._animateMaterialize(sp, false);
            }
          }
        }

        _spawnPipe(x, baseY, h, synthetic) {
          const key = h <= 2 ? 'pipe-small' : h === 3 ? 'pipe-medium' : 'pipe-large';
          const pw = 2 * TILE;
          const ph = h * TILE;
          const topPx = gridY(baseY + h);
          const leftPx = gridX(x);

          const sp = this.solidGroup
            .create(leftPx + pw / 2, topPx + ph / 2, key)
            .setDisplaySize(pw, ph)
            .setDepth(4); // Higher depth than piranha (depth 2) so piranha emerges cleanly from inside!
          sp.refreshBody();
          this._animateMaterialize(sp, synthetic, synthetic ? leftPx + pw / 2 : null, topPx - 6);
        }

        _spawnMystery(x, y, drop, theme) {
          const key = theme === 'underground' ? 'mystery-underground' : 'mystery-overworld';
          const sp = this.mysteryGroup
            .create(gridX(x) + TILE / 2, gridY(y) + TILE / 2, key)
            .setScale(SCALE)
            .setDepth(3);
          sp.anims.play(theme === 'underground' ? 'mystery-underground-idle' : 'mystery-overworld-idle');
          sp.used = false;
          sp.dropType = drop || 'coin';
          sp.theme = theme;
          sp.refreshBody();
          this._animateMaterialize(sp, false);
        }

        _spawnCoins(points) {
          for (const pt of points) {
            const sp = this.coinGroup
              .create(gridX(pt.x) + TILE / 2, gridY(pt.y) - TILE / 2, 'ground-coin')
              .setScale(SCALE)
              .setDepth(4);
            sp.anims.play('ground-coin-spin');
            sp.refreshBody();
          }
        }

        _spawnMovingPlatform(ent) {
          const pw = ent.w * TILE;
          const ph = 8 * SCALE;
          const basePxX = gridX(ent.x) + pw / 2;
          const basePxY = gridY(ent.y) + ph / 2;

          const container = this.add
            .tileSprite(basePxX, basePxY, (ent.w * 16), 8, 'moving-plat-tile')
            .setScale(SCALE)
            .setDepth(3);
          this.physics.add.existing(container);
          container.body.setAllowGravity(false);
          container.body.setImmovable(true);
          container.body.checkCollision.down = false;
          container.body.checkCollision.left = false;
          container.body.checkCollision.right = false;
          this.movingGroup.add(container);

          this.movingPlatforms.push({
            sprite: container,
            baseX: basePxX,
            baseY: basePxY,
            axis: ent.axis || 'x',
            ampPx: (ent.amp || 2) * TILE,
            period: ent.period || 3,
            phase: (ent.phase || 0) * Math.PI * 2,
            prevX: basePxX,
            prevY: basePxY,
            dx: 0,
            dy: 0,
          });
        }

        _spawnCrumbleBridge(ent) {
          for (let i = 0; i < ent.w; i++) {
            const sp = this.crumbleGroup
              .create(gridX(ent.x + i) + TILE / 2, gridY(ent.y) + TILE / 2, 'crumble-tile')
              .setScale(SCALE)
              .setDepth(3);
            sp.refreshBody();
            sp.body.setSize(TILE, TILE * 0.5);
            sp.body.setOffset(0, 0);
            sp.body.checkCollision.down = false;
            sp.body.checkCollision.left = false;
            sp.body.checkCollision.right = false;
            sp.delayMs = ent.delayMs || 450;
            sp.triggered = false;
            this._animateMaterialize(sp, false);
          }
        }

        _spawnSpring(x, y, power, synthetic) {
          const sp = this.springGroup
            .create(gridX(x) + TILE / 2, gridY(y) - TILE / 2, 'spring-idle')
            .setScale(SCALE)
            .setDepth(4);
          sp.springPower = power || 1.5;
          sp.refreshBody();
          this._animateMaterialize(sp, synthetic, synthetic ? gridX(x) + TILE / 2 : null, gridY(y) - TILE - 4);
        }

        _spawnFirebar(ent) {
          const px = gridX(ent.x) + TILE / 2;
          const py = gridY(ent.y) + TILE / 2;
          const pivotTex = this.currentTheme === 'underground' ? 'immovable-underground' : 'immovable-overworld';
          const pivot = this.solidGroup.create(px, py, pivotTex).setScale(SCALE).setDepth(4);
          pivot.refreshBody();

          const balls = [];
          const count = ent.len || 4;
          for (let i = 1; i <= count; i++) {
            const fb = this.hazardGroup.create(px, py, 'fireball').setScale(SCALE * 0.95).setDepth(5);
            fb.anims.play('fireball-spin');
            fb.body.setAllowGravity(false);
            fb.body.setCircle(4, 0, 0);
            balls.push(fb);
          }

          this.firebars.push({
            pivot,
            x: px,
            y: py,
            balls,
            spacing: TILE * 0.58,
            speed: (ent.speed || 1.5) * (ent.dir || 1),
            angle: 0,
          });
        }

        _spawnGoomba(x, y, dir, edgeTurn, theme) {
          const key = theme === 'underground' ? 'goomba-underground' : 'goomba-overworld';
          const sp = this.enemyGroup
            .create(gridX(x) + TILE / 2, gridY(y) - 2, key)
            .setOrigin(0.5, 1)
            .setScale(SCALE)
            .setDepth(5);
          sp.enemyKind = 'goomba';
          sp.theme = theme;
          sp.patrolDir = dir || -1;
          sp.edgeTurn = !!edgeTurn;
          sp.dormant = true;
          sp.dead = false;
          sp.body.setSize(14, 14).setOffset(1, 2);
          sp.body.setAllowGravity(false);
          sp.anims.play(`${key}-walk`);
        }

        _spawnKoopa(x, y, dir, edgeTurn) {
          const sp = this.enemyGroup
            .create(gridX(x) + TILE / 2, gridY(y) - 2, 'koopa')
            .setOrigin(0.5, 1)
            .setScale(SCALE)
            .setDepth(5);
          sp.enemyKind = 'koopa';
          sp.patrolDir = dir || -1;
          sp.edgeTurn = edgeTurn !== false;
          sp.dormant = true;
          sp.dead = false;
          sp.body.setSize(14, 20).setOffset(1, 4);
          sp.body.setAllowGravity(false);
          sp.flipX = sp.patrolDir > 0;
          sp.anims.play('koopa-walk');
        }

        _spawnPiranha(x, y, period, phase) {
          const px = gridX(x);
          const hiddenY = gridY(y) + TILE * 0.55;
          const exposedY = gridY(y) - TILE * 0.65;
          const sp = this.hazardGroup.create(px, hiddenY, 'piranha-open').setScale(SCALE).setDepth(2);
          sp.anims.play('piranha-bite');
          sp.body.setAllowGravity(false);
          sp.body.setSize(12, 20).setOffset(2, 2);
          sp.isPiranha = true;

          this.piranhas.push({
            sprite: sp,
            x: px,
            hiddenY,
            exposedY,
            period: period || 2.8,
            phase: phase || 0,
            elapsed: (phase || 0) * (period || 2.8),
            retracted: true,
          });
        }

        _spawnParatroopa(x, y, axis, amp, period) {
          const basePxX = gridX(x) + TILE / 2;
          const basePxY = gridY(y);
          const sp = this.enemyGroup
            .create(basePxX, basePxY, 'koopa')
            .setOrigin(0.5, 0.5)
            .setScale(SCALE)
            .setDepth(5);
          sp.enemyKind = 'paratroopa';
          sp.dead = false;
          sp.dormant = true;
          sp.body.setAllowGravity(false);
          sp.body.setSize(14, 20).setOffset(1, 4);
          sp.anims.play('koopa-walk');

          const wing = this.add.image(basePxX + 12, basePxY - 12, 'wing-sprite').setScale(SCALE).setDepth(6);
          this.paratroopas.push({
            sprite: sp,
            wing,
            baseX: basePxX,
            baseY: basePxY,
            axis: axis || 'v',
            ampPx: (amp || 1.8) * TILE,
            period: period || 2.6,
            t: 0,
          });
        }

        // ---------------------------------------------------------------------
        // Interactive Gameplay Callbacks
        // ---------------------------------------------------------------------

        _onHitBrick(player, brick) {
          if (!player.body.blocked.up && !brick.body.touching.down) return;
          if (player.body.velocity.y > 0) return;

          if (this.playerState > 0) {
            this._playSfx('breakBlock');
            this._addScore(50, brick.x, brick.y);
            this._spawnBrickDebris(brick.x, brick.y, brick.theme);
            brick.destroy();
          } else {
            this._playSfx('bump');
            if (!brick.bumping) {
              brick.bumping = true;
              const origY = brick.y;
              this.tweens.add({
                targets: brick,
                y: origY - 10,
                duration: 70,
                yoyo: true,
                onComplete: () => {
                  brick.bumping = false;
                },
              });
            }
          }
        }

        _spawnBrickDebris(x, y, theme) {
          const key = theme === 'underground' ? 'debris-underground' : 'debris-overworld';
          const vels = [
            [-120, -420],
            [120, -420],
            [-80, -280],
            [80, -280],
          ];
          for (const [vx, vy] of vels) {
            const p = this.physics.add.sprite(x, y, key).setScale(SCALE).setDepth(7);
            p.setVelocity(vx, vy);
            this.time.delayedCall(900, () => p.destroy());
          }
        }

        _onHitMystery(player, block) {
          if (block.used) {
            if (player.body.blocked.up) this._playSfx('bump');
            return;
          }
          if (!player.body.blocked.up && !block.body.touching.down) return;
          if (player.body.velocity.y > 0) return;

          block.used = true;
          block.anims.stop();
          block.setTexture(block.theme === 'underground' ? 'empty-underground' : 'empty-overworld');
          this._playSfx('bump');

          const origY = block.y;
          this.tweens.add({ targets: block, y: origY - 10, duration: 75, yoyo: true });

          let drop = block.dropType;
          if (drop === 'smart') {
            drop = this.playerState === 0 ? 'mushroom' : 'fire';
          }

          if (drop === 'coin') {
            this._playSfx('coin');
            this.coins++;
            this._addScore(200, block.x, block.y - 20);
            const pop = this.add.sprite(block.x, block.y - TILE * 0.5, 'coin-pop').setScale(SCALE).setDepth(6);
            pop.anims.play('coin-pop-spin');
            this.tweens.add({
              targets: pop,
              y: block.y - TILE * 2.1,
              duration: 240,
              yoyo: true,
              onComplete: () => pop.destroy(),
            });
          } else if (drop === 'fire') {
            this._playSfx('powerupAppears');
            const flower = this.powerupGroup
              .create(block.x, block.y - TILE, 'fire-flower')
              .setScale(SCALE)
              .setDepth(5);
            flower.powerKind = 'fire';
            flower.anims.play('fire-flower-idle');
            flower.body.setAllowGravity(false);
          } else {
            this._playSfx('powerupAppears');
            const is1Up = drop === '1up';
            const mush = this.powerupGroup
              .create(block.x, block.y - TILE, is1Up ? 'live-mushroom' : 'super-mushroom')
              .setScale(SCALE)
              .setDepth(5);
            mush.powerKind = is1Up ? '1up' : 'mushroom';
            mush.setVelocityX(MUSHROOM_SPEED);
            mush.setBounce(1, 0);
          }
        }

        _onCollectCoin(coin) {
          this._playSfx('coin');
          this.coins++;
          this._addScore(100, coin.x, coin.y);
          coin.destroy();
        }

        _onCollectPowerup(item) {
          const kind = item.powerKind;
          item.destroy();
          this._playSfx('consume');
          this._addScore(1000, this.player.x, this.player.y - 40);

          if (kind === '1up') {
            this.lives++;
            this._showBanner('1-UP!', '#4ade80');
          } else if (kind === 'mushroom' && this.playerState < 1) {
            this.playerState = 1;
            this._updatePlayerHitbox();
          } else if (kind === 'fire') {
            this.playerState = 2;
            this._updatePlayerHitbox();
          }
        }

        _onStepCrumble(player, tile) {
          if (tile.triggered) return;
          if (!player.body.touching.down) return;
          tile.triggered = true;
          tile.setTint(0xff9966);
          const origX = tile.x;
          this.tweens.add({
            targets: tile,
            x: origX + 3,
            duration: 45,
            yoyo: true,
            repeat: Math.max(2, Math.floor(tile.delayMs / 90)),
          });
          this.time.delayedCall(tile.delayMs, () => {
            if (!tile.active) return;
            tile.body.enable = false;
            this.tweens.add({
              targets: tile,
              y: VIEW_H + 80,
              alpha: 0.2,
              duration: 500,
              ease: 'Quad.easeIn',
              onComplete: () => tile.destroy(),
            });
          });
        }

        _onRideMoving(player, platSprite) {
          if (player.body.touching.down) {
            player.ridingPlatform = platSprite;
          }
        }

        _onTouchSpring(player, spring) {
          if (player.body.touching.down || player.body.velocity.y >= 0) {
            this._playSfx('jump');
            const boost = JUMP_VEL * (spring.springPower || 1.5);
            player.setVelocityY(boost);
            this.tweens.add({
              targets: spring,
              scaleY: SCALE * 0.55,
              duration: 70,
              yoyo: true,
            });
          }
        }

        _onEnemyWorldCollide(enemy) {
          if (enemy.dead || enemy.enemyKind === 'paratroopa') return;
          if (enemy.body.blocked.left) {
            enemy.patrolDir = 1;
            enemy.setVelocityX(enemy.enemyKind === 'koopa' ? KOOPA_SPEED : GOOMBA_SPEED);
            if (enemy.enemyKind === 'koopa') enemy.flipX = true;
          } else if (enemy.body.blocked.right) {
            enemy.patrolDir = -1;
            enemy.setVelocityX(-(enemy.enemyKind === 'koopa' ? KOOPA_SPEED : GOOMBA_SPEED));
            if (enemy.enemyKind === 'koopa') enemy.flipX = false;
          }
        }

        _onPlayerEnemyOverlap(player, enemy) {
          if (this.gameOver || enemy.dead) return;
          const stomp = player.body.velocity.y > 40 && player.body.bottom <= enemy.body.center.y + 14;
          if (stomp) {
            this._playSfx('stomp');
            player.setVelocityY(JUMP_VEL * 0.65);
            if (enemy.enemyKind === 'koopa') {
              // Transform Koopa into kickable Shell!
              const sx = enemy.x;
              const sy = enemy.y;
              enemy.dead = true;
              enemy.destroy();
              this._addScore(200, sx, sy - 20);
              this._spawnShell(sx, sy);
            } else if (enemy.enemyKind === 'paratroopa') {
              // De-wing into regular Koopa or defeat directly!
              enemy.dead = true;
              const rec = this.paratroopas.find((p) => p.sprite === enemy);
              if (rec && rec.wing) rec.wing.destroy();
              this._addScore(300, enemy.x, enemy.y - 20);
              enemy.body.enable = false;
              this.tweens.add({
                targets: enemy,
                y: VIEW_H + 80,
                angle: 180,
                duration: 600,
                onComplete: () => enemy.destroy(),
              });
            } else {
              // Squash Goomba
              enemy.dead = true;
              enemy.body.enable = false;
              enemy.setVelocity(0, 0);
              enemy.anims.play(`${enemy.theme === 'underground' ? 'goomba-underground' : 'goomba-overworld'}-squashed`);
              this._addScore(100, enemy.x, enemy.y - 20);
              this.time.delayedCall(380, () => enemy.destroy());
            }
          } else {
            this._damagePlayer('撞上了怪物');
          }
        }

        _spawnShell(x, y) {
          const sh = this.shellGroup
            .create(x, y, 'shell')
            .setOrigin(0.5, 1)
            .setScale(SCALE)
            .setDepth(5);
          sh.moving = false;
          sh.kickCooldownUntil = this.time.now + 200;
          sh.body.setSize(14, 13).setOffset(1, 2);
        }

        _onPlayerShellOverlap(player, shell) {
          if (this.gameOver || !shell.active) return;
          if (this.time.now < shell.kickCooldownUntil) return;

          const stomp = player.body.velocity.y > 40 && player.body.bottom <= shell.body.center.y + 12;
          if (!shell.moving) {
            this._playSfx('kick');
            const dir = player.x < shell.x ? 1 : -1;
            shell.moving = true;
            shell.setVelocityX(dir * SHELL_SPEED);
            shell.anims.play('shell-spin');
            shell.kickCooldownUntil = this.time.now + 220;
            if (stomp) player.setVelocityY(JUMP_VEL * 0.55);
          } else if (stomp) {
            this._playSfx('stomp');
            shell.moving = false;
            shell.setVelocityX(0);
            shell.anims.stop();
            shell.kickCooldownUntil = this.time.now + 220;
            player.setVelocityY(JUMP_VEL * 0.6);
          } else {
            this._damagePlayer('被高速龟壳撞击');
          }
        }

        _onShellWorldCollide(shell) {
          if (!shell.moving) return;
          if (shell.body.blocked.left) {
            shell.setVelocityX(SHELL_SPEED);
            this._playSfx('bump');
          } else if (shell.body.blocked.right) {
            shell.setVelocityX(-SHELL_SPEED);
            this._playSfx('bump');
          }
        }

        _onShellHitEnemy(shell, enemy) {
          if (!shell.moving || enemy.dead) return;
          this._playSfx('kick');
          enemy.dead = true;
          enemy.body.enable = false;
          enemy.flipY = true;
          const rec = this.paratroopas.find((p) => p.sprite === enemy);
          if (rec && rec.wing) rec.wing.destroy();
          this._addScore(200, enemy.x, enemy.y - 20);
          this.tweens.add({
            targets: enemy,
            y: VIEW_H + 80,
            duration: 600,
            onComplete: () => enemy.destroy(),
          });
        }

        _onPlayerHazard(hazard) {
          if (this.gameOver) return;
          this._damagePlayer(hazard.isPiranha ? '被管道食人花咬伤' : '触碰旋转火棒');
        }

        _throwFireball() {
          if (this.playerState < 2 || this.time.now < this.fireCooldownUntil) return;
          this.fireCooldownUntil = this.time.now + 300;
          this._playSfx('fireball');
          const dir = this.player.facing || 1;
          const fb = this.fireballGroup
            .create(this.player.x + dir * 20, this.player.y - TILE * 0.9, 'fireball')
            .setScale(SCALE)
            .setDepth(6);
          fb.anims.play('fireball-spin');
          fb.setVelocity(dir * RUN_SPEED * 1.4, 80);
          fb.setBounce(0, 0.78);
          this.time.delayedCall(2200, () => {
            if (fb.active) fb.destroy();
          });
        }

        _onFireballBounce(fb) {
          if (!fb.active) return;
          if (fb.body.blocked.left || fb.body.blocked.right) {
            this._explodeFireball(fb);
          } else if (fb.body.blocked.down) {
            fb.setVelocityY(-430);
          }
        }

        _onFireballHitEnemy(fb, enemy) {
          if (!fb.active || enemy.dead) return;
          this._explodeFireball(fb);
          this._playSfx('kick');
          enemy.dead = true;
          enemy.body.enable = false;
          enemy.flipY = true;
          const rec = this.paratroopas.find((p) => p.sprite === enemy);
          if (rec && rec.wing) rec.wing.destroy();
          this._addScore(200, enemy.x, enemy.y - 20);
          this.tweens.add({
            targets: enemy,
            y: VIEW_H + 80,
            duration: 550,
            onComplete: () => enemy.destroy(),
          });
        }

        _explodeFireball(fb) {
          const ex = this.add.sprite(fb.x, fb.y, 'fireball-explosion').setScale(SCALE).setDepth(7);
          ex.anims.play('fireball-boom');
          ex.once('animationcomplete', () => ex.destroy());
          fb.destroy();
        }

        _damagePlayer(reason) {
          if (this.gameOver || controller.godFlightMode || this.time.now < this.invulnerableUntil) return;
          this.recentHits++;
          if (this.playerState > 0) {
            this.playerState--;
            this._playSfx('powerdown');
            this._updatePlayerHitbox();
            this.invulnerableUntil = this.time.now + 2400;
            this.tweens.add({
              targets: this.player,
              alpha: 0.25,
              duration: 90,
              yoyo: true,
              repeat: 12,
              onComplete: () => {
                if (this.player) this.player.alpha = 1;
              },
            });
          } else {
            this._triggerGameOver(reason);
          }
        }

        _triggerGameOver(reason) {
          if (this.gameOver || controller.godFlightMode) return;
          this.gameOver = true;
          this.runActive = false;
          if (this.bgmOverworld) this.bgmOverworld.stop();
          if (this.bgmUnderground) this.bgmUnderground.stop();
          this._playSfx('gameover');

          this.player.anims.play('mario-hurt');
          this.player.body.enable = false;
          this.tweens.add({
            targets: this.player,
            y: this.player.y - 90,
            duration: 320,
            ease: 'Quad.easeOut',
            onComplete: () => {
              this.tweens.add({
                targets: this.player,
                y: VIEW_H + 100,
                duration: 600,
                ease: 'Quad.easeIn',
              });
            },
          });

          const distM = Math.max(0, Math.floor(this.player.x / TILE));
          this.gameOverReason.setText(`${reason} · 前进 ${distM} 格 · 得分 ${this.score}`);
          this.gameOverOverlay.setVisible(true);
          if (controller.onGameEvent) controller.onGameEvent({ type: 'gameover', reason, distM, score: this.score });
        }

        _addScore(pts, x, y) {
          this.score += pts;
          if (x !== undefined && y !== undefined) {
            const pop = this.add
              .text(x, y, `+${pts}`, {
                fontFamily: 'monospace',
                fontSize: '14px',
                fontStyle: 'bold',
                color: '#fff',
                stroke: '#000',
                strokeThickness: 3,
              })
              .setOrigin(0.5)
              .setDepth(15);
            this.tweens.add({
              targets: pop,
              y: y - 34,
              alpha: 0,
              duration: 550,
              onComplete: () => pop.destroy(),
            });
          }
        }

        _updateGodFlightVisuals() {
          if (!this.godAura || !this.godWing) return;
          if (!controller.godFlightMode) {
            if (this.godAura.visible) {
              this.godAura.clear();
              this.godAura.setVisible(false);
            }
            if (this.godWing.visible) this.godWing.setVisible(false);
            return;
          }
          const cx = this.player.x;
          const cy = this.player.y - (this.playerState > 0 ? 44 : 24);
          const pulse = 0.55 + 0.35 * Math.sin(this.elapsedTime * 7.5);
          const rOuter = (this.playerState > 0 ? 38 : 28) + Math.sin(this.elapsedTime * 5) * 3;
          this.godAura.setVisible(true);
          this.godAura.clear();
          this.godAura.fillStyle(0x38f6ff, 0.14 * pulse);
          this.godAura.fillCircle(cx, cy, rOuter);
          this.godAura.lineStyle(3, 0x5ef2ff, 0.85 * pulse);
          this.godAura.strokeCircle(cx, cy, rOuter);
          this.godAura.lineStyle(2, 0xffe066, 0.75);
          this.godAura.strokeCircle(cx, cy, rOuter - 6);

          this.godWing.setVisible(true);
          this.godWing.flipX = !this.player.flipX;
          this.godWing.setPosition(
            cx + (this.player.flipX ? 18 : -18),
            cy - 4 + Math.sin(this.elapsedTime * 18) * 5
          );
        }

        // ---------------------------------------------------------------------
        // Main Frame Update Loop
        // ---------------------------------------------------------------------

        update(time, delta) {
          if (controller.paused) return;
          const dt = Math.min(0.05, delta / 1000);
          this.elapsedTime += dt;

          const activeTag =
            typeof document !== 'undefined' && document.activeElement
              ? document.activeElement.tagName
              : '';
          const typingInField =
            activeTag === 'INPUT' || activeTag === 'TEXTAREA' || activeTag === 'SELECT';

          if (!typingInField && Phaser.Input.Keyboard.JustDown(this.keys.restart)) {
            controller.restart();
            return;
          }

          if (!typingInField && this.keys.godMode && Phaser.Input.Keyboard.JustDown(this.keys.godMode)) {
            controller.toggleGodFlightMode();
          }

          if (this.gameOver) return;

          // Wait for player input before starting forced auto-scroll
          const leftPressed = !typingInField && (this.cursors.left.isDown || this.keys.left.isDown);
          const rightPressed = !typingInField && (this.cursors.right.isDown || this.keys.right.isDown);
          const upPressed = !typingInField && (this.cursors.up.isDown || this.keys.up.isDown || this.keys.space.isDown);
          const downPressed = !typingInField && (this.cursors.down.isDown || this.keys.down.isDown);
          const jumpDown = upPressed;
          const fireJustPressed =
            !typingInField &&
            (Phaser.Input.Keyboard.JustDown(this.keys.fireQ) ||
              Phaser.Input.Keyboard.JustDown(this.keys.fireX) ||
              Phaser.Input.Keyboard.JustDown(this.keys.fireJ) ||
              Phaser.Input.Keyboard.JustDown(this.keys.shift));

          if (!this.runActive) {
            if (controller.sweep.active || rightPressed || jumpDown || leftPressed) {
              this.beginAutoScroll();
            } else {
              this._updateGodFlightVisuals();
              this._drawFrontierOverlay();
              this._emitTelemetryIfDue(time);
              return;
            }
          }

          // 1. Update Buffer Watermarks & Auto-Scroll Camera
          const cam = this.cameras.main;
          let camRightTile = (cam.scrollX + VIEW_W) / TILE;
          controller.runtime.setCameraRightX(camRightTile);
          let bufferTiles = controller.runtime.cursorX - camRightTile;

          const desiredSpeed =
            controller.overrideScrollSpeed !== null
              ? controller.overrideScrollSpeed
              : this.baseScrollSpeed * controller.userScrollMultiplier;

          const holdingForSweep =
            controller.sweep.active &&
            (controller.sweep.phase === 'warmup' || controller.sweep.phase === 'refill');

          if (holdingForSweep) {
            this.effectiveScrollSpeed = 0;
            this.scrollStatus =
              controller.sweep.phase === 'warmup' ? 'SWEEP · WARMING UP' : 'SWEEP · REFILLING';
          } else if (bufferTiles < EMERGENCY_WATERMARK) {
            // Emergency fail-safe: client lays 6-tile safe bridge instantly so Mario never hits void!
            const { fallbackEvent } = controller.runtime.injectEmergencyBridge(6);
            controller._recordSweepEmergency(6);
            if (controller.onUpstreamEvent) controller.onUpstreamEvent(fallbackEvent);
            this.effectiveScrollSpeed = controller.strictScroll ? desiredSpeed : desiredSpeed * 0.45;
            this.scrollStatus = controller.strictScroll
              ? 'STARVED · STRICT BRIDGE'
              : 'EMERGENCY FALLBACK';
          } else if (bufferTiles < ELASTIC_WATERMARK) {
            this.effectiveScrollSpeed = controller.strictScroll ? desiredSpeed : desiredSpeed * 0.45;
            this.scrollStatus = controller.strictScroll
              ? 'BUFFER LOW · STRICT'
              : 'BUFFER LOW · SLOWING';
          } else {
            this.effectiveScrollSpeed = desiredSpeed;
            this.scrollStatus = controller.getActiveDirector().busy ? 'STREAMING AHEAD' : 'CRUISING';
          }

          const camDeltaPx = this.effectiveScrollSpeed * TILE * dt;
          cam.scrollX += camDeltaPx;
          camRightTile = (cam.scrollX + VIEW_W) / TILE;
          controller.runtime.setCameraRightX(camRightTile);
          bufferTiles = controller.runtime.cursorX - camRightTile;

          // Trigger upstream needMoreTrack when below low watermark
          if (bufferTiles < LOW_WATERMARK) {
            this._requestMoreTrackIfNeeded(false);
          }

          // Tick automated multi-speed scroll stress sweep if running
          if (controller.sweep.active) {
            controller._tickSweep(dt, camRightTile, bufferTiles);
          }

          // 2. Update Moving Platforms, Piranhas, Paratroopas, Firebars
          this._updateMovingPlatforms(dt);
          this._updatePiranhas(dt);
          this._updateParatroopas(dt);
          this._updateFirebars(dt);
          this._updateEnemiesWakeAndPatrol(cam.scrollX + VIEW_W);

          // 3. Player Movement & Physics
          const prefix = this.playerState === 0 ? 'mario' : this.playerState === 1 ? 'big' : 'fire';

          if (controller.godFlightMode) {
            if (this.player.body.allowGravity) {
              this.player.body.setAllowGravity(false);
            }
            const flySpeedX = Math.max(RUN_SPEED * 1.25, this.effectiveScrollSpeed * TILE * 1.45);
            const flySpeedY = RUN_SPEED * 1.05;
            const manualInput = leftPressed || rightPressed || upPressed || downPressed;

            if (leftPressed) {
              this.player.setVelocityX(-flySpeedX);
              this.player.facing = -1;
              this.player.flipX = true;
            } else if (rightPressed) {
              this.player.setVelocityX(flySpeedX);
              this.player.facing = 1;
              this.player.flipX = false;
            } else {
              this.player.setVelocityX(0);
              this.player.facing = 1;
              this.player.flipX = false;
              // Hands-free cruise tracks the auto-scroll smoothly even at high stress-test speeds
              const targetX = cam.scrollX + VIEW_W * 0.36;
              this.player.x += camDeltaPx + (targetX - this.player.x) * Math.min(1, dt * 6);
            }

            if (upPressed) {
              this.player.setVelocityY(-flySpeedY);
            } else if (downPressed) {
              this.player.setVelocityY(flySpeedY);
            } else {
              this.player.setVelocityY(0);
              if (!manualInput) {
                const targetY = gridY(6.2) + Math.sin(this.elapsedTime * 3.2) * 14;
                this.player.y += (targetY - this.player.y) * Math.min(1, dt * 5);
              }
            }

            if (fireJustPressed) {
              this._throwFireball();
            }

            // Clamp safely inside visible sky — never crushed, never falls into abyss
            const minFlyX = cam.scrollX + 28;
            const maxFlyX = Math.min(cam.scrollX + VIEW_W - 28, Math.max(minFlyX, controller.runtime.cursorX * TILE - 18));
            this.player.x = Phaser.Math.Clamp(this.player.x, minFlyX, maxFlyX);
            this.player.y = Phaser.Math.Clamp(this.player.y, TILE * 2.0, VIEW_H - TILE * 1.1);
            this.player.anims.play(`${prefix}-jump`, true);
            this._updateGodFlightVisuals();
          } else {
            const onGround = this.player.body.blocked.down || this.player.body.touching.down;
            if (onGround) {
              this.coyoteUntil = time + 95;
            }
            if (jumpDown && !this.jumpHeld) {
              this.jumpBufferUntil = time + 115;
            }
            this.jumpHeld = jumpDown;

            if (leftPressed) {
              this.player.setVelocityX(-RUN_SPEED);
              this.player.facing = -1;
              this.player.flipX = true;
            } else if (rightPressed) {
              this.player.setVelocityX(RUN_SPEED);
              this.player.facing = 1;
              this.player.flipX = false;
            } else {
              // Smooth stop
              this.player.setVelocityX(this.player.body.velocity.x * 0.72);
              if (Math.abs(this.player.body.velocity.x) < 12) this.player.setVelocityX(0);
            }

            // Carry Mario on moving platform
            if (this.player.ridingPlatform) {
              const mp = this.movingPlatforms.find((m) => m.sprite === this.player.ridingPlatform);
              if (mp && onGround) {
                this.player.x += mp.dx;
              }
              this.player.ridingPlatform = null;
            }

            // Jump with Coyote Time + Jump Buffer
            if (time < this.jumpBufferUntil && time < this.coyoteUntil) {
              this.player.setVelocityY(JUMP_VEL);
              this._playSfx('jump');
              this.jumpBufferUntil = 0;
              this.coyoteUntil = 0;
            }
            // Variable jump height cut on early release
            if (!jumpDown && this.player.body.velocity.y < -260) {
              this.player.setVelocityY(this.player.body.velocity.y * 0.82);
            }

            if (fireJustPressed) {
              this._throwFireball();
            }

            // Player animations
            if (!onGround) {
              this.player.anims.play(`${prefix}-jump`, true);
            } else if (Math.abs(this.player.body.velocity.x) > 20) {
              this.player.anims.play(`${prefix}-run`, true);
            } else {
              this.player.anims.play(`${prefix}-idle`, true);
            }

            // 4. Forced Auto-Scroll Left Wall Push & Crush Check + Right Screen Clamp
            const minPlayerX = cam.scrollX + 20;
            const maxPlayerX = Math.min(cam.scrollX + VIEW_W - 24, controller.runtime.cursorX * TILE - 18);
            if (this.player.x < minPlayerX) {
              if (this.player.body.blocked.right) {
                this._triggerGameOver('被强制卷轴挤死在障碍前');
                return;
              }
              this.player.x = minPlayerX;
            }
            if (this.player.x > maxPlayerX) {
              this.player.x = maxPlayerX;
              if (this.player.body.velocity.x > 0) this.player.setVelocityX(0);
            }

            // Pitfall check
            if (this.player.y > VIEW_H + 56) {
              this._triggerGameOver('跌入深渊');
              return;
            }
          }

          // 5. Update Frontier Visuals, HUD, GC, and Telemetry
          this._drawFrontierOverlay();
          this._updateCanvasHUD(bufferTiles);

          if (time - this.lastGcTime > 900) {
            this.lastGcTime = time;
            this._pruneLeftOfCamera(cam.scrollX - 4 * TILE);
          }
          this._emitTelemetryIfDue(time);
        }

        _updateMovingPlatforms(dt) {
          for (const mp of this.movingPlatforms) {
            if (!mp.sprite.active) continue;
            mp.prevX = mp.sprite.x;
            mp.prevY = mp.sprite.y;
            const omega = (Math.PI * 2) / mp.period;
            const wave = Math.sin(this.elapsedTime * omega + mp.phase);
            const targetX = mp.axis === 'x' ? mp.baseX + wave * mp.ampPx : mp.baseX;
            const targetY = mp.axis === 'y' ? mp.baseY - wave * mp.ampPx : mp.baseY;
            mp.dx = targetX - mp.prevX;
            mp.dy = targetY - mp.prevY;
            if (dt > 0) {
              mp.sprite.body.setVelocity(mp.dx / dt, mp.dy / dt);
            }
          }
        }

        _updatePiranhas(dt) {
          for (const p of this.piranhas) {
            if (!p.sprite.active) continue;
            // Classic SMB1 fairness: stay retracted while Mario is right next to/above pipe
            const horizDist = Math.abs(this.player.x - p.x);
            if (p.retracted && horizDist < TILE * 1.35) {
              p.sprite.y = p.hiddenY;
              p.sprite.body.enable = false;
              continue;
            }
            p.elapsed += dt;
            const cyclePos = (p.elapsed % p.period) / p.period; // 0..1
            let frac = 0;
            if (cyclePos < 0.25) {
              frac = cyclePos / 0.25; // Rising
            } else if (cyclePos < 0.55) {
              frac = 1; // Fully exposed
            } else if (cyclePos < 0.8) {
              frac = 1 - (cyclePos - 0.55) / 0.25; // Retracting
            } else {
              frac = 0; // Hidden inside pipe
            }
            p.retracted = frac < 0.12;
            const ny = Phaser.Math.Linear(p.hiddenY, p.exposedY, frac);
            p.sprite.y = ny;
            p.sprite.body.enable = frac > 0.25;
            p.sprite.body.position.set(p.sprite.x - p.sprite.body.halfWidth, ny - p.sprite.body.halfHeight);
          }
        }

        _updateParatroopas(dt) {
          const wakeRight = this.cameras.main.scrollX + VIEW_W + 2 * TILE;
          for (const pt of this.paratroopas) {
            if (!pt.sprite.active || pt.sprite.dead) continue;
            if (pt.sprite.dormant) {
              if (pt.sprite.x <= wakeRight) pt.sprite.dormant = false;
              else continue;
            }
            pt.t += dt;
            const wave = Math.sin((pt.t * Math.PI * 2) / pt.period);
            if (pt.axis === 'v') {
              pt.sprite.y = pt.baseY - wave * pt.ampPx;
            } else {
              pt.sprite.x = pt.baseX + wave * pt.ampPx;
              pt.sprite.flipX = Math.cos((pt.t * Math.PI * 2) / pt.period) > 0;
            }
            pt.sprite.body.position.set(
              pt.sprite.x - pt.sprite.body.halfWidth,
              pt.sprite.y - pt.sprite.body.halfHeight
            );
            if (pt.wing && pt.wing.active) {
              pt.wing.x = pt.sprite.x + (pt.sprite.flipX ? -12 : 12);
              pt.wing.y = pt.sprite.y - 12 + Math.sin(pt.t * 14) * 3;
            }
          }
        }

        _updateFirebars(dt) {
          for (const fb of this.firebars) {
            if (!fb.pivot.active) continue;
            fb.angle += fb.speed * dt;
            for (let i = 0; i < fb.balls.length; i++) {
              const ball = fb.balls[i];
              if (!ball.active) continue;
              const r = (i + 1) * fb.spacing;
              const nx = fb.x + Math.cos(fb.angle) * r;
              const ny = fb.y + Math.sin(fb.angle) * r;
              ball.setPosition(nx, ny);
              ball.body.position.set(nx - ball.body.halfWidth, ny - ball.body.halfHeight);
            }
          }
        }

        _updateEnemiesWakeAndPatrol(camRightPx) {
          const wakeX = camRightPx + 2 * TILE;
          const enemies = this.enemyGroup.getChildren();
          for (let i = 0; i < enemies.length; i++) {
            const e = enemies[i];
            if (!e.active || e.dead || e.enemyKind === 'paratroopa') continue;
            if (e.dormant) {
              if (e.x <= wakeX) {
                e.dormant = false;
                e.body.setAllowGravity(true);
                const spd = e.enemyKind === 'koopa' ? KOOPA_SPEED : GOOMBA_SPEED;
                e.setVelocityX(e.patrolDir * spd);
              }
              continue;
            }
            // Edge-turn patrol: inspect occupancy grid 0.6 tile ahead
            if (e.edgeTurn && e.body.blocked.down) {
              const aheadCol = Math.floor((e.x + e.patrolDir * TILE * 0.55) / TILE);
              const footGridY = Math.round(ROWS - e.body.bottom / TILE);
              const aheadSurf = controller.runtime.grid.findSurfaceBelow(aheadCol, footGridY);
              if (aheadSurf === null || Math.abs(aheadSurf - footGridY) > 1) {
                e.patrolDir *= -1;
                const spd = e.enemyKind === 'koopa' ? KOOPA_SPEED : GOOMBA_SPEED;
                e.setVelocityX(e.patrolDir * spd);
                if (e.enemyKind === 'koopa') e.flipX = e.patrolDir > 0;
              }
            }
          }
        }

        _drawFrontierOverlay() {
          const fx = gridX(controller.runtime.cursorX);
          const cam = this.cameras.main;
          const visibleRight = cam.scrollX + VIEW_W + TILE * 2;
          const g = this.frontierGraphics;
          g.clear();

          if (fx < visibleRight) {
            // Cyber-void mist ahead of generated frontier
            const voidW = Math.max(TILE * 2, visibleRight - fx + TILE * 4);
            g.fillStyle(0x070d1e, 0.78);
            g.fillRect(fx, 0, voidW, VIEW_H);

            // Subtle tile wireframe grid inside the ungenerated void
            g.lineStyle(1, 0x38f6ff, 0.16);
            for (let gx = fx; gx < fx + voidW; gx += TILE) {
              g.lineBetween(gx, 0, gx, VIEW_H);
            }
            for (let gy = 0; gy <= VIEW_H; gy += TILE) {
              g.lineBetween(fx, gy, fx + voidW, gy);
            }

            // Glowing vertical frontier scanline
            const pulse = 0.65 + 0.35 * Math.sin(this.elapsedTime * 6);
            g.lineStyle(4, 0x38f6ff, pulse);
            g.lineBetween(fx, 0, fx, VIEW_H);
            g.lineStyle(10, 0x38f6ff, pulse * 0.22);
            g.lineBetween(fx, 0, fx, VIEW_H);

            this.frontierLabel
              .setVisible(true)
              .setPosition(fx + 8, 54)
              .setText(
                controller.getActiveDirector().isStalled()
                  ? `⏸ AI STALLED\ncursorX=${controller.runtime.cursorX}`
                  : `⚡ AI FRONTIER\ncursorX=${controller.runtime.cursorX}\nexitY=${controller.runtime.exitY}`
              );
          } else {
            this.frontierLabel.setVisible(false);
          }
        }

        _updateCanvasHUD(bufferTiles) {
          this.hudScore.setText(`SCORE ${String(this.score).padStart(6, '0')}`);
          this.hudCoins.setText(`COINS ${String(this.coins).padStart(2, '0')}`);
          const dist = Math.max(0, Math.floor(this.player.x / TILE));
          this.hudDist.setText(`DIST ${String(dist).padStart(3, '0')}m`);

          const bufStr = Math.max(0, bufferTiles).toFixed(1);
          const color =
            bufferTiles < EMERGENCY_WATERMARK
              ? '#ff5252'
              : bufferTiles < ELASTIC_WATERMARK
              ? '#ffb74d'
              : '#5ef2ff';
          this.hudStatus.setText(`${this.scrollStatus} · BUF ${bufStr}t`).setColor(color);

          if (this.hudGodBadge) {
            this.hudGodBadge.setVisible(controller.godFlightMode);
          }
          if (this.hudSweepBanner) {
            const sw = controller.sweep;
            if (sw.active) {
              const idx = Math.min(sw.stageIndex + 1, sw.speeds.length);
              const spd = sw.speeds[Math.min(sw.stageIndex, sw.speeds.length - 1)];
              if (sw.phase === 'warmup') {
                this.hudSweepBanner
                  .setText(`🏁 压测预热中 · 等待缓冲 ≥15格 (${sw.phaseElapsedSec.toFixed(0)}s)`)
                  .setVisible(true);
              } else if (sw.phase === 'refill') {
                this.hudSweepBanner
                  .setText(`🏁 档位切换 · 缓冲回充至 ≥15格 (下一档 ${spd.toFixed(1)} 格/s)`)
                  .setVisible(true);
              } else if (sw.currentStage) {
                const remain = Math.max(0, sw.stageDurationSec - sw.currentStage.elapsedSec).toFixed(0);
                this.hudSweepBanner
                  .setText(
                    `🏁 阶梯压测 [${idx}/${sw.speeds.length}] · ${spd.toFixed(1)} 格/s · 剩余 ${remain}s · 应急桥 ${sw.currentStage.emergencyBridges}`
                  )
                  .setVisible(true);
              }
            } else {
              this.hudSweepBanner.setVisible(false);
            }
          }
        }

        _requestMoreTrackIfNeeded(force) {
          const director = controller.getActiveDirector();
          if (director.busy) return;
          const now = Date.now();
          if (!force && now - this.lastNeedRequestTime < 450) return;
          this.lastNeedRequestTime = now;

          controller.runtime.setPlayerContext({
            x: Number((this.player.x / TILE).toFixed(1)),
            y: Number((ROWS - this.player.y / TILE).toFixed(1)),
            state: this.playerState === 0 ? 'small' : this.playerState === 1 ? 'big' : 'fire',
            coins: this.coins,
            recentHits: this.recentHits,
          });

          const payload = controller.runtime.buildNeedMoreTrackPayload();
          if (controller.onUpstreamEvent) controller.onUpstreamEvent(payload);

          const beatStartCursorX = controller.runtime.cursorX;
          const beatStartEmergencyTiles = controller.totalEmergencyTiles;

          director.requestNextBeat(payload, {
            onTokenChunk: (chunk, tps, ttftMs) => {
              controller.measuredTps = tps || 0;
              if (ttftMs) controller.lastTtftMs = ttftMs;
              controller.runtime.feedChunk(chunk);
              // Safety idle flush if model pauses mid-beat
              if (this.flushIdleTimer) clearTimeout(this.flushIdleTimer);
              this.flushIdleTimer = setTimeout(() => {
                if (this.ready && !this.gameOver) controller.runtime.flush(true);
              }, 350);
            },
            onComplete: (info) => {
              if (this.flushIdleTimer) clearTimeout(this.flushIdleTimer);
              if (info && info.decodeTps) controller.measuredTps = info.decodeTps;
              if (info && info.ttftMs) controller.lastTtftMs = info.ttftMs;
              controller.runtime.flush(true);
              const aiTiles = Math.max(
                0,
                controller.runtime.cursorX - beatStartCursorX - (controller.totalEmergencyTiles - beatStartEmergencyTiles)
              );
              controller._onBeatCompleted(info, aiTiles);
              this.recentHits = Math.max(0, this.recentHits - 1);
            },
            onError: (err) => {
              controller.lastError = err ? err.message : 'Stream error';
              if (controller.onDiagnostic) {
                controller.onDiagnostic({
                  seq: ++controller.runtime.seq,
                  status: 'DROPPED',
                  code: 'LLM_STREAM_ERROR',
                  op: 'transport',
                  kind: controller.directorKind,
                  action: controller.lastError,
                  hintForLLM: '请检查 API Key/Endpoint/CORS；客户端将由应急桥继续护航。',
                });
              }
            },
          });
        }

        _pruneLeftOfCamera(cutoffX) {
          const pruneGroup = (grp) => {
            const list = grp.getChildren();
            for (let i = list.length - 1; i >= 0; i--) {
              const obj = list[i];
              if (obj && obj.x + (obj.displayWidth || TILE) < cutoffX) {
                obj.destroy();
              }
            }
          };

          pruneGroup(this.solidGroup);
          pruneGroup(this.brickGroup);
          pruneGroup(this.mysteryGroup);
          pruneGroup(this.oneWayGroup);
          pruneGroup(this.crumbleGroup);
          pruneGroup(this.springGroup);
          pruneGroup(this.coinGroup);
          pruneGroup(this.enemyGroup);
          pruneGroup(this.shellGroup);
          pruneGroup(this.powerupGroup);

          this.movingPlatforms = this.movingPlatforms.filter((mp) => {
            if (mp.baseX + mp.ampPx + 4 * TILE < cutoffX) {
              if (mp.sprite.active) mp.sprite.destroy();
              return false;
            }
            return mp.sprite.active;
          });
          this.piranhas = this.piranhas.filter((p) => {
            if (p.x + TILE < cutoffX) {
              if (p.sprite.active) p.sprite.destroy();
              return false;
            }
            return p.sprite.active;
          });
          this.paratroopas = this.paratroopas.filter((pt) => {
            if (pt.baseX + pt.ampPx + TILE < cutoffX || !pt.sprite.active) {
              if (pt.sprite.active) pt.sprite.destroy();
              if (pt.wing && pt.wing.active) pt.wing.destroy();
              return false;
            }
            return true;
          });
          this.firebars = this.firebars.filter((fb) => {
            if (fb.x + 4 * TILE < cutoffX) {
              for (const b of fb.balls) if (b.active) b.destroy();
              return false;
            }
            return true;
          });
          this.decorSprites = this.decorSprites.filter((d) => {
            if (!d.active || d.x + (d.displayWidth || TILE * 4) < cutoffX) {
              if (d.active) d.destroy();
              return false;
            }
            return true;
          });
          this.fixBadges = this.fixBadges.filter((b) => {
            if (!b.active || b.x + TILE < cutoffX) {
              if (b.active) b.destroy();
              return false;
            }
            return true;
          });
        }

        _emitTelemetryIfDue(time) {
          if (!controller.onTelemetry || time - this.lastTelemetryTime < 150) return;
          this.lastTelemetryTime = time;
          const frontier = controller.runtime.getFrontier();
          controller.onTelemetry({
            runActive: this.runActive,
            gameOver: this.gameOver,
            paused: controller.paused,
            godFlightMode: controller.godFlightMode,
            strictScroll: controller.strictScroll,
            baseScrollSpeed: Number(this.baseScrollSpeed.toFixed(2)),
            userScrollMultiplier: controller.userScrollMultiplier,
            score: this.score,
            coins: this.coins,
            distTiles: Math.max(0, Math.floor(this.player.x / TILE)),
            playerState: this.playerState === 0 ? 'small' : this.playerState === 1 ? 'big' : 'fire',
            frontier,
            effectiveScrollSpeed: Number(this.effectiveScrollSpeed.toFixed(2)),
            scrollStatus: this.scrollStatus,
            measuredTps: controller.measuredTps,
            lastTtftMs: controller.lastTtftMs || controller.getActiveDirector().lastTtftMs || 0,
            directorBusy: controller.getActiveDirector().busy,
            stalled: controller.getActiveDirector().isStalled(),
            stats: Object.assign({}, controller.runtime.stats),
            quality: controller.runtime.getQualityMetrics(5),
            sweep: controller.getSweepSnapshot(),
            teachBack: controller.runtime.getTeachBackSummary(3),
            lastError: controller.lastError,
          });
        }
      }

      this.game = new Phaser.Game({
        type: Phaser.CANVAS,
        width: VIEW_W,
        height: VIEW_H,
        parent: this.parentId,
        pixelArt: true,
        roundPixels: true,
        backgroundColor: '#6b8cff',
        scale: {
          mode: Phaser.Scale.FIT,
          autoCenter: Phaser.Scale.CENTER_BOTH,
        },
        physics: {
          default: 'arcade',
          arcade: {
            gravity: { y: GRAVITY },
            debug: false,
          },
        },
        scene: [A2LevelScene],
      });
    }
  }

  return {
    TILE,
    COLS,
    ROWS,
    VIEW_W,
    VIEW_H,
    A2LevelGameController,
  };
});
