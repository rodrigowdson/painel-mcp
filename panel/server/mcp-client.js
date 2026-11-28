import { spawn } from "node:child_process";

/**
 * Cliente JSON-RPC 2.0 leve sobre stdio para conversar com o servidor Wireshark MCP
 * sem depender de pacotes externos.
 */
export class WiresharkMcpClient {
  constructor() {
    this.proc = null;
    this.nextId = 1;
    this.pending = new Map();
    this.buffer = "";
    this.tools = new Set();
    this.connected = false;
  }

  async connect() {
    if (this.connected && this.proc) return;
    const cmd = process.env.WIRESHARK_MCP_COMMAND || "wireshark-mcp";
    const argsStr = process.env.WIRESHARK_MCP_ARGS || "serve --profile full";
    const args = argsStr.split(/\s+/).filter(Boolean);

    this.proc = spawn(cmd, args, {
      stdio: ["pipe", "pipe", "pipe"],
      env: process.env,
    });

    this.proc.stdout.on("data", (chunk) => {
      this.buffer += chunk.toString("utf8");
      const lines = this.buffer.split("\n");
      this.buffer = lines.pop() ?? "";
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        try {
          const msg = JSON.parse(trimmed);
          if (msg.id !== undefined && this.pending.has(msg.id)) {
            const { resolve, reject, timer } = this.pending.get(msg.id);
            clearTimeout(timer);
            this.pending.delete(msg.id);
            if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)));
            else resolve(msg.result);
          }
        } catch {
          // Ignora linhas não-JSON
        }
      }
    });

    this.proc.on("exit", () => {
      this.connected = false;
      this.proc = null;
      for (const { reject, timer } of this.pending.values()) {
        clearTimeout(timer);
        reject(new Error("Processo wireshark-mcp encerrado."));
      }
      this.pending.clear();
    });

    this.proc.on("error", (err) => {
      this.connected = false;
      this.proc = null;
      for (const { reject, timer } of this.pending.values()) {
        clearTimeout(timer);
        reject(err);
      }
      this.pending.clear();
    });

    await this.request("initialize", {
      protocolVersion: "2025-03-26",
      capabilities: {},
      clientInfo: { name: "wireshark-mcp-panel", version: "1.0.0" },
    });

    this.notify("notifications/initialized", {});
    const list = await this.request("tools/list", {});
    this.tools = new Set((list?.tools || []).map((t) => t.name));
    this.connected = true;
  }

  notify(method, params) {
    if (!this.proc?.stdin.writable) return;
    this.proc.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method, params })}\n`);
  }

  request(method, params, timeoutMs = 15000) {
    return new Promise((resolve, reject) => {
      if (!this.proc?.stdin.writable) {
        return reject(new Error("Servidor wireshark-mcp não está ativo."));
      }
      const id = this.nextId++;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Timeout na chamada MCP ${method}`));
      }, timeoutMs);

      this.pending.set(id, { resolve, reject, timer });
      this.proc.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
  }

  async callTool(name, args = {}, timeoutMs = 30000) {
    await this.connect();
    const res = await this.request("tools/call", { name, arguments: args }, timeoutMs);
    const text = res?.content?.[0]?.text;
    if (text) {
      try {
        return JSON.parse(text);
      } catch {
        return { text };
      }
    }
    return res;
  }
}
