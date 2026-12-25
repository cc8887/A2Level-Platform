#!/usr/bin/env python3
"""
One-line automated Google Colab launcher for SGLang 1.0.1 + Qwen4-35B-A3B (A2Level Mario).
Auto-adapts to L4 (22.5 GiB), A100-40GB, A100-80GB, and H100.

Run inside any Colab GPU notebook cell:
  !curl -fsSL https://raw.githubusercontent.com/cc8887/A2Level-Platform/main/scripts/colab_deploy_sglang_qwen4.py -o /content/deploy.py && python3 /content/deploy.py
"""
import glob
import json
import os
import re
import shutil
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

VENV_DIR = "/content/sglang-venv312"
VENV_BIN = f"{VENV_DIR}/bin"
VENV_PY = f"{VENV_BIN}/python"
PATCH_DIR = Path("/content/sglang-patches")
SGLANG_LOG = "/content/sglang.log"
CF_LOG = "/content/cloudflared.log"


def run_checked(cmd, env=None, shell=False):
    label = cmd if isinstance(cmd, str) else " ".join(cmd)
    print(f">>> RUN: {label}", flush=True)
    p = subprocess.Popen(
        cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, env=env, shell=shell
    )
    tail = []
    for line in p.stdout:
        tail.append(line)
        if len(tail) > 60:
            tail.pop(0)
        if any(
            k in line
            for k in ("Resolved", "Installed", "Using CPython", "LOCAL_SNAPSHOT_READY", "error:", "Error", "Failed")
        ):
            print("  " + line.rstrip(), flush=True)
    rc = p.wait()
    if rc != 0:
        print("\n!!! Command failed. Last 60 lines:", flush=True)
        print("".join(tail), flush=True)
        raise RuntimeError(f"Exit code {rc}: {label}")


def gpu_stat():
    try:
        return subprocess.check_output(
            ["nvidia-smi", "--query-gpu=memory.used,memory.total,utilization.gpu", "--format=csv,noheader"],
            text=True,
        ).strip()
    except Exception:
        return "n/a"


def dir_size_gb(path):
    total = 0
    if not os.path.exists(path):
        return 0.0
    for root, _, files in os.walk(path):
        for f in files:
            fp = os.path.join(root, f)
            if os.path.isfile(fp) and not os.path.islink(fp):
                try:
                    total += os.path.getsize(fp)
                except OSError:
                    pass
    return total / (1024 ** 3)


