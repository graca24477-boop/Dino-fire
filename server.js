// ===== PAINEL DE ADM + JOGO DE TESTE (arquivo único, sem instalar nada) =====
const http = require('http');
const fs = require('fs');

// >>> TROQUE ESTA SENHA <<<
const ADMIN_TOKEN = process.env.ADMIN_TOKEN || 'troque-por-uma-senha-longa';

const DB_FILE = './db.json';
let db = { players: {}, maintenance: false };
try { db = JSON.parse(fs.readFileSync(DB_FILE)); } catch (e) {}
const save = () => { try { fs.writeFileSync(DB_FILE, JSON.stringify(db)); } catch (e) {} };
const seen = {};
const isBanned = p => p.bannedUntil === -1 || p.bannedUntil > Date.now();
const isOnline = id => seen[id] && Date.now() - seen[id] < 10000;

function readBody(req) {
  return new Promise(resolve => {
    let d = '';
    req.on('data', c => { d += c; if (d.length > 100000) req.destroy(); });
    req.on('end', () => { try { resolve(JSON.parse(d || '{}')); } catch (e) { resolve({}); } });
  });
}
const json = (res, obj, code = 200) => {
  res.writeHead(code, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(obj));
};
const page = (res, t) => {
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(t);
};

http.createServer(async (req, res) => {
  const path = new URL(req.url, 'http://x').pathname;

  if (req.method === 'GET' && path === '/') return page(res, GAME_HTML);
  if (req.method === 'GET' && path === '/admin') return page(res, ADMIN_HTML);

  // ---------- JOGO ----------
  if (req.method === 'POST' && path === '/api/me') {
    const m = await readBody(req);
    if (!m.id) return json(res, { error: 'sem id' }, 400);
    const id = String(m.id).slice(0, 30);
    if (db.maintenance) return json(res, { status: 'maintenance' });
    if (!db.players[id]) {
      db.players[id] = { id, name: String(m.name || 'Jogador').slice(0, 20),
        diamonds: 0, coins: 0, verified: false, rainbow: false, bannedUntil: 0 };
      save();
    }
    const p = db.players[id];
    if (isBanned(p)) return json(res, { status: 'banned' });
    seen[id] = Date.now();
    return json(res, { status: 'ok', player: p });
  }

  // ---------- ADMIN ----------
  if (path.startsWith('/admin/api/')) {
    if (req.headers['x-admin-token'] !== ADMIN_TOKEN)
      return json(res, { error: 'não autorizado' }, 401);

    if (path === '/admin/api/players')
      return json(res, { maintenance: db.maintenance,
        players: Object.values(db.players).map(p => ({ ...p, online: !!isOnline(p.id) })) });

    if (req.method === 'POST') {
      const m = await readBody(req);

      if (path === '/admin/api/action') {
        const p = db.players[m.id];
        if (!p) return json(res, { error: 'jogador não existe' }, 404);
        const v = m.value;
        switch (m.action) {
          case 'diamonds': p.diamonds += Number(v) || 0; break;
          case 'coins':    p.coins    += Number(v) || 0; break;
          case 'verified': p.verified = !!v; break;
          case 'rainbow':  p.rainbow  = !!v; break;
          case 'rename':   p.name = String(v).slice(0, 20); break;
          case 'ban':      p.bannedUntil = v === -1 ? -1 : Date.now() + Number(v) * 60000; break;
          case 'unban':    p.bannedUntil = 0; break;
          default: return json(res, { error: 'ação inválida' }, 400);
        }
        save();
        return json(res, { ok: true });
      }
      if (path === '/admin/api/maintenance') {
        db.maintenance = !!m.on; save();
        return json(res, { ok: true });
      }
      if (path === '/admin/api/gift-all') {
        const d = Number(m.diamonds) || 0;
        for (const p of Object.values(db.players)) p.diamonds += d;
        save();
        return json(res, { ok: true });
      }
    }
  }

  res.writeHead(404); res.end('não encontrado');
}).listen(process.env.PORT || 3000, () => console.log('Rodando!'));

// ================= PÁGINA DO JOGO DE TESTE =================
const GAME_HTML = String.raw`<!DOCTYPE html>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Jogo de teste</title>
<style>
  body{font-family:sans-serif;background:#111;color:#eee;padding:20px;text-align:center}
  .rainbow{background:linear-gradient(90deg,red,orange,yellow,green,cyan,blue,violet,red);
    background-size:200%;-webkit-background-clip:text;background-clip:text;color:transparent;
    animation:rb 3s linear infinite}
  @keyframes rb{to{background-position:200% 0}}
</style>
<h3>Jogo de TESTE (só para ver o painel funcionando)</h3>
<h1 id="nome">...</h1>
<p id="info"></p>
<script>
var meuId, meuNome;
try {
  meuId = localStorage.getItem('id') || String(Math.floor(Math.random()*900000+100000));
  meuNome = localStorage.getItem('nome') || 'Jogador' + meuId.slice(-3);
  localStorage.setItem('id', meuId); localStorage.setItem('nome', meuNome);
} catch (e) { meuId = '999999'; meuNome = 'Teste'; }

async function atualizar() {
  try {
    var r = await fetch('/api/me', { method:'POST', headers:{'Content-Type':'application/json'},
      body: JSON.stringify({ id: meuId, name: meuNome }) });
    var m = await r.json();
    if (m.status === 'banned') { document.body.innerHTML = '<h1>🚫 Você foi banido</h1>'; return; }
    if (m.status === 'maintenance') { document.body.innerHTML = '<h1>🔧 Servidor em manutenção</h1>'; return; }
    var p = m.player, n = document.getElementById('nome');
    n.textContent = p.name + (p.verified ? ' ✔' : '');
    n.className = p.rainbow ? 'rainbow' : '';
    document.getElementById('info').textContent = '💎 ' + p.diamonds + '   🪙 ' + p.coins + '   (ID ' + p.id + ')';
  } catch (e) {}
  setTimeout(atualizar, 3000);
}
atualizar();
</script>`;

