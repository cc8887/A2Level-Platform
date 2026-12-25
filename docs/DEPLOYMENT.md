# A2Level-Platform 完整部署指南（Windows 本地游玩 + 真实大模型 SGLang / W7900D / Colab）

A2Level-Platform 采用**零构建、零外部 npm 依赖、全本地静态资源**设计（已内置离线 `javascript/vendor/phaser.min.js` 与完整精灵/音效素材），克隆仓库即可在 Windows / macOS / Linux 上本地直接运行，无需执行 `npm install`。

---

## 一、Windows 10 / 11 本地一键游玩（推荐）

### 方案 1：双击 `.bat` 一键启动（最简单）

1. 获取代码（任选其一）：
   - **Git 克隆**：
     ```bat
     git clone https://github.com/cc8887/A2Level-Platform.git
     cd A2Level-Platform
     ```
   - 或在 GitHub 页面点击 **Code → Download ZIP** 解压到任意文件夹（建议路径不含特殊符号）。
2. 在文件资源管理器中**双击 [`start-windows.bat`](../start-windows.bat)**。
3. 启动器会自动完成以下流程：
   - 优先使用本机 **Node.js (18+)** 启动 [`server.js`](../server.js)，若 `8080` 端口被占用会自动顺延至 `8081..8100`；
   - 若未安装 Node.js，自动兜底使用本机 **Python 3** (`py -3 -m http.server`)；
   - 自动打开默认浏览器访问 `http://127.0.0.1:8080`；
   - 按 `Ctrl + C` 关闭窗口即可停止服务。
4. 如需指定端口，可在命令行运行：
   ```bat
   start-windows.bat 8088
   ```

> **为什么不能直接双击 `index.html`？**
> 浏览器在 `file://` 协议下会拦截 Phaser 3 加载精灵表/音效与跨域 SSE 流请求，因此必须通过本地 HTTP 服务访问（`start-windows.bat` 会在 1 秒内自动完成这一步）。

### 方案 2：PowerShell 启动

```powershell
# 默认 8080 端口并自动打开浏览器
.\start-windows.ps1

# 自定义端口 / 不自动弹窗 / 局域网共享（手机或同局域网设备可访问）
.\start-windows.ps1 -Port 8088 -HostAddr 0.0.0.0
```

> 若 Windows 提示“在此系统上禁止运行脚本”，执行一次临时放行命令即可：
> ```powershell
> powershell -ExecutionPolicy Bypass -File .\start-windows.ps1
> ```

### 方案 3：Node.js 命令行启动

```powershell
# 启动本地服务并自动打开浏览器
npm run play

# 仅启动服务（默认 127.0.0.1:8080，自动避让占用端口）
npm start

# 运行全部 15 项 A2Level 解析器与容错约束单元测试
npm test
```

### 方案 4：Windows Docker Desktop 容器运行

```powershell
docker build -t a2level-platform .
docker run --rm -p 8080:8080 a2level-platform
```
浏览器打开 `http://localhost:8080`。

---

## 二、macOS / Linux 本地启动

```bash
git clone https://github.com/cc8887/A2Level-Platform.git
cd A2Level-Platform
chmod +x start-macos-linux.sh
./start-macos-linux.sh
```
或直接运行 `npm run play`。

---

## 三、离线游玩 vs 接入真实大模型

### 1. 零配置离线游玩（开箱即用）
打开页面后默认使用内置流式导演，无需任何 API Key 或网络：
- **标准导演 (Mock)**：体验全 17 种语素（地面/坑洞/空桥/砖块/平台/阶梯/水管/食人花/板栗仔/乌龟/飞天龟/问号砖/金币链/移动平台/碎裂桥/弹簧/旋转火棒）+ 实时虚空前沿造路。
- **笨蛋模型压测 (Chaos)**：持续故意输出裸食人花、深渊怪、7 格必死裸坑、双连坑与坏 JSON，验证端侧严格解析器、自动兜底修补与 Teach-Back 自愈闭环。
- **🛸 飞行无敌 (G)** + **🏁 阶梯压测**：一键无伤巡航并按速度阶梯测试极限卷轴速度。

### 2. 接入 AMD Radeon PRO W7900D (48 GB ROCm) + SGLang（比赛环境）

在 Linux ROCm 7.2+ 工作站部署 `Qwen4-35B-A3B`：

```bash
# 1. 安装适配 RDNA3 (gfx1100) 的 SGLang（参考 AMD-AIM/sglang-radeon）
# 2. 启动 OpenAI 兼容流式推理服务（开启 RadixAttention 复用系统提示词 + 关闭思考链）
python3 -m sglang.launch_server \
  --model-path Qwen/Qwen4-35B-A3B-FP8 \
  --host 0.0.0.0 \
  --port 30000 \
  --trust-remote-code \
  --tp 1 \
  --reasoning-parser qwen4 \
  --mamba-ssm-dtype bfloat16 \
  --ple-offload-embedding \
  --context-length 8192 \
  --mem-fraction-static 0.88
```

