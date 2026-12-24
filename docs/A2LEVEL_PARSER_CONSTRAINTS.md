# A2Level 严格解析器、逐语素约束与语义纠正规范（v0.1）

> **核心设计原则**：**永不崩溃（Never Crash）、始终可玩（Always Playable）、优先本地确定性兜底（Fallback First）、语义纠正闭环回传（Teach-Back to LLM）**。
> 强制卷轴玩法下，绝不能因为大模型吐出一条非法坐标或悬空怪物就报错停顿或打回重算（卷轴会把玩家直接推死）；解析器必须在 **< 2ms** 内完成词法容错、空间归一化、确定性兜底修补，并将结构化纠错提示注入下一次 `needMoreTrack` 上下文，让模型在同一局内自我修正。

---

## 1. 四阶段流式解析管线（4-Stage Pipeline）

```
LLM Raw Token Stream
   │
   ▼
[Stage 0: 流式拆帧与词法容错 Lexer]
   · 剥离 Markdown 代码块 / 解释性废话 / 尾部多余逗号 / 单引号
   · 拆分粘连 JSON 对象 ("}{")，缓存未闭合残行直到 "\n"
   · 字段别名与拼写归一化 (type->op, hole/pit->gap, width->w, 字符串数字转数值)
   │
   ▼
[Stage 1: 空间占用场 & 延迟提交缓冲 Staging Span]
   · 维护滑动窗口 [cameraLeftX-4 .. cursorX+32] 的 2D 占用网格 occupied[x][y]
   · 维护逐列地表轮廓 columnProfile[x] (floorTopY, surfaces[], entities[])
   · 主地形 (ground/gap/bridge) 先进入 Staging，等待附属叠加物到达或下个主地形到来再提交
     (解决先下发 gap w=6、下一行再放 moving_platform 跨坑的流式时序问题)
   │
   ▼
[Stage 2: 逐语素严格约束 & 确定性兜底 Constraint & Fallback Engine]
   · 参数类型/范围钳制 (Clamp & Default)
   · 空间附着约束 (地面贴合 / 水管寄宿 / 净空防挤死 / 冲突优先级退让)
   · 跨段物理可达性校验 (跳跃抛物线包络扫描 + 自动架设垫脚平台/弹簧)
   │
   ▼
[Stage 3: 语义纠正诊断 & 回传闭环 Semantic Repair Loop]
   · 输出标准化的三态结果: ACCEPTED | REPAIRED | DROPPED
   · 生成带 hintForLLM 的 RepairDiagnostic 日志 (右侧观察窗实时高亮)
   · 聚合最近高频错误，注入下一次 needMoreTrack 上行消息，驱动 LLM 局内自愈
```

---

## 2. 空间冲突仲裁优先级（Collision Priority）

当多条指令争夺同一格 `(x, y)` 时，高优先级保持不动，低优先级触发确定性退让（上移 / 左右微调 / 裁剪 / 降级丢弃）：

```
P0 (最高): ground / gap / bridge（主通道骨架）
P1:        pipe / stairs（大型实心构筑物）
P2:        spring / moving_platform / crumble_bridge / firebar / mystery（强交互机关）
P3:        platform / bricks（悬空辅助地形）
P4:        piranha / goomba / koopa / paratroopa（怪物实体）
P5 (最低): coin_line / coin_arc（收集物与引导线）
```

---

## 3. 逐语素严格约束与兜底策略全表（17 个核心语素 + 3 个控制指令）

> 约定：坐标系 `y` 向上递增（`y=0` 深渊，`y=2` 标准地面顶面，`y=11` 天花板上限）；马里奥站立高度小 `1` 格 / 大 `2` 格，最大跳高 `4.2` 格，平地安全跨距 `4` 格。

### 3.1 地形语素（Terrain × 7）

