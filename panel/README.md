# Wireshark MCP — Painel Web Blue Team & Radar LAN

Painel web local-first (`127.0.0.1:4173`) integrado à pasta `Wireshark-MCP`, inspirado nos projetos **painel-lan-mcp** e **PAINEL_WSHARK**.

Combina **Radar LAN ativo** (Camada 2/3/4) com **triagem Blue Team baseada em evidências** e integração opcional via JSON-RPC `stdio` com o servidor `wireshark-mcp` (`tshark`).

---

## Principais Recursos

- **Estado Inicial Limpo (Zero Alucinação):** Exibe apenas os dados reais da interface local, IP, sub-rede, gateway e status de conexão do `wireshark-mcp`.
- **Radar Topológico 360° (`<canvas>`):**
  - **Anel interno:** Gateways / Roteadores
  - **Anel intermediário:** Computadores / Estações / Este Host
  - **Anel externo:** Demais dispositivos e MACs privados/randomizados (detecção pelo bit U/L `byte[0] & 0x02`).
- **Triagem Blue Team + Gaveta Forense de Evidências:**
  - Separação entre achados **`confirmed`** (*Confirmado*) e **`candidate`** (*Candidato*).
  - Cada achado traz **Observação**, **Impacto**, **Filtro de Exibição do Wireshark**, **Comando `tshark` equivalente** e **Mitigação**.
- **Verificação Manual de Host & Auditoria Local:**
  - Teste individual de IP e portas TCP personalizadas (`/api/radar/verify-host`).
  - Listagem de interfaces locais e portas em escuta (`ss -tuln`).
- **Integração com Wireshark MCP (`stdio`):**
  - Quando `wireshark-mcp` e `tshark` estão instalados no ambiente, o painel conecta automaticamente e disponibiliza `/api/mcp/interfaces` e `/api/mcp/analyze` para arquivos `.pcap`/`.pcapng` em `panel/data/captures/`.

---

## Estrutura de Diretórios

```text
Wireshark-MCP/panel/
├── package.json
├── README.md
├── data/captures/          # Diretório confinado para capturas .pcap/.pcapng
├── server/
│   ├── index.js            # Servidor HTTP (127.0.0.1:4173) e rotas /api/*
│   ├── radar.js            # Motor de Radar LAN, detecção U/L e achados Blue Team
│   └── mcp-client.js       # Cliente JSON-RPC 2.0 sobre stdio para wireshark-mcp
├── public/
│   ├── index.html          # Interface principal + Gaveta Forense
│   ├── styles.css          # Tema escuro SOC / Blue Team
│   └── app.js              # Radar 360°, filtros, verificação e drawer
└── test/
    └── radar.test.js       # Testes automatizados (node --test)
```

---

## Como Executar

Não requer dependências externas de npm (usa apenas módulos nativos do Node.js 20+).

```bash
cd /home/wdson/Documentos/skill/Wireshark-MCP/panel
npm start
```

Abra no navegador: **[http://127.0.0.1:4173](http://127.0.0.1:4173)**

### Variáveis de Ambiente Opcionais

| Variável | Padrão | Descrição |
| :--- | :--- | :--- |
| `HOST` | `127.0.0.1` | Endereço de bind do painel |
| `PORT` | `4173` | Porta HTTP do painel |
| `WIRESHARK_MCP_COMMAND` | `wireshark-mcp` | Binário/comando do servidor Wireshark MCP |
| `WIRESHARK_MCP_ARGS` | `serve --profile full` | Argumentos passados ao `wireshark-mcp` |

---

## Testes

```bash
cd /home/wdson/Documentos/skill/Wireshark-MCP/panel
npm test
```
