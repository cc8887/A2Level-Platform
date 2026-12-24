# A2Level Protocol Specification v0.1 (Draft)

> **定位**：仿照 A2UI（声明式数据、流式增量下发、结构与状态解耦、能力协商与护栏校验）设计的 **2D 横版卷轴关卡实时流式生成协议**。
> **核心玩法前提**：开局前方无路，卷轴持续推动玩家向右前进，大模型沿生成前沿（Frontier Cursor）实时流式铺设 **地形（Terrain）、怪物（Enemy）、机关（Mech）**。
> **参考实现底座**：`Super-Mario-Phaser`（Phaser 3 + Canvas）。

---

## 1. 坐标系与物理契约（LLM-Friendly Grid）

为消除不同浏览器分辨率差异并降低大模型坐标计算错误，协议强制使用**与分辨率无关的整数瓦片网格**：

- **网格尺寸**：可视窗口默认 `20 × 12` 格（原生 `16×16 px`，客户端 3× 缩放为 `48 px/格`，逻辑画布 `960 × 576`）。
- **X 轴（前进轴）**：向右递增（单位：格）。采用**前沿游标模型（Frontier Cursor）**：
  - 引擎维护当前已铺设地形的最右端 `cursorX` 及末端通行高度 `exitY`。
  - **主地形指令（Advances Cursor）**默认从当前 `cursorX` 自动无缝向右衔接，并推进 `cursorX += w`（大模型无需手算绝对 X 坐标）。
  - **叠加物指令（Overlay：砖块、怪物、机关、金币）**默认使用 `dx`（相对**上一条主地形起点**或**指定 `anchor` 节点**的偏移），也支持绝对 `x`。
- **Y 轴（高度轴，向上递增）**：
  - `y = 0`：底部深渊（掉落即死）。
  - `y = 2`：标准地面顶面高度（地面占 `y = 0..2`）。
  - `y = 11`：屏幕顶端安全上限。
  - *注：客户端 Phaser Adapter 负责将 `y` 转换为画布像素 `pixelY = (12 - y) * 48`。*

### 标准物理包络（客户端握手时上报 `physicsProfile`）

| 参数 | 数值（格制） | 说明 |
| :--- | :--- | :--- |
| `tilePx` | `48` (16×3) | 单格渲染像素 |
| `viewportTiles` | `[20, 12]` | 可视区域宽高 |
| `runSpeed` | `7.5 tiles/s` | 马里奥最大水平跑速 |
| `scrollSpeed` | `2.5 tiles/s` | 默认强制卷轴速度（可动态调速） |
| `maxJumpH` | `4.2 tiles` | 最大跳跃高度（单次可稳跳上 +3 格台阶） |
| `safeGapFlat` | `4 tiles` | 平地安全最大沟壑宽度（理论极限 ~6.5 格） |
| `safeStepUp` | `3 tiles` | 单步最大无辅助攀爬高差 |

---

## 2. 底座盘点与 v0.1 元素目录（Catalog）

基于 `Super-Mario-Phaser` 现有素材与机制盘点，v0.1 目录优先**零成本盘活项目自带素材**，并补齐少量强卷轴核心机关：

### 2.1 地形（Terrain）—— 决定通行骨架

| 原语 `kind` | 推进游标? | 参数 | 底座来源 | 说明 |
| :--- | :---: | :--- | :--- | :--- |
| `ground` | 是 | `w` (2..16), `y` (1..5), `theme?` | 已有 (`floorbricks`) | 实心地面段，更新 `exitY = y` |
| `gap` | 是 | `w` (2..4) | 已有 (镂空) | 深渊沟壑（护栏限制平地 ≤4 格，上坡 ≤3 格） |
| `bridge` | 是 | `w` (3..10), `y` (2..7) | 轻量扩展 (`block` 复用) | 单向可穿过的悬空木桥/空路，无底部实心填充 |
| `platform` | 否 | `dx`, `y`, `w` (2..8), `oneWay?` | 已有 (`block`/`immovableBlock`) | 悬空平台（可设单向穿透，适合高空路线） |
| `bricks` | 否 | `dx`, `y`, `w` (1..6) | 已有 (`block`) | 可顶碎普通砖排（大马里奥可顶碎） |
| `stairs` | 否 | `dx`, `baseY?`, `h` (2..4), `dir` (`up`/`down`) | 已有 (`immovableBlock`) | 阶梯方块，帮助平缓升/降高度 |
| `pipe` | 否 | `dx`, `baseY?`, `h` (2..4), `piranha?` | **素材已有未接线** (`vertical-*-tube`) | 经典绿色水管（宽 2 格），可选挂接食人花 |

