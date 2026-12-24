# --- 1. IMPORT LIBRARY ---
import os                          # Untuk membaca/membuat folder dan file
import shutil                      # Untuk menghapus folder beserta isinya
import psutil                      # Untuk membaca beban CPU dan pemakaian RAM STB-2
from fastapi import FastAPI, HTTPException
from pydantic import BaseModel

# --- 2. INISIALISASI SERVER ---
app = FastAPI()

# --- 3. MODEL DATA UNTUK TULIS FILE ---
class FileWriteBody(BaseModel):
    path: str
    content: str

# --- 4. FUNGSI BACA SUHU CPU ---
# Di Armbian STB-2, suhu tersimpan di thermal_zone0 (dalam milidegree, misal 45000 = 45.0 °C)
def get_temp():
    try:
        with open("/sys/class/thermal/thermal_zone0/temp", "r") as f:
            return round(int(f.read().strip()) / 1000, 1)
    except Exception:
        # Kalau file sensor nggak ada (misal dites di Windows), balikin None
        return None

# --- 5. ENDPOINT METRIK (/metrics) ---
# Alamat ini yang ditembak oleh backend/main.py dari STB-1 tiap 2 detik
@app.get("/metrics")
def metrics():
    vm = psutil.virtual_memory()
    return {
        "online": True,
        "temp_c": get_temp(),
        "cpu_percent": psutil.cpu_percent(interval=None),
        "ram": {
            "used_mb": round(vm.used / (1024 ** 2)),
            "total_mb": round(vm.total / (1024 ** 2)),
            "percent": vm.percent,
        },
    }

# --- 6. ENDPOINT FILE MANAGER (/files/*) ---
# Ambil daftar file & folder di path tertentu
@app.get("/files/list")
def list_files(path: str = "."):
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
    # Urutkan folder di atas, lalu file sesuai abjad
    items.sort(key=lambda x: (not x["is_dir"], x["name"].lower()))
    return {"path": os.path.abspath(path), "items": items}

# Baca isi file teks
@app.get("/files/read")
def read_file(path: str):
    if not os.path.isfile(path):
        raise HTTPException(status_code=404, detail="File tidak ditemukan")
    with open(path, "r", encoding="utf-8", errors="replace") as f:
        return {"path": path, "content": f.read()}

# Simpan perubahan atau buat file baru
@app.post("/files/write")
def write_file(body: FileWriteBody):
    os.makedirs(os.path.dirname(os.path.abspath(body.path)), exist_ok=True)
    with open(body.path, "w", encoding="utf-8") as f:
        f.write(body.content)
    return {"ok": True, "path": body.path}

# Hapus file atau folder
@app.delete("/files/delete")
def delete_file(path: str):
    if os.path.isdir(path):
        shutil.rmtree(path)
    elif os.path.isfile(path):
        os.remove(path)
    else:
        raise HTTPException(status_code=404, detail="Path tidak ditemukan")
    return {"ok": True}