// ================= PÁGINA DO PAINEL DE ADM =================
const ADMIN_HTML = String.raw`<!DOCTYPE html>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Painel ADM</title>
<style>
  body{font-family:sans-serif;background:#111;color:#eee;padding:12px;max-width:900px;margin:auto}
  button{margin:2px;padding:9px 11px;border:0;border-radius:6px;background:#2d6cdf;color:#fff}
  button.red{background:#c0392b} button.gray{background:#555}
  input{padding:9px;border-radius:6px;border:0}
  .card{background:#1c1c1c;border-radius:10px;padding:10px;margin:8px 0}
  .nome{font-weight:bold}
</style>
<h2>Painel de Administrador</h2>
<div id="login">
  <input id="tk" type="password" placeholder="Senha do admin">
  <button onclick="entrar()">Entrar</button>
</div>
<div id="ops" hidden>
  <div class="card">
    <b>Servidor:</b> <span id="manutTxt"></span><br>
    <button class="red" onclick="manut(true)">Ligar manutenção</button>
    <button class="gray" onclick="manut(false)">Desligar manutenção</button>
    <button onclick="presente()">Diamantes para todos</button>
  </div>
  <button class="gray" onclick="atualizar()">Atualizar lista</button>
  <div id="lista"></div>
</div>
<script>
var TK = '';
function $(id){ return document.getElementById(id); }
function api(path, body){
  return fetch(path, {
    method: body ? 'POST' : 'GET',
    headers: {'Content-Type':'application/json','x-admin-token':TK},
    body: body ? JSON.stringify(body) : undefined
  }).then(function(r){ return r.json(); });
}
async function entrar(){
  TK = $('tk').value;
  var d = await api('/admin/api/players');
  if (d.error) return alert('Senha errada');
  $('login').hidden = true; $('ops').hidden = false;
  render(d);
  setInterval(atualizar, 5000);
}
async function atualizar(){ render(await api('/admin/api/players')); }
function render(d){
  $('manutTxt').textContent = d.maintenance ? '🔧 EM MANUTENÇÃO' : '✅ Aberto';
  var box = $('lista'); box.innerHTML = '';
  d.players.sort(function(a,b){ return b.online - a.online; });
  d.players.forEach(function(p){
    var c = document.createElement('div'); c.className = 'card';
    var n = document.createElement('div'); n.className = 'nome';
    n.textContent = (p.online ? '🟢 ' : '⚪ ') + p.name + ' (ID ' + p.id + ')'
      + (p.verified ? ' ✔' : '') + (p.rainbow ? ' 🌈' : '') + (p.bannedUntil ? ' 🚫' : '');
    var s = document.createElement('div');
    s.textContent = '💎 ' + p.diamonds + '   🪙 ' + p.coins;
    c.appendChild(n); c.appendChild(s);
    [
      ['+100 💎','',function(){ act(p.id,'diamonds',100); }],
      ['+1000 🪙','',function(){ act(p.id,'coins',1000); }],
      ['Verificado','',function(){ act(p.id,'verified',!p.verified); }],
      ['Rainbow','',function(){ act(p.id,'rainbow',!p.rainbow); }],
      ['Mudar nome','gray',function(){ var v = prompt('Novo nome:'); if (v) act(p.id,'rename',v); }],
      ['Ban 1h','red',function(){ act(p.id,'ban',60); }],
      ['Ban permanente','red',function(){ act(p.id,'ban',-1); }],
      ['Desbanir','gray',function(){ act(p.id,'unban'); }]
    ].forEach(function(x){
      var b = document.createElement('button');
      b.textContent = x[0]; b.className = x[1]; b.onclick = x[2]; c.appendChild(b);
    });
    box.appendChild(c);
  });
}
async function act(id, action, value){ await api('/admin/api/action', {id:id, action:action, value:value}); atualizar(); }
async function manut(on){ await api('/admin/api/maintenance', {on:on}); atualizar(); }
async function presente(){
  var d = prompt('Quantos diamantes para TODOS?');
  if (d){ await api('/admin/api/gift-all', {diamonds:d}); atualizar(); }
}
</script>`;
