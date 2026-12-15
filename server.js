'use strict';
/**
 * ZONA FINAL GLADIADORES — servidor multiplayer
 *
 *  /mqtt  broker MQTT 3.1.1 sobre WebSocket (é o que o jogo já usa: salas, lista de salas,
 *         matchmaking, chat global, mapas da comunidade). Só QoS 0/1 + retain, que é tudo que o jogo usa.
 *  /ctl   canal de controle em JSON: presença (online), avisos, expulsar, congelar, banir,
 *         presentes (diamantes/moedas/verificado), modo manutenção.
 *  Supabase (REST, chave service_role): jogadores, banimentos, comandos do painel, config, logs, chat.
 *
 *  Única dependência: ws.   Variáveis: PORT, SUPABASE_URL, SUPABASE_SERVICE_KEY
 */
const http = require('http');
const { WebSocketServer } = require('ws');

const PORT = +process.env.PORT || 8080;
const SB_URL = (process.env.SUPABASE_URL || '').replace(/\/+$/, '');
const SB_KEY = process.env.SUPABASE_SERVICE_KEY || '';
const TEM_DB = !!(SB_URL && SB_KEY);
const PREFIXO = 'fireblocks-mp1/';
const T_CHAT = PREFIXO + 'chat/global';
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

/* ============================ Supabase (REST) ============================ */
async function db(metodo, caminho, corpo, extra) {
  if (!TEM_DB) return null;
  try {
    const r = await fetch(SB_URL + '/rest/v1/' + caminho, {
      method: metodo,
      headers: Object.assign({
        apikey: SB_KEY, Authorization: 'Bearer ' + SB_KEY, 'Content-Type': 'application/json',
        Prefer: 'return=minimal'
      }, extra || {}),
      body: corpo === undefined ? undefined : JSON.stringify(corpo),
      signal: AbortSignal.timeout(8000)
    });
    if (!r.ok) { log('db', metodo, caminho.split('?')[0], r.status, (await r.text()).slice(0, 160)); return null; }
    const t = await r.text();
    return t ? JSON.parse(t) : [];
  } catch (e) { log('db erro', metodo, caminho.split('?')[0], e.message); return null; }
}
const q = encodeURIComponent;
const registrar = (tipo, ator, alvo, detalhe) => db('POST', 'logs', { tipo, ator: ator || 'servidor', alvo: alvo || null, detalhe: detalhe || {} });

/* ============================ Estado em memória ============================ */
const online = new Map();           // pid -> { ws, pid, nome, ip, desde }
const conexoesMqtt = new Set();
let bansPid = new Map(), bansIp = new Map();   // -> { motivo, ate(ms|null) }
let manut = { ativo: false, volta_em: null, mensagem: 'Servidor em manutenção.' };

const agora = () => Date.now();
const vigente = b => !b.ate || b.ate > agora();
function banimentoDe(pid, ip) { const b = (pid && bansPid.get(pid)) || (ip && bansIp.get(ip)); return b && vigente(b) ? b : null; }

async function carregarBans() {
  const r = await db('GET', 'banimentos?select=id,pid,ip,motivo,ate&ativo=is.true');
  if (!r) return;
  const p = new Map(), i = new Map();
  for (const b of r) {
    const v = { id: b.id, motivo: b.motivo, ate: b.ate ? Date.parse(b.ate) : null };
    if (b.pid) p.set(b.pid, v);
    if (b.ip) i.set(b.ip, v);
  }
  bansPid = p; bansIp = i;
  for (const c of online.values()) { const b = banimentoDe(c.pid, c.ip); if (b) expulsarBan(c, b); }
}
async function carregarManut() {
  const r = await db('GET', 'config?select=valor&chave=eq.manutencao');
  if (!r || !r[0]) return;
  const v = r[0].valor || {};
  const novo = { ativo: !!v.ativo, volta_em: v.volta_em || null, mensagem: String(v.mensagem || 'Servidor em manutenção.').slice(0, 200) };
  const mudou = JSON.stringify(novo) !== JSON.stringify(manut);
  manut = novo;
  if (mudou) {
    log('manutenção', manut.ativo ? 'LIGADA' : 'desligada');
    transmitir({ t: 'manut', ...manut });
    if (manut.ativo) for (const c of [...conexoesMqtt]) c.ws.close();
  }
}

