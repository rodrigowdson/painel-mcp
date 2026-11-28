import { execFile } from "node:child_process";
import dns from "node:dns/promises";
import fs from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export const DEFAULT_PORTS = [
  21, 22, 23, 53, 80, 135, 139, 443, 445, 515, 631, 3000, 3389, 5000, 5432, 7070, 8080, 8443, 9100,
];

const OUI_PREFIXES = {
  "00:e0:4c": "Realtek Semiconductor",
  "f4:f2:6d": "TP-Link",
  "80:85:44": "Roteador / Gateway",
  "64:1c:67": "Dispositivo Cliente",
};

const PORT_LABELS = {
  21: "FTP",
  22: "SSH",
  23: "Telnet",
  53: "DNS",
  80: "HTTP",
  135: "MSRPC",
  139: "NetBIOS",
  443: "HTTPS",
  445: "SMB",
  515: "LPD",
  631: "IPP/CUPS",
  3000: "Web Dev",
  3389: "RDP",
  5000: "HTTP Alt",
  5432: "PostgreSQL",
  7070: "AnyDesk/Remote",
  8080: "HTTP Proxy",
  8443: "HTTPS Alt",
  9100: "JetDirect",
};

async function runCmd(cmd, args, timeoutMs = 5000) {
  try {
    const { stdout } = await execFileAsync(cmd, args, { timeout: timeoutMs });
    return stdout;
  } catch {
    return "";
  }
}

async function mapPool(items, limit, worker) {
  const results = new Array(items.length);
  let idx = 0;
  async function next() {
    while (idx < items.length) {
      const current = idx++;
      results[current] = await worker(items[current], current);
    }
  }
  const runners = Array.from({ length: Math.min(limit, items.length) }, () => next());
  await Promise.all(runners);
  return results;
}

export function isRandomizedMac(mac) {
  if (!mac || typeof mac !== "string") return false;
  const firstOctet = Number.parseInt(mac.split(":")[0], 16);
  if (Number.isNaN(firstOctet)) return false;
  // Bit U/L (Locally Administered Address): 0x02
  return (firstOctet & 0x02) !== 0;
}

export function checkTcpPort(host, port, timeoutMs = 400) {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    let settled = false;
    const finish = (open) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(open);
    };
    socket.setTimeout(timeoutMs);
    socket.once("connect", () => finish(true));
    socket.once("timeout", () => finish(false));
    socket.once("error", () => finish(false));
    socket.connect(port, host);
  });
}

async function pingIp(ip) {
  try {
    await execFileAsync("ping", ["-c", "1", "-W", "1", ip], { timeout: 1500 });
    return true;
  } catch {
    return false;
  }
}

async function reverseLookup(ip) {
  try {
    const names = await Promise.race([
      dns.reverse(ip),
      new Promise((_, reject) => setTimeout(() => reject(new Error("timeout")), 450)),
    ]);
    return names?.[0] || null;
  } catch {
    return null;
  }
}

export function getInterfacesSummary() {
  const nets = os.networkInterfaces();
  const list = [];
  for (const [name, addrs] of Object.entries(nets)) {
    if (!addrs) continue;
    const ipv4 = addrs.find((a) => a.family === "IPv4" && !a.internal);
    const ipv6 = addrs.find((a) => a.family === "IPv6" && !a.internal);
    const internal = addrs.some((a) => a.internal);
    list.push({
      name,
      internal,
      ipv4: ipv4?.address || null,
      cidr: ipv4?.cidr || null,
      netmask: ipv4?.netmask || null,
      mac: ipv4?.mac || ipv6?.mac || null,
      ipv6: ipv6?.address || null,
    });
  }
  return list;
}

async function getDefaultRouteAndGateway() {
  const routeOut = await runCmd("ip", ["route"]);
  const lines = routeOut
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  const defaultLine = lines.find((l) => l.startsWith("default "));
  let gateway = null;
  let dev = null;
  if (defaultLine) {
    const gwMatch = defaultLine.match(/via\s+(\S+)/);
    const devMatch = defaultLine.match(/dev\s+(\S+)/);
    gateway = gwMatch ? gwMatch[1] : null;
    dev = devMatch ? devMatch[1] : null;
  }
  return { gateway, dev, routes: lines };
}

