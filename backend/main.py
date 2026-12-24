# --- 1. IMPORT LIBRARY ---
import asyncio              # Untuk menjalankan proses secara asynchronous (tidak saling mengunci/blocking)
import psutil               # Untuk membaca pemakaian CPU dan RAM sistem
import docker               # Untuk membaca status Docker Swarm & container
import subprocess           # Untuk menjalankan perintah terminal/shell (dir, ls, ssh, dll)
import json                 # Untuk membaca/mengurai data JSON yang dikirim dari frontend React
import urllib.request       # Untuk menarik data HTTP dari agent.py di STB-2
import urllib.parse         # Untuk menyusun parameter query URL saat akses file STB-2
import os                   # Untuk membaca/membuat folder dan file lokal
import shutil               # Untuk menghapus folder beserta isinya
import shlex
import time
from fastapi import FastAPI, WebSocket, WebSocketDisconnect, HTTPException
from pydantic import BaseModel
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles

# --- 2. INISIALISASI SERVER & CORS ---
app = FastAPI()

# Izin CORS supaya frontend React (port 5173) boleh akses backend (port 8000)
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

# --- 3. KONEKSI KE DOCKER ENGINE ---
# Pakai try/except agar backend tetap jalan walau Docker belum aktif (misal saat tes di Windows)
try:
    docker_client = docker.from_env()
except Exception:
    docker_client = None

# --- 4. KONFIGURASI TARGET NODE ---
# IP statis STB-2
STB2_SSH = ""
STB2_AGENT_URL = ""
STB2_AGENT_BASE = ""  # Alamat dasar agent.py di STB-2

# Ubah ke False kalau lagi tes di Windows biar nggak nunggu timeout STB-2 tiap 2 detik
ENABLE_STB2_POLL = False


# --- FUNGSI TARIK METRIK DARI STB-2 ---
def fetch_stb2_metrics():
    if not ENABLE_STB2_POLL:
        return {"online": False}
    try:
        with urllib.request.urlopen(STB2_AGENT_URL, timeout=0.5) as resp:
            return json.loads(resp.read().decode())
    except Exception:
        return {"online": False}


# --- 5. FUNGSI BACA SUHU CPU ---
# Membaca sensor suhu Linux (Armbian STB). Di Windows file ini tidak ada, jadi balikannya None.
def get_cpu_temp():
    try:
        with open("/sys/class/thermal/thermal_zone0/temp", "r") as f:
            # Nilai asli di Linux dalam milidegree (misal 45000 = 45.0 °C)
            return round(int(f.read().strip()) / 1000, 1)
    except Exception:
        return None


# --- PENYIMPAN DATA TRAFIK SEBELUMNYA ---
_prev_net = {"rx": 0, "tx": 0, "time": 0.0}


def get_network_stats():
    global _prev_net
    now = time.monotonic()
    counters = psutil.net_io_counters()
    rx_bytes = counters.bytes_recv
    tx_bytes = counters.bytes_sent

    if _prev_net["time"] == 0.0:
        _prev_net = {"rx": rx_bytes, "tx": tx_bytes, "time": now}
        return {
            "rx_kbps": 0.0,
            "tx_kbps": 0.0,
            "total_rx_mb": round(rx_bytes / (1024 ** 2), 1),
            "total_tx_mb": round(tx_bytes / (1024 ** 2), 1),
        }

    elapsed = max(now - _prev_net["time"], 0.001)
    rx_kbps = max(0.0, (rx_bytes - _prev_net["rx"]) / elapsed / 1024)
    tx_kbps = max(0.0, (tx_bytes - _prev_net["tx"]) / elapsed / 1024)

    _prev_net = {"rx": rx_bytes, "tx": tx_bytes, "time": now}
    return {
        "rx_kbps": round(rx_kbps, 1),
        "tx_kbps": round(tx_kbps, 1),
        "total_rx_mb": round(rx_bytes / (1024 ** 2), 1),
        "total_tx_mb": round(tx_bytes / (1024 ** 2), 1),
    }


