import http from "node:http";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { WiresharkMcpClient } from "./mcp-client.js";
import { DEFAULT_PORTS, getLocalEnvironment, scanLanRadar, verifySingleHost } from "./radar.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const panelRoot = path.resolve(__dirname, "..");
const publicDir = path.join(panelRoot, "public");
const captureDir = path.join(panelRoot, "data", "captures");
await fs.mkdir(captureDir, { recursive: true });
process.env.WIRESHARK_MCP_ALLOWED_DIRS ||= captureDir;

const HOST = process.env.HOST || "127.0.0.1";
const PORT = Number(process.env.PORT || 4173);

const mcp = new WiresharkMcpClient();

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
};

function sendJson(res, status, payload) {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Powered-By": "wireshark-mcp-panel",
  });
  res.end(JSON.stringify(payload, null, 2));
}

async function readJsonBody(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const raw = Buffer.concat(chunks).toString("utf8");
  return raw ? JSON.parse(raw) : {};
}

export function createServer() {
  return http.createServer(async (req, res) => {
    const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);

    // API: Health + ambiente local + status do Wireshark MCP
    if (req.method === "GET" && url.pathname === "/api/health") {
      const env = await getLocalEnvironment();
      let mcpStatus = { connected: false, toolCount: 0, detail: "Modo Radar LAN Local" };
      try {
        await mcp.connect();
        mcpStatus = {
          connected: true,
          toolCount: mcp.tools.size,
          detail: "Wireshark MCP conectado via stdio",
        };
      } catch (err) {
        mcpStatus.detail = `Wireshark MCP indisponível (${err.message}). Operando com Radar LAN Local.`;
      }
      return sendJson(res, 200, { ok: true, mcp: mcpStatus, localHost: env, captureDir });
    }

    // API: Radar LAN (varredura ativa /24 ou rápida via ARP)
    if (req.method === "GET" && url.pathname === "/api/radar/scan") {
      try {
        const quick = url.searchParams.get("quick") === "1";
        const data = await scanLanRadar({ includePingSweep: !quick });
        return sendJson(res, 200, data);
      } catch (err) {
        return sendJson(res, 500, { error: err.message });
      }
    }

    // API: Verificação individual de host
    if (req.method === "GET" && url.pathname === "/api/radar/verify-host") {
      const ip = url.searchParams.get("ip") || "";
      const portsParam = url.searchParams.get("ports") || "";
      const ports = portsParam
        ? portsParam
            .split(",")
            .map((p) => Number(p.trim()))
            .filter((n) => Number.isInteger(n) && n > 0 && n <= 65535)
        : DEFAULT_PORTS;
      try {
        const result = await verifySingleHost(ip, ports.length ? ports : DEFAULT_PORTS);
        return sendJson(res, 200, result);
      } catch (err) {
        return sendJson(res, 400, { error: err.message });
      }
    }

    // API: Listar interfaces via Wireshark MCP (quando disponível)
    if (req.method === "GET" && url.pathname === "/api/mcp/interfaces") {
      try {
        const result = await mcp.callTool("wireshark_list_interfaces", {});
        return sendJson(res, 200, result);
      } catch (err) {
        return sendJson(res, 503, { error: `Wireshark MCP indisponível: ${err.message}` });
      }
    }

    // API: Analisar um arquivo .pcap/.pcapng local dentro de data/captures/ via Wireshark MCP
    if (req.method === "POST" && url.pathname === "/api/mcp/analyze") {
      try {
        const body = await readJsonBody(req);
        const fileName = path.basename(String(body.file || ""));
        if (!fileName) return sendJson(res, 400, { error: "Informe o nome do arquivo .pcap/.pcapng." });
        const fullPath = path.join(captureDir, fileName);
        const quick = await mcp.callTool("wireshark_quick_analysis", { pcap_file: fullPath });
        const hierarchy = await mcp.callTool("wireshark_protocol_hierarchy", { pcap_file: fullPath });
        return sendJson(res, 200, { file: fileName, quick, hierarchy });
      } catch (err) {
        return sendJson(res, 503, { error: `Falha na análise MCP: ${err.message}` });
      }
    }

    // Arquivos estáticos em public/
    const relPath = url.pathname === "/" ? "/index.html" : url.pathname;
    const safePath = path.normalize(relPath).replace(/^(\.\.[/\\])+/, "");
    const targetFile = path.join(publicDir, safePath);
    if (!targetFile.startsWith(publicDir)) {
      return sendJson(res, 403, { error: "Acesso negado" });
    }

    try {
      const content = await fs.readFile(targetFile);
      const ext = path.extname(targetFile);
      res.writeHead(200, { "Content-Type": MIME_TYPES[ext] || "application/octet-stream" });
      return res.end(content);
    } catch {
      return sendJson(res, 404, { error: "Recurso não encontrado" });
    }
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const server = createServer();
  server.listen(PORT, HOST, () => {
    console.log(`Painel Wireshark MCP + Radar LAN rodando em http://${HOST}:${PORT}`);
  });
}