async function getDnsServers(dev) {
  const servers = new Set();
  if (dev) {
    const rOut = await runCmd("resolvectl", ["dns", dev]);
    const matches = rOut.match(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g) || [];
    for (const ip of matches) servers.add(ip);
  }
  try {
    const resolv = await fs.readFile("/etc/resolv.conf", "utf8");
    for (const line of resolv.split("\n")) {
      const m = line.match(/^\s*nameserver\s+(\S+)/);
      if (m) servers.add(m[1]);
    }
  } catch {
    // ignore
  }
  return Array.from(servers);
}

async function getNeighbors(dev) {
  const args = dev ? ["neigh", "show", "dev", dev] : ["neigh", "show"];
  const out = await runCmd("ip", args);
  const map = new Map();
  for (const line of out.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const m = trimmed.match(/^(\S+)\s+.*?\blladdr\s+([0-9a-f:]{17})\s+(\S+)/i);
    if (m) {
      map.set(m[1], { ip: m[1], mac: m[2].toLowerCase(), state: m[3] });
    }
  }
  return map;
}

async function getLocalListeningPorts() {
  const out = await runCmd("ss", ["-tuln"]);
  const entries = [];
  for (const line of out.split("\n").slice(1)) {
    const parts = line.trim().split(/\s+/);
    if (parts.length < 5) continue;
    const [proto, state, , , localAddr] = parts;
    const lastColon = localAddr.lastIndexOf(":");
    if (lastColon === -1) continue;
    const addr = localAddr.slice(0, lastColon);
    const port = Number(localAddr.slice(lastColon + 1));
    if (!Number.isFinite(port)) continue;
    const exposed = addr === "0.0.0.0" || addr === "*" || addr === "[::]" || addr === "::";
    entries.push({ proto, state, address: addr, port, exposed });
  }
  return entries;
}

function classifyHost({ isSelf, isGateway, openPorts, randomizedMac, state }) {
  if (isSelf) return "this_host";
  if (isGateway || (openPorts.includes(23) && openPorts.includes(80))) return "router";
  if (openPorts.some((p) => [3389, 139, 445, 7070, 135].includes(p))) return "computer";
  if (openPorts.some((p) => [22, 80, 443, 8080, 3000, 5000, 5432].includes(p))) return "server_or_host";
  if (randomizedMac) return "mobile_or_random_mac";
  if (state) return "device";
  return "unknown";
}