#### ① `ground`（实心地面段，推进游标）
- **参数约束**：`w ∈ [2, 16]`（默认 `6`）；`y ∈ [1, 5]`（默认承接 `exitY`，首段默认 `2`）。
- **空间与物理约束**：
  1. **紧接实心地面/桥时的台阶高差**：`dy = y - prevExitY <= 3`。
     - *兜底*：若 `dy == 4` 且前一段地面 `w >= 3`，在 `cursorX - 2` 处自动补放 1 个 `spring`（或 2 格辅助台阶）；若 `dy >= 5` 或前段放不下，强行钳制 `y = prevExitY + 3`。
  2. **紧接 `gap` 时的跨坑着陆高差**：
     - 无桥接机关时：`gapW <= 4` 且 `y - preGapY <= 2`（若 `gapW == 4`，则 `y - preGapY <= 1`）。
     - *兜底*：超限时优先下调新地面 `y` 至允许上限；若仍不可达，在 `gap` 中点自动补建 `platform(w=2, oneWay=true)`。
  3. **顶部净空**：`y <= 6`（保证上方至少留 `6` 格活动空间）。

#### ② `gap`（深渊沟壑，推进游标）
- **参数约束**：原始接收 `w ∈ [2, 8]`（暂存 Staging，待提交时根据是否有桥接机关裁决）。
- **空间与物理约束**：
  1. **起跑保护区禁坑**：`cursorX < 12` 禁止出现 `gap` → *兜底*：转为 `ground(w, y=2)`。
  2. **禁止连续双坑（No Double Gap）**：若前一段主地形已是 `gap` → *兜底*：先自动插入过渡安全台 `ground(w=3, y=preGapY)` 再开新坑。
  3. **提交期裸坑宽度校验**：提交时扫描坑内是否存在 `moving_platform` / `crumble_bridge` / `platform` 或坑左沿 `spring`：
     - 有桥接：`w` 放宽至 `<= 8`（超过 `8` 则在中段插入 2 格 `platform` 分段）。
     - 纯裸坑：若 `w > 4`，**不修改 `cursorX`**（防止后续偏移错乱），而是在坑中央自动插入 `platform(w=2, y=preGapY, oneWay=true)` 把大坑切成两段可跳小坑！

#### ③ `bridge`（单向悬空木桥，推进游标）
- **参数约束**：`w ∈ [3, 10]`（默认 `5`）；`y ∈ [2, 7]`（默认 `exitY`）。
- **空间与物理约束**：
  1. 入口高度差 `y - prevExitY <= 3` → *兜底*：钳制 `y = min(7, prevExitY + 3)`。
  2. 强制为单向可穿透平台（`oneWay: true`），允许玩家从下方跃上且永不卡头。

#### ④ `platform`（悬空平台，叠加物）
- **参数约束**：`w ∈ [2, 8]`（默认 `3`）；`oneWay` 默认 `true`；`y ∈ [3, 9]`。
- **空间与物理约束**：
  1. **防低空卡头/挤死**：若下方存在实心地面 `floorTopY`，必须满足 `y >= floorTopY + 3`（给大马里奥留足 2 格身高 + 1 格跳跃余量）。
     - *兜底*：若 `y < floorTopY + 3`，自动抬升至 `floorTopY + 3`。
  2. **可达性约束**：相对于下方最近可站立面 `localSurfaceY`，`y - localSurfaceY <= 4`（理想 `3`）。
     - *兜底*：若高差 `> 4`，下调至 `localSurfaceY + 3`（或当下方是深渊时，对齐 `prevExitY + 1`）。
  3. **防重叠**：不得与 `pipe` / `stairs` 重叠 → *兜底*：裁剪重叠列；裁剪后若剩余宽度 `< 2` 则整体上移避开或丢弃。

