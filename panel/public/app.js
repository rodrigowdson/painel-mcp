const ROLE_LABELS = {
  this_host: "Este Host",
  router: "Roteador / AP",
  computer: "Computador",
  server_or_host: "Host / Servidor",
  mobile_or_random_mac: "MAC Randomizado",
  device: "Dispositivo",
  unknown: "Desconhecido",
};

const SEV_LABELS = {
  high: "ALTA",
  medium: "MÉDIA",
  low: "BAIXA",
  info: "INFO",
};

let currentScan = null;
let filterText = "";
let roleFilter = "all";

function esc(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function setBanner(html) {
  const el = document.getElementById("status-banner");
  if (el) el.innerHTML = html;
}

async function loadHealth() {
  try {
    const res = await fetch("/api/health");
    const data = await res.json();
    const badge = document.getElementById("mcp-badge");
    if (badge) {
      if (data.mcp?.connected) {
        badge.textContent = `MCP: conectado (${data.mcp.toolCount} tools)`;
        badge.className = "pill pill-ok";
      } else {
        badge.textContent = "MCP: Radar LAN Local";
        badge.className = "pill pill-muted";
      }
    }
    const sub = document.getElementById("env-subtitle");
    if (sub && data.localHost) {
      const lh = data.localHost;
      sub.textContent = `Interface ${lh.primaryInterface || "-"} • IP ${lh.ip || "-"} • Sub-rede ${lh.subnet || "-"} • Gateway ${lh.gateway || "-"}`;
    }
    if (data.localHost) renderLocalEnv(data.localHost);
  } catch (err) {
    setBanner(`Erro ao verificar ambiente local: ${esc(err.message)}`);
  }
}

function renderLocalEnv(lh) {
  const box = document.getElementById("local-env-box");
  if (!box) return;
  const ifaces = (lh.interfaces || [])
    .map(
      (i) =>
        `<div class="kv-row"><span class="mono">${esc(i.name)}</span><span>${esc(i.cidr || i.ipv4 || "sem IPv4")} ${i.mac ? `(${esc(i.mac)})` : ""}</span></div>`
    )
    .join("");
  const ports = (lh.localPorts || [])
    .map(
      (p) =>
        `<div class="kv-row"><span class="mono">${esc(p.proto.toUpperCase())} ${esc(p.address)}:${p.port}</span><span class="${p.exposed ? "badge sev-medium" : "muted"}">${p.exposed ? "Exposta na LAN" : "Local"}</span></div>`
    )
    .join("");
  box.innerHTML = `${ifaces}${ports}`;
}

function renderKpis(data) {
  const el = document.getElementById("kpi-grid");
  if (!el) return;
  el.innerHTML = `
    <div class="kpi-card">
      <div class="kpi-label">Dispositivos Ativos</div>
      <div class="kpi-value">${data.summary.totalActive}</div>
      <div class="kpi-sub">ICMP + ARP na sub-rede</div>
    </div>
    <div class="kpi-card">
      <div class="kpi-label">Computadores / Hosts</div>
      <div class="kpi-value">${data.summary.computers}</div>
      <div class="kpi-sub">Estações e servidores</div>
    </div>
    <div class="kpi-card">
      <div class="kpi-label">Roteadores / APs</div>
      <div class="kpi-value">${data.summary.routers}</div>
      <div class="kpi-sub">DNS: ${esc((data.localHost?.dns || []).join(", ") || "-")}</div>
    </div>
    <div class="kpi-card ${data.summary.highAlerts > 0 ? "kpi-danger" : ""}">
      <div class="kpi-label">Achados Blue Team</div>
      <div class="kpi-value">${data.findings.length}</div>
      <div class="kpi-sub">${data.summary.highAlerts} alta • ${data.summary.mediumAlerts} média</div>
    </div>
  `;
}

function drawRadar(hosts) {
  const canvas = document.getElementById("radar-canvas");
  if (!canvas) return;
  const ctx = canvas.getContext("2d");
  const w = canvas.width;
  const h = canvas.height;
  const cx = w / 2;
  const cy = h / 2;
  const maxR = Math.min(w, h) * 0.42;

  ctx.clearRect(0, 0, w, h);

  // Rings
  const rings = [0.33, 0.66, 1.0];
  ctx.strokeStyle = "#24324a";
  ctx.lineWidth = 1;
  for (const r of rings) {
    ctx.beginPath();
    ctx.arc(cx, cy, maxR * r, 0, Math.PI * 2);
    ctx.stroke();
  }

  // Crosshair
  ctx.beginPath();
  ctx.moveTo(cx - maxR, cy);
  ctx.lineTo(cx + maxR, cy);
  ctx.moveTo(cx, cy - maxR);
  ctx.lineTo(cx, cy + maxR);
  ctx.stroke();

  // Center node
  ctx.fillStyle = "#38bdf8";
  ctx.beginPath();
  ctx.arc(cx, cy, 5, 0, Math.PI * 2);
  ctx.fill();

  const inner = hosts.filter((x) => x.role === "router");
  const mid = hosts.filter((x) => ["computer", "this_host", "server_or_host"].includes(x.role));
  const outer = hosts.filter((x) => !inner.includes(x) && !mid.includes(x));

  const placeRing = (list, radius, color) => {
    list.forEach((host, idx) => {
      const angle = (idx / Math.max(list.length, 1)) * Math.PI * 2 - Math.PI / 2;
      const x = cx + Math.cos(angle) * radius;
      const y = cy + Math.sin(angle) * radius;

      ctx.fillStyle = host.isSelf ? "#c084fc" : color;
      ctx.beginPath();
      ctx.arc(x, y, 6, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = "#e2e8f0";
      ctx.font = "11px monospace";
      ctx.textAlign = "center";
      ctx.fillText(`.${host.ip.split(".")[3]}`, x, y - 10);
    });
  };

  placeRing(inner, maxR * 0.33, "#38bdf8");
  placeRing(mid, maxR * 0.66, "#22c55e");
  placeRing(outer, maxR * 0.96, "#f59e0b");
}

function renderFindings(findings) {
  const el = document.getElementById("findings-list");
  if (!el) return;
  if (!findings.length) {
    el.innerHTML = `<div class="empty-state">Nenhum achado de segurança identificado.</div>`;
    return;
  }
  el.innerHTML = findings
    .map(
      (f, idx) => `
      <div class="finding-item sev-${esc(f.severity)}" data-finding-idx="${idx}">
        <div class="finding-top">
          <span class="badge sev-${esc(f.severity)}">${esc(SEV_LABELS[f.severity] || f.severity)}</span>
          <span class="badge conf-${esc(f.confidence)}">${f.confidence === "confirmed" ? "Confirmado" : "Candidato"}</span>
          <strong>${esc(f.title)}</strong>
        </div>
        <div class="muted small">${esc(f.observation)}</div>
      </div>
    `
    )
    .join("");

  el.querySelectorAll("[data-finding-idx]").forEach((node) => {
    node.addEventListener("click", () => {
      const f = findings[Number(node.dataset.findingIdx)];
      if (f) openDrawer(f);
    });
  });
}

function openDrawer(f) {
  const drawer = document.getElementById("evidence-drawer");
  const body = document.getElementById("drawer-body");
  if (!drawer || !body) return;
  body.innerHTML = `
    <div>
      <span class="badge sev-${esc(f.severity)}">${esc(SEV_LABELS[f.severity] || f.severity)}</span>
      <span class="badge conf-${esc(f.confidence)}">${f.confidence === "confirmed" ? "Confirmado" : "Candidato"}</span>
    </div>
    <h4 style="margin:0">${esc(f.title)}</h4>
    <div><strong>Protocolo / Host:</strong> ${esc(f.protocol)} em <code>${esc(f.host)}</code></div>
    <div><strong>Observação:</strong><br/><span class="muted">${esc(f.observation)}</span></div>
    <div><strong>Impacto:</strong><br/><span class="muted">${esc(f.impact)}</span></div>
    <div>
      <strong>Filtro Wireshark:</strong>
      <div class="code-box">${esc(f.wiresharkFilter)}</div>
    </div>
    <div>
      <strong>Comando tshark:</strong>
      <div class="code-box">${esc(f.tsharkCommand)}</div>
    </div>
    <div><strong>Mitigação:</strong><br/><span class="muted">${esc(f.mitigation)}</span></div>
  `;
  drawer.classList.remove("hidden");
  drawer.setAttribute("aria-hidden", "false");
}

function renderHostsTable() {
  const tbody = document.getElementById("hosts-tbody");
  if (!tbody || !currentScan) return;
  const q = filterText.trim().toLowerCase();
  const rows = currentScan.hosts.filter((h) => {
    if (roleFilter !== "all" && h.role !== roleFilter) return false;
    if (!q) return true;
    return [h.ip, h.mac, h.vendor, h.hostname, ...h.services.map((s) => `${s.port} ${s.name}`)]
      .filter(Boolean)
      .join(" ")
      .toLowerCase()
      .includes(q);
  });

  if (!rows.length) {
    tbody.innerHTML = `<tr><td colspan="6" class="empty-state">Nenhum host corresponde ao filtro.</td></tr>`;
    return;
  }

  tbody.innerHTML = rows
    .map((h) => {
      const ports = h.services.length
        ? h.services
            .map(
              (s) =>
                `<span class="port-pill ${s.port === 21 || s.port === 23 ? "port-danger" : ""}">${s.port} ${esc(s.name)}</span>`
            )
            .join("")
        : `<span class="muted small">Nenhuma porta aberta</span>`;

      return `
        <tr>
          <td>
            <div class="mono"><strong>${esc(h.ip)}</strong></div>
            <div class="muted small">${esc(h.hostname || (h.isSelf ? currentScan.localHost?.hostname : "-"))}</div>
          </td>
          <td>${esc(ROLE_LABELS[h.role] || h.role)}</td>
          <td>
            <div class="mono">${esc(h.mac || "-")}</div>
            <div class="muted small">${esc(h.vendor || "")}</div>
          </td>
          <td>${h.icmpReachable ? "ICMP OK" : esc(h.arpState)}</td>
          <td><div class="ports-wrap">${ports}</div></td>
          <td><button class="btn btn-sm" data-verify-ip="${esc(h.ip)}">Verificar</button></td>
        </tr>
      `;
    })
    .join("");

  tbody.querySelectorAll("[data-verify-ip]").forEach((btn) => {
    btn.addEventListener("click", () => void verifyHost(btn.dataset.verifyIp));
  });
}

async function runRadarScan(quick = false) {
  setBanner(quick ? "Atualizando via cache ARP..." : "Executando varredura Radar LAN /24...");
  try {
    const res = await fetch(`/api/radar/scan?quick=${quick ? "1" : "0"}`);
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    currentScan = data;
    renderKpis(data);
    drawRadar(data.hosts);
    renderFindings(data.findings);
    renderHostsTable();
    if (data.localHost) renderLocalEnv(data.localHost);
    setBanner(`Varredura concluída em ${new Date(data.timestamp).toLocaleTimeString("pt-BR")}: ${data.summary.totalActive} dispositivo(s) ativo(s).`);
  } catch (err) {
    setBanner(`Erro na varredura: ${esc(err.message)}`);
  }
}

async function verifyHost(ip, portsText = "") {
  const out = document.getElementById("verify-output");
  if (out) out.textContent = `Verificando ${ip}...`;
  const qs = new URLSearchParams({ ip });
  if (portsText.trim()) qs.set("ports", portsText.trim());
  try {
    const res = await fetch(`/api/radar/verify-host?${qs.toString()}`);
    const data = await res.json();
    if (out) out.textContent = JSON.stringify(data, null, 2);
  } catch (err) {
    if (out) out.textContent = `Erro: ${err.message}`;
  }
}

document.getElementById("btn-scan-full")?.addEventListener("click", () => void runRadarScan(false));
document.getElementById("btn-scan-quick")?.addEventListener("click", () => void runRadarScan(true));
document.getElementById("search-input")?.addEventListener("input", (e) => {
  filterText = e.target.value;
  renderHostsTable();
});
document.getElementById("role-filter")?.addEventListener("change", (e) => {
  roleFilter = e.target.value;
  renderHostsTable();
});
document.getElementById("verify-form")?.addEventListener("submit", (e) => {
  e.preventDefault();
  const ip = document.getElementById("verify-ip").value.trim();
  const ports = document.getElementById("verify-ports").value.trim();
  if (ip) void verifyHost(ip, ports);
});
document.getElementById("drawer-close")?.addEventListener("click", () => {
  const d = document.getElementById("evidence-drawer");
  d?.classList.add("hidden");
  d?.setAttribute("aria-hidden", "true");
});

void loadHealth();