def main():
    t_all = time.time()

    # 1. Detect GPU / VRAM / SM
    smi = subprocess.check_output(
        ["nvidia-smi", "--query-gpu=name,memory.total,compute_cap,driver_version", "--format=csv,noheader,nounits"],
        text=True,
    ).strip().splitlines()[0]
    gpu_name, vram_mb, sm_str, driver = [x.strip() for x in smi.split(",")]
    vram_gb = float(vram_mb) / 1024.0
    sm = float(sm_str)

    # Select optimal Qwen4-35B-A3B checkpoint + launch profile by GPU VRAM
    if vram_gb >= 46:
        model_id = os.environ.get("MODEL_ID", "Qwen/Qwen4-35B-A3B-FP8")
        ple_offload = vram_gb < 76
        profile = "BigGPU-FP8"
        extra_args = [
            "--context-length", "16384",
            "--mem-fraction-static", "0.84",
            "--max-running-requests", "8",
            "--cuda-graph-max-bs-decode", "8",
        ]
    elif vram_gb >= 32:
        # A100-40GB: full W4A16 resident in VRAM (no paged-experts needed -> super fast!)
        model_id = os.environ.get("MODEL_ID", "ultimaterex/Qwen4-35B-A3B-W4A16-AutoRound")
        ple_offload = True
        profile = "A100-40GB-W4A16-Resident"
        extra_args = [
            "--context-length", "16384",
            "--mem-fraction-static", "0.84",
            "--max-running-requests", "4",
            "--cuda-graph-max-bs-decode", "4",
        ]
    else:
        # L4 (22.5 GiB): W4A16 + Paged Experts + PLE CPU offload
        model_id = os.environ.get("MODEL_ID", "ultimaterex/Qwen4-35B-A3B-W4A16-AutoRound")
        ple_offload = True
        profile = "L4-22GB-W4A16-PagedExperts"
        extra_args = [
            "--enable-paged-experts",
            "--disable-prefill-cuda-graph",
            "--disable-radix-cache",
            "--context-length", "8192",
            "--mem-fraction-static", "0.86",
            "--max-running-requests", "2",
            "--cuda-graph-max-bs-decode", "2",
            "--max-mamba-cache-size", "8",
        ]

    if ple_offload:
        extra_args.append("--ple-offload-embedding")
    if sm >= 9.0:
        extra_args += ["--qsa-indexer-dtype", "fp8_e4m3"]

    cache_dir = "/root/.cache/huggingface/hub/models--" + model_id.replace("/", "--")
    print(f"[STAGE 1/5] GPU: {gpu_name} | VRAM: {vram_gb:.1f} GiB | SM: {sm} | Driver: {driver}", flush=True)
    print(f"            Profile={profile} | MODEL_ID={model_id} | PLE_OFFLOAD={ple_offload}", flush=True)

    # 2. Install ninja-build, uv, Python 3.12 venv, SGLang 1.0.1, SM < 9.0 QSA Triton patch, cloudflared
    print("\n[STAGE 2/5] Installing ninja-build, Python 3.12 venv, SGLang 1.0.1 & SM<9.0 patch...", flush=True)
    if not shutil.which("ninja"):
        run_checked("apt-get -qq update && apt-get -qq install -y ninja-build", shell=True)
    print(f"  Tools: ninja={shutil.which('ninja')} | g++={shutil.which('g++')} | nvcc={shutil.which('nvcc')}", flush=True)

    if not shutil.which("uv"):
        run_checked([sys.executable, "-m", "pip", "install", "-q", "uv"])
    if not Path(VENV_PY).exists():
        run_checked([sys.executable, "-m", "uv", "venv", "--python", "3.12", VENV_DIR])
    run_checked([
        sys.executable, "-m", "uv", "pip", "install",
        "--python", VENV_PY,
        "--prerelease=allow",
        "--no-build",
        "--index-strategy", "unsafe-best-match",
        "--extra-index-url", "https://download.pytorch.org/whl/cu134",
        "sglang==1.0.1",
    ])

    PATCH_DIR.mkdir(parents=True, exist_ok=True)
    (PATCH_DIR / "sitecustomize.py").write_text(
        '''\
import importlib.abc, importlib.util, os, sys
_TARGET = "sglang.srt.layers.attention.qwen_sparse_attn_backend"

class _QsaTritonPagedFinder(importlib.abc.MetaPathFinder):
    def find_spec(self, name, path, target=None):
        if name != _TARGET:
            return None
        sys.meta_path.remove(self)
        try:
            spec = importlib.util.find_spec(name)
        finally:
            sys.meta_path.insert(0, self)
        if spec is None or spec.loader is None:
            return spec
        orig_exec = spec.loader.exec_module
        def exec_module(module, _orig=orig_exec):
            _orig(module)
            module.is_hip = lambda: True
            print(f"[sitecustomize] QSA paged attention -> Triton (pid={os.getpid()})", file=sys.stderr)
        spec.loader.exec_module = exec_module
        return spec

if os.environ.get("SGLANG_QWEN4_QSA_TRITON_PAGED") == "1":
    sys.meta_path.insert(0, _QsaTritonPagedFinder())
''',
        encoding="utf-8",
    )

    if not shutil.which("cloudflared"):
        run_checked([
            "curl", "-fsSL",
            "https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64",
            "-o", "/usr/local/bin/cloudflared",
        ])
        os.chmod("/usr/local/bin/cloudflared", 0o755)

    # 3. Stall-proof HTTPS weight download (disables Xet + hf_transfer which deadlock on Colab)
    print(f"\n[STAGE 3/5] Downloading {model_id} via stable HTTPS (max_workers=3)...", flush=True)
    dl_env = os.environ.copy()
    dl_env["PATH"] = f"{VENV_BIN}:{dl_env.get('PATH', '')}"
    dl_env["HF_HUB_DISABLE_XET"] = "1"
    dl_env["HF_HUB_ENABLE_HF_TRANSFER"] = "0"
    dl_env["HF_HUB_DOWNLOAD_TIMEOUT"] = "60"

    ignore_pat = ["model-mtp.safetensors"] if "AutoRound" in model_id else []
    dl_script = f"""
from huggingface_hub import snapshot_download
p = snapshot_download(
    repo_id={model_id!r},
    ignore_patterns={ignore_pat!r},
    max_workers=3,
)
print("LOCAL_SNAPSHOT_READY:", p, flush=True)
"""
    dl_ok = False
    for attempt in range(1, 4):
        for pat in [f"{cache_dir}/blobs/*.incomplete", "/root/.cache/huggingface/hub/.locks/**/*"]:
            for fp in glob.glob(pat, recursive=True):
                if os.path.isfile(fp):
                    try:
                        os.remove(fp)
                    except OSError:
                        pass
        print(f"  [download attempt {attempt}/3] Starting snapshot_download...", flush=True)
        dl_log = open("/tmp/hf_dl.log", "w")
        dl_proc = subprocess.Popen([VENV_PY, "-c", dl_script], stdout=dl_log, stderr=subprocess.STDOUT, env=dl_env)
        t_dl = time.time()
        last_gb = -1.0
        last_growth = time.time()
        stalled = False
        while dl_proc.poll() is None:
            cur_gb = dir_size_gb(cache_dir)
            if cur_gb > last_gb + 0.02:
                last_gb = cur_gb
                last_growth = time.time()
            print(f"  [DL {int(time.time() - t_dl):4d}s] cached={cur_gb:5.2f} GiB", flush=True)
            if time.time() - last_growth > 120:
                print("  [DL WARN] No disk growth for 120s — retrying...", flush=True)
                dl_proc.kill()
                dl_proc.wait()
                stalled = True
                break
            time.sleep(15)
        dl_log.close()
        if not stalled and dl_proc.returncode == 0:
            print(f"  Download complete in {int(time.time() - t_dl)}s ({dir_size_gb(cache_dir):.2f} GiB)!", flush=True)
            dl_ok = True
            break
        elif not stalled:
            print("  Download attempt failed:", open("/tmp/hf_dl.log", errors="ignore").read()[-800:], flush=True)
    if not dl_ok:
        raise RuntimeError("Failed to download model weights after 3 attempts")

    # 4. Launch SGLang in offline cache mode (daemonized)
    print(f"\n[STAGE 4/5] Launching SGLang 1.0.1 [{profile}] (offline cache mode)...", flush=True)
    subprocess.run("pkill -9 -f 'sglang.launch_server' || true", shell=True)
    subprocess.run("pkill -9 -f 'sglang::' || true", shell=True)
    subprocess.run("pkill -9 -f 'cloudflared' || true", shell=True)
    time.sleep(2)

    srv_env = os.environ.copy()
    srv_env["PATH"] = f"{VENV_BIN}:{srv_env.get('PATH', '')}"
    srv_env["PYTHONPATH"] = f"{PATCH_DIR}:{srv_env.get('PYTHONPATH', '')}".rstrip(":")
    if sm < 9.0:
        srv_env["SGLANG_QWEN4_QSA_TRITON_PAGED"] = "1"
    srv_env["HF_HUB_OFFLINE"] = "1"
    srv_env["HF_HUB_DISABLE_XET"] = "1"
    srv_env["HF_HUB_ENABLE_HF_TRANSFER"] = "0"

    cmd = [
        VENV_PY, "-m", "sglang.launch_server",
        "--model-path", model_id,
        "--host", "0.0.0.0",
        "--port", "30000",
        "--trust-remote-code",
        "--tp", "1",
        "--reasoning-parser", "qwen4",
        "--mamba-ssm-dtype", "bfloat16",
    ] + extra_args
    log_fp = open(SGLANG_LOG, "w")
    srv_proc = subprocess.Popen(
        cmd,
        stdin=subprocess.DEVNULL,
        stdout=log_fp,
        stderr=subprocess.STDOUT,
        env=srv_env,
        start_new_session=True,
    )
    print(f"  SGLang server PID={srv_proc.pid}", flush=True)

    t_srv = time.time()
    last_line = ""
    last_hb = 0
    ready = False
    while time.time() - t_srv < 1800:
        if srv_proc.poll() is not None:
            log_fp.flush()
            print(f"\n!!! SGLang exited ({srv_proc.returncode}). Last 50 lines:", flush=True)
            print("".join(open(SGLANG_LOG, errors="ignore").readlines()[-50:]), flush=True)
            raise RuntimeError("SGLang exited unexpectedly")
        try:
            with urllib.request.urlopen("http://127.0.0.1:30000/v1/models", timeout=2) as r:
                if r.status == 200:
                    ready = True
                    break
        except Exception:
            pass
        lines = [l.strip() for l in open(SGLANG_LOG, errors="ignore").read().splitlines() if l.strip()]
        cur = lines[-1] if lines else "(starting...)"
        el = int(time.time() - t_srv)
        if cur != last_line or el - last_hb >= 20:
            print(f"  [{el:4d}s | GPU {gpu_stat()}] {cur[:140]}", flush=True)
            last_line = cur
            last_hb = el
        time.sleep(5)

    if not ready:
        raise TimeoutError("SGLang did not become ready within 30 minutes")
    print(f"\n>>> SGLang READY in {int(time.time() - t_srv)}s!", flush=True)

    # 5. Sanity probe + Cloudflare public tunnel
    print("\n[STAGE 5/5] Running sanity probe & launching Cloudflare tunnel...", flush=True)
    probe_req = urllib.request.Request(
        "http://127.0.0.1:30000/v1/chat/completions",
        data=json.dumps({
            "model": model_id,
            "max_tokens": 16,
            "temperature": 0.0,
            "chat_template_kwargs": {"enable_thinking": False},
            "messages": [{"role": "user", "content": "17*23=? Reply with digits only."}],
        }).encode("utf-8"),
        headers={"Content-Type": "application/json"},
    )
    with urllib.request.urlopen(probe_req, timeout=60) as r:
        probe_resp = json.loads(r.read().decode("utf-8"))
        ans = probe_resp["choices"][0]["message"]["content"].strip()
        print(f"  Sanity probe (17*23): {ans!r} | usage={probe_resp.get('usage')}", flush=True)

    cf_fp = open(CF_LOG, "w")
    cf_proc = subprocess.Popen(
        ["cloudflared", "tunnel", "--url", "http://127.0.0.1:30000", "--no-autoupdate"],
        stdin=subprocess.DEVNULL,
        stdout=cf_fp,
        stderr=subprocess.STDOUT,
        start_new_session=True,
    )
    public_url = ""
    for _ in range(40):
        txt = open(CF_LOG, errors="ignore").read()
        m = re.search(r"https://[a-z0-9-]+\.trycloudflare\.com", txt)
        if m:
            public_url = m.group(0)
            break
        time.sleep(1)

    print("\n====================================================================", flush=True)
    print(f"TOTAL_DEPLOY_SEC = {int(time.time() - t_all)}s", flush=True)
    print(f"GPU_NAME         = {gpu_name} ({vram_gb:.1f} GiB, SM {sm})", flush=True)
    print(f"PROFILE          = {profile}", flush=True)
    print(f"MODEL_ID         = {model_id}", flush=True)
    print(f"PUBLIC_API_URL   = {public_url}", flush=True)
    print("====================================================================", flush=True)
    print("\n可直接复制到 A2Level 验证台（https://a2level-mario-705699440754.us-east1.run.app）顶部「真实 LLM 流」使用！", flush=True)


if __name__ == "__main__":
    main()