#### ⑤ `bricks`（可顶碎砖块排，叠加物）
- **参数约束**：`w ∈ [1, 6]`（默认 `3`）；恒为单行 `h = 1`。
- **空间与物理约束**：
  1. **可顶撞净空**：下方有地面时，`y` 必须落在 `[floorTopY + 3, floorTopY + 4]`（低了大马里奥钻不过，高了顶不到）；若下方已有第一层 `bricks`/`platform` 则允许叠第二层（`lowerY + 3`，且 `y <= 9`）。
     - *兜底*：自动吸附到最近的合法层高 `floorTopY + 3`。
  2. **防重叠**：跳过与 `mystery` / `pipe` / `stairs` 冲突的单格，保留其余无冲突砖块。

#### ⑥ `stairs`（阶梯，叠加物）
- **参数约束**：`h ∈ [2, 4]`（默认 `3`），水平占地宽度等于 `h`；`dir ∈ {"up", "down"}`（默认 `"up"`）。
- **空间与物理约束**：
  1. **严格着地（No Floating Stairs）**：`baseY` 强制吸附到占地区间内的 `floorTopY`（忽略模型填错的悬空 `baseY`）。
  2. **禁止跨坑悬挑**：若阶梯有列落入 `gap` 或跨不同高度地面：
     - *兜底 1*：在当前地面段内左右微调 `dx` 至完整实心区；
     - *兜底 2*：收缩 `h` 以适应可用宽度（最小 `h = 2`）；
     - *兜底 3*：若仍超界，在下方补填实心地面支撑或降级丢弃。
  3. **防下行阶梯变成垂直死墙（核心防挤死）**：`dir: "down"` 的最左侧是高达 `h` 格的垂直壁！
     - 若左侧紧邻处没有高度 `>= baseY + h - 2` 的高台衔接，且 `h >= 4` → *兜底*：强行降高为 `h = 3` 或翻转为 `dir: "up"`（保留阶梯意图同时消除必死高墙）。

#### ⑦ `pipe`（竖直水管，叠加物，固定宽 2 格 `[x, x+1]`）
- **参数约束**：`h ∈ [2, 4]`（默认 `2`）；`piranha` 布尔值（默认 `false`）。
- **空间与物理约束**：
  1. **双列严格着地**：水管 `[x, x+1]` 两列必须全部落在**等高实心地面**上，自动吸附 `baseY = floorTopY`。
     - *兜底 1*：若任一列落入 `gap` 或高度台阶，优先在当前段内微调 `dx ∈ {-2,-1,+1,+2}` 寻找 2 格平整实心地；
     - *兜底 2*：若实在找不到，则在 `[x, x+1]` 下方补建 2 格实心地基（位于 `exitY`）。
  2. **高度与越障校验**：
     - 无前置踏板时 `h` 钳制在 `[2, 3]`（4 格高水管在强制卷轴下极易挤死）；若 `piranha: true` 且 `h > 3`，强行钳制 `h = 3`（甚至优先 `h = 2`）。
     - **上方越障净空**：`pipeTopY = baseY + h` 上方至少留 `3` 格（带食人花留 `4` 格）无阻挡天空 → *兜底*：自动清除/上移遮挡在水管正上方的低矮 `bricks` 或 `platform`。
  3. **水管最小间距**：相邻水管净间距 `>= 2` 格 → *兜底*：右移 1~2 格或跳过。

---

### 3.2 怪物语素（Enemy × 4）

> **通用全局约束（所有怪物共用）**：
> - 禁止生成在起跑保护区（`x < 14`）或已进入屏幕的区域（`x < cameraRightX + 1`，防贴脸刷怪）→ *兜底*：后移至合法最小 `x` 或丢弃。
> - **密度熔断**：任意连续 8 格窗口内最多 3 只怪（不含食人花）→ 超出则丢弃并回传 `ENEMY_DENSITY_CAP`。
> - **统一休眠机制**：所有怪物默认休眠，直至进入 `cameraRightX + 2` 格才激活 AI。