/* ============================ Utilidades ============================ */
const ipDe = (req) => {
  const xf = req.headers['x-forwarded-for'];
  const ip = (xf ? String(xf).split(',')[0] : req.socket.remoteAddress || '').trim();
  return ip.replace(/^::ffff:/, '');
};
const limpaNome = n => String(n || 'Jogador').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 14) || 'Jogador';
const pidValido = p => typeof p === 'string' && /^[A-Za-z0-9_-]{3,40}$/.test(p);
const enviarJson = (ws, o) => { if (ws.readyState === 1) try { ws.send(JSON.stringify(o)); } catch (_) {} };
function transmitir(o) { const s = JSON.stringify(o); for (const c of online.values()) if (c.ws.readyState === 1) try { c.ws.send(s); } catch (_) {} }
const contarOnline = () => online.size;

function expulsarBan(c, b) {
  enviarJson(c.ws, { t: 'ban', m: b.motivo, ate: b.ate });
  setTimeout(() => { try { c.ws.close(); } catch (_) {} }, 400);
}

/* ============================ Broker MQTT ============================ */
const exatos = new Map();   // filtro sem curinga -> Set<conn>
const curingas = new Set(); // conn com algum filtro com + ou #
const retidas = new Map();  // tópico -> { corpo:Buffer, t:number }
const RETEM_OK = t => t.startsWith(PREFIXO + 'lista/') || t.startsWith(PREFIXO + 'mapas/');
const PROIBIDO = t => t.startsWith(PREFIXO + 'sys/') || t.includes('\u0000') || t.length > 200 || t.startsWith('$');