### 2.2 怪物（Enemy）—— 进入视野右边缘 +2 格自动唤醒

| 原语 `kind` | 参数 | 底座来源 | 行为特征 |
| :--- | :--- | :--- | :--- |
| `goomba` | `dx`, `y?`, `dir?` (`-1`/`1`), `edgeTurn?` | 已有 (`goomba`) | 基础巡逻怪，可踩死/火球击杀 |
| `koopa` | `dx`, `y?`, `dir?`, `edgeTurn?` | **素材+动画已有未接线** (`koopa` + `shell`) | 踩后缩壳，再次踢壳可沿地面高速清场，非常适合卷轴连杀 |
| `piranha` | 附着在 `pipe` (`piranha: true`) 或独立指定 `period` | 轻量绘制像素精灵 | 周期性从水管伸缩，逼迫玩家踩准卷轴节奏跳越 |
| `paratroopa` | `dx`, `y`, `axis` (`v`/`h`), `amp`, `period` | 复用 `koopa` 加翼/微调 | 空中上下/左右巡航怪，给高空跳跃路线制造节奏点 |

### 2.3 机关与交互物（Mech）—— 卷轴节奏的核心变奏

| 原语 `kind` | 参数 | 底座来源 | 说明 |
| :--- | :--- | :--- | :--- |
| `mystery` | `dx`, `y`, `drop` (`coin`/`mushroom`/`fire`/`1up`) | 已有 (`misteryBlock` + `live-mushroom`) | 问号块，**由模型显式指定掉落物**（按玩家状态动态补给） |
| `coin_line` / `coin_arc` | `dx`, `y`, `count`, `shape` (`line`/`arc`) | 已有 (`ground-coin`) | 金币排/抛物线弧，兼具奖励与**起跳路径引导**作用 |
| `moving_platform` | `dx`, `y`, `w` (2..4), `axis` (`x`/`y`), `amp`, `period`, `phase?` | 轻量扩展 | 水平/垂直往返浮空板，可横跨宽沟壑 |
| `crumble_bridge` | `dx`, `y`, `w` (2..6), `delayMs?` | 复用 `block` + 抖动动画 | 踩上后 450ms 抖动坠落，天生契合强制卷轴不断前进的压迫感 |
| `spring` | `dx`, `y?`, `power` (1.3..1.8) | 轻量像素精灵 | 弹簧跳板，踩上弹射高跳，可衔接高空路线或跨越 5~6 格大坑 |
| `firebar` | `dx`, `y`, `len` (3..5), `speed`, `dir` | **零成本复用** (`immovableBlock` + `fireball`) | 经典旋转火棒！完全用现有火球与底座块拼装，提供极具辨识度的机关挑战 |

---

## 3. 线协议消息信封（JSONL Stream）

仿照 A2UI 的消息流设计，所有通信基于传输无关的 **JSON Lines（JSONL）**（可承载于 SSE / WebSocket / 本地 Mock Stream）。

### 3.1 下行消息（Agent → Game Renderer）