export function buildForensicFindings(hosts, localPorts) {
  const findings = [];
  let seq = 1;

  for (const h of hosts) {
    if (h.openPorts.includes(23)) {
      findings.push({
        id: `F-${seq++}`,
        severity: "high",
        confidence: "confirmed",
        host: h.ip,
        protocol: "Telnet (TCP/23)",
        title: `Serviço Telnet em texto claro ativo em ${h.ip}`,
        observation: `Sondagem TCP confirmou handshake aberto na porta 23 do host ${h.ip} (${h.mac || "MAC desconhecido"}).`,
        impact: "Credenciais de administração e comandos trafegam sem criptografia, permitindo captura passiva na LAN.",
        wiresharkFilter: `ip.addr == ${h.ip} && tcp.port == 23`,
        tsharkCommand: `tshark -i <interface> -Y "ip.addr == ${h.ip} && tcp.port == 23"`,
        mitigation: "Desativar o daemon Telnet no equipamento e habilitar SSHv2 com autenticação forte.",
      });
    }
    if (h.openPorts.includes(21)) {
      findings.push({
        id: `F-${seq++}`,
        severity: "high",
        confidence: "confirmed",
        host: h.ip,
        protocol: "FTP (TCP/21)",
        title: `Serviço FTP em texto claro ativo em ${h.ip}`,
        observation: `Porta TCP 21 aberta em ${h.ip}.`,
        impact: "Usuários, senhas e arquivos transferidos via FTP padrão podem ser interceptados na sub-rede.",
        wiresharkFilter: `ip.addr == ${h.ip} && (ftp || tcp.port == 21)`,
        tsharkCommand: `tshark -i <interface> -Y "ip.addr == ${h.ip} && tcp.port == 21"`,
        mitigation: "Migrar para SFTP/SCP ou desativar o serviço FTP se não for estritamente necessário.",
      });
    }
    if (h.role === "router" && h.openPorts.includes(80) && !h.openPorts.includes(443)) {
      findings.push({
        id: `F-${seq++}`,
        severity: "medium",
        confidence: "confirmed",
        host: h.ip,
        protocol: "HTTP (TCP/80)",
        title: `Painel administrativo HTTP sem HTTPS em ${h.ip}`,
        observation: `Roteador/AP ${h.ip} responde na porta 80 sem porta 443 disponível.`,
        impact: "Tokens de sessão e senhas do roteador trafegam sem TLS na rede local.",
        wiresharkFilter: `ip.addr == ${h.ip} && http`,
        tsharkCommand: `tshark -i <interface> -Y "ip.addr == ${h.ip} && http"`,
        mitigation: "Habilitar HTTPS na interface administrativa e restringir acesso por ACL/VLAN de gerência.",
      });
    }
    if (h.openPorts.includes(3389)) {
      findings.push({
        id: `F-${seq++}`,
        severity: "medium",
        confidence: "candidate",
        host: h.ip,
        protocol: "RDP (TCP/3389)",
        title: `Área de Trabalho Remota (RDP) exposta em ${h.ip}`,
        observation: `Porta TCP 3389 acessível na LAN para ${h.ip}.`,
        impact: "Superfície de ataque para força bruta ou movimento lateral caso NLA esteja desabilitado.",
        wiresharkFilter: `ip.addr == ${h.ip} && tcp.port == 3389`,
        tsharkCommand: `tshark -i <interface> -Y "ip.addr == ${h.ip} && tcp.port == 3389"`,
        mitigation: "Exigir NLA (Network Level Authentication), restringir origem no firewall e usar senhas fortes.",
      });
    }
    if (h.openPorts.includes(445) || h.openPorts.includes(139)) {
      findings.push({
        id: `F-${seq++}`,
        severity: "low",
        confidence: "candidate",
        host: h.ip,
        protocol: "SMB / NetBIOS",
        title: `Compartilhamento SMB/NetBIOS visível em ${h.ip}`,
        observation: `Portas ${h.openPorts.filter((p) => p === 139 || p === 445).join(", ")} abertas em ${h.ip}.`,
        impact: "Pode expor compartilhamentos de rede ou permitir enumeração se SMBv1/guest estiver ativo.",
        wiresharkFilter: `ip.addr == ${h.ip} && (smb || smb2 || nbss)`,
        tsharkCommand: `tshark -i <interface> -Y "ip.addr == ${h.ip} && (smb || smb2)"`,
        mitigation: "Desativar SMBv1, exigir assinatura SMB quando possível e revisar permissões.",
      });
    }
  }

  const exposedLocal = localPorts.filter((p) => p.exposed && p.proto === "tcp");
  if (exposedLocal.length > 0) {
    findings.push({
      id: `F-${seq++}`,
      severity: "info",
      confidence: "confirmed",
      host: "localhost",
      protocol: "TCP Local",
      title: `${exposedLocal.length} porta(s) TCP locais escutando em todas as interfaces`,
      observation: `Sockets locais em 0.0.0.0/*: ${exposedLocal.map((p) => p.port).join(", ")}.`,
      impact: "Serviços locais ficam acessíveis para outros dispositivos da sub-rede.",
      wiresharkFilter: `tcp.dstport in {${exposedLocal.map((p) => p.port).join(" ")}}`,
      tsharkCommand: `ss -tulnp`,
      mitigation: "Vincular serviços internos apenas a 127.0.0.1 quando não precisarem de acesso externo.",
    });
  }

  const order = { high: 0, medium: 1, low: 2, info: 3 };
  findings.sort((a, b) => (order[a.severity] ?? 9) - (order[b.severity] ?? 9));
  return findings;
}

export async function getLocalEnvironment() {
  const interfaces = getInterfacesSummary();
  const { gateway, dev, routes } = await getDefaultRouteAndGateway();
  const primaryIface =
    interfaces.find((i) => i.name === dev) || interfaces.find((i) => !i.internal && i.ipv4);
  const localIp = primaryIface?.ipv4 || null;
  let subnet = null;
  if (localIp) {
    const parts = localIp.split(".");
    if (parts.length === 4) subnet = `${parts[0]}.${parts[1]}.${parts[2]}.0/24`;
  }
  const dnsServers = await getDnsServers(primaryIface?.name);
  const localPorts = await getLocalListeningPorts();
  return {
    hostname: os.hostname(),
    platform: `${os.type()} ${os.release()}`,
    primaryInterface: primaryIface?.name || null,
    ip: localIp,
    subnet,
    gateway,
    dns: dnsServers,
    interfaces,
    routes,
    localPorts,
  };
}

