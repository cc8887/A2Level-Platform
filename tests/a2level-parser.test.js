'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { A2LevelRuntime, StreamJsonLexer } = require('../javascript/a2level/parser.js');

function collectAll(runtime, chunks) {
  const batches = [];
  for (const ch of chunks) {
    batches.push(...runtime.feedChunk(ch));
  }
  batches.push(...runtime.flush(true));
  const entities = batches.flatMap((b) => b.entities);
  const diagnostics = batches.flatMap((b) => b.diagnostics);
  return { batches, entities, diagnostics };
}

test('Stage 0 Lexer: recovers from fences, chatter, single quotes, trailing commas, split chunks & concatenated JSON', () => {
  const lexer = new StreamJsonLexer();
  const messyStream = [
    '好的，接下来我为你生成一段马里奥关卡：\n```jsonl\n',
    'data: {op: "terrain", kind: "ground", width: 8, y: 2,}\n',
    "{'op':'enemy','kind':'goombas',",
    "'dx':4}{'op':'mech','kind':'question_block','offsetX':3,'y':5,'reward':'flower'}\n",
    '```\n这是注释废话\n',
  ];

  const items = [];
  for (const part of messyStream) {
    items.push(...lexer.feed(part));
  }
  items.push(...lexer.flush());

  assert.equal(items.length, 3);
  assert.equal(items[0].obj.kind, 'ground');
  assert.equal(items[1].obj.kind, 'goombas');
  assert.equal(items[2].obj.kind, 'question_block');
  assert.ok(items[0].lexNotes.includes('LEX_FENCE_STRIPPED'));
  assert.ok(items[0].lexNotes.includes('LEX_JSON_REPAIRED'));
});

test('Alias normalization and op inference from kind', () => {
  const rt = new A2LevelRuntime();
  const { entities } = collectAll(rt, [
    '{"kind":"floor","width":6,"y":2}\n',
    '{"kind":"piranha_plant","at":3}\n',
    '{"kind":"hole","width":3}\n',
    '{"kind":"trampoline","at":1}\n',
  ]);

  assert.ok(entities.some((e) => e.op === 'terrain' && e.kind === 'ground'));
  assert.ok(entities.some((e) => e.op === 'enemy' && e.kind === 'piranha'));
  assert.ok(entities.some((e) => e.op === 'terrain' && e.kind === 'gap'));
  assert.ok(entities.some((e) => e.op === 'mech' && e.kind === 'spring'));
});

test('Piranha strict invariant: standalone piranha on ground synthesizes host pipe strictly above ground', () => {
  const rt = new A2LevelRuntime();
  const { entities, diagnostics } = collectAll(rt, [
    '{"op":"terrain","kind":"ground","w":8,"y":2}\n',
    '{"op":"enemy","kind":"piranha","dx":4,"y":2}\n',
  ]);

  const synPipe = entities.find((e) => e.kind === 'pipe' && e.synthetic === true);
  const piranha = entities.find((e) => e.kind === 'piranha');

  assert.ok(synPipe, 'should synthesize a host pipe beneath standalone piranha');
  assert.equal(synPipe.baseY, 2, 'host pipe must sit flush on ground y=2');
  assert.equal(synPipe.topY, 4, 'host pipe top must be at y=4');
  assert.ok(piranha, 'piranha must exist');
  assert.equal(piranha.hostPipeId, synPipe.id);
  assert.equal(piranha.y, synPipe.topY, 'piranha must emerge strictly above ground at pipe top');
  assert.equal(piranha.x, synPipe.x + 1, 'piranha must center on the 2-tile pipe');

  const diag = diagnostics.find((d) => d.code === 'PIRANHA_NO_HOST_PIPE');
  assert.ok(diag, 'should emit PIRANHA_NO_HOST_PIPE diagnostic');
  assert.ok(diag.hintForLLM.includes('pipe'), 'should provide actionable LLM teach-back hint');
});