# --- 6. FUNGSI PENGUMPUL DATA MONITORING (STB-1 & SWARM) ---
def collect_metrics():
    vm = psutil.virtual_memory()
    nodes = []
    containers = []

    if docker_client:
        try:
            for n in docker_client.nodes.list():
                attrs = n.attrs
                nodes.append({
                    "name": attrs.get("Description", {}).get("Hostname", "unknown"),
                    "role": attrs.get("Spec", {}).get("Role", "worker"),
                    "status": attrs.get("Status", {}).get("State", "unknown"),
                })
        except Exception:
            pass

        try:
            for c in docker_client.containers.list(all=True):
                containers.append({
                    "name": c.name,
                    "image": c.image.tags[0] if c.image.tags else "untagged",
                    "state": c.status,
                })
        except Exception:
            pass

    return {
        "stb1": {
            "online": True,
            "temp_c": get_cpu_temp(),
            "cpu_percent": psutil.cpu_percent(interval=None),
            "ram": {
                "used_mb": round(vm.used / (1024 ** 2)),
                "total_mb": round(vm.total / (1024 ** 2)),
                "percent": vm.percent,
            },
            "network": get_network_stats(),
        },
        "stb2": fetch_stb2_metrics(),
        "nodes": nodes,
        "containers": containers,
    }


# --- 7. ENDPOINT WEBSOCKET MONITORING (/ws) ---
# Mengirim data hasil collect_metrics() terus-menerus setiap 2 detik ke browser
@app.websocket("/ws")
async def websocket_endpoint(websocket: WebSocket):
    await websocket.accept()
    try:
        while True:
            metrics = await asyncio.to_thread(collect_metrics)
            await websocket.send_json(metrics)
            await asyncio.sleep(2)
    except WebSocketDisconnect:
        print("WS putus normal oleh browser")
    except asyncio.CancelledError:
        pass
    except Exception as e:
        print("WS ERROR:", repr(e))


# --- 8. FUNGSI EKSEKUSI PERINTAH TERMINAL ---
# Menjalankan perintah langsung di mesin tempat backend berada (PC Windows saat tes / STB-1 nanti)
def parse_cwd_output(output: str, fallback_cwd: str):
    marker = "__CWD_MARKER__"
    if marker in output:
        before, after = output.rsplit(marker, 1)
        new_cwd = after.strip().splitlines()[0].strip() if after.strip() else fallback_cwd
        return before.rstrip("\r\n") + ("\n" if before.strip() else ""), new_cwd
    return output, fallback_cwd


def exec_local(cmd: str, cwd: str):
    # Jika sedang tes di Windows
    if os.name == "nt":
        res = subprocess.run(
            cmd, shell=True, cwd=cwd, capture_output=True,
            text=True, errors="replace", timeout=30,
        )
        return res.stdout + res.stderr, res.returncode, cwd

    # Di Linux (STB-1 Armbian): pertahankan posisi folder & update cwd setiap perintah
    wrapped = (
        f'cd {shlex.quote(cwd)} 2>/dev/null || cd /root; '
        f'{cmd}; _ec=$?; '
        f'printf "\\n__CWD_MARKER__%s\\n" "$PWD"; '
        f'exit $_ec'
    )
    res = subprocess.run(
        ["/bin/bash", "-c", wrapped],
        capture_output=True,
        text=True,
        errors="replace",
        timeout=30,
    )
    raw_out = (res.stdout or "") + (res.stderr or "")
    clean_out, new_cwd = parse_cwd_output(raw_out, cwd)
    return clean_out, res.returncode, new_cwd


