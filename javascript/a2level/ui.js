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
    const kpiJsonErr = el('kpi-json-err');
    const kpiJsonSub = el('kpi-json-sub');
    const kpiRepairRate = el('kpi-repair-rate');
    const kpiRepairSub = el('kpi-repair-sub');
    const kpiTopRepairs = el('kpi-top-repairs');

    const btnStandard = el('mode-standard');
    const btnChaos = el('mode-chaos');
    const btnLLM = el('mode-llm');
    const llmBar = el('llm-config-bar');
    const btnStartPause = el('btn-start-pause');
    const btnGodFlight = el('btn-god-flight');
    const btnStressSweep = el('btn-stress-sweep');
    const btnRestart = el('btn-restart');
    const btnStall = el('btn-stall');
    const btnMute = el('btn-mute');

    const sliderScroll = el('slider-scroll');
    const valScroll = el('val-scroll');
    const chkStrictScroll = el('chk-strict-scroll');
    const sliderTps = el('slider-tps');
    const valTps = el('val-tps');

    const sweepPanel = el('sweep-panel');
    const sweepStatusPill = el('sweep-status-pill');
    const sweepSpeedsInput = el('sweep-speeds');
    const sweepDurationInput = el('sweep-duration');
    const btnSweepRun = el('btn-sweep-run');
    const btnSweepStop = el('btn-sweep-stop');
    const btnSweepCopy = el('btn-sweep-copy');
    const btnSweepClose = el('btn-sweep-close');
    const sweepSummaryEl = el('sweep-summary');
    const sweepTbody = el('sweep-tbody');

    const injectInput = el('inject-input');
    const btnInject = el('btn-inject');
    const btnClearLog = el('btn-clear-log');

    let logCount = 0;
    let lastSweepSnapshot = null;

    function fmtPct(ratio) {
      return `${((Number(ratio) || 0) * 100).toFixed(1)}%`;
    }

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

    function renderQualityKPIs(q) {
      if (!q) return;
      if (kpiJsonErr) {
        kpiJsonErr.textContent = `${fmtPct(q.jsonParseErrorRate)} / ${fmtPct(q.jsonSyntaxErrorRate)}`;
        kpiJsonErr.style.color =
          q.jsonParseErrorRate > 0.05 ? '#f87171' : q.jsonSyntaxErrorRate > 0.05 ? '#fbbf24' : '#34d399';
      }
      if (kpiJsonSub) {
        kpiJsonSub.textContent = `共 ${q.jsonAttempted} 条 · 合法 ${q.jsonStrictOk} · 语法修复 ${q.jsonSyntaxRepaired} · 围栏 ${q.lexFenceStripped} · 失败 ${q.jsonParseFailed}`;
      }
      if (kpiRepairRate) {
        kpiRepairRate.textContent = fmtPct(q.clientRepairRate);
        kpiRepairRate.style.color =
          q.clientRepairRate > 0.3 ? '#f87171' : q.clientRepairRate > 0.1 ? '#fbbf24' : '#34d399';
      }
      if (kpiRepairSub) {
        kpiRepairSub.textContent = `总介入 ${fmtPct(q.clientInterventionRate)} · 直通 ${fmtPct(q.directAcceptRate)} · 修${q.aiRepaired}/弃${q.aiDropped}/总${q.aiOpsTotal}`;
      }
      if (kpiTopRepairs) {
        if (q.topRepairCodes && q.topRepairCodes.length > 0) {
          kpiTopRepairs.innerHTML = q.topRepairCodes
            .map(
              (r) =>
                `<span class="repair-chip" title="占比 ${fmtPct(r.ratio)}">${escapeHtml(r.code)} ×${r.count}</span>`
            )
            .join('');
        } else {
          kpiTopRepairs.innerHTML = '';
        }
      }
    }

    function verdictBadge(verdict) {
      if (verdict === 'PASS') return '<span class="verdict-PASS">✓ 稳态通过</span>';
      if (verdict === 'MARGINAL') return '<span class="verdict-MARGINAL">⚠ 临界吃紧</span>';
      return '<span class="verdict-STARVED">✕ 追不上</span>';
    }

    function renderSweepPanel(sw) {
      if (!sw || !sweepTbody) return;
      lastSweepSnapshot = sw;

      btnSweepRun.disabled = sw.active;
      btnSweepStop.disabled = !sw.active;
      btnSweepCopy.disabled = !sw.results || sw.results.length === 0;
      btnStressSweep.classList.toggle('active', sweepPanel.classList.contains('open') || sw.active);

      if (sw.active) {
        sweepStatusPill.className = 'sweep-pill running';
        if (sw.phase === 'warmup') {
          sweepStatusPill.textContent = `预热缓冲 ${sw.phaseElapsedSec}s`;
        } else if (sw.phase === 'refill') {
          sweepStatusPill.textContent = `回充缓冲 -> ${sw.currentSpeed}格/s`;
        } else {
          sweepStatusPill.textContent = `压测中 [${sw.stageIndex + 1}/${sw.totalStages}] ${sw.currentSpeed}格/s`;
        }
      } else if (sw.phase === 'completed') {
        sweepStatusPill.className = 'sweep-pill done';
        sweepStatusPill.textContent = '压测完成';
      } else if (sw.phase === 'stopped') {
        sweepStatusPill.className = 'sweep-pill';
        sweepStatusPill.textContent = '已停止';
      } else {
        sweepStatusPill.className = 'sweep-pill';
        sweepStatusPill.textContent = '就绪';
      }

      if (sw.summary) {
        const s = sw.summary;
        const q = s.overallQuality || {};
        sweepSummaryEl.innerHTML =
          `实测最高稳态卷轴速度：<strong>${s.maxSustainableSpeed > 0 ? s.maxSustainableSpeed.toFixed(1) + ' 格/s' : '未达稳态'}</strong>` +
          `（无应急桥最高 <strong>${s.maxZeroFallbackSpeed > 0 ? s.maxZeroFallbackSpeed.toFixed(1) + ' 格/s' : '0 格/s'}</strong>） · ` +
          `平均吞吐 <strong>${s.avgDecodeTps} tok/s</strong> / TTFT <strong>${s.avgTtftMs}ms</strong>（约 ${s.avgTokPerTile} tok/格，含TTFT理论上限 <strong>${s.effectiveCeiling} 格/s</strong>） · ` +
          `AI JSON 错率 <strong>${fmtPct(q.jsonParseErrorRate)}</strong>（语法瑕疵 ${fmtPct(q.jsonSyntaxErrorRate)}） · ` +
          `端侧兼容修复率 <strong>${fmtPct(q.clientRepairRate)}</strong>（总介入 ${fmtPct(q.clientInterventionRate)}）`;
      } else if (sw.active) {
        const cs = sw.currentStage;
        sweepSummaryEl.innerHTML = cs
          ? `正在压测 <strong>${cs.targetSpeed.toFixed(1)} 格/s</strong>（${cs.elapsedSec}/${cs.durationSec}s）：当前最低缓冲 <strong>${cs.minBufferTiles} 格</strong>，本档应急桥 <strong>${cs.emergencyBridges}</strong> 次，已完成小节 ${cs.beatsCompleted}。`
          : sw.phase === 'warmup'
          ? `正在等待首个 AI 关卡小节将缓冲拉升至 ≥15 格后再开始恒速计时（已等待 ${sw.phaseElapsedSec}s）...`
          : `正在档位间将缓冲回充至 ≥15 格，确保下一档 <strong>${sw.currentSpeed} 格/s</strong> 独立公平测试...`;
      }

      const rows = [];
      for (const r of sw.results) {
        const netSign = r.netBufferDelta >= 0 ? '+' : '';
        rows.push(
          `<tr>` +
            `<td>${r.targetSpeed.toFixed(1)}</td>` +
            `<td>${r.genTilesPerSec.toFixed(2)}</td>` +
            `<td>${r.avgDecodeTps} tok/s</td>` +
            `<td>${r.avgTtftMs}ms</td>` +
            `<td>${r.minBufferTiles.toFixed(1)}t</td>` +
            `<td>${netSign}${r.netBufferDelta.toFixed(1)}t</td>` +
            `<td>${r.emergencyBridges}</td>` +
            `<td>${fmtPct(r.jsonParseErrorRate)} / ${fmtPct(r.jsonSyntaxErrorRate)}</td>` +
            `<td>${fmtPct(r.clientRepairRate)}</td>` +
            `<td>${verdictBadge(r.verdict)}</td>` +
          `</tr>`
        );
      }

      if (sw.active && sw.currentStage) {
        const cs = sw.currentStage;
        rows.push(
          `<tr style="background: rgba(56, 246, 255, 0.08);">` +
            `<td>${cs.targetSpeed.toFixed(1)} ⏳</td>` +
            `<td>${cs.elapsedSec}/${cs.durationSec}s</td>` +
            `<td>${controller.measuredTps || 0} tok/s</td>` +
            `<td>${controller.lastTtftMs || 0}ms</td>` +
            `<td>${cs.minBufferTiles.toFixed(1)}t</td>` +
            `<td>buf=${cs.endBufferTiles.toFixed(1)}t</td>` +
            `<td>${cs.emergencyBridges}</td>` +
            `<td>-</td>` +
            `<td>-</td>` +
            `<td style="color:#38f6ff;">测试中...</td>` +
          `</tr>`
        );
      }

      sweepTbody.innerHTML = rows.length
        ? rows.join('')
        : '<tr><td colspan="10" class="sweep-empty">暂无压测记录</td></tr>';
    }

    function buildSweepMarkdown(sw) {
      if (!sw || !sw.results || !sw.results.length) return '';
      const lines = [
        `### A2Level 多档卷轴速度压测报告`,
        `- 导演模式: ${controller.directorKind === 'llm' ? `${el('llm-model').value} (${el('llm-endpoint').value})` : controller.mockDirector.mode}`,
      ];
      if (sw.summary) {
        const s = sw.summary;
        const q = s.overallQuality || {};
        lines.push(
          `- 实测最高稳态卷轴速度: **${s.maxSustainableSpeed} 格/s**（无应急桥最高 ${s.maxZeroFallbackSpeed} 格/s）`,
          `- 平均 Decode 吞吐: **${s.avgDecodeTps} tok/s** · 平均 TTFT: **${s.avgTtftMs} ms** · 消耗密度: **${s.avgTokPerTile} tok/格**（含 TTFT 理论上限 ${s.effectiveCeiling} 格/s）`,
          `- AI JSON 错误率: **${fmtPct(q.jsonParseErrorRate)}**（严格语法瑕疵率 ${fmtPct(q.jsonSyntaxErrorRate)}，共 ${q.jsonAttempted} 条）`,
          `- 端侧兼容修复率: **${fmtPct(q.clientRepairRate)}**（总介入率 ${fmtPct(q.clientInterventionRate)}，直通率 ${fmtPct(q.directAcceptRate)}，共 ${q.aiOpsTotal} 条 AI 指令）`
        );
      }
      lines.push(
        '',
        '| 档位(格/s) | AI产路(格/s) | Decode | TTFT | 最低缓冲 | 净缓冲变化 | 应急桥 | JSON错率(硬/语法) | 端侧修复率 | 结论 |',
        '|---:|---:|---:|---:|---:|---:|---:|---:|---:|:---|'
      );
      for (const r of sw.results) {
        const sign = r.netBufferDelta >= 0 ? '+' : '';
        lines.push(
          `| ${r.targetSpeed.toFixed(1)} | ${r.genTilesPerSec.toFixed(2)} | ${r.avgDecodeTps} tok/s | ${r.avgTtftMs}ms | ${r.minBufferTiles.toFixed(1)}t | ${sign}${r.netBufferDelta.toFixed(1)}t | ${r.emergencyBridges} | ${fmtPct(r.jsonParseErrorRate)} / ${fmtPct(r.jsonSyntaxErrorRate)} | ${fmtPct(r.clientRepairRate)} | ${r.verdict} |`
        );
      }
      return lines.join('\n');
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
      onSweepUpdate: (sw) => {
        renderSweepPanel(sw);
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
        const godTag = t.godFlightMode ? '🛸无敌飞行 · ' : '';
        kpiPlayer.textContent = `${godTag}${stateMap[t.playerState] || t.playerState} · ${t.distTiles}格 · ${t.score}分`;

        renderQualityKPIs(t.quality);
        renderTeachBack(t.teachBack);

        if (btnGodFlight) {
          btnGodFlight.classList.toggle('active', !!t.godFlightMode);
          btnGodFlight.textContent = t.godFlightMode ? '🛸 飞行无敌: ON' : '🛸 飞行无敌 (G)';
        }
        if (chkStrictScroll && chkStrictScroll.checked !== !!t.strictScroll) {
          chkStrictScroll.checked = !!t.strictScroll;
        }
        if (valScroll && t.baseScrollSpeed) {
          const target = (t.baseScrollSpeed * (t.userScrollMultiplier || 1)).toFixed(1);
          valScroll.textContent = `${Number(sliderScroll.value).toFixed(1)}x (${target}格/s)`;
        }
        if (t.sweep && (t.sweep.active || sweepPanel.classList.contains('open'))) {
          renderSweepPanel(t.sweep);
        }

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
          const beforeStats = controller.runtime.getStatsSnapshot();
          const res = await controller.probeLLM();
          const beforeX = controller.runtime.cursorX;
          controller.injectRawJsonl(res.text);
          const tilesGenerated = controller.runtime.cursorX - beforeX;
          const tilesPerSec = res.totalMs > 0 ? ((tilesGenerated / res.totalMs) * 1000).toFixed(1) : '0';
          const qDelta = window.A2LevelParser.A2LevelRuntime.computeQualityDelta(
            beforeStats,
            controller.runtime.getStatsSnapshot()
          );
          appendLog({
            status: 'ACCEPTED',
            tagText: 'BENCH',
            code: `TTFT ${res.ttftMs}ms · ${res.decodeTps} tok/s`,
            action: `共生成 ${res.tokens} tok / ${tilesGenerated} 格（${tilesPerSec} 格/s）· JSON错率 ${fmtPct(qDelta.jsonParseErrorRate)} · 端侧修复率 ${fmtPct(qDelta.clientRepairRate)}`,
            hint: res.decodeTps >= 25 ? '吞吐满足实时卷轴需求，可点击「🏁 阶梯压测」或「开始卷轴」测试极限速度！' : '当前吞吐偏低，建议降低卷轴倍率或开启 MTP 投机解码。',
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

    // God-Flight & Speed Sweep actions
    if (btnGodFlight) {
      btnGodFlight.addEventListener('click', () => {
        const next = controller.toggleGodFlightMode();
        btnGodFlight.classList.toggle('active', next);
        btnGodFlight.textContent = next ? '🛸 飞行无敌: ON' : '🛸 飞行无敌 (G)';
        appendLog({
          status: 'UPSTREAM',
          tagText: 'TEST',
          code: next ? 'GOD_FLIGHT_ON' : 'GOD_FLIGHT_OFF',
          action: next
            ? '已开启飞行+无敌测试模式：支持 WASD/方向键 4 向飞行，松手自动悬停巡航，穿墙无伤防摔死。'
            : '已关闭飞行无敌模式，恢复正常马里奥重力与碰撞。',
        });
      });
    }

    if (btnStressSweep) {
      btnStressSweep.addEventListener('click', () => {
        const nextOpen = !sweepPanel.classList.contains('open');
        sweepPanel.classList.toggle('open', nextOpen);
        btnStressSweep.classList.toggle('active', nextOpen || controller.sweep.active);
        if (nextOpen && controller.sweep) {
          renderSweepPanel(controller.getSweepSnapshot());
        }
      });
    }

    if (btnSweepClose) {
      btnSweepClose.addEventListener('click', () => {
        sweepPanel.classList.remove('open');
        btnStressSweep.classList.toggle('active', controller.sweep.active);
      });
    }

    if (btnSweepRun) {
      btnSweepRun.addEventListener('click', () => {
        if (controller.directorKind === 'llm') syncLLMConfig();
        const speeds = (sweepSpeedsInput.value || '')
          .split(/[,\s]+/)
          .map((s) => Number(s.trim()))
          .filter((n) => Number.isFinite(n) && n >= 0.5 && n <= 15);
        const stageDurationSec = Number(sweepDurationInput.value) || 14;
        if (!speeds.length) {
          appendLog({ status: 'DROPPED', tagText: 'SWEEP', code: 'INVALID_SPEEDS', action: '请输入逗号分隔的有效速度列表，例如 2.0,2.5,3.0,3.5,4.0' });
          return;
        }
        sweepPanel.classList.add('open');
        controller.startScrollSpeedSweep({ speeds, stageDurationSec });
        appendLog({
          status: 'UPSTREAM',
          tagText: 'SWEEP',
          code: 'SCROLL_SWEEP_START',
          action: `启动多档卷轴速度压测：梯队 [${speeds.join(', ')}] 格/s，每档 ${stageDurationSec}s（已自动开启飞行无敌 + 恒速禁用弹性降速）`,
        });
      });
    }

    if (btnSweepStop) {
      btnSweepStop.addEventListener('click', () => {
        controller.stopScrollSpeedSweep(true);
        appendLog({ status: 'REPAIRED', tagText: 'SWEEP', code: 'SCROLL_SWEEP_STOPPED', action: '已手动停止阶梯压测并汇总已完成档位数据。' });
      });
    }

    if (btnSweepCopy) {
      btnSweepCopy.addEventListener('click', async () => {
        const md = buildSweepMarkdown(lastSweepSnapshot || controller.getSweepSnapshot());
        if (!md) return;
        try {
          await navigator.clipboard.writeText(md);
          btnSweepCopy.textContent = '✓ 已复制';
          setTimeout(() => {
            btnSweepCopy.textContent = '📋 复制报告';
          }, 1600);
        } catch (_e) {
          appendLog({ status: 'UPSTREAM', tagText: 'REPORT', code: 'MARKDOWN_REPORT', action: md });
        }
      });
    }

    if (chkStrictScroll) {
      chkStrictScroll.addEventListener('change', () => {
        controller.setStrictScroll(chkStrictScroll.checked);
        appendLog({
          status: 'UPSTREAM',
          tagText: 'SCROLL',
          code: chkStrictScroll.checked ? 'STRICT_SCROLL_ON' : 'ELASTIC_SCROLL_ON',
          action: chkStrictScroll.checked
            ? '已开启恒速压测模式：禁用缓冲低于 8 格时的 0.45x 弹性降速。'
            : '已恢复弹性降速保护。',
        });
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
      const base = (controller.scene && controller.scene.baseScrollSpeed) || 2.5;
      valScroll.textContent = `${v.toFixed(1)}x (${(base * v).toFixed(1)}格/s)`;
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
      action: '当前仅铺设 12 格安全起跑台，前方为虚空前沿。可点击「🛸 飞行无敌 (G)」或「🏁 阶梯压测」专心压测吞吐与容错率！',
    });
  });
})();