若本机 Windows 浏览器直连局域网 W7900D 机器，确保 SGLang 或前置反向代理允许 CORS（`Access-Control-Allow-Origin: *`），然后在游戏页顶部切换 **「真实 LLM 流」**：
- **协议**：`SGLang (Qwen4-35B / Colab / AMD)`
- **Endpoint**：`http://<W7900D_IP>:30000/v1/chat/completions`（或 Cloudflare 公网隧道地址）
- **Model**：`Qwen/Qwen4-35B-A3B-FP8`（需与 `/v1/models` 返回的 `id` 一致）
- **禁用思考**：保持勾选（大幅压低 TTFT，避免思考链拖慢出图）
- 点击 **「⚡ 测速连通」** 验证首字延迟与 `tok/s`，再点击 **「🏁 阶梯压测」** 实测极限卷轴速度！

### 3. 接入 Google Colab（L4 22.5GB / A100 40~80GB）+ SGLang

仓库内已附带 Notebook [`notebooks/sglang_qwen4_35b_colab_w7900d_bench.ipynb`](../notebooks/sglang_qwen4_35b_colab_w7900d_bench.ipynb)。
针对 Colab 最新环境（Python 3.13 + L4 22.5GB）的实战踩坑要点：
1. 使用独立 Python 3.12 虚拟环境避免 `outlines-core` 缺少 3.13 wheel 触发 Rust 编译：`uv venv --python 3.12 /content/sglang-venv312`；
2. 安装 `ninja-build` 供 `gptq_marlin_repack` JIT 编译使用；
3. L4 22.5GB 显存下使用 4-bit 权重 `ultimaterex/Qwen4-35B-A3B-W4A16-AutoRound` 并加 `--ple-offload-embedding --enable-paged-experts --disable-radix-cache --disable-prefill-cuda-graph --cuda-graph-max-bs-decode 2`；
4. 用 `cloudflared tunnel --url http://127.0.0.1:30000` 暴露公网 HTTPS 隧道，填入前端即可直连。

### 4. 接入 Windows 本地 Ollama / LM Studio / OpenAI / Gemini

- **Ollama（Windows 本地免费跑）**：
  1. 启动 Ollama 并放行浏览器跨域：`set OLLAMA_ORIGINS=* && ollama serve`
  2. 拉取轻量高速模型：`ollama pull qwen2.5:7b`（或 `qwen3:8b`）
  3. 前端切换 **「真实 LLM 流」** → 协议选 `OpenAI 兼容 SSE` → Endpoint 填 `http://127.0.0.1:11434/v1/chat/completions` → Model 填 `qwen2.5:7b` → API Key 留空。
- **OpenAI / Google Gemini**：切换对应协议并填入 API Key 即可（所有请求直接从本地浏览器发起，不经过第三方中转）。

---

## 四、CLI 自动化压测与基准复现

要求 Node.js 18+（零额外依赖）：

```powershell
# 1. 运行解析器 15 项约束与统计单测
npm test

# 2. 单小节串行吞吐与冷/热 TTFT 基准
node scripts/bench_a2level_api.mjs ^
  --endpoint https://xxxx.trycloudflare.com ^
  --model ultimaterex/Qwen4-35B-A3B-W4A16-AutoRound ^
  --beats 5 --gpu-bw 300

# 3. 实时多档恒速卷轴压测（统计 JSON 错率、端侧修复率与最高可持续卷轴速度）
node scripts/stress_scroll_bench.mjs ^
  --endpoint https://xxxx.trycloudflare.com ^
  --model ultimaterex/Qwen4-35B-A3B-W4A16-AutoRound ^
  --gpu-bw 300 ^
  --speeds 2.0,2.5,3.0,3.5,4.0,4.5,5.0 ^
  --duration 16
```

> 在 AMD W7900D 上压测时将 `--gpu-bw 864 --speeds 4.0,6.0,8.0,10.0,12.0` 传入即可自动出表。

---

## 五、公网静态托管部署（Cloud Run / 静态托管）

- **Cloud Run / 任意 Node 服务器**：直接运行 `node server.js`（监听环境变量 `PORT`，内置 `/healthz` 健康检查与 MP4 Range 分段播放），或使用根目录 [Dockerfile](../Dockerfile) 部署。
- **任意静态托管服务（GitHub Pages / Cloudflare Pages / Vercel 等）**：本项目前端为纯静态资源，直接以仓库根目录作为发布目录即可（如需使用 GitHub Pages，可在仓库 **Settings → Pages** 直接选择 `Deploy from a branch -> main / (root)`）。