# Menjalankan perintah di STB-2 lewat jalur SSH tanpa password (pakai SSH key)
def exec_stb2(cmd: str, cwd: str):
    wrapped = (
        f'cd {shlex.quote(cwd)} 2>/dev/null || cd /root; '
        f'{cmd}; _ec=$?; '
        f'printf "\\n__CWD_MARKER__%s\\n" "$PWD"; '
        f'exit $_ec'
    )
    res = subprocess.run(
        [
            "ssh",
            "-o", "BatchMode=yes",             # Gagal langsung jika diminta password (biar tidak nyangkut)
            "-o", "ConnectTimeout=5",          # Maksimal tunggu koneksi 5 detik
            "-o", "StrictHostKeyChecking=no",  # Tidak tanya konfirmasi fingerprint SSH
            STB2_SSH,
            wrapped,
        ],
        capture_output=True,
        text=True,
        errors="replace",
        timeout=30,
    )
    raw_out = (res.stdout or "") + (res.stderr or "")
    clean_out, new_cwd = parse_cwd_output(raw_out, cwd)
    return clean_out, res.returncode, new_cwd


# --- 9. ENDPOINT WEBSOCKET TERMINAL (/ws/terminal) ---
# Menerima JSON { "target": "stb1|stb2|all", "cmd": "..." } dari React, lalu kirim balik outputnya
@app.websocket("/ws/terminal")
async def terminal_endpoint(websocket: WebSocket):
    await websocket.accept()
    # Posisi folder awal diset ke /root seperti login ssh root@
    default_home = os.path.expanduser("~") if os.name == "nt" else "/root"
    node_cwds = {"stb1": default_home, "stb2": "/root"}

    await websocket.send_text(f"Terhubung Direktori awal: {node_cwds['stb1']}\n")
    try:
        while True:
            raw = await websocket.receive_text()

            try:
                payload = json.loads(raw)
                target = payload.get("target", "stb1")
                cmd = payload.get("cmd", "").strip()
            except json.JSONDecodeError:
                target = "stb1"
                cmd = raw.strip()

            if not cmd:
                continue

            if cmd.lower() == "clear":
                await websocket.send_text("__CLEAR__")
                continue

            targets = ["stb1", "stb2"] if target == "all" else [target]
            for node in targets:
                if target == "all":
                    await websocket.send_text(f"\n--- root@{node}:{node_cwds[node]}# {cmd} ---\n")
                try:
                    runner = exec_local if node == "stb1" else exec_stb2
                    output, returncode, new_cwd = await asyncio.to_thread(
                        runner, cmd, node_cwds[node]
                    )
                    node_cwds[node] = new_cwd

                    if output:
                        await websocket.send_text(output)
                    if returncode != 0:
                        await websocket.send_text(f"[exit code: {returncode}]\n")
                    await websocket.send_text(f"root@{node}:{node_cwds[node]}# \n")
                except subprocess.TimeoutExpired:
                    await websocket.send_text(f"[{node.upper()}] Perintah timeout (>30 detik)\n")
                except Exception as e:
                    await websocket.send_text(f"[{node.upper()} error] {e}\n")
    except (WebSocketDisconnect, asyncio.CancelledError):
        pass
    except Exception:
        pass


# --- 10. ENDPOINT FILE MANAGER (/api/files/*) ---
class FileWriteBody(BaseModel):
    target: str = "stb1"
    path: str
    content: str


# Fungsi bantu untuk meneruskan request file ke agent.py di STB-2
def proxy_stb2(method: str, endpoint: str, params: dict = None, body: dict = None):
    url = f"{STB2_AGENT_BASE}{endpoint}"
    if params:
        url += "?" + urllib.parse.urlencode(params)
    data = json.dumps(body).encode("utf-8") if body is not None else None
    headers = {"Content-Type": "application/json"} if data else {}
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=5) as resp:
            return json.loads(resp.read().decode())
    except Exception as e:
        raise HTTPException(status_code=502, detail=f"Gagal terhubung ke STB-2: {e}")