test('Piranha priority ordering: snaps to pipe even if piranha appears BEFORE pipe in same span', () => {
  const rt = new A2LevelRuntime();
  const { entities } = collectAll(rt, [
    '{"op":"terrain","kind":"ground","w":8,"y":2}\n',
    '{"op":"enemy","kind":"piranha","dx":3}\n',
    '{"op":"terrain","kind":"pipe","dx":3,"h":3}\n',
  ]);

  const pipes = entities.filter((e) => e.kind === 'pipe');
  const piranha = entities.find((e) => e.kind === 'piranha');
  assert.equal(pipes.length, 1, 'should reuse the LLM pipe instead of duplicating');
  assert.equal(piranha.hostPipeId, pipes[0].id);
  assert.equal(piranha.y, 5, 'piranha sits at pipe top (baseY=2 + h=3 = 5)');
});

test('Piranha dropped over wide gap synthesizes solid ground pillar + host pipe + piranha', () => {
  const rt = new A2LevelRuntime();
  const { entities } = collectAll(rt, [
    '{"op":"terrain","kind":"gap","w":7}\n',
    '{"op":"enemy","kind":"piranha","dx":3}\n',
  ]);

  const synGround = entities.find((e) => e.kind === 'ground' && e.synthetic);
  const synPipe = entities.find((e) => e.kind === 'pipe' && e.synthetic);
  const piranha = entities.find((e) => e.kind === 'piranha');

  assert.ok(synGround, 'should synthesize ground foundation under pipe');
  assert.ok(synPipe, 'should synthesize host pipe above ground foundation');
  assert.ok(piranha && piranha.y > synGround.y, 'piranha must be strictly above ground');
});

test('Double gap guard inserts 3-tile safe ground island between consecutive gaps', () => {
  const rt = new A2LevelRuntime();
  const { entities, diagnostics } = collectAll(rt, [
    '{"op":"terrain","kind":"gap","w":3}\n',
    '{"op":"terrain","kind":"gap","w":3}\n',
  ]);

  const synIsland = entities.find((e) => e.kind === 'ground' && e.synthetic && e.w === 3);
  assert.ok(synIsland, 'must insert a 3-tile synthetic island between consecutive gaps');
  assert.ok(diagnostics.some((d) => d.code === 'DOUBLE_GAP_SEPARATED'));
  assert.equal(rt.cursorX, 12 + 3 + 3 + 3, 'cursorX reflects gap(3) + island(3) + gap(3)');
});

test('Deferred Staging Span: wide gap w=6 allowed with moving_platform, auto-bridged when bare without shifting cursorX', () => {
  // Case A: Bridged wide gap
  const rtBridged = new A2LevelRuntime();
  const resA = collectAll(rtBridged, [
    '{"op":"terrain","kind":"gap","w":6}\n',
    '{"op":"mech","kind":"moving_platform","dx":1,"y":3,"w":3,"axis":"x","amp":2,"period":3}\n',
    '{"op":"terrain","kind":"ground","w":6,"y":2}\n',
  ]);
  assert.ok(!resA.diagnostics.some((d) => d.code === 'UNREACHABLE_AUTO_BRIDGED'));
  assert.equal(rtBridged.cursorX, 12 + 6 + 6);

  // Case B: Bare wide gap w=7 -> auto-bridges mid-gap while preserving cursorX
  const rtBare = new A2LevelRuntime();
  const resB = collectAll(rtBare, [
    '{"op":"terrain","kind":"gap","w":7}\n',
    '{"op":"terrain","kind":"ground","w":6,"y":2}\n',
  ]);
  const synStep = resB.entities.find((e) => e.kind === 'platform' && e.synthetic);
  assert.ok(synStep, 'must synthesize stepping platform in bare wide gap');
  assert.ok(resB.diagnostics.some((d) => d.code === 'UNREACHABLE_AUTO_BRIDGED'));
  assert.equal(rtBare.cursorX, 12 + 7 + 6, 'cursorX must NOT drift after gap bridging');
});