#### ⑧ `goomba`（板栗仔）
- **参数约束**：`dir ∈ {-1, 1}`（默认 `-1` 迎面走来）；`edgeTurn` 布尔值。
- **空间约束与兜底**：
  1. **禁止悬空 / 埋入实心体**：从 `(x, y)` 向下射线吸附到最近可站立面 `surfaceTopY`（若未传 `y`，默认吸附地面顶面）；若落点在 `pipe`/`stairs`/`bricks` 内部，自动抬升至该障碍物顶面（若顶面已有食人花则水平微调 `±2` 格）。
  2. **禁止刷在深渊上空**：若列 `x` 全列无落脚面 → *兜底 1*：在 `[-2, +2]` 格内寻找最近的实心地面边缘落脚；*兜底 2*：若处于宽坑中央，自动**语义降级转换为 `paratroopa`**（保持该位置的威胁设计意图，同时符合空中物理）！
  3. **窄台防自杀**：若落脚在宽度 `<= 4` 的悬空平台/桥上，强制覆写 `edgeTurn = true`。

#### ⑨ `koopa`（乌龟 / 龟壳）
- **参数约束**：`dir ∈ {-1, 1}`（默认 `-1`）；`edgeTurn` 默认 `true`。
- **空间约束与兜底**：
  - 继承 `goomba` 全部着地/防埋/深渊兜底规则。
  - **身高净空**：乌龟高 `1.5` 格，要求落脚点上方至少 `2` 格净空；若被低砖卡住，自动移至上方平台顶面或微调 `dx`。

#### ⑩ `piranha`（管道食人花 — 强宿主绑定语素）
- **参数约束**：`period ∈ [2.0, 4.5]` 秒（默认 `2.8` 秒）；`phase ∈ [0, 1]`（默认 `0`）。
- **严格约束（必然在地面之上 + 必然寄生于水管顶部）**：
  1. **宿主水管强绑定**：食人花绝不允许脱离水管单独悬空或直接插在草地上！
     - 若由 `terrain.pipe(piranha: true)` 附带生成：自动锁定宿主水管顶心 `(pipe.x + 1, pipe.baseY + pipe.h)`。
     - 若模型独立发送 `{"op":"enemy","kind":"piranha","dx":...}`：
       - *兜底 1（就近吸附）*：在 `x ± 2` 格内搜索尚未挂载食人花的现存 `pipe`，自动吸附绑定。
       - *兜底 2（自动补建宿主水管）*：若附近无水管但有平整实心地面，自动在 `floorTopY` 之上**合成一个 `pipe(h=2, synthetic: true)`** 并将食人花挂载其顶！
       - *兜底 3（深渊急救）*：若模型把食人花放在 `gap` 上空，先向 `±2` 格寻找实心地面补建水管；若处于宽坑中，在 `y = exitY` 处合成 2 格实心地基 + `pipe(h=2)`，保证“地基 → 水管 → 食人花”三层物理逻辑 100% 成立！
  2. **必在地面之上 & 头顶净空**：强制校验 `pipeBaseY >= 1` 且 `piranhaBaseY = pipeBaseY + pipe.h >= 3`；且 `piranhaBaseY` 上方至少 `3` 格净空（若头顶有砖块阻挡玩家起跳，自动移除或抬高遮挡砖）。
  3. **运行时公平性保护（NES 原版规则）**：当玩家水平距离水管边缘 `< 1.2` 格且食人花处于缩回状态时，暂停伸出，杜绝贴脸穿模杀。

#### ⑪ `paratroopa`（空中巡航飞龟）
- **参数约束**：`axis ∈ {"v", "h"}`（默认 `"v"`）；`amp ∈ [1.0, 3.0]`（默认 `1.8`）；`period ∈ [1.8, 4.0]` 秒（默认 `2.6` 秒）。
- **空间约束与兜底**：
  1. **巡航包络不穿模**：巡航最低点 `y - amp >= localFloorTopY + 1.5`（不扎进地面），最高点 `y + amp <= 10.5`（不飞出屏幕上沿）。
     - *兜底*：自动上移中心 `y` 或收缩 `amp`，保证完整运动轨迹处于纯空气网格中。
  2. 若水平/垂直路径穿过实心 `pipe` / `stairs`，自动提升 `y` 至障碍物顶端 `+ 1.5` 格以上。

