import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "../server/index.js";
import { buildForensicFindings, isRandomizedMac } from "../server/radar.js";

test("isRandomizedMac identifica bit U/L localmente administrado", () => {
  assert.equal(isRandomizedMac("02:11:22:33:44:55"), true);
  assert.equal(isRandomizedMac("da:a1:19:00:00:01"), true);
  assert.equal(isRandomizedMac("00:e0:4c:18:7e:30"), false);
  assert.equal(isRandomizedMac(null), false);
});

test("buildForensicFindings gera achados verificaveis com filtro Wireshark e tshark", () => {
  const findings = buildForensicFindings(
    [
      { ip: "192.168.101.1", mac: "80:85:44:05:14:70", role: "router", openPorts: [23, 80] },
      { ip: "192.168.101.5", mac: "f4:f2:6d:f8:a3:4b", role: "router", openPorts: [21, 80] },
    ],
    [{ proto: "tcp", port: 7070, exposed: true }]
  );

  assert.ok(findings.length >= 3);
  const telnet = findings.find((f) => f.protocol.includes("Telnet"));
  assert.equal(telnet.severity, "high");
  assert.equal(telnet.confidence, "confirmed");
  assert.match(telnet.wiresharkFilter, /tcp\.port == 23/);
  assert.match(telnet.tsharkCommand, /tshark/);
});

test("HTTP server responde em / e /api/health", async () => {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  try {
    const htmlRes = await fetch(`http://127.0.0.1:${port}/`);
    assert.equal(htmlRes.status, 200);
    const html = await htmlRes.text();
    assert.match(html, /Wireshark MCP/);

    const healthRes = await fetch(`http://127.0.0.1:${port}/api/health`);
    assert.equal(healthRes.status, 200);
    const health = await healthRes.json();
    assert.equal(health.ok, true);
    assert.ok(health.localHost);
  } finally {
    server.close();
  }
});