test('Ground step-up > 3 tiles synthesizes launch spring (dy=4) or clamps (dy=6)', () => {
  const rt = new A2LevelRuntime();
  const { entities } = collectAll(rt, [
    '{"op":"terrain","kind":"ground","w":6,"y":2}\n',
    '{"op":"terrain","kind":"ground","w":6,"y":6}\n', // y clamped to 5, dy=3 ok; let's test ground y=1 -> bridge y=5 (dy=4)
    '{"op":"terrain","kind":"ground","w":6,"y":1}\n',
    '{"op":"terrain","kind":"bridge","w":5,"y":5}\n',
  ]);

  const synSpring = entities.find((e) => e.kind === 'spring' && e.synthetic);
  assert.ok(synSpring, 'dy=4 step-up from ground(y=1) to bridge(y=5) should synthesize a launch spring');
  assert.equal(synSpring.y, 1);
});

test('Anti-crush constraints: low bricks/platform lifted to floorY+3, down-stairs h=4 clamped to 3', () => {
  const rt = new A2LevelRuntime();
  const { entities, diagnostics } = collectAll(rt, [
    '{"op":"terrain","kind":"ground","w":12,"y":2}\n',
    '{"op":"terrain","kind":"bricks","dx":1,"y":3,"w":3}\n',
    '{"op":"terrain","kind":"platform","dx":5,"y":2,"w":3}\n',
    '{"op":"terrain","kind":"stairs","dx":7,"h":4,"dir":"down"}\n',
  ]);

  const bricks = entities.find((e) => e.kind === 'bricks');
  const plat = entities.find((e) => e.kind === 'platform');
  const stairs = entities.find((e) => e.kind === 'stairs');

  assert.equal(bricks.y, 5, 'bricks over y=2 ground must lift to y=5 (floorY+3)');
  assert.equal(plat.y, 5, 'platform over y=2 ground must lift to y=5 (floorY+3)');
  assert.equal(stairs.h, 3, 'downward stairs on flat ground must clamp h=4 -> 3 to avoid vertical crush wall');
  assert.ok(diagnostics.some((d) => d.code === 'DOWN_STAIRS_CLAMPED'));
});

test('Ground enemy constraints: floating snapped down, wide-abyss goomba converted to paratroopa, density capped at 3/8 tiles', () => {
  const rt = new A2LevelRuntime();
  const { entities, diagnostics } = collectAll(rt, [
    '{"op":"terrain","kind":"ground","w":8,"y":2}\n',
    '{"op":"enemy","kind":"goomba","dx":2,"y":9}\n',
    '{"op":"enemy","kind":"koopa","dx":3,"y":2}\n',
    '{"op":"enemy","kind":"goomba","dx":4,"y":2}\n',
    '{"op":"enemy","kind":"goomba","dx":5,"y":2}\n', // 4th enemy in 8-tile window -> capped!
    '{"op":"terrain","kind":"gap","w":6}\n',
    '{"op":"enemy","kind":"goomba","dx":3,"y":2}\n', // middle of wide abyss -> converted to paratroopa!
  ]);

  const snappedGoomba = entities.find((e) => e.kind === 'goomba' && e.x === 14);
  assert.equal(snappedGoomba.y, 2, 'floating goomba y=9 snapped to ground y=2');
  assert.ok(diagnostics.some((d) => d.code === 'ENEMY_DENSITY_CAP'), '4th enemy in window dropped');

  const converted = entities.find((e) => e.kind === 'paratroopa');
  assert.ok(converted, 'goomba stranded in wide abyss converted to aerial paratroopa');
  assert.ok(converted.y >= 4, 'converted paratroopa floats safely above abyss');
});