export async function scanLanRadar({ ports = DEFAULT_PORTS, includePingSweep = true } = {}) {
  const env = await getLocalEnvironment();
  const localIp = env.ip;
  let subnetPrefix = null;
  if (localIp) {
    const parts = localIp.split(".");
    if (parts.length === 4) subnetPrefix = `${parts[0]}.${parts[1]}.${parts[2]}`;
  }

  const pingResponders = new Set();
  if (includePingSweep && subnetPrefix) {
    const ips = Array.from({ length: 254 }, (_, idx) => `${subnetPrefix}.${idx + 1}`);
    const results = await mapPool(ips, 64, async (ip) => ((await pingIp(ip)) ? ip : null));
    for (const ip of results) {
      if (ip) pingResponders.add(ip);
    }
  }

  const neighbors = await getNeighbors(env.primaryInterface);
  const candidateIps = new Set([...pingResponders, ...neighbors.keys()]);
  if (localIp) candidateIps.add(localIp);
  if (env.gateway) candidateIps.add(env.gateway);

  const ipv4Hosts = Array.from(candidateIps)
    .filter((ip) => /^\d+\.\d+\.\d+\.\d+$/.test(ip))
    .sort((a, b) => Number(a.split(".")[3]) - Number(b.split(".")[3]));

  const hosts = await mapPool(ipv4Hosts, 12, async (ip) => {
    const neigh = neighbors.get(ip);
    const primaryObj = env.interfaces.find((i) => i.name === env.primaryInterface);
    const mac = ip === localIp ? primaryObj?.mac || null : neigh?.mac || null;
    const isSelf = ip === localIp;
    const isGateway = ip === env.gateway;
    const openPortsRaw = await mapPool(ports, 16, async (p) =>
      (await checkTcpPort(ip, p, 400)) ? p : null
    );
    const openPorts = openPortsRaw.filter((p) => p !== null).sort((a, b) => a - b);
    const hostname = await reverseLookup(ip);
    const randomizedMac = isRandomizedMac(mac);
    const vendor = mac
      ? OUI_PREFIXES[mac.slice(0, 8)] || (randomizedMac ? "MAC Privado / Randomizado (U/L)" : null)
      : null;
    const role = classifyHost({ isSelf, isGateway, openPorts, randomizedMac, state: neigh?.state });

    return {
      ip,
      mac,
      vendor,
      randomizedMac,
      hostname,
      arpState: isSelf ? "LOCAL" : neigh?.state || (pingResponders.has(ip) ? "ICMP_UP" : "UNKNOWN"),
      icmpReachable: pingResponders.has(ip),
      isSelf,
      isGateway,
      role,
      openPorts,
      services: openPorts.map((p) => ({ port: p, name: PORT_LABELS[p] || `TCP/${p}` })),
    };
  });

  const findings = buildForensicFindings(hosts, env.localPorts);
  const summary = {
    totalActive: hosts.length,
    computers: hosts.filter((h) => ["computer", "this_host", "server_or_host"].includes(h.role)).length,
    routers: hosts.filter((h) => h.role === "router").length,
    otherDevices: hosts.filter((h) => ["device", "mobile_or_random_mac", "unknown"].includes(h.role)).length,
    highAlerts: findings.filter((f) => f.severity === "high").length,
    mediumAlerts: findings.filter((f) => f.severity === "medium").length,
  };

  return {
    timestamp: new Date().toISOString(),
    source: includePingSweep ? "radar_lan_full" : "radar_lan_arp",
    localHost: env,
    summary,
    hosts,
    findings,
  };
}

export async function verifySingleHost(ip, ports = DEFAULT_PORTS) {
  if (!/^\d{1,3}(?:\.\d{1,3}){3}$/.test(ip)) {
    throw new Error(`Endereço IPv4 inválido: ${ip}`);
  }
  const [icmpReachable, hostname, openPortsRaw] = await Promise.all([
    pingIp(ip),
    reverseLookup(ip),
    mapPool(ports, 16, async (p) => ((await checkTcpPort(ip, p, 550)) ? p : null)),
  ]);
  const openPorts = openPortsRaw.filter((p) => p !== null).sort((a, b) => a - b);
  return {
    timestamp: new Date().toISOString(),
    ip,
    hostname,
    icmpReachable,
    openPorts,
    services: openPorts.map((p) => ({ port: p, name: PORT_LABELS[p] || `TCP/${p}` })),
  };
}
