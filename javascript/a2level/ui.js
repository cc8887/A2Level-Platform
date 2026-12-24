/**
 * A2Level Live Protocol & Semantic Repair Inspector UI Glue
 */
(function () {
  'use strict';

  const PRESETS = {
    orphan_piranha:
      '{"op":"terrain","kind":"ground","w":7,"y":2}\n{"op":"enemy","kind":"piranha","dx":3,"y":2}',
    wide_gap:
      '{"op":"terrain","kind":"gap","w":7}\n{"op":"terrain","kind":"ground","w":6,"y":2}',
    abyss_goomba:
      '{"op":"terrain","kind":"gap","w":6}\n{"op":"enemy","kind":"goomba","dx":3,"y":2}\n{"op":"terrain","kind":"ground","w":6,"y":2}',
    crush_combo:
      '{"op":"terrain","kind":"ground","w":10,"y":2}\n{"op":"terrain","kind":"bricks","dx":1,"y":2,"w":3}\n{"op":"mech","kind":"firebar","dx":4,"y":3,"speed":9.9}\n{"op":"terrain","kind":"stairs","dx":6,"h":4,"dir":"down"}',
  };

  function el(id) {
    return document.getElementById(id);
  }

  function escapeHtml(s) {
    return String(s || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }

  function onReady(fn) {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', fn);
    } else {
      fn();
    }
  }

  onReady(() => {
    const logFeed = el('log-feed');
    const teachbackList = el('teachback-list');
    const kpiBuffer = el('kpi-buffer');
    const kpiBufferBar = el('kpi-buffer-bar');
    const kpiFrontier = el('kpi-frontier');
    const kpiThroughput = el('kpi-throughput');
    const kpiStats = el('kpi-stats');
    const kpiPlayer = el('kpi-player');

    const btnStandard = el('mode-standard');
    const btnChaos = el('mode-chaos');
    const btnLLM = el('mode-llm');
    const llmBar = el('llm-config-bar');
    const btnStartPause = el('btn-start-pause');
    const btnRestart = el('btn-restart');
    const btnStall = el('btn-stall');
    const btnMute = el('btn-mute');

    const sliderScroll = el('slider-scroll');
    const valScroll = el('val-scroll');
    const sliderTps = el('slider-tps');
    const valTps = el('val-tps');

    const injectInput = el('inject-input');
    const btnInject = el('btn-inject');
    const btnClearLog = el('btn-clear-log');

    let logCount = 0;

    function appendLog({ status, tagText, code, action, hint }) {
      logCount++;
      const div = document.createElement('div');
      div.className = `log-entry status-${status}`;
      div.innerHTML =
        `<div class="log-head">` +
        `<span class="tag tag-${status}">${escapeHtml(tagText || status)}</span>` +
        `<span class="log-code">${escapeHtml(code || '')}</span>` +
        `</div>` +
        `<div class="log-action">${escapeHtml(action || '')}</div>` +
        (hint ? `<div class="log-hint">💡 ${escapeHtml(hint)}</div>` : '');

      logFeed.appendChild(div);
      while (logFeed.children.length > 90) {
        logFeed.removeChild(logFeed.firstChild);
      }
      logFeed.scrollTop = logFeed.scrollHeight;
    }

    function renderTeachBack(items) {
      if (!items || items.length === 0) {
        teachbackList.innerHTML =
          '<div class="teachback-empty">暂无纠错回传（切到「笨蛋模型压测」或下方手动注入坏指令即可观察自愈闭环）</div>';
        return;
      }
      teachbackList.innerHTML = items
        .map(
          (it) =>
            `<div class="teachback-item"><span class="teachback-code">[${escapeHtml(it.code)} ×${it.count}]</span>${escapeHtml(it.hint)}</div>`
        )
        .join('');
    }

    const controller = new window.A2LevelEngine.A2LevelGameController({
      parentId: 'game-canvas',
      onDiagnostic: (diag) => {
        const isFallback = diag.code === 'FALLBACK_EMERGENCY_TRACK';
        appendLog({
          status: isFallback ? 'FALLBACK' : diag.status,
          tagText: isFallback ? 'FALLBACK' : diag.status === 'ACCEPTED' ? 'OK' : diag.status,
          code: `#${diag.seq} ${diag.op}.${diag.kind || '-'} · ${diag.code}`,
          action: diag.action,
          hint: diag.hintForLLM,
        });
      },
      onUpstreamEvent: (ev) => {
        const f = ev.frontier || {};
        const repairs = (ev.recentRepairs || []).map((r) => r.code).join(', ');
        appendLog({
          status: ev.event === 'fallbackUsed' ? 'FALLBACK' : 'UPSTREAM',
          tagText: ev.event === 'fallbackUsed' ? 'SYNC' : 'UPSTREAM',
          code: ev.event,
          action: `cursorX=${f.cursorX} exitY=${f.exitY} buf=${f.bufferTiles}t${repairs ? ` | teachBack=[${repairs}]` : ''}`,
        });
      },
      onTelemetry: (t) => {
        const buf = t.frontier.bufferTiles;
        kpiBuffer.textContent = `${buf.toFixed(1)} 格 (${t.scrollStatus})`;
        kpiFrontier.textContent = `cursorX=${t.frontier.cursorX} · exitY=${t.frontier.exitY} · ${t.frontier.theme}`;
        const pct = Math.min(100, Math.round((buf / 40) * 100));
        kpiBufferBar.style.width = `${pct}%`;
        kpiBufferBar.style.backgroundColor =
          buf < 3 ? '#f87171' : buf < 8 ? '#fbbf24' : buf < 18 ? '#38f6ff' : '#34d399';

        const ttftSuffix = t.lastTtftMs ? ` · TTFT ${t.lastTtftMs}ms` : '';
        kpiThroughput.textContent = `${t.measuredTps || 0} tok/s (${t.effectiveScrollSpeed}格/s${ttftSuffix})`;
        kpiStats.textContent = `✓${t.stats.accepted}  🔧${t.stats.repaired}  ⚡${t.stats.fallbacks}  ✕${t.stats.dropped}`;
        const stateMap = { small: '小马里奥', big: '大马里奥', fire: '火焰马里奥' };
        kpiPlayer.textContent = `${stateMap[t.playerState] || t.playerState} · ${t.distTiles}格 · ${t.score}分`;

        renderTeachBack(t.teachBack);

        if (t.gameOver) {
          btnStartPause.textContent = '▶ 重新开始';
        } else if (!t.runActive) {
          btnStartPause.textContent = '▶ 开始卷轴';
        } else {
          btnStartPause.textContent = t.paused ? '▶ 继续' : '⏸ 暂停';
        }
      },
    });

    // Expose globally for console/automated debugging
    window.__a2level = controller;

    // Mode switching
    function setActiveModeButton(mode) {
      btnStandard.classList.toggle('active', mode === 'standard');
      btnChaos.classList.toggle('active', mode === 'chaos');
      btnLLM.classList.toggle('active', mode === 'llm');
      llmBar.classList.toggle('open', mode === 'llm');
      controller.setDirectorMode(mode);
    }

    btnStandard.addEventListener('click', () => {
      setActiveModeButton('standard');
      appendLog({ status: 'UPSTREAM', tagText: 'MODE', code: 'STANDARD_MOCK', action: '已切换为标准智能流式导演（全 17 语素节奏）' });
    });

    btnChaos.addEventListener('click', () => {
      setActiveModeButton('chaos');
      appendLog({ status: 'REPAIRED', tagText: 'MODE', code: 'CHAOS_LLM_TEST', action: '已开启「笨蛋模型压测」：持续注入裸食人花、深渊怪、超宽坑等非法指令验证兜底' });
    });

    btnLLM.addEventListener('click', () => {
      setActiveModeButton('llm');
      syncLLMConfig();
    });

    // Real LLM config binding
    const llmProvider = el('llm-provider');
    const llmEndpoint = el('llm-endpoint');
    const llmModel = el('llm-model');
    const llmApiKey = el('llm-apikey');
    const llmNoThink = el('llm-no-think');
    const btnProbeLlm = el('btn-probe-llm');

    function syncLLMConfig() {
      controller.configureLLM({
        provider: llmProvider.value,
        endpoint: llmEndpoint.value,
        model: llmModel.value,
        apiKey: llmApiKey.value,
        disableThinking: llmNoThink ? llmNoThink.checked : true,
      });
    }

    llmProvider.addEventListener('change', () => {
      if (llmProvider.value === 'sglang') {
        llmModel.value = 'Qwen/Qwen4-35B-A3B-FP8';
        if (llmEndpoint.value.includes('api.openai.com') || llmEndpoint.value.includes('generativelanguage')) {
          llmEndpoint.value = '';
        }
        llmEndpoint.placeholder = 'https://xxxx.trycloudflare.com/v1/chat/completions';
      } else if (llmProvider.value === 'gemini') {
        llmModel.value = 'gemini-2.5-flash';
        llmEndpoint.value = `https://generativelanguage.googleapis.com/v1beta/models/${llmModel.value}:streamGenerateContent`;
      } else {
        llmModel.value = 'gpt-4o-mini';
        llmEndpoint.value = 'https://api.openai.com/v1/chat/completions';
      }
      syncLLMConfig();
    });
    [llmEndpoint, llmModel, llmApiKey].forEach((inp) => inp.addEventListener('input', syncLLMConfig));
    if (llmNoThink) llmNoThink.addEventListener('change', syncLLMConfig);
    syncLLMConfig();

    if (btnProbeLlm) {
      btnProbeLlm.addEventListener('click', async () => {
        syncLLMConfig();
        setActiveModeButton('llm');
        btnProbeLlm.disabled = true;
        btnProbeLlm.textContent = '测速中...';
        appendLog({
          status: 'UPSTREAM',
          tagText: 'PROBE',
          code: 'SGLANG_BENCH_START',
          action: `正在向 ${llmEndpoint.value || '(未填Endpoint)'} 发送 1 个真实关卡小节测速请求...`,
        });
        try {
          const res = await controller.probeLLM();
          const beforeX = controller.runtime.cursorX;
          controller.injectRawJsonl(res.text);
          const tilesGenerated = controller.runtime.cursorX - beforeX;
          const tilesPerSec = res.totalMs > 0 ? ((tilesGenerated / res.totalMs) * 1000).toFixed(1) : '0';
          appendLog({
            status: 'ACCEPTED',
            tagText: 'BENCH',
            code: `TTFT ${res.ttftMs}ms · ${res.decodeTps} tok/s`,
            action: `共生成 ${res.tokens} tok / ${tilesGenerated} 格地形（等效 ${tilesPerSec} 格/s，总耗时 ${res.totalMs}ms）`,
            hint: res.decodeTps >= 25 ? '吞吐远超默认 2.5 格/s 卷轴需求，可直接点击「开始卷轴」实时游玩！' : '当前吞吐偏低，建议降低卷轴倍率或开启 MTP 投机解码。',
          });
        } catch (err) {
          appendLog({
            status: 'DROPPED',
            tagText: 'ERR',
            code: 'PROBE_FAILED',
            action: err ? err.message : String(err),
            hint: '请确认 Colab SGLang 服务已启动、CORS 代理已开启，且粘贴了正确的公网隧道 URL。',
          });
        } finally {
          btnProbeLlm.disabled = false;
          btnProbeLlm.textContent = '⚡ 测速连通';
        }
      });
    }

    // Playback actions
    btnStartPause.addEventListener('click', () => {
      if (controller.scene && controller.scene.gameOver) {
        controller.restart();
        setTimeout(() => controller.startRun(), 150);
      } else if (controller.scene && !controller.scene.runActive) {
        controller.startRun();
      } else {
        controller.togglePause();
      }
    });

    btnRestart.addEventListener('click', () => {
      logFeed.innerHTML = '';
      controller.restart();
    });

    btnStall.addEventListener('click', () => {
      controller.triggerStall(5000);
      appendLog({
        status: 'FALLBACK',
        tagText: 'STALL',
        code: 'SIMULATE_STALL_5S',
        action: '已触发 5 秒模拟断流：观察缓冲跌破 8 格自动降速，跌破 3 格触发应急铺桥！',
      });
    });

    btnMute.addEventListener('click', () => {
      const next = !controller.muted;
      controller.setMuted(next);
      btnMute.textContent = next ? '🔇 静音' : '🔊 音效';
    });

    // Sliders
    sliderScroll.addEventListener('input', () => {
      const v = Number(sliderScroll.value);
      valScroll.textContent = `${v.toFixed(1)}x`;
      controller.setScrollMultiplier(v);
    });

    sliderTps.addEventListener('input', () => {
      const v = Number(sliderTps.value);
      valTps.textContent = `${v}/s`;
      controller.setMockTokensPerSec(v);
    });

    // Preset chaos injection chips
    document.querySelectorAll('.chip[data-preset]').forEach((chip) => {
      chip.addEventListener('click', () => {
        const key = chip.getAttribute('data-preset');
        if (PRESETS[key]) {
          injectInput.value = PRESETS[key];
          controller.injectRawJsonl(PRESETS[key]);
        }
      });
    });

    btnInject.addEventListener('click', () => {
      controller.injectRawJsonl(injectInput.value);
    });

    btnClearLog.addEventListener('click', () => {
      logFeed.innerHTML = '';
    });

    // Initial welcome log
    appendLog({
      status: 'UPSTREAM',
      tagText: 'INIT',
      code: 'A2LEVEL_v0.1_READY',
      action: '当前仅铺设 12 格安全起跑台，前方为虚空前沿。按空格或点击「开始卷轴」实时流式造路！',
    });
  });
})();