---

### 3.3 机关与交互语素（Mech × 6）

#### ⑫ `mystery`（问号块）
- **参数约束**：`drop ∈ {"coin", "mushroom", "fire", "1up", "smart"}`（别名兼容：`flower->fire`, `powerup->smart`，默认 `"coin"`）。
- **空间与玩法约束**：
  1. **可顶撞高度**：必须位于下方可站立面之上 `3..4` 格（低了卡头，高了顶不到）→ *兜底*：自动吸附至 `localSurfaceY + 3`。
  2. **顶部出货净空**：`y + 1` 格必须为空（防止顶出的蘑菇/花卡死在实心砖内部）→ *兜底*：若上方被普通砖占用则清除该单格砖，或将 `mystery` 水平微调 1 格。
  3. **智能补给兜底**：若玩家当前为 `big` 且 `drop == "mushroom"`，自动升级产出 `fire`（火焰花）；若玩家为 `small` 且 `drop == "fire"`，按经典规则先产出 `mushroom`（避免跳过变大阶段导致碰撞箱异常，或可配置允许直出）。

#### ⑬ `coin_line` / `coin_arc`（金币排 / 起跳引导弧）
- **参数约束**：`count ∈ [2, 7]`（默认 `4`）；`shape ∈ {"line", "arc"}`；`y ∈ [localFloorTopY + 1, 10]`。
- **空间约束与兜底**：
  1. **逐枚避让实心体**：遍历每枚金币坐标 `(cx, cy)`，若该格被地面/水管/砖块占用 → *兜底*：将该枚金币自动抬升至 `solidTopY + 1`（或跳过极少数无法安放的格）。
  2. **跨坑自动拟合抛物线**：当 `coin_arc` 落在 `gap` 上方且模型给的 `y` 过低（落进深渊）时，自动以 `max(preGapY, exitY) + 2.5` 为拱顶高度生成平滑跳跃引导弧。

#### ⑭ `moving_platform`（往返移动平台）
- **参数约束**：`w ∈ [2, 4]`（默认 `3`）；`axis ∈ {"x", "y"}`（默认 `"x"`）；`amp ∈ [1.5, 4.0]`（默认 `2.5`）；`period ∈ [2.2, 4.5]` 秒（强制周期上限，防止卷轴把等平台的玩家挤死！）；`phase ∈ [0, 1]`。
- **空间与可达性约束**：
  1. **运动包络无穿模**：
     - `axis == "x"`：水平扫掠范围 `[x - amp, x + w + amp]` 不得撞入两侧地面/水管/阶梯 → *兜底*：自动收缩 `amp` 至安全间隙（若仍 `< 1.0` 则抬高 `y`）。
     - `axis == "y"`：垂直最低点 `y - amp >= 1.5`（绝不沉入深渊死线），最高点 `y + amp <= 9.5` → *兜底*：平移中心 `y` 并钳制 `amp`。
  2. **入口必可达**：平台在运动周期内必须至少有一个相位距离前段边缘水平 `<= 3` 格且高度差 `<= 3` 格 → *兜底*：调整中心 `x` / `y` 靠近前段入口。

#### ⑮ `crumble_bridge`（踩塌桥）
- **参数约束**：`w ∈ [2, 6]`（默认 `4`）；`delayMs ∈ [350, 800]`（默认 `450` ms）。
- **空间约束与兜底**：
  1. **避免埋入实心地面**：若放置在实心地面之上且 `y <= floorTopY + 1` → *兜底*：抬升至 `floorTopY + 3` 作为高空速通捷径（不破坏下方实心地面）。
  2. **跨坑入口可达**：当位于 `gap` 上方时，强制校验 `y ∈ [2, prevExitY + 2]`，保证玩家可一步跳上。