@app.get("/api/files/list")
def api_list_files(target: str = "stb1", path: str = "."):
    if target == "stb2":
        return proxy_stb2("GET", "/files/list", params={"path": path})
    if not os.path.exists(path):
        raise HTTPException(status_code=404, detail="Path tidak ditemukan")
    items = []
    for entry in os.scandir(path):
        items.append({
            "name": entry.name,
            "path": entry.path,
            "is_dir": entry.is_dir(),
            "size": entry.stat().st_size if entry.is_file() else 0,
        })
    items.sort(key=lambda x: (not x["is_dir"], x["name"].lower()))
    return {"path": os.path.abspath(path), "items": items}


@app.get("/api/files/read")
def api_read_file(target: str = "stb1", path: str = ""):
    if target == "stb2":
        return proxy_stb2("GET", "/files/read", params={"path": path})
    if not os.path.isfile(path):
        raise HTTPException(status_code=404, detail="File tidak ditemukan")
    with open(path, "r", encoding="utf-8", errors="replace") as f:
        return {"path": path, "content": f.read()}


@app.post("/api/files/write")
def api_write_file(body: FileWriteBody):
    if body.target == "stb2":
        return proxy_stb2("POST", "/files/write", body={"path": body.path, "content": body.content})
    os.makedirs(os.path.dirname(os.path.abspath(body.path)), exist_ok=True)
    with open(body.path, "w", encoding="utf-8") as f:
        f.write(body.content)
    return {"ok": True, "path": body.path}


@app.delete("/api/files/delete")
def api_delete_file(target: str = "stb1", path: str = ""):
    if target == "stb2":
        return proxy_stb2("DELETE", "/files/delete", params={"path": path})
    if os.path.isdir(path):
        shutil.rmtree(path)
    elif os.path.isfile(path):
        os.remove(path)
    else:
        raise HTTPException(status_code=404, detail="Path tidak ditemukan")
    return {"ok": True}


# --- 11. ENDPOINT AI CHAT (GEMINI API) ---
class ChatBody(BaseModel):
    prompt: str


import time

@app.post("/api/ai/chat")
def api_ai_chat(body: ChatBody):
    api_key = (os.getenv("GEMINI_API_KEY") or "").strip()
    if not api_key:
        raise HTTPException(status_code=500, detail="GEMINI_API_KEY belum diset")

    model = (os.getenv("GEMINI_MODEL") or "gemini-helium").strip()
    url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
    payload = json.dumps({
        "contents": [{"role": "user", "parts": [{"text": body.prompt}]}],
        "generationConfig": {
            "thinkingConfig": {"thinkingLevel": "low"}
        }
    }).encode("utf-8")

    last_err = None
    for attempt in range(3):
        try:
            req = urllib.request.Request(
                url,
                data=payload,
                headers={
                    "Content-Type": "application/json",
                    "x-goog-api-key": api_key,
                },
                method="POST",
            )
            with urllib.request.urlopen(req, timeout=120) as resp:
                result = json.loads(resp.read().decode())
                reply = result["candidates"][0]["content"]["parts"][0]["text"]
                return {"reply": reply}
        except urllib.error.HTTPError as e:
            err_body = e.read().decode("utf-8", errors="replace")
            if e.code in (429, 503, 504) and attempt < 2:
                last_err = f"Gemini API ({e.code}): {err_body}"
                time.sleep(2 ** attempt)
                continue
            raise HTTPException(status_code=502, detail=f"Gemini API ({e.code}): {err_body}")
        except Exception as e:
            last_err = str(e)
            if attempt < 2:
                time.sleep(2 ** attempt)
                continue
            raise HTTPException(status_code=502, detail=f"Gagal panggil Gemini API: {last_err}")   


# --- 12. SERVE FRONTEND STATIS (DIST) ---
DIST_DIR = os.path.join(os.path.dirname(__file__), "..", "frontend", "dist")
if os.path.isdir(DIST_DIR):
    app.mount("/", StaticFiles(directory=DIST_DIR, html=True), name="frontend")