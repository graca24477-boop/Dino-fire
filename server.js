
const express = require("express");
const fs = require("fs");
const app = express();
app.use(express.json());

const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || "troque123";
const API_KEY = process.env.API_KEY || "chave123";
const FILE = "players.json";

const load = () => {
  try { return JSON.parse(fs.readFileSync(FILE)); } catch { return []; }
};
const save = (d) => fs.writeFileSync(FILE, JSON.stringify(d, null, 2));

app.use((req, res, next) => {
  res.set("Access-Control-Allow-Origin", "*");
  res.set("Access-Control-Allow-Headers", "Content-Type, x-api-key, x-admin-password");
  res.set("Access-Control-Allow-Methods", "GET,POST,DELETE,OPTIONS");
  if (req.method === "OPTIONS") return res.sendStatus(204);
  next();
});

app.post("/api/players", (req, res) => {
  if (req.headers["x-api-key"] !== API_KEY)
    return res.status(401).json({ erro: "chave inválida" });
  const { nome } = req.body;
  if (!nome) return res.status(400).json({ erro: "nome obrigatório" });
  const players = load();
  const existente = players.find((p) => p.nome === nome);
  if (existente) {
    Object.assign(existente, req.body, { id: existente.id });
  } else {
    players.push({ ...req.body, id: Date.now().toString(), criado: new Date().toISOString() });
  }
  save(players);
  res.json({ ok: true });
});

const admin = (req, res, next) => {
  if (req.headers["x-admin-password"] !== ADMIN_PASSWORD)
    return res.status(401).json({ erro: "senha errada" });
  next();
};

app.get("/api/admin/players", admin, (req, res) => res.json(load()));

app.delete("/api/admin/players", admin, (req, res) => {
  save([]);
  res.json({ ok: true });
});

app.delete("/api/admin/players/:id", admin, (req, res) => {
  save(load().filter((p) => p.id !== req.params.id));
  res.json({ ok: true });
});

app.get("/", (req, res) => res.redirect("/admin"));

app.get("/admin", (req, res) => res.send(`<!doctype html><html><head>
<meta name="viewport" content="width=device-width,initial-scale=1"><title>Painel ADM</title>
<style>body{font-family:sans-serif;padding:16px;max-width:600px;margin:auto}
input,button{padding:10px;font-size:16px;margin:4px 0}
.p{border:1px solid #ccc;padding:10px;margin:8px 0;border-radius:8px}</style></head><body>
<h2>Painel de Administrador</h2>
<div id="login"><input id="senha" type="password" placeholder="Senha de admin"><br>
<button onclick="entrar()">Entrar</button></div>
<div id="painel" style="display:none">
<button onclick="listar()">Atualizar lista</button>
<button onclick="apagarTodos()" style="background:#c00;color:#fff">Apagar todos</button>
<div id="lista"></div></div><p id="msg"></p>
<script>
let senha="";
function entrar(){senha=document.getElementById("senha").value;listar();}
async function apagarTodos(){
  if(!confirm("Apagar TODOS os jogadores?"))return;
  await fetch("/api/admin/players",{method:"DELETE",headers:{"x-admin-password":senha}});
  listar();
}
async function listar(){
  const r=await fetch("/api/admin/players",{headers:{"x-admin-password":senha}});
  if(!r.ok){document.getElementById("msg").textContent="Senha errada";return;}
  document.getElementById("msg").textContent="";
  document.getElementById("login").style.display="none";
  document.getElementById("painel").style.display="block";
  const dados=await r.json();
  const lista=document.getElementById("lista");lista.innerHTML="";
  if(!dados.length){lista.textContent="Nenhum jogador ainda.";return;}
  dados.forEach(p=>{
    const d=document.createElement("div");d.className="p";
    d.textContent=p.nome+" - criado: "+new Date(p.criado).toLocaleString();
    const b=document.createElement("button");b.textContent="Apagar";
    b.onclick=async()=>{
      await fetch("/api/admin/players/"+p.id,{method:"DELETE",headers:{"x-admin-password":senha}});
      listar();
    };
    d.appendChild(document.createElement("br"));d.appendChild(b);lista.appendChild(d);
  });
}
</script></body></html>`));

app.listen(process.env.PORT || 3000);
