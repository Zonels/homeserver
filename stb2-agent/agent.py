import os
import shutil
import subprocess
import time
import psutil
from fastapi import FastAPI, HTTPException
from pydantic import BaseModel

app = FastAPI()

_prev_net = {"rx": 0, "tx": 0, "time": 0.0}


def get_cpu_temp():
    try:
        with open("/sys/class/thermal/thermal_zone0/temp", "r") as f:
            return round(int(f.read().strip()) / 1000, 1)
    except Exception:
        return None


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


def get_service_status(service_name: str):
    try:
        res = subprocess.run(
            ["systemctl", "is-active", service_name],
            capture_output=True,
            text=True,
            timeout=2,
        )
        return res.stdout.strip() or "inactive"
    except Exception:
        return "unknown"


def get_storage_stats():
    disks = []
    seen = set()
    for part in psutil.disk_partitions(all=False):
        if part.mountpoint in seen:
            continue
        if any(skip in part.mountpoint for skip in ("/var/lib/docker", "/boot", "/snap")):
            continue
        try:
            usage = psutil.disk_usage(part.mountpoint)
            seen.add(part.mountpoint)
            disks.append({
                "device": part.device,
                "mountpoint": part.mountpoint,
                "fstype": part.fstype,
                "used_gb": round(usage.used / (1024 ** 3), 2),
                "total_gb": round(usage.total / (1024 ** 3), 2),
                "percent": usage.percent,
            })
        except PermissionError:
            continue

    return {
        "disks": disks,
        "samba": get_service_status("smbd"),
        "nfs": get_service_status("nfs-server"),
    }


@app.get("/metrics")
def metrics():
    vm = psutil.virtual_memory()
    return {
        "online": True,
        "temp_c": get_cpu_temp(),
        "cpu_percent": psutil.cpu_percent(interval=None),
        "ram": {
            "used_mb": round(vm.used / (1024 ** 2)),
            "total_mb": round(vm.total / (1024 ** 2)),
            "percent": vm.percent,
        },
        "network": get_network_stats(),
        "storage": get_storage_stats(),
    }


class FileWriteBody(BaseModel):
    path: str
    content: str


@app.get("/files/list")
def list_files(path: str = "/root"):
    if not os.path.exists(path):
        raise HTTPException(status_code=404, detail="Path nggak ditemukan")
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


@app.get("/files/read")
def read_file(path: str = ""):
    if not os.path.isfile(path):
        raise HTTPException(status_code=404, detail="File nggak ditemukan")
    with open(path, "r", encoding="utf-8", errors="replace") as f:
        return {"path": path, "content": f.read()}


@app.post("/files/write")
def write_file(body: FileWriteBody):
    os.makedirs(os.path.dirname(os.path.abspath(body.path)), exist_ok=True)
    with open(body.path, "w", encoding="utf-8") as f:
        f.write(body.content)
    return {"ok": True, "path": body.path}


@app.delete("/files/delete")
def delete_file(path: str = ""):
    if os.path.isdir(path):
        shutil.rmtree(path)
    elif os.path.isfile(path):
        os.remove(path)
    else:
        raise HTTPException(status_code=404, detail="Path nggak ditemukan")
    return {"ok": True}