test('Spring placed inside gap snaps to gap left lip and clears overhead bricks', () => {
  const rt = new A2LevelRuntime();
  const { entities, diagnostics } = collectAll(rt, [
    '{"op":"terrain","kind":"ground","w":6,"y":2}\n',
    '{"op":"terrain","kind":"gap","w":5}\n',
    '{"op":"mech","kind":"spring","dx":2,"power":2.5}\n',
  ]);

  const spring = entities.find((e) => e.kind === 'spring');
  assert.ok(spring);
  assert.equal(spring.x, 17, 'spring inside gap [18..23) snaps to left lip x=17');
  assert.equal(spring.y, 2);
  assert.equal(spring.power, 1.8, 'excessive spring power clamped to 1.8');
  assert.ok(diagnostics.some((d) => d.code === 'SPRING_IN_GAP_MOVED'));
  // Gap w=5 should be considered bridged by the launch spring (maxSafe=6)!
  assert.ok(!diagnostics.some((d) => d.code === 'UNREACHABLE_AUTO_BRIDGED'));
});

test('Firebar speed clamping, spacing guard, mystery smart drop, and coins lifted above solid', () => {
  const rt = new A2LevelRuntime();
  rt.setPlayerContext({ state: 'big' });
  const { entities, diagnostics } = collectAll(rt, [
    '{"op":"terrain","kind":"ground","w":10,"y":2}\n',
    '{"op":"mech","kind":"firebar","dx":2,"y":4,"len":5,"speed":9.9}\n',
    '{"op":"mech","kind":"firebar","dx":3,"y":4,"len":4,"speed":1.5}\n', // too close!
    '{"op":"mech","kind":"mystery","dx":6,"y":2,"drop":"smart"}\n', // y=2 too low -> lift to 5; big -> fire!
    '{"op":"mech","kind":"coin_line","dx":1,"y":1,"count":3}\n', // y=1 inside ground -> lift to 3!
  ]);

  const firebars = entities.filter((e) => e.kind === 'firebar');
  assert.ok(firebars.length >= 1);
  assert.equal(firebars[0].speed, 2.4, 'firebar speed clamped to 2.4');
  if (firebars.length === 2) {
    assert.ok(Math.abs(firebars[1].x - firebars[0].x) >= 4, 'firebars spaced at least 4 tiles apart');
  } else {
    assert.ok(diagnostics.some((d) => d.code === 'FIREBAR_TOO_CLOSE'));
  }

  const mystery = entities.find((e) => e.kind === 'mystery');
  assert.equal(mystery.y, 5, 'mystery lifted to floorY+3');
  assert.equal(mystery.drop, 'fire', 'smart drop upgrades to fire when player is big');

  const coins = entities.find((e) => e.kind === 'coin_line');
  assert.ok(coins.points.every((p) => p.y >= 3), 'all coins lifted above ground y=2');
});

test('Emergency fallback bridge and LLM teach-back payload generation', () => {
  const rt = new A2LevelRuntime();
  collectAll(rt, [
    '{"op":"terrain","kind":"ground","w":6,"y":2}\n',
    '{"op":"enemy","kind":"piranha","dx":2}\n',
    '{"op":"terrain","kind":"bricks","dx":4,"y":2,"w":2}\n',
  ]);

  const beforeCursor = rt.cursorX;
  const { fallbackEvent } = rt.injectEmergencyBridge(6);
  assert.equal(rt.cursorX, beforeCursor + 6);
  assert.equal(fallbackEvent.event, 'fallbackUsed');
  assert.equal(fallbackEvent.frontier.cursorX, beforeCursor + 6);

  const payload = rt.buildNeedMoreTrackPayload();
  assert.equal(payload.event, 'needMoreTrack');
  assert.ok(payload.recentRepairs.length >= 1, 'teach-back should summarize recent repair hints');
  assert.ok(payload.recentRepairs.some((r) => r.code === 'PIRANHA_NO_HOST_PIPE'));
});

