# HG680P 2-Node Cluster Dashboard

Dashboard terpusat untuk memantau dan mengelola 2 STB HG680P dalam jaringan Docker Swarm menggunakan FastAPI dan React.

## Fitur Saat Ini
- **Monitoring Cluster:** CPU, RAM, suhu CPU STB-1 & STB-2 secara real-time via WebSocket (`/ws`), daftar node Docker Swarm, dan daftar container.
- **Terminal Multi-Node:** Jalankan perintah langsung di **STB-1 (Lokal)**, **STB-2 (SSH)**, atau **Semua Node** sekaligus (`/ws/terminal`).
- **File Manager:** Jelajahi folder, baca/edit, buat file baru, dan hapus file/folder di STB-1 maupun STB-2 (`/api/files/*`).
- **Menu Siap Kembang:** Tab **NAS & Storage** dan **AI Ollama** (placeholder siap dihubungkan).

## Struktur Folder
```text
stb_real/
├── backend/
│   ├── main.py            # Backend utama di STB-1 (port 8000)
│   └── requirements.txt
├── frontend/              # Dashboard React / Vite (port 5173)
└── stb2-agent/
    └── agent.py           # Agent metrik & file manager di STB-2 (port 8001)
