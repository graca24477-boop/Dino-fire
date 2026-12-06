
const express = require("express");
const http = require("http");
const WebSocket = require("ws");
const crypto = require("crypto");

const app = express();

const path = require("path");

app.use(express.static(__dirname));

app.get("/", (_req, res) => {
  res.sendFile(path.join(__dirname, "index.html"));
});
  });
});

app.get("/health", (_req, res) => {
  res.json({ status: "ok" });
});

const server = http.createServer(app);
const wss = new WebSocket.Server({ server });
const rooms = new Map();

function send(ws, data) {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(data));
  }
}

function snapshot(room) {
  const out = {};
  for (const [id, client] of room.clients) {
    out[id] = client.presence || {};
  }
  return out;
}

function broadcast(room, data, except = null) {
  for (const client of room.clients.values()) {
    if (client.ws !== except) send(client.ws, data);
  }
}

function removeClient(ws) {
  const roomCode = ws.roomCode;
  const id = ws.clientId;

  if (!roomCode || !id) return;

  const room = rooms.get(roomCode);

  ws.roomCode = null;
  ws.clientId = null;

  if (!room) return;

  room.clients.delete(id);
  broadcast(room, { t: "l", i: id });

  if (room.clients.size === 0) {
    rooms.delete(roomCode);
  } else {
    broadcast(room, { t: "s", o: snapshot(room) });
  }
}

wss.on("connection", (ws) => {
  ws.clientId = crypto.randomUUID();
  ws.roomCode = null;

  ws.on("message", (raw) => {
    let msg;

    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }

    if (msg.t === "join") {
      if (ws.roomCode) return;

      const code = String(msg.c || "").trim().toUpperCase();
      let role = String(msg.r || "").trim().toLowerCase();

      // Aceita guest e join como jogador convidado
      if (role === "guest") role = "join";

      if (!/^[A-Z0-9_-]{1,12}$/.test(code)) {
        return send(ws, {
          t: "err",
          m: "Código de sala inválido"
        });
      }

      if (!["host", "join"].includes(role)) {
        return send(ws, {
          t: "err",
          m: "Tipo de entrada inválido"
        });
      }

      let room = rooms.get(code);

      if (!room) {
        if (role !== "host") {
          return send(ws, {
            t: "err",
            m: "Sala não encontrada"
          });
        }

        room = { clients: new Map() };
        rooms.set(code, room);

      } else if (role === "host") {
        return send(ws, {
          t: "err",
          m: "Essa sala já existe"
        });
      }

      if (room.clients.size >= 2) {
        return send(ws, {
          t: "err",
          m: "Sala cheia"
        });
      }

      ws.roomCode = code;

      room.clients.set(ws.clientId, {
        ws,
        role,
        presence: {}
      });

      send(ws, { t: "ok" });

      broadcast(room, {
        t: "s",
        o: snapshot(room)
      });

      return;
    }

    const code = ws.roomCode;
    if (!code) return;

    const room = rooms.get(code);
    const client = room && room.clients.get(ws.clientId);

    if (!room || !client) return;

    if (
      msg.t === "p" &&
      msg.d &&
      typeof msg.d === "object" &&
      !Array.isArray(msg.d)
    ) {
      client.presence = {
        ...client.presence,
        ...msg.d
      };

      broadcast(
        room,
        {
          t: "p",
          i: ws.clientId,
          d: msg.d
        },
        ws
      );
    }
  });

  ws.on("close", () => removeClient(ws));
  ws.on("error", () => removeClient(ws));
});

const PORT = process.env.PORT || 3000;

server.listen(PORT, "0.0.0.0", () => {
  console.log(`Servidor online na porta ${PORT}`);
});