| 消息 `op` | 对标 A2UI | 作用 |
| :--- | :--- | :--- |
| `sessionInit` | `createSurface` | 初始化会话主题（`overworld`/`underground`）、初始卷轴速度、Catalog 版本 |
| `terrain` | `updateComponents` (骨架) | 下发主地形（推进 `cursorX`）或静态地形结构（`platform`/`bricks`/`pipe`/`stairs`） |
| `enemy` | `updateComponents` (实体) | 在当前区间或指定锚点投放怪物 |
| `mech` | `updateComponents` (交互) | 投放机关、问号块或金币引导弧 |
| `state` | `updateDataModel` | 动态修改全局运行状态（如 `scrollSpeed`、`theme`、`difficulty`、`bannerText`） |
| `beatEnd` | `beginRendering` / 分段提交 | 标记一个关卡小节（Beat，约 16~24 格）结束，附带设计意图标签（如 `"intro_spring"`），便于调试与节奏追踪 |

#### 下行 JSONL 流样例（约 120 Tokens 铺出 24 格完整玩法小节）

```jsonl
{"op":"sessionInit","v":"0.1","theme":"overworld","scrollSpeed":2.5}
{"op":"terrain","id":"g1","kind":"ground","w":8,"y":2}
{"op":"mech","kind":"mystery","dx":3,"y":5,"drop":"mushroom"}
{"op":"enemy","kind":"goomba","dx":5}
{"op":"terrain","id":"gap1","kind":"gap","w":3}
{"op":"mech","kind":"coin_arc","dx":0,"y":5,"count":3}
{"op":"terrain","id":"g2","kind":"ground","w":7,"y":3}
{"op":"terrain","kind":"pipe","dx":2,"h":2,"piranha":true}
{"op":"enemy","kind":"koopa","dx":5,"edgeTurn":true}
{"op":"terrain","id":"gap2","kind":"gap","w":4}
{"op":"mech","kind":"crumble_bridge","dx":0,"y":4,"w":4,"delayMs":450}
{"op":"terrain","id":"g3","kind":"ground","w":6,"y":2}
{"op":"mech","kind":"firebar","dx":3,"y":4,"len":4,"speed":1.6,"dir":1}
{"op":"state","scrollSpeed":2.8,"banner":"HEAT UP!"}
{"op":"beatEnd","beatId":1,"tag":"pipe_and_crumble","cursorX":40,"exitY":2}
```

> **性能测算**：上例 ~28 格地形 + 2 怪 + 4 机关，总计仅 ~180 Tokens（约 **6.4 Tokens/格**）。
> 当卷轴速度为 `2.5 格/秒` 时，仅需 **~16 Tokens/秒** 即可跑平卷轴；主流流式模型（80~200 Tokens/秒）可留出 **5×~10×** 的生成速度冗余。

### 3.2 上行消息（Game Renderer → Agent）

客户端不发送逐帧按键，而是按水位线与关键事件发送**前沿上下文快照**（对标 A2UI `userAction` + `sendDataModel`）：

```json
{
  "event": "needMoreTrack",
  "frontier": {
    "cursorX": 40,
    "exitY": 2,
    "bufferTiles": 14,
    "scrollSpeed": 2.8
  },
  "player": {
    "x": 22.4,
    "y": 3.0,
    "state": "big",
    "coins": 12,
    "recentHits": 0,
    "avgHeight": 3.4
  },
  "guardrailCorrections": [
    { "beatId": 1, "rule": "GAP_TOO_WIDE", "adjusted": "w: 6 -> 4" }
  ]
}
```

支持的上行事件类型：
- `handshake`：开局上报 `supportedCatalog` 与 `physicsProfile`。
- `needMoreTrack`：预生成缓冲带跌破低水位线（默认 `< 18 格`）时触发，请求续写下一小节（约 20~28 格）。
- `playerEvent`：重要离散反馈（`powerUp` / `damaged` / `stompStreak` / `nearMiss`），供 AI 导演微调节奏。
- `fallbackUsed`：通知 Agent 客户端因超时自行铺设了紧急应急路段，并同步更新后的 `(cursorX, exitY)`，防止坐标漂移。

---

## 4. 水位缓冲与毫秒级实时护栏（Guardrails）