test('Quality telemetry: accurate JSON error rates, client repair rates, truncated tail accounting, and emergency bridge exclusion', () => {
  const rt = new A2LevelRuntime();
  // 1) Clean valid JSON + clean semantic op -> strict OK, accepted
  // 2) Clean valid JSON + semantic repair (standalone piranha) -> strict OK, repaired
  // 3) Single-quoted trailing-comma JSON (syntax repaired) -> syntax error (recovered), repaired
  // 4) Unparseable broken JSON -> hard parse failed, dropped
  // 5) Truncated JSON tail at flush -> hard parse failed, dropped
  collectAll(rt, [
    '{"op":"terrain","kind":"ground","w":8,"y":2}\n',
    '{"op":"enemy","kind":"piranha","dx":4}\n',
    "{'op':'enemy','kind':'goomba','dx':2,'y':2,}\n",
    '{op: "terrain", broken::: }\n',
    '{"op":"terrain","kind":"ground","w":',
  ]);

  // Trigger an emergency bridge — must NOT pollute AI op / JSON error metrics
  rt.injectEmergencyBridge(6);

  const q = rt.getQualityMetrics(5);
  assert.equal(q.jsonAttempted, 5, 'should count all 5 JSON objects including truncated tail');
  assert.equal(q.jsonStrictOk, 2, 'only first 2 were strict JSON.parse valid');
  assert.equal(q.jsonSyntaxRepaired, 1, 'line 3 required tolerant JSON syntax repair');
  assert.equal(q.jsonParseFailed, 2, 'lines 4 & 5 failed JSON parsing');
  assert.equal(q.jsonParseErrorRate, 0.4, '2/5 = 40% hard JSON parse error rate');
  assert.equal(q.jsonSyntaxErrorRate, 0.6, '3/5 = 60% strict JSON syntax error rate');

  assert.equal(q.aiOpsTotal, 5, 'emergency bridge excluded from aiOpsTotal');
  assert.equal(q.aiAccepted + q.aiRepaired + q.aiDropped, q.aiOpsTotal);
  assert.equal(q.aiAccepted, 1);
  assert.equal(q.aiRepaired, 2);
  assert.equal(q.aiDropped, 2);
  assert.equal(q.fallbacks, 1);
  assert.equal(q.clientRepairRate, 0.4, '2/5 = 40% client compatibility repair rate');
  assert.equal(q.clientInterventionRate, 0.8, '4/5 = 80% total client intervention rate');
  assert.equal(q.directAcceptRate, 0.2, '1/5 = 20% direct accept rate');
  assert.ok(q.topRepairCodes.some((r) => r.code === 'LEX_PARSE_FAILED'));
  assert.ok(q.topRepairCodes.some((r) => r.code === 'PIRANHA_NO_HOST_PIPE'));
});

test('Quality telemetry: secondary span repairs (double gap & bare wide gap) keep 1:1 aiOpsTotal and support per-stage delta', () => {
  const rt = new A2LevelRuntime();
  collectAll(rt, [
    '{"op":"terrain","kind":"gap","w":3}\n',
    '{"op":"terrain","kind":"gap","w":3}\n', // triggers DOUBLE_GAP_SEPARATED
  ]);

  const snap1 = rt.getStatsSnapshot();
  const q1 = rt.getQualityMetrics();
  assert.equal(q1.aiOpsTotal, 2, 'double gap should still count as 2 AI ops, not 3');
  assert.equal(q1.aiAccepted, 1);
  assert.equal(q1.aiRepaired, 1);
  assert.equal(q1.clientRepairRate, 0.5);

  // Stage 2: bare wide gap w=7 (triggers UNREACHABLE_AUTO_BRIDGED) + clean ground
  collectAll(rt, [
    '{"op":"terrain","kind":"ground","w":6,"y":2}\n',
    '{"op":"terrain","kind":"gap","w":7}\n',
    '{"op":"terrain","kind":"ground","w":6,"y":2}\n',
  ]);
  const snap2 = rt.getStatsSnapshot();
  const delta = A2LevelRuntime.computeQualityDelta(snap1, snap2);
  assert.equal(delta.aiOpsTotal, 3, 'stage 2 had 3 AI ops');
  assert.equal(delta.aiAccepted, 2);
  assert.equal(delta.aiRepaired, 1, 'bare wide gap upgrades from ACCEPTED to REPAIRED');
  assert.equal(delta.aiDropped, 0);
});