function casa(filtro, topico) {
  if (filtro === topico) return true;
  const f = filtro.split('/'), t = topico.split('/');
  for (let i = 0; i < f.length; i++) {
    if (f[i] === '#') return true;
    if (i >= t.length) return false;
    if (f[i] !== '+' && f[i] !== t[i]) return false;
  }
  return f.length === t.length;
}
function comprimento(n) { const o = []; do { let d = n % 128; n = Math.floor(n / 128); if (n) d |= 128; o.push(d); } while (n); return Buffer.from(o); }
function pacote(cab, corpo) { return Buffer.concat([Buffer.from([cab]), comprimento(corpo.length), corpo]); }
function pubPacote(topico, corpo, retem) {
  const t = Buffer.from(topico);
  return pacote(0x30 | (retem ? 1 : 0), Buffer.concat([Buffer.from([t.length >> 8, t.length & 255]), t, corpo]));
}
function entregar(c, buf, retem) {
  if (c.ws.readyState !== 1) return;
  if (!retem && c.ws.bufferedAmount > 1.5e6) return;      // cliente lento: descarta
  try { c.ws.send(buf); } catch (_) {}
}
function rotear(origem, topico, corpo, retem) {
  const buf = pubPacote(topico, corpo, false);
  const alvos = new Set(exatos.get(topico) || []);
  for (const c of curingas) if (c.filtros.some(f => casa(f, topico))) alvos.add(c);
  for (const c of alvos) entregar(c, buf, false);
  if (retem && RETEM_OK(topico)) {
    if (corpo.length === 0) retidas.delete(topico);
    else if (corpo.length <= 400_000 && retidas.size < 2000) retidas.set(topico, { corpo, t: agora() });
  }
}
function assinar(c, filtro) {
  if (c.filtros.includes(filtro) || c.filtros.length >= 20 || filtro.length > 200) return;
  c.filtros.push(filtro);
  if (/[+#]/.test(filtro)) curingas.add(c);
  else { if (!exatos.has(filtro)) exatos.set(filtro, new Set()); exatos.get(filtro).add(c); }
  for (const [t, r] of retidas) if (casa(filtro, t)) entregar(c, pubPacote(t, r.corpo, true), true);
}
function limparConexao(c) {
  conexoesMqtt.delete(c); curingas.delete(c);
  for (const f of c.filtros) { const s = exatos.get(f); if (s) { s.delete(c); if (!s.size) exatos.delete(f); } }
}

const chatIp = new Map();   // ip -> últimos instantes de mensagem
let filaChat = [];
function tratarChat(c, corpo) {
  let o; try { o = JSON.parse(corpo.toString('utf8')); } catch (_) { return false; }
  if (!o || typeof o.m !== 'string' || typeof o.n !== 'string' || !o.i) return false;
  if (o.m.length > 160 || o.n.length > 14) return false;
  const h = (chatIp.get(c.ip) || []).filter(x => agora() - x < 10000);
  if (h.length >= 6) return false;                       // no máx. 6 mensagens / 10 s por IP
  h.push(agora()); chatIp.set(c.ip, h);
  filaChat.push({ canal: 'global', nome: o.n, texto: o.m });
  return true;
}

function ligarMqtt(ws, req) {
  const c = { ws, ip: ipDe(req), filtros: [], buf: Buffer.alloc(0), ok: false, fichas: 800, ultimaFicha: agora(), estouros: 0 };
  conexoesMqtt.add(c);
  ws.on('message', (data) => {
    c.buf = c.buf.length ? Buffer.concat([c.buf, data]) : Buffer.from(data);
    let i = 0;
    while (i + 2 <= c.buf.length) {
      let n = 0, m = 1, j = i + 1, d;
      do { if (j >= c.buf.length) { d = null; break; } d = c.buf[j++]; n += (d & 127) * m; m *= 128; } while (d & 128);
      if (d === null || j + n > c.buf.length) break;
      const cab = c.buf[i], tipo = cab >> 4, corpo = c.buf.subarray(j, j + n);
      i = j + n;
      try { if (!tratarPacote(c, cab, tipo, corpo)) return; } catch (e) { log('mqtt erro', e.message); ws.close(); return; }
    }
    c.buf = c.buf.subarray(i);
    if (c.buf.length > 1_000_000) ws.close();
  });
  ws.on('close', () => limparConexao(c));
  ws.on('error', () => {});
}
function tratarPacote(c, cab, tipo, corpo) {
  const ws = c.ws;
  if (tipo === 1) {                                   // CONNECT
    if (manut.ativo || banimentoDe(null, c.ip)) { ws.send(Buffer.from([0x20, 2, 0, 3])); ws.close(); return false; }
    c.ok = true; ws.send(Buffer.from([0x20, 2, 0, 0])); return true;
  }
  if (!c.ok) { ws.close(); return false; }
  const f = agora(); c.fichas = Math.min(800, c.fichas + (f - c.ultimaFicha) * 0.4); c.ultimaFicha = f;   // 400 msg/s
  if (tipo !== 12 && --c.fichas < 0) { if (++c.estouros > 300) { ws.close(); return false; } return true; }
  if (tipo === 3) {                                   // PUBLISH
    const qos = (cab >> 1) & 3, retem = !!(cab & 1);
    const l = corpo[0] * 256 + corpo[1], topico = corpo.subarray(2, 2 + l).toString('utf8');
    let p = 2 + l, id = 0;
    if (qos > 0) { id = corpo[p] * 256 + corpo[p + 1]; p += 2; }
    const payload = Buffer.from(corpo.subarray(p));
    if (qos === 1) ws.send(Buffer.from([0x40, 2, id >> 8, id & 255]));
    if (PROIBIDO(topico) || payload.length > 400_000) return true;
    if (topico === T_CHAT && !tratarChat(c, payload)) return true;
    rotear(c, topico, payload, retem);
    return true;
  }
  if (tipo === 8) {                                   // SUBSCRIBE
    const id = corpo[0] * 256 + corpo[1]; let p = 2; const rets = [];
    while (p + 2 < corpo.length) {
      const l = corpo[p] * 256 + corpo[p + 1]; const filtro = corpo.subarray(p + 2, p + 2 + l).toString('utf8'); p += 2 + l + 1;
      if (filtro.startsWith(PREFIXO + 'sys/') || filtro === '#' || filtro.startsWith('$')) { rets.push(0x80); continue; }
      assinar(c, filtro); rets.push(0);
    }
    ws.send(pacote(0x90, Buffer.from([id >> 8, id & 255, ...rets]))); return true;
  }
  if (tipo === 10) {                                  // UNSUBSCRIBE
    const id = corpo[0] * 256 + corpo[1]; let p = 2;
    while (p + 2 <= corpo.length) {
      const l = corpo[p] * 256 + corpo[p + 1]; const filtro = corpo.subarray(p + 2, p + 2 + l).toString('utf8'); p += 2 + l;
      const k = c.filtros.indexOf(filtro); if (k >= 0) c.filtros.splice(k, 1);
      const s = exatos.get(filtro); if (s) { s.delete(c); if (!s.size) exatos.delete(filtro); }
    }
    ws.send(Buffer.from([0xb0, 2, id >> 8, id & 255])); return true;
  }
  if (tipo === 12) { ws.send(Buffer.from([0xd0, 0])); return true; }   // PINGREQ
  if (tipo === 14) { ws.close(); return false; }                        // DISCONNECT
  return true;                                                          // PUBACK etc.
}

/* ============================ Canal de controle (/ctl) ============================ */
function ligarCtl(ws, req) {
  const ip = ipDe(req);
  let c = null; let ultimoPerfil = 0;
  const vivo = setTimeout(() => { if (!c) ws.close(); }, 10000);
  ws.on('message', async (data) => {
    let m; try { m = JSON.parse(data.toString('utf8')); } catch (_) { return; }
    if (!m || typeof m.t !== 'string') return;
    if (m.t === 'hello') {
      if (c || !pidValido(m.pid)) return;
      const nome = limpaNome(m.nome);
      const b = banimentoDe(m.pid, ip);
      if (b) { enviarJson(ws, { t: 'ban', m: b.motivo, ate: b.ate }); setTimeout(() => ws.close(), 400); return; }
      c = { ws, pid: m.pid, nome, ip, desde: agora() };
      clearTimeout(vivo);
      const velho = online.get(c.pid);
      if (velho && velho.ws !== ws) { enviarJson(velho.ws, { t: 'kick', m: 'Você entrou em outro aparelho.' }); try { velho.ws.close(); } catch (_) {} }
      online.set(c.pid, c);
      enviarJson(ws, { t: 'ok', online: contarOnline(), ...(manut.ativo ? { manut: { ...manut } } : {}) });
      if (manut.ativo) enviarJson(ws, { t: 'manut', ...manut });
      transmitir({ t: 'online', n: contarOnline() });
      db('POST', 'jogadores?on_conflict=pid', { pid: c.pid, nome, online: true, ip, visto_em: new Date().toISOString() }, { Prefer: 'resolution=merge-duplicates,return=minimal' });
      registrar('entrou', null, c.pid, { nome, ip });
      entregarPendentes(c);
      return;
    }
    if (!c) return;
    if (m.t === 'ping') { enviarJson(ws, { t: 'pong', online: contarOnline() }); return; }
    if (m.t === 'perfil' && agora() - ultimoPerfil > 20000) {
      ultimoPerfil = agora();
      const n = v => Math.max(0, Math.min(2e9, Math.floor(+v || 0)));
      db('PATCH', 'jogadores?pid=eq.' + q(c.pid), { nome: limpaNome(m.nome || c.nome), diamantes: n(m.diamantes), moedas: n(m.moedas), pontos: n(m.pontos), verificado: !!m.verificado, visto_em: new Date().toISOString() });
      if (m.nome) c.nome = limpaNome(m.nome);
    }
  });
  const sair = () => {
    clearTimeout(vivo);
    if (c && online.get(c.pid) === c) {
      online.delete(c.pid);
      transmitir({ t: 'online', n: contarOnline() });
      db('PATCH', 'jogadores?pid=eq.' + q(c.pid), { online: false, visto_em: new Date().toISOString() });
    }
  };
  ws.on('close', sair); ws.on('error', () => {});
}

async function entregarPendentes(c) {
  const r = await db('GET', 'comandos?select=*&entregue_em=is.null&tipo=eq.dar&pid=eq.' + q(c.pid) + '&order=id.asc&limit=20');
  for (const cmd of r || []) { executar(cmd, true); }
}

/* ============================ Comandos do painel ============================ */
const num = (v, max) => Math.max(0, Math.min(max, Math.floor(+v || 0)));
const emExec = new Set();
async function executar(cmd, ehPendente) {
  if (emExec.has(cmd.id)) return;
  emExec.add(cmd.id); setTimeout(() => emExec.delete(cmd.id), 60000).unref();
  const d = cmd.dados || {}, alvo = cmd.pid ? online.get(cmd.pid) : null;
  let res = 'ok';
  switch (cmd.tipo) {
    case 'aviso':
      if (cmd.pid) { if (alvo) enviarJson(alvo.ws, { t: 'aviso', m: String(d.mensagem || '').slice(0, 300) }); else res = 'jogador offline'; }
      else transmitir({ t: 'aviso', m: String(d.mensagem || '').slice(0, 300) });
      break;
    case 'expulsar':
      if (alvo) { enviarJson(alvo.ws, { t: 'kick', m: String(d.motivo || 'Você foi expulso pelo ADM.').slice(0, 200) }); setTimeout(() => { try { alvo.ws.close(); } catch (_) {} }, 500); }
      else res = 'jogador offline';
      break;
    case 'congelar':
      if (alvo) enviarJson(alvo.ws, { t: 'freeze', s: num(d.segundos || 30, 3600) });
      else res = 'jogador offline';
      break;
    case 'dar': {
      const g = { diamantes: num(d.diamantes, 1e7), moedas: num(d.moedas, 1e9), pontos: num(d.pontos, 1e7), verificado: d.verificado === true };
      if (alvo) {
        enviarJson(alvo.ws, { t: 'gift', ...g });
      } else if (!ehPendente) {
        res = 'pendente'; // fica na fila e é entregue quando o jogador entrar
        await db('PATCH', 'comandos?id=eq.' + cmd.id, { resultado: res });
        emExec.delete(cmd.id);
        return;   // não marca como entregue
      } else { emExec.delete(cmd.id); return; }      // ainda offline
      break;
    }
    case 'banir': {
      const minutos = d.minutos ? num(d.minutos, 5256000) : 0;
      const ate = minutos ? new Date(agora() + minutos * 60000).toISOString() : null;
      let ip = null;
      if (d.ip) { ip = alvo ? alvo.ip : ((await db('GET', 'jogadores?select=ip&pid=eq.' + q(cmd.pid))) || [])[0]?.ip || null; }
      const nome = alvo ? alvo.nome : ((await db('GET', 'jogadores?select=nome&pid=eq.' + q(cmd.pid))) || [])[0]?.nome || null;
      await db('POST', 'banimentos', { pid: cmd.pid, ip, nome, motivo: String(d.motivo || 'Sem motivo informado').slice(0, 200), ate, criado_por: cmd.criado_por });
      await carregarBans();
      break;
    }
    case 'desbanir':
      if (d.id) await db('PATCH', 'banimentos?id=eq.' + num(d.id, 9e15), { ativo: false });
      else if (cmd.pid) await db('PATCH', 'banimentos?ativo=is.true&pid=eq.' + q(cmd.pid), { ativo: false });
      await carregarBans();
      break;
    default: res = 'comando desconhecido';
  }
  await db('PATCH', 'comandos?id=eq.' + cmd.id, { entregue_em: new Date().toISOString(), resultado: res });
  registrar('cmd_' + cmd.tipo, cmd.criado_por, cmd.pid, { ...d, resultado: res });
}
let ocupado = false;
async function processarComandos() {
  if (ocupado) return; ocupado = true;
  try {
    const r = await db('GET', 'comandos?select=*&entregue_em=is.null&order=id.asc&limit=50');
    for (const cmd of r || []) {
      if (cmd.tipo === 'dar' && (!cmd.pid || !online.has(cmd.pid))) {
        if (Date.now() - Date.parse(cmd.criado_em) > 7 * 864e5) await db('PATCH', 'comandos?id=eq.' + cmd.id, { entregue_em: new Date().toISOString(), resultado: 'expirou' });
        else if (cmd.resultado !== 'pendente') await db('PATCH', 'comandos?id=eq.' + cmd.id, { resultado: 'pendente' });
        continue;
      }
      await executar(cmd, false);
    }
  } finally { ocupado = false; }
}

/* ============================ HTTP + WebSocket ============================ */
const servidor = http.createServer((req, res) => {
  const cors = { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' };
  if (req.url === '/api/status') {
    res.writeHead(200, { ...cors, 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ ok: true, online: contarOnline(), mqtt: conexoesMqtt.size, salas: [...retidas.keys()].filter(t => t.startsWith(PREFIXO + 'lista/')).length, manutencao: manut, supabase: TEM_DB }));
  }
  res.writeHead(200, { ...cors, 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('Zona Final Gladiadores - servidor ok');
});
const wss = new WebSocketServer({ noServer: true, maxPayload: 1_000_000, perMessageDeflate: false, handleProtocols: (p) => (p.has('mqtt') ? 'mqtt' : false) });
servidor.on('upgrade', (req, socket, head) => {
  const caminho = (req.url || '').split('?')[0];
  if (caminho !== '/mqtt' && caminho !== '/ctl') { socket.destroy(); return; }
  wss.handleUpgrade(req, socket, head, (ws) => (caminho === '/mqtt' ? ligarMqtt(ws, req) : ligarCtl(ws, req)));
});

/* ============================ Rotinas ============================ */
setInterval(() => {            // sala fantasma: anúncio sem renovação
  const lim = agora() - 45000;
  for (const [t, r] of retidas) if ((t.startsWith(PREFIXO + 'lista/') && r.t < lim) || r.t < agora() - 864e5) retidas.delete(t);
  for (const [ip, h] of chatIp) if (!h.some(x => agora() - x < 10000)) chatIp.delete(ip);
}, 15000).unref();
setInterval(() => { if (filaChat.length) { const l = filaChat; filaChat = []; db('POST', 'chat_log', l); } }, 3000).unref();
setInterval(() => { carregarBans(); carregarManut(); }, 5000).unref();
setInterval(processarComandos, 2000).unref();
setInterval(() => { if (online.size) db('PATCH', 'jogadores?online=is.true', { visto_em: new Date().toISOString() }); }, 60000).unref();
setInterval(() => { for (const c of online.values()) enviarJson(c.ws, { t: 'online', n: contarOnline() }); }, 30000).unref();

(async () => {
  if (TEM_DB) { await db('PATCH', 'jogadores?online=is.true', { online: false }); await Promise.all([carregarBans(), carregarManut()]); }
  else log('AVISO: sem SUPABASE_URL/SUPABASE_SERVICE_KEY — rodando sem banco (sem banimentos nem painel).');
  servidor.listen(PORT, () => log('servidor na porta', PORT, TEM_DB ? '(Supabase ligado)' : '(sem Supabase)'));
})();
process.on('unhandledRejection', e => log('rejeição', e && e.message));
process.on('uncaughtException', e => log('erro', e && e.message));