### 4.1 双水位线调度与断流降级

- **开局状态**：玩家出生在 `x = 0..12, y = 2` 的安全起跑台，前方 `x > 12` 为虚空迷雾；启动后卷轴从 `x = 0` 开始推动，同时向 Agent 发出首次 `needMoreTrack`。
- **低水位线（Low Watermark = 18 格）**：当 `cursorX - cameraRightX < 18` 时，异步拉起下一段流式生成。
- **高水位线（High Watermark = 42 格）**：缓冲充足时暂停拉取，避免生成过远导致无法响应玩家实时状态。
- **弹性降速 & 断流应急桥（Emergency Fallback）**：
  - 当剩余缓冲 `< 8 格`：卷轴速度平滑下调至 40%，提示前沿“AI 构筑中”。
  - 当剩余缓冲 `< 3 格`：客户端立刻执行本地确定性铺路（`ground w=6, y=exitY`），并在 `fallbackUsed` 中把最新 `cursorX` 同步给 Agent。

### 4.2 实时可行性校验规则（客户端即时修补，不阻塞卷轴）

每条流式消息在实例化进 Phaser 物理世界前，经过轻量级同步校验器：

1. **连续沟壑拦截（No Double Gap）**：上一条主地形是 `gap` 且当前又是 `gap` → 自动在中间插入 `ground(w=3, y=exitY)`。
2. **跳跃包络钳制（Jump Envelope Clamp）**：
   - 同高度或下坡沟壑：`gap.w` 钳制至 `<= 4`（若沟壑上有 `moving_platform` 或 `crumble_bridge` 可放宽至 `<= 7`）。
   - 紧接 `gap` 的新 `ground` 高度跃升：`newY - prevY <= 2`（若超限自动降高或补 `spring`）。
   - 紧接 `ground` 的台阶跃升：`newY - prevY <= 3`（超限自动补 `stairs` 或降高）。
3. **防卷轴挤死（Anti-Crush）**：
   - 禁止生成与下方地面净空 `< 2` 格的封闭长走廊（大马里奥高度约 2 格）。
   - `pipe.h` 钳制在 `2..3` 格（高 4 格水管前必须留助跑或垫脚砖）。
4. **刷怪安全距离**：怪物不得生成在 `x < cameraRightX + 1`（防止凭空贴脸刷怪）。

---

## 5. 原项目（Super-Mario-Phaser）底层改造清单

1. **网格与物理归一化**：剥离原 `game.js` 对 `window.innerWidth / innerHeight` 的动态缩放，统一改为固定 `960×576`（`20×12` 瓦片）+ `Phaser.Scale.FIT`，确保物理包络恒定。
2. **动态组碰撞体系**：将所有 `collider(player, group.getChildren())` 快照式绑定重构为 Group 级绑定，支持运行时任意 `spawn` 与左侧滑出屏幕自动 `destroy()` 回收内存。
3. **强制自动卷轴 + 左壁挤死**：移除原 `startScreen` 管道传送与固定 `worldWidth` 终点旗；改为相机匀速向右推进，屏幕左侧施加推动空气墙（玩家被墙夹死在地形前即判定死亡）。
4. **实时造路视觉表现**：新下发的砖块/地形在前沿进入时带轻微“从前方汇聚/弹跳成型” Tween 动效，并在 `cursorX` 处渲染“前沿生成边界线/迷雾”。
5. **侧边协议观察窗（Debug HUD）**：面向测试与研发人员，在游戏画面旁实时展示 JSONL 指令流、缓冲水位条、Tokens/s vs 卷轴速度、护栏修补日志，以及 **Mock 流（可模拟延迟/卡顿）与真实 LLM 流一键切换**。

---

## 6. 延伸规范

- 严格流式解析器、2D 空间占用场、全量 17 个语素约束矩阵与语义纠正回传机制，详见 [A2LEVEL_PARSER_CONSTRAINTS.md](./A2LEVEL_PARSER_CONSTRAINTS.md)。