#### ⑯ `spring`（弹簧跳板）
- **参数约束**：`power ∈ [1.3, 1.8]`（默认 `1.5`）。
- **空间约束与兜底**：
  1. **严格着地**：必须稳固安装在实心地面/平台/水管顶面（`y = localSurfaceTopY`）。
     - 若模型把弹簧放进 `gap` 里 → *兜底 1*：自动吸附到**坑的左沿最后一格**（`gapStartX - 1`，最符合弹簧起跳语义！）；*兜底 2*：若左侧被水管占用，在原地合成 2 格浮空基座承载弹簧。
  2. **正上方弹射通道净空（关键防撞头）**：弹簧上方 `y+1 .. y+4` 格必须完全畅通！
     - *兜底*：若头顶有低矮 `bricks` / `platform` 挡路，自动清除正上方 1~2 格障碍物（防止玩家一弹撞砖直接掉坑）。

#### ⑰ `firebar`（旋转火棒）
- **参数约束**：`len ∈ [3, 5]` 颗火球（默认 `4`，半径约 `2.2` 格）；`speed ∈ [1.0, 2.4]` rad/s（默认 `1.5`，过快必死）；`dir ∈ {-1, 1}`（默认 `1`）。
- **空间与可躲避约束**：
  1. **转轴不与关键建筑冲突**：转轴块 `(x, y)` 不得压在 `pipe` / `mystery` / `spring` 上 → *兜底*：向空闲格微调 `dx` 或上移 `y`。
  2. **强制卷轴必可躲避空间（Dodgeable Corridor）**：
     - 转轴高度钳制在 `y ∈ [2, 8]`。
     - 玩家要么能“跳过去”（上方净空 `>= 2.5` 格），要么能“钻过去”（下方净空 `>= 2.5` 格）。若同时上下受限（狭窄隧道）→ *兜底*：将 `len` 缩减为 `3` 并清理上方 3 格内的低矮天花板砖块。
  3. **禁止火棒扎堆锁死**：相邻两个 `firebar` 转轴水平距离 `< 4` 格 → *兜底*：将第二个向右推至 `>= 4` 格间距（超界则丢弃）。

---

### 3.4 控制指令约束（Control Ops × 3）

| 指令 | 约束与兜底 |
| :--- | :--- |
| `sessionInit` | `theme` 非法回退 `"overworld"`；`scrollSpeed` 钳制 `[1.5, 4.0]`（默认 `2.5`）；只允许生效一次，重复下发自动降级为 `state` 更新。 |
| `state` | `scrollSpeed` 钳制 `[1.2, 4.5]` 且单次突变幅度钳制 `<= ±0.8`（平滑加减速，防止突然飙车把玩家甩死）；`banner` 截断至 `<= 24` 字符。 |
| `beatEnd` | 强制提交当前 Staging Span 并触发整段可达性扫描；若模型漏发 `beatEnd` 但已推进 `>= 20` 格，解析器自动隐式封口。 |

---

## 4. 全局兜底网：提交期物理可达性扫描（Reachability Safety Net）

每当一个 Staging Span（例如 `ground → gap → ground`）提交进入游戏世界前，解析器在 `< 0.5ms` 内跑一次轻量级**前向跳跃包络扫描**：

1. 从上一段安全出口 `(prevEndX, prevExitY)` 出发，维护当前段内所有可到达站立面区间 `reachableSurfaces`。
2. 对新段的主落脚面检查是否存在至少一个前序可达面满足：
   - 水平净跨距 `dx <= 4`（有 `spring` 时 `<= 6`），且
   - 向上高度差 `dy <= 3`（平跨时 `<= 2`；有 `spring` 时 `<= 6`），且
   - 跳跃抛物线中点无实心墙体封死。
3. **一旦不可达**：不等待重试，立即执行**确定性急救**：
   - 跨距过宽 → 在沟壑中点自动插入 `platform(w=2, y=midY, oneWay=true, synthetic=true)`；
   - 高差过陡 → 在前段末尾补放 `spring(synthetic=true)` 或下调新段 `y`；
   - 记录 `code: "UNREACHABLE_AUTO_BRIDGED"` 并高亮展示在观察窗。

