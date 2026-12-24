// --- 1. IMPORT REACT HOOKS ---
// useState: menyimpan data yang bisa berubah (state) & otomatis me-refresh tampilan
// useEffect: menjalankan kode otomatis (seperti koneksi WebSocket) saat komponen muncul
// useRef: menyimpan referensi ke elemen HTML atau objek WebSocket tanpa memicu render ulang
import { useEffect, useState, useRef } from "react";

// --- 2. KOMPONEN DROPDOWN (DIPAKAI DI HEADER & TERMINAL) ---
// Komponen reusable: bisa dipakai ulang untuk menu halaman maupun pilihan target node
function Dropdown({ options, value, onChange, placeholder = "Pilih menu" }) {
  const [isOpen, setIsOpen] = useState(false); // Status menu terbuka/tertutup
  const ref = useRef(null); // Penanda elemen pembungkus dropdown

  // Cari teks label dari opsi yang sedang aktif (berdasarkan value)
  const selectedLabel = options.find((opt) => opt.value === value)?.label;

  // Tutup dropdown otomatis jika user klik di luar area dropdown
  useEffect(() => {
    const handler = (e) => {
      if (ref.current && !ref.current.contains(e.target)) {
        setIsOpen(false);
      }
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler); // Bersihkan event saat komponen dilepas
  }, []);

  return (
    <div ref={ref} style={{ position: "relative", minWidth: 190 }}>
      {/* Tombol utama dropdown */}
      <button
        type="button"
        onClick={() => setIsOpen(!isOpen)}
        style={styles.dropdownBtn}
      >
        <span>{selectedLabel || placeholder}</span>
        <span style={{ fontSize: 11 }}>{isOpen ? "▲" : "▼"}</span>
      </button>

      {/* Daftar opsi muncul hanya jika isOpen bernilai true */}
      {isOpen && (
        <ul role="listbox" style={styles.dropdownMenu}>
          {options.map((opt) => (
            <li
              key={opt.value}
              role="option"
              onClick={() => {
                setIsOpen(false);
                if (onChange) onChange(opt.value); // Kirim nilai terpilih ke komponen induk
              }}
              style={{
                ...styles.dropdownItem,
                // Beri warna biru muda pada opsi yang sedang aktif
                background:
                  opt.value === value
                    ? "rgba(56, 189, 248, 0.2)"
                    : "transparent",
                color: opt.value === value ? "#38bdf8" : "#e2e8f0",
              }}
            >
              {opt.label}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function formatSpeed(kbps) {
  if (kbps == null) return "--";
  return kbps >= 1024
    ? `${(kbps / 1024).toFixed(2)} MB/s`
    : `${kbps.toFixed(1)} KB/s`;
}

// --- 3. KOMPONEN KARTU MONITORING NODE (STB-1 / STB-2) ---
// Menampilkan status online, suhu CPU, beban CPU, dan RAM untuk satu STB
function NodeCard({ title, role, metrics, online }) {
  return (
    <div style={styles.card}>
      <div style={styles.cardHeader}>
        <div>
          <strong style={{ fontSize: 16 }}>{title}</strong>
          <div style={styles.label}>{role}</div>
        </div>
        <span style={{ color: online ? "#4ade80" : "#f87171", fontSize: 13 }}>
          ● {online ? "Online" : "Offline"}
        </span>
      </div>

      <div style={styles.metricGrid}>
        <div>
          <div style={styles.label}>Suhu CPU</div>
          <div style={styles.value}>
            {/* Tampilkan N/A jika sensor suhu tidak tersedia (misal saat tes di Windows) */}
            {metrics?.temp_c != null ? `${metrics.temp_c} °C` : "N/A"}
          </div>
        </div>
        <div>
          <div style={styles.label}>Beban CPU</div>
          <div style={styles.value}>
            {metrics?.cpu_percent != null ? `${metrics.cpu_percent}%` : "--"}
          </div>
        </div>
        <div>
          <div style={styles.label}>RAM</div>
          <div style={styles.value}>
            {metrics?.ram
              ? `${metrics.ram.used_mb} / ${metrics.ram.total_mb} MB`
              : "--"}
          </div>
        </div>
        <div>
          <div style={styles.label}>Download</div>
          <div style={{ ...styles.value, color: "#38bdf8" }}>
            ↓ {formatSpeed(metrics?.network?.rx_kbps)}
          </div>
        </div>
        <div>
          <div style={styles.label}>Upload</div>
          <div style={{ ...styles.value, color: "#a78bfa" }}>
            ↑ {formatSpeed(metrics?.network?.tx_kbps)}
          </div>
        </div>
        <div>
          <div style={styles.label}>Total Trafik</div>
          <div style={{ ...styles.value, fontSize: 15 }}>
            {metrics?.network
              ? `↓ ${metrics.network.total_rx_mb} / ↑ ${metrics.network.total_tx_mb} MB`
              : "--"}
          </div>
        </div>
      </div>
    </div>
  );
}

// --- 4. KOMPONEN MENU TERMINAL ---
function TerminalView() {
  const [logs, setLogs] = useState([]);
  const [input, setInput] = useState("");
  const [target, setTarget] = useState("stb1");
  const [prompt, setPrompt] = useState("root@stb1:/root#");
  const [wsConnected, setWsConnected] = useState(false);
  const [isRunning, setIsRunning] = useState(false);
  const [spinnerIdx, setSpinnerIdx] = useState(0);
  const [history, setHistory] = useState([]);
  const [historyIdx, setHistoryIdx] = useState(-1);

  const wsRef = useRef(null);
  const bottomRef = useRef(null);
  const inputRef = useRef(null);

  const spinnerFrames = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

  const targetOptions = [
    { label: "STB-1 (Lokal)", value: "stb1" },
    { label: "STB-2 (SSH)", value: "stb2" },
    { label: "Semua Node", value: "all" },
  ];

  // Animasi spinner saat perintah masih dieksekusi backend
  useEffect(() => {
    if (!isRunning) return;
    const timer = setInterval(() => {
      setSpinnerIdx((prev) => (prev + 1) % spinnerFrames.length);
    }, 80);
    return () => clearInterval(timer);
  }, [isRunning]);

  // Koneksi WebSocket terminal
  useEffect(() => {
    const ws = new WebSocket(
      `ws://${window.location.hostname}:8000/ws/terminal`,
    );
    wsRef.current = ws;

    ws.onopen = () => setWsConnected(true);
    ws.onclose = () => {
      setWsConnected(false);
      setIsRunning(false);
    };
    ws.onmessage = (event) => {
      if (event.data === "__CLEAR__") {
        setLogs([]);
        setIsRunning(false);
        return;
      }

      const trimmed = event.data.trim();
      // Tangkap prompt terbaru dari backend (contoh: root@stb1:/etc/netplan#)
      if (/^root@[^:\s]+:[^#]+#$/.test(trimmed)) {
        setPrompt(trimmed);
        setIsRunning(false);
        return; // Jangan ditulis ulang ke logs biar tidak dobel
      }

      setLogs((prev) => [...prev, event.data]);

      if (
        event.data.includes("timeout") ||
        event.data.includes("error]")
      ) {
        setIsRunning(false);
      }
    };

    return () => {
      ws.onclose = null;
      ws.close();
    };
  }, []);

  // Auto-scroll ke bawah tiap ada output baru
  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [logs, isRunning]);

  const sendCommand = (e) => {
    e.preventDefault();
    const cmd = input.trim();
    if (!cmd || !wsRef.current || !wsConnected) return;

    setLogs((prev) => [...prev, `${prompt} ${cmd}\n`]);
    setHistory((prev) => [cmd, ...prev]);
    setHistoryIdx(-1);

    if (cmd.toLowerCase() !== "clear") {
      setIsRunning(true);
    }

    wsRef.current.send(JSON.stringify({ target, cmd }));
    setInput("");
  };

  // Navigasi riwayat perintah pakai tombol panah atas/bawah
  const handleKeyDown = (e) => {
    if (e.key === "ArrowUp") {
      e.preventDefault();
      if (historyIdx + 1 < history.length) {
        const nextIdx = historyIdx + 1;
        setHistoryIdx(nextIdx);
        setInput(history[nextIdx]);
      }
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      if (historyIdx > 0) {
        const nextIdx = historyIdx - 1;
        setHistoryIdx(nextIdx);
        setInput(history[nextIdx]);
      } else {
        setHistoryIdx(-1);
        setInput("");
      }
    }
  };

  return (
    <div style={styles.card}>
      <div
        style={{
          ...styles.cardHeader,
          alignItems: "center",
          gap: 12,
          flexWrap: "wrap",
        }}
      >
        <strong style={{ fontSize: 16 }}>Terminal</strong>
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 12,
            flexWrap: "wrap",
          }}
        >
          <Dropdown
            options={targetOptions}
            value={target}
            onChange={(val) => {
              setTarget(val);
              setPrompt(`root@${val}:/root#`);
            }}
          />
          <span
            style={{
              color: wsConnected ? "#4ade80" : "#f87171",
              fontSize: 13,
              whiteSpace: "nowrap",
            }}
          >
            ● {wsConnected ? "Connected" : "Disconnected"}
          </span>
        </div>
      </div>

      {/* Kotak output terminal + input langsung di dalam layar */}
      <div
        className="term-output-box"
        style={{ ...styles.termOutput, cursor: "text" }}
        onClick={() => inputRef.current?.focus()}
      >
        {logs.map((line, i) => (
          <span key={i} className="term-line">
            {line}
          </span>
        ))}

        {isRunning ? (
          <div style={{ color: "#38bdf8", marginTop: 4 }}>
            {spinnerFrames[spinnerIdx]} Menjalankan perintah...
          </div>
        ) : (
          <form
            onSubmit={sendCommand}
            style={{
              display: "flex",
              alignItems: "center",
              gap: 6,
              marginTop: 2,
              width: "100%",
            }}
          >
            <span
              style={{
                color: "#4ade80",
                whiteSpace: "nowrap",
                flexShrink: 0,
              }}
            >
              {prompt}
            </span>
            <input
              ref={inputRef}
              type="text"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={handleKeyDown}
              autoFocus
              spellCheck={false}
              style={{
                flex: 1,
                minWidth: 0,
                background: "transparent",
                border: "none",
                outline: "none",
                color: "#e2e8f0",
                fontFamily: "Consolas, monospace",
                fontSize: 13,
                padding: 0,
                caretColor: "#38bdf8",
              }}
            />
          </form>
        )}
        <div ref={bottomRef} />
      </div>
    </div>
  );
}

// --- 5. KOMPONEN MENU AI CHAT (GEMINI API) ---
function AiChatView() {
  const [messages, setMessages] = useState([
    { role: "ai", text: "Halo! Ada yang mau ditanyain soal homeserver?" },
  ]);
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(false);
  const bottomRef = useRef(null);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, loading]);

  const sendPrompt = async (e) => {
    e.preventDefault();
    const prompt = input.trim();
    if (!prompt || loading) return;

    setMessages((prev) => [...prev, { role: "user", text: prompt }]);
    setInput("");
    setLoading(true);

    try {
      const res = await fetch("/api/ai/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prompt }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.detail || "Gagal dapat balasan dari server");
      }
      setMessages((prev) => [...prev, { role: "ai", text: data.reply }]);
    } catch (err) {
      setMessages((prev) => [
        ...prev,
        { role: "error", text: `Error: ${err.message}` },
      ]);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div style={styles.card}>
      <div style={styles.cardHeader}>
        <strong style={{ fontSize: 16 }}>AI Assistant (Gemini)</strong>
        <span style={{ color: "#4ade80", fontSize: 13 }}>● Ready</span>
      </div>

      <div
        style={{
          background: "rgba(15, 23, 42, 0.75)",
          borderRadius: 10,
          padding: 14,
          height: 380,
          overflowY: "auto",
          display: "flex",
          flexDirection: "column",
          gap: 10,
          marginTop: 12,
        }}
      >
        {messages.map((m, i) => (
          <div
            key={i}
            style={{
              alignSelf: m.role === "user" ? "flex-end" : "flex-start",
              maxWidth: "85%",
              padding: "10px 14px",
              borderRadius: 10,
              fontSize: 14,
              lineHeight: 1.5,
              whiteSpace: "pre-wrap",
              background:
                m.role === "user"
                  ? "rgba(56, 189, 248, 0.22)"
                  : m.role === "error"
                    ? "rgba(248, 113, 113, 0.2)"
                    : "rgba(30, 41, 59, 0.9)",
              border:
                m.role === "user"
                  ? "1px solid rgba(56, 189, 248, 0.4)"
                  : m.role === "error"
                    ? "1px solid rgba(248, 113, 113, 0.4)"
                    : "1px solid rgba(148, 163, 184, 0.2)",
              color: m.role === "error" ? "#fca5a5" : "#e2e8f0",
            }}
          >
            {m.text}
          </div>
        ))}
        {loading && (
          <div style={{ color: "#38bdf8", fontSize: 13 }}>Lagi mikir...</div>
        )}
        <div ref={bottomRef} />
      </div>

      <form
        onSubmit={sendPrompt}
        style={{ display: "flex", gap: 10, marginTop: 12 }}
      >
        <input
          type="text"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="Tanya sesuatu ke Gemini..."
          style={{
            flex: 1,
            background: "rgba(15, 23, 42, 0.75)",
            border: "1px solid rgba(148, 163, 184, 0.25)",
            borderRadius: 8,
            padding: "10px 12px",
            color: "#e2e8f0",
            outline: "none",
            fontSize: 14,
          }}
        />
        <button
          type="submit"
          disabled={loading}
          style={{
            ...styles.termBtn,
            opacity: loading ? 0.6 : 1,
          }}
        >
          {loading ? "Kirim..." : "Kirim"}
        </button>
      </form>
    </div>
  );
}

// --- 6. KOMPONEN MENU FILE MANAGER (STB-1 & STB-2) ---
function FileManagerView() {
  const apiBase = `http://${window.location.hostname}:8000`;
  const [target, setTarget] = useState("stb1");
  const [currentPath, setCurrentPath] = useState(".");
  const [items, setItems] = useState([]);
  const [error, setError] = useState("");
  const [editingPath, setEditingPath] = useState("");
  const [fileContent, setFileContent] = useState("");
  const [showEditor, setShowEditor] = useState(false);

  const targetOptions = [
    { label: "STB-1 (Lokal)", value: "stb1" },
    { label: "STB-2 (Agent)", value: "stb2" },
  ];

  // Ambil daftar file & folder dari backend
  const loadFiles = async (node = target, path = currentPath) => {
    setError("");
    try {
      const res = await fetch(
        `${apiBase}/api/files/list?target=${node}&path=${encodeURIComponent(path)}`,
      );
      const json = await res.json();
      if (!res.ok) throw new Error(json.detail || "Gagal memuat folder");
      setCurrentPath(json.path);
      setItems(json.items);
    } catch (e) {
      setError(e.message);
      setItems([]);
    }
  };

  useEffect(() => {
    loadFiles(target, ".");
  }, [target]);

  // Buka isi file ke editor
  const openFile = async (path) => {
    setError("");
    try {
      const res = await fetch(
        `${apiBase}/api/files/read?target=${target}&path=${encodeURIComponent(path)}`,
      );
      const json = await res.json();
      if (!res.ok) throw new Error(json.detail || "Gagal membaca file");
      setEditingPath(json.path);
      setFileContent(json.content);
      setShowEditor(true);
    } catch (e) {
      setError(e.message);
    }
  };

  // Simpan perubahan / file baru
  const saveFile = async () => {
    setError("");
    try {
      const res = await fetch(`${apiBase}/api/files/write`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          target,
          path: editingPath,
          content: fileContent,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.detail || "Gagal menyimpan file");
      setShowEditor(false);
      loadFiles(target, currentPath);
    } catch (e) {
      setError(e.message);
    }
  };

  // Hapus file atau folder
  const deleteItem = async (path, name) => {
    if (!window.confirm(`Yakin mau hapus "${name}"?`)) return;
    setError("");
    try {
      const res = await fetch(
        `${apiBase}/api/files/delete?target=${target}&path=${encodeURIComponent(path)}`,
        { method: "DELETE" },
      );
      const json = await res.json();
      if (!res.ok) throw new Error(json.detail || "Gagal menghapus");
      loadFiles(target, currentPath);
    } catch (e) {
      setError(e.message);
    }
  };

  // Naik satu level folder
  const goUp = () => {
    const parent = currentPath.replace(/[\\/][^\\/]+$/, "") || "/";
    loadFiles(target, parent);
  };

  return (
    <div style={styles.card}>
      <div
        style={{
          ...styles.cardHeader,
          alignItems: "center",
          gap: 12,
          flexWrap: "wrap",
        }}
      >
        <strong style={{ fontSize: 16 }}>File Manager</strong>
        <Dropdown
          options={targetOptions}
          value={target}
          onChange={(val) => setTarget(val)}
        />
      </div>

      {/* Bar navigasi path */}
      <div className="action-bar" style={styles.termForm}>
        <button type="button" onClick={goUp} style={styles.termBtn}>
          ↑ Atas
        </button>
        <input
          type="text"
          value={currentPath}
          onChange={(e) => setCurrentPath(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && loadFiles(target, currentPath)}
          style={styles.termInput}
        />
        <button
          type="button"
          onClick={() => loadFiles(target, currentPath)}
          style={styles.termBtn}
        >
          Muat
        </button>
        <button
          type="button"
          onClick={() => {
            setEditingPath(`${currentPath}/file_baru.txt`);
            setFileContent("");
            setShowEditor(true);
          }}
          style={styles.termBtn}
        >
          + File Baru
        </button>
      </div>

      {error && (
        <div style={{ color: "#f87171", fontSize: 13, marginTop: 10 }}>
          ⚠ {error}
        </div>
      )}

      {/* Daftar folder & file */}
      {!showEditor ? (
        <div className="table-wrap">
          <table style={styles.table}>
            <thead>
              <tr>
                <th style={styles.th}>Nama</th>
                <th style={styles.th}>Tipe</th>
                <th style={styles.th}>Ukuran</th>
                <th style={styles.th}>Aksi</th>
              </tr>
            </thead>
            <tbody>
              {items.length ? (
                items.map((item, i) => (
                  <tr key={i}>
                    <td
                      style={{
                        ...styles.td,
                        cursor: "pointer",
                        color: item.is_dir ? "#38bdf8" : "#e2e8f0",
                      }}
                      onClick={() =>
                        item.is_dir
                          ? loadFiles(target, item.path)
                          : openFile(item.path)
                      }
                    >
                      {item.is_dir ? "📁 " : "📄 "}
                      {item.name}
                    </td>
                    <td style={styles.td}>{item.is_dir ? "Folder" : "File"}</td>
                    <td style={styles.td}>
                      {item.is_dir ? "--" : `${item.size} B`}
                    </td>
                    <td style={styles.td}>
                      <button
                        type="button"
                        onClick={() => deleteItem(item.path, item.name)}
                        style={{
                          background: "transparent",
                          border: "1px solid rgba(248, 113, 113, 0.5)",
                          color: "#f87171",
                          borderRadius: 6,
                          padding: "4px 10px",
                          cursor: "pointer",
                          fontSize: 12,
                        }}
                      >
                        Hapus
                      </button>
                    </td>
                  </tr>
                ))
              ) : (
                <tr>
                  <td style={styles.td} colSpan={4}>
                    Folder kosong atau belum terhubung
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      ) : (
        /* Editor teks sederhana untuk edit / buat file */
        <div style={{ marginTop: 12 }}>
          <input
            type="text"
            value={editingPath}
            onChange={(e) => setEditingPath(e.target.value)}
            style={{
              ...styles.termInput,
              width: "100%",
              boxSizing: "border-box",
              marginBottom: 8,
            }}
          />
          <textarea
            value={fileContent}
            onChange={(e) => setFileContent(e.target.value)}
            className="term-output-box"
            style={{
              ...styles.termOutput,
              width: "100%",
              boxSizing: "border-box",
              marginTop: 0,
              height: 300,
            }}
          />
          <div
            style={{ display: "flex", gap: 8, marginTop: 10, flexWrap: "wrap" }}
          >
            <button type="button" onClick={saveFile} style={styles.termBtn}>
              Simpan
            </button>
            <button
              type="button"
              onClick={() => setShowEditor(false)}
              style={{
                ...styles.termBtn,
                borderColor: "rgba(148, 163, 184, 0.5)",
                color: "#cbd5e1",
                background: "transparent",
              }}
            >
              Batal
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

// --- 7. KOMPONEN UTAMA DASHBOARD (APP) ---
export default function App() {
  const [data, setData] = useState(null); // Data metrik & Docker dari backend (/ws)
  const [connected, setConnected] = useState(false); // Status koneksi WebSocket monitoring
  const [activeMenu, setActiveMenu] = useState("cluster"); // Halaman yang sedang aktif

  // Daftar menu di dropdown header (tambah di sini jika nanti bikin halaman baru)
  const menuOptions = [
    { label: "Monitoring Cluster", value: "cluster" },
    { label: "NAS & Storage", value: "nas" },
    { label: "AI Gemini", value: "ollama" },
    { label: "Container & Service", value: "containers" },
    { label: "Terminal", value: "terminal" },
    { label: "File Manager", value: "files" },
  ];

  // Koneksi WebSocket utama untuk menerima metrik real-time tiap 2 detik
  useEffect(() => {
    // Pakai window.location.hostname agar tetap jalan baik lewat localhost maupun IP LAN
    const wsUrl = `ws://${window.location.hostname}:8000/ws`;
    let ws;
    let reconnectTimer;
    let isUnmounted = false;

    function connect() {
      if (isUnmounted) return;
      ws = new WebSocket(wsUrl);

      ws.onopen = () => {
        if (!isUnmounted) setConnected(true);
      };

      ws.onmessage = (event) => {
        if (!isUnmounted) setData(JSON.parse(event.data));
      };

      ws.onclose = () => {
        if (isUnmounted) return;
        setConnected(false);
        // Coba sambung ulang otomatis setiap 3 detik jika koneksi terputus
        reconnectTimer = setTimeout(connect, 3000);
      };
    }

    connect();
    return () => {
      isUnmounted = true;
      clearTimeout(reconnectTimer);
      if (ws) {
        ws.onclose = null; // Cegah onclose memicu reconnect setelah unmount
        ws.close();
      }
    };
  }, []);

  // Pisahkan data STB-1 dan STB-2 (siap dipakai saat backend sudah menarik data dari agent STB-2)
  const stb1 = data?.stb1 || data;
  const stb2 = data?.stb2 || null;

  return (
    <div className="dashboard-page" style={styles.page}>
      {/* --- HEADER ATAS (JUDUL, MENU DROPDOWN, STATUS LIVE) --- */}
      <header className="dashboard-header" style={styles.header}>
        <div>
          <h2 style={{ margin: 0 }}>HG680P Homeserver</h2>
          <div style={{ fontSize: 13, color: "#94a3b8", marginTop: 2 }}>
            2-Node Cluster Dashboard
          </div>
        </div>

        <div className="dashboard-header-right" style={styles.headerRight}>
          <Dropdown
            options={menuOptions}
            value={activeMenu}
            onChange={(val) => setActiveMenu(val)}
          />
          <span
            style={{
              ...styles.statusBadge,
              color: connected ? "#4ade80" : "#f87171",
              borderColor: connected
                ? "rgba(74, 222, 128, 0.35)"
                : "rgba(248, 113, 113, 0.35)",
            }}
          >
            ● {connected ? "Live" : "Reconnecting..."}
          </span>
        </div>
      </header>

      {/* --- HALAMAN 1: MONITORING CLUSTER --- */}
      {activeMenu === "cluster" && (
        <>
          <div className="dashboard-grid-two" style={styles.gridTwo}>
            <NodeCard
              title="STB-1"
              role="Manager Node"
              metrics={stb1}
              online={connected}
            />
            <NodeCard
              title="STB-2"
              role="Worker Node"
              metrics={stb2}
              online={Boolean(stb2?.online)}
            />
          </div>

          <div style={styles.card}>
            <strong>Daftar Node Cluster (Docker Swarm)</strong>
            <div className="table-wrap">
              <table style={styles.table}>
                <thead>
                  <tr>
                    <th style={styles.th}>Hostname</th>
                    <th style={styles.th}>Role</th>
                    <th style={styles.th}>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {data?.nodes?.length ? (
                    data.nodes.map((n, i) => (
                      <tr key={i}>
                        <td style={styles.td}>{n.name}</td>
                        <td style={styles.td}>{n.role}</td>
                        <td
                          style={{
                            ...styles.td,
                            color: n.status === "ready" ? "#4ade80" : "#f87171",
                          }}
                        >
                          {n.status}
                        </td>
                      </tr>
                    ))
                  ) : (
                    <tr>
                      <td style={styles.td} colSpan={3}>
                        Belum ada node Swarm terdeteksi
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}

      {/* --- HALAMAN 2: NAS & STORAGE (PLACEHOLDER) --- */}
      {activeMenu === "nas" && (
        <div style={styles.card}>
          <strong style={{ fontSize: 16 }}>NAS & Storage</strong>
          <p style={styles.desc}>
            Nanti di sini menampilkan kapasitas HDD/SSD eksternal, status
            Samba/NFS, dan tombol pintasan ke web file manager.
          </p>
          <div className="dashboard-grid-two" style={styles.gridTwo}>
            <div style={styles.subCard}>
              <div style={styles.label}>Disk Terpasang</div>
              <div style={styles.value}>-- / -- GB</div>
            </div>
            <div style={styles.subCard}>
              <div style={styles.label}>Status Samba / NFS</div>
              <div style={styles.value}>Belum dihubungkan</div>
            </div>
          </div>
        </div>
      )}

      {/* --- HALAMAN 3: AI GEMINI --- */}
      {activeMenu === "ollama" && <AiChatView />}

      {/* --- HALAMAN 4: DAFTAR CONTAINER DOCKER --- */}
      {activeMenu === "containers" && (
        <div style={styles.card}>
          <strong>Daftar Container</strong>
          <div className="table-wrap">
            <table style={styles.table}>
              <thead>
                <tr>
                  <th style={styles.th}>Nama</th>
                  <th style={styles.th}>Image</th>
                  <th style={styles.th}>Status</th>
                </tr>
              </thead>
              <tbody>
                {data?.containers?.length ? (
                  data.containers.map((c, i) => (
                    <tr key={i}>
                      <td style={styles.td}>{c.name}</td>
                      <td style={styles.td}>{c.image}</td>
                      <td
                        style={{
                          ...styles.td,
                          color: c.state === "running" ? "#4ade80" : "#f87171",
                        }}
                      >
                        {c.state}
                      </td>
                    </tr>
                  ))
                ) : (
                  <tr>
                    <td style={styles.td} colSpan={3}>
                      Belum ada container terdeteksi
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* --- HALAMAN 5: TERMINAL --- */}
      {activeMenu === "terminal" && <TerminalView />}
      {/* --- HALAMAN 6: FILE --- */}
      {activeMenu === "files" && <FileManagerView />}
    </div>
  );
}

// --- 8. STYLING (CSS-IN-JS, TEMA GLASSMORPHISM) ---
const styles = {
  // Latar belakang utama + lapisan gelap transparan agar teks tetap kontras
  page: {
    fontFamily: "system-ui, sans-serif",
    color: "#e2e8f0",
    minHeight: "100vh",
    padding: 20,
    boxSizing: "border-box",
    backgroundImage:
      'linear-gradient(rgba(15, 23, 42, 0.72), rgba(15, 23, 42, 0.85)), url("/background.jpg")',
    backgroundSize: "cover",
    backgroundPosition: "center",
    backgroundAttachment: "fixed",
  },
  // Tata letak header (otomatis turun baris di layar HP karena flexWrap: wrap)
  header: {
    display: "flex",
    flexWrap: "wrap",
    justifyContent: "space-between",
    alignItems: "center",
    gap: 12,
    marginBottom: 20,
  },
  headerRight: {
    display: "flex",
    alignItems: "center",
    gap: 12,
  },
  statusBadge: {
    fontSize: 13,
    fontWeight: 500,
    padding: "6px 12px",
    borderRadius: 999,
    border: "1px solid",
    background: "rgba(15, 23, 42, 0.65)",
    whiteSpace: "nowrap",
  },
  // Grid 2 kolom responsif (otomatis jadi 1 kolom di layar sempit)
  gridTwo: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fit, minmax(280px, 1fr))",
    gap: 16,
    marginBottom: 16,
  },
  metricGrid: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fit, minmax(110px, 1fr))",
    gap: 12,
    marginTop: 14,
  },
  // Efek kaca transparan (glassmorphism) pada kartu utama
  card: {
    background: "rgba(30, 41, 59, 0.75)",
    backdropFilter: "blur(8px)",
    padding: 16,
    borderRadius: 10,
    border: "1px solid rgba(51, 65, 85, 0.8)",
  },
  subCard: {
    background: "rgba(15, 23, 42, 0.55)",
    padding: 14,
    borderRadius: 8,
    border: "1px solid rgba(51, 65, 85, 0.6)",
  },
  cardHeader: {
    display: "flex",
    justifyContent: "space-between",
    alignItems: "flex-start",
  },
  label: { fontSize: 13, color: "#94a3b8" },
  value: { fontSize: 20, fontWeight: "bold", marginTop: 4 },
  desc: { fontSize: 14, color: "#cbd5e1", marginTop: 8, marginBottom: 14 },
  // Styling tabel node & container
  table: { width: "100%", borderCollapse: "collapse", marginTop: 10 },
  th: {
    textAlign: "left",
    padding: 10,
    borderBottom: "1px solid #334155",
    fontSize: 14,
    color: "#94a3b8",
  },
  td: {
    textAlign: "left",
    padding: 10,
    borderBottom: "1px solid #334155",
    fontSize: 14,
  },
  // Styling tombol & daftar opsi dropdown
  dropdownBtn: {
    width: "100%",
    display: "flex",
    justifyContent: "space-between",
    alignItems: "center",
    gap: 10,
    padding: "8px 12px",
    borderRadius: 8,
    border: "1px solid rgba(71, 85, 105, 0.9)",
    background: "rgba(30, 41, 59, 0.85)",
    color: "#e2e8f0",
    fontSize: 14,
    cursor: "pointer",
  },
  dropdownMenu: {
    position: "absolute",
    top: "calc(100% + 6px)",
    left: 0,
    right: 0,
    margin: 0,
    padding: 4,
    listStyle: "none",
    borderRadius: 8,
    border: "1px solid rgba(71, 85, 105, 0.9)",
    background: "rgba(15, 23, 42, 0.95)",
    backdropFilter: "blur(8px)",
    zIndex: 50,
  },
  dropdownItem: {
    padding: "8px 10px",
    borderRadius: 6,
    fontSize: 14,
    cursor: "pointer",
  },
  // Kotak output terminal: rata kiri & latar hitam ala CMD
  termOutput: {
    marginTop: 12,
    height: 360,
    overflowY: "auto",
    background: "#000000",
    border: "1px solid rgba(51, 65, 85, 0.8)",
    borderRadius: 8,
    padding: 12,
    fontFamily: "Consolas, monospace",
    fontSize: 13,
    lineHeight: 1.5,
    color: "#e2e8f0",
    textAlign: "left",
    whiteSpace: "pre-wrap", // Pertahankan spasi & baris baru persis dari output shell
    wordBreak: "break-word",
  },
  termForm: {
    display: "flex",
    alignItems: "center",
    gap: 8,
    marginTop: 10,
  },
  termInput: {
    flex: 1,
    padding: "9px 12px",
    borderRadius: 8,
    border: "1px solid rgba(71, 85, 105, 0.9)",
    background: "rgba(15, 23, 42, 0.85)",
    color: "#e2e8f0",
    fontFamily: "Consolas, monospace",
    fontSize: 13,
    outline: "none",
  },
  termBtn: {
    padding: "9px 16px",
    borderRadius: 8,
    border: "1px solid rgba(56, 189, 248, 0.5)",
    background: "rgba(56, 189, 248, 0.2)",
    color: "#38bdf8",
    fontWeight: 600,
    cursor: "pointer",
  },
};