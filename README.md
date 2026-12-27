# A2Level Platform · 实时流式造路马里奥 & A2Level v0.1 关卡协议

> 仿 **A2UI** 思路设计的声明式流式 2D 平台关卡协议（**A2Level v0.1**）与完整可玩验证台。
> 开局前方**本无路**，只有 12 格安全起跑台与虚空前沿；强制卷轴不断推着马里奥前进，前方的所有地形、怪物与机关均由大模型以 **JSONL 流式协议** 实时生成、经端侧 **17 语素严格物理约束解析器** 兜底修补后即刻落地渲染。

---

## ✨ 核心特性

- **A2Level v0.1 声明式流式关卡协议**（详见 [`docs/A2LEVEL_SPEC_v0.1.md`](docs/A2LEVEL_SPEC_v0.1.md)）
  - **前沿游标坐标系 (`cursorX / exitY`)**：大模型只需输出主地形宽度与局部相对偏移 `dx`，彻底消除绝对坐标飘移。
  - **17 种马里奥经典语素**：主地形（`ground / gap / bridge`）、辅助地形（`platform / bricks / stairs / pipe`）、敌人（`goomba / koopa / piranha / paratroopa`）、机关（`mystery / coin_line / coin_arc / moving_platform / crumble_bridge / spring / firebar`）。
  - **双向协议闭环**：客户端在缓冲低于低水位（18 格）时异步回传 `needMoreTrack`（含玩家状态与 Top-3 纠错提示 `recentRepairs`），实现 **Teach-Back 自愈循环**。
- **端侧严格解析器与容错兜底引擎**（详见 [`docs/A2LEVEL_PARSER_CONSTRAINTS.md`](docs/A2LEVEL_PARSER_CONSTRAINTS.md)）
  - **Stage 0 容错词法器**：自动剥离 Markdown 代码围栏与废话，容忍尾逗号、单引号、未加引号键名、字段别名与流尾截断 JSON。
  - **17 语素物理硬约束**：食人花自动补建地面之上的宿主水管、连续双坑插入过渡岛、超宽裸坑自动架设垫脚板、高台落差自动补弹跳弹簧、深渊陆地怪自动转空中飞天龟、低矮头顶砖防卡死抬高、旋转火棒防死局等。
  - **双水位弹性防断流**：缓冲 `< 8 格` 自动弹性降速，`< 3 格` 瞬时铺设安全应急桥，保证绝不撞入虚空。
- **测试与压测专用工作台**
  - **🛸 飞行 + 无敌测试模式（快捷键 `G`）**：4 向自由飞行 + 松手自动悬停跟随卷轴 + 穿墙无伤，专心观测吞吐与容错。
  - **📊 实时质量遥测**：精确统计 **AI JSON 硬解析错误率 / 严格语法瑕疵率** 与 **端侧兼容修复率（自动剔除应急桥干扰）**。
  - **🏁 多档卷轴速度阶梯压测**：一键恒速压测（最高 `4.0x / 10.0 格/s`），自动测出当前推理吞吐下 AI 来得及生成的最快卷轴速度并导出 Markdown 报告。
- **零依赖开箱即玩**：内置离线 Phaser 3 与完整 NES 风格素材，无需 `npm install`、无需打包构建，Windows 双击即玩。

---

## 🚀 Windows 一键本地启动（30 秒开玩）

1. **下载代码**：
   ```bat
   git clone https://github.com/cc8887/A2Level-Platform.git
   cd A2Level-Platform
   ```
   （或点击右上角 **Code → Download ZIP** 解压到本地目录）
2. **双击 [`start-windows.bat`](start-windows.bat)**：
   - 自动检测本机 **Node.js (18+)** 启动零依赖服务（若 `8080` 端口被占用自动切换可用端口），未安装 Node.js 时自动兜底使用 **Python 3**；
   - 自动打开默认浏览器进入 `http://127.0.0.1:8080`。
3. **开始体验**：
   - 默认离线模式即可直接游玩（`标准导演` / `笨蛋模型压测`）；
   - 按 `Space / D / →` 开始强制卷轴推进，`G` 键切换 **飞行无敌**，`R` 键快速重开；
   - 切换顶部 **「真实 LLM 流」** 可接入 SGLang / AMD W7900D / Colab / Ollama / OpenAI / Gemini。

