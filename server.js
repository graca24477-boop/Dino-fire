const http = require("http");
const fs = require("fs");
const path = require("path");
const WebSocket = require("ws");

const PORT = process.env.PORT || 3000;
const ROOT = __dirname;
const MAX_PLAYERS = 24;
const players = new Map();
let nextId = 1;

const server = http.createServer((req, res) => {
  const pathname = decodeURIComponent((req.url || "/").split("?")[0]);
  const relative = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
  const file = path.resolve(ROOT, relative);

  if (!file.startsWith(ROOT + path.sep) && file !== ROOT) {
    res.writeHead(403); return res.end("Forbidden");
  }

  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); return res.end("Arquivo não encontrado"); }
    const ext = path.extname(file).toLowerCase();
    const types = { ".html":"text/html; charset=utf-8", ".js":"text/javascript; charset=utf-8",
      ".css":"text/css; charset=utf-8", ".json":"application/json", ".png":"image/png",
      ".jpg":"image/jpeg", ".webp":"image/webp", ".mp3":"audio/mpeg", ".ogg":"audio/ogg" };
    res.writeHead(200, { "Content-Type": types[ext] || "application/octet-stream" });
    res.end(data);
  });
});

const wss = new WebSocket.Server({ server });
function send(ws, data) {
  if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(data));
}
function broadcast(data, except) {
  for (const client of wss.clients) if (client !== except) send(client, data);
}

wss.on("connection", ws => {
  if (players.size >= MAX_PLAYERS) {
    send(ws, { type: "full", message: "Servidor cheio (máximo de 24 jogadores)." });
    return ws.close();
  }

  const player = { id: String(nextId++), name: "Jogador", x: 0, y: 0, z: 0, rotation: 0 };
  players.set(ws, player);
  send(ws, { type: "welcome", id: player.id, players: [...players.values()].filter(p => p !== player) });
  broadcast({ type: "playerJoined", player }, ws);

  ws.on("message", raw => {
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch { return; }
    if (msg.type !== "update") return;
    for (const key of ["x", "y", "z", "rotation"]) {
      if (Number.isFinite(msg[key])) player[key] = msg[key];
    }
    if (typeof msg.name === "string") player.name = msg.name.slice(0, 20);
    broadcast({ type: "playerMoved", player }, ws);
  });

  ws.on("close", () => {
    players.delete(ws);
    broadcast({ type: "playerLeft", id: player.id });
  });
});

server.listen(PORT, "0.0.0.0", () => console.log(`Dino Fire online na porta ${PORT}`));