---

## 5. 语义纠正回传协议（LLM Self-Healing Feedback）

仿照 A2UI 的 `prompt-generate-validate` 验证闭环，但不中断实时流，而是**异步回传给下一段生成请求**：

### 5.1 单条诊断记录结构（`RepairDiagnostic`）

```json
{
  "seq": 14,
  "status": "REPAIRED",
  "code": "PIRANHA_NO_HOST_PIPE",
  "op": "enemy",
  "kind": "piranha",
  "raw": { "op": "enemy", "kind": "piranha", "dx": 4, "y": 2 },
  "action": "SYNTHESIZE_HOST_PIPE_ON_GROUND",
  "resolved": [
    { "op": "terrain", "kind": "pipe", "x": 28, "baseY": 2, "h": 2, "synthetic": true },
    { "op": "enemy", "kind": "piranha", "x": 28, "y": 4, "period": 2.8 }
  ],
  "hintForLLM": "piranha 必须长在地面水管顶部；已在 x=28 自动补建 h=2 水管。后续请优先在 terrain.pipe 上直接设 piranha:true。"
}
```

### 5.2 标准错误码分类（供 Prompt 自愈与评测统计）

| 分类 | 代表性错误码 | 典型兜底动作 |
| :--- | :--- | :--- |
| **词法与格式** | `LEX_FENCE_STRIPPED`, `LEX_ALIAS_NORMALIZED`, `LEX_JSON_REPAIRED`, `LEX_UNKNOWN_KIND` | 剥离代码块、字段别名映射、未知种类降级为相近基础语素（如未知怪 → `goomba`，未知块 → `bricks`） |
| **参数越界** | `PARAM_CLAMPED`, `PARAM_DEFAULTED` | 数值钳制到安全包络并补默认值 |
| **空间附着** | `PIRANHA_NO_HOST_PIPE`, `ENTITY_FLOATING_SNAPPED`, `ENEMY_OVER_ABYSS_SHIFTED`, `STAIRS_OVERHANG_FIXED`, `SPRING_IN_GAP_MOVED` | 自动补建宿主水管、向下射线着地、移至坑沿、或深渊陆怪转飞龟 |
| **净空与防挤死** | `HEADROOM_LIFTED`, `SPRING_CEILING_CLEARED`, `DOWN_STAIRS_CLAMPED`, `PIPE_TOO_TALL_CLAMPED`, `FIREBAR_CORRIDOR_CLEARED` | 抬高悬空平台/砖块至 `+3` 格、清理弹簧/水管头顶障碍、限制背向高墙 |
| **可达性与安全** | `DOUBLE_GAP_SEPARATED`, `UNREACHABLE_AUTO_BRIDGED`, `SPAWN_TOO_CLOSE_SHIFTED`, `ENEMY_DENSITY_CAP` | 自动插入安全中继地/单向垫脚板、限流刷怪 |

### 5.3 上行 `needMoreTrack` 纠错提示注入示例

客户端在下次向大模型请求续写道路时，只附带**去重后的 Top 3 最近修补建议**（控制在 80 Tokens 以内，不污染上下文）：

```json
{
  "event": "needMoreTrack",
  "frontier": { "cursorX": 46, "exitY": 2, "bufferTiles": 15, "scrollSpeed": 2.6 },
  "player": { "state": "big", "recentHits": 0, "avgHeight": 3.1 },
  "recentRepairs": [
    {
      "code": "PIRANHA_NO_HOST_PIPE",
      "count": 2,
      "hint": "piranha 必须长在地面水管顶部，请直接用 terrain.pipe 的 piranha:true 属性。"
    },
    {
      "code": "HEADROOM_LIFTED",
      "count": 1,
      "hint": "bricks/platform 需至少高出地面 3 格（y >= floorY + 3），避免卡住大马里奥。"
    }
  ]
}
```