> 更多启动方式（PowerShell `.\start-windows.ps1`、macOS/Linux `./start-macos-linux.sh`、Docker、Ollama、Colab、AMD W7900D SGLang 部署与排查）请阅读完整指南：**[`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md)**。

---

## 📊 真实大模型实测数据（SGLang 1.0.1 + `Qwen4-35B-A3B`）

在 Google Colab `NVIDIA L4 (22.5 GiB, 300 GB/s)` 部署 `ultimaterex/Qwen4-35B-A3B-W4A16-AutoRound`（关闭思考链 `enable_thinking: false`），通过 [`scripts/stress_scroll_bench.mjs`](scripts/stress_scroll_bench.mjs) 连续 16 个完整小节（289 条 AI JSONL 指令）、7 档严格恒速（禁用弹性降速）实时压测结果：

### 1. AI 输出质量与端侧修复统计（289 条真实指令）
- **AI JSON 硬解析错误率**：**`0.7%`**（`2 / 289`）
- **AI JSON 严格语法错误率**（硬失败 + Stage 0 语法修复）：**`1.0%`**（`3 / 289`）
- **端侧兼容修复率**（不含应急桥）：**`13.2%`**（`38 / 289`）
- **端侧总介入率**（修复 + 丢弃）：**`15.2%`**（`44 / 289`，零修改直通率 **`84.8%`**）

### 2. 多档卷轴速度实测上限（实测 Decode `57.9 tok/s` · 热态 TTFT `~755ms` · 约 `13.85 tok/格`）

| 卷轴速度 (格/s) | 最低缓冲 | 净缓冲变化 | 应急桥次数 | 结论 |
|---:|---:|---:|---:|:---|
| `2.0` | 15.3 格 | -1.1 格 | 0 | ✅ 稳态通过 |
| `2.5`（默认） | 14.2 格 | +4.0 格 | 0 | ✅ 稳态通过 |
| `3.0` | 13.5 格 | +10.0 格 | 0 | ✅ **最高稳态通过** |
| `3.5` | 4.9 格 | -6.0 格 | 0 | ⚠️ 零应急桥临界吃紧（逼近含 TTFT 理论上限 `3.67 格/s`） |
| `4.0` | 3.1 格 | -5.0 格 | 1 | ❌ 失速拐点，触发应急桥 |
| `4.5` | 3.0 格 | -2.0 格 | 2 | ❌ 追不上 |
| `5.0` | 3.0 格 | -10.2 格 | 3 | ❌ 严重追不上 |

- **换算至 AMD Radeon PRO W7900D (48 GB / 864 GB/s)**：相比 L4 具备 `2.88×` 显存带宽且 48 GB 可全量常驻权重，预估单路 Decode **`127 ~ 167 tok/s`**，最高可持续卷轴速度预计可达 **`8.1 ~ 10.2 格/s`**（默认速度的 `3.2× ~ 4.1×`，叠加 MTP 投机解码可达 `12+ 格/s`）。

---

## 📁 项目目录结构

```text
A2Level-Platform/
├── index.html                        # A2Level 实时流式马里奥验证台主页面
├── server.js                         # 零依赖 Node.js 本地/云端静态服务（支持自动选端口、自动开浏览器与 MP4 Range）
├── start-windows.bat                 # Windows 双击一键启动器（Node.js 主用 + Python 3 兜底）
├── start-windows.ps1                 # Windows PowerShell 启动脚本
├── start-macos-linux.sh              # macOS / Linux 启动脚本
├── Dockerfile                        # 容器化部署配置
├── docs/
│   ├── A2LEVEL_SPEC_v0.1.md          # A2Level v0.1 声明式流式协议完整规范
│   ├── A2LEVEL_PARSER_CONSTRAINTS.md # 17 语素严格约束、优先级矩阵与语义兜底规范
│   └── DEPLOYMENT.md                 # Windows / Docker / SGLang / AMD W7900D / Colab / Ollama 部署手册
├── javascript/
│   ├── a2level/
│   │   ├── parser.js                 # Stage 0 容错词法器 + 2D 占格引擎 + 17 语素约束修补 + 质量统计
│   │   ├── director.js               # Mock（标准/Chaos/断流）与真实 SSE 导演（SGLang/OpenAI/Gemini）
│   │   ├── engine.js                 # Phaser 3 强制卷轴引擎 + 飞行无敌测试模式 + 多档速度压测机
│   │   └── ui.js                     # 实时遥测仪表盘、JSONL 修补日志、手动注入与压测报表 UI
│   └── vendor/phaser.min.js          # 离线内置 Phaser 3 引擎
├── tests/
│   └── a2level-parser.test.js        # 15 项严格解析器、约束兜底与质量统计单元测试（npm test）
├── scripts/
│   ├── a2level_headless.mjs          # 服务器端无头游戏压测 CLI（零依赖、自动发现模型、自适应速度阶梯、5项核心KPI汇总）
│   ├── bench_a2level_api.mjs         # SGLang / OpenAI 串行小节吞吐与 TTFT 基准脚本
│   └── stress_scroll_bench.mjs       # 实时多档恒速卷轴压测 CLI 脚本
├── notebooks/
│   └── sglang_qwen4_35b_colab_w7900d_bench.ipynb  # Colab 部署 SGLang + Qwen4-35B 验证 Notebook
├── recordings/
│   └── index.html                    # 多档卷轴速度对比视频播放与分档跳转页
└── assets/                           # 精灵图、像素方块、音效与样式表
```

---

## 🧪 单元测试与服务器端无头压测

```bash
# 运行 15 项解析器与质量统计单测（Node.js 18+，零依赖）
npm test

# 启动本地游戏服务并自动打开浏览器
npm run play

# 【推荐】直接在模型部署服务器上运行无头版 A2Level 压测（默认连 http://127.0.0.1:30000，自动发现模型并自适应测速）
npm run headless

# 指定远程地址 / API Key，并导出 JSON 与 Markdown 报告
node scripts/a2level_headless.mjs \
  --endpoint https://<YOUR_ENDPOINT>/v1 \
  --model qwen4 \
  --api-key <API_KEY> \
  --quick \
  --json-out report.json \
  --md-out report.md

# 无 GPU 时离线自检（模拟 60 tok/s 模型流）
node scripts/a2level_headless.mjs --mock --mock-tps 60 --quick
```

---

## 🙏 致谢与协议

- 游戏前端精灵素材与基础机制改造自开源项目 [Super-Mario-Phaser](https://github.com/pablogozalvez/Super-Mario-Phaser)（MIT License）。
- 本项目仅用于 A2Level 流式关卡生成协议与大模型实时推理吞吐的科研与玩法原型验证。
