
const express = require("express");
const cors = require("cors");
const path = require("path");

const app = express();

app.use(cors());
app.use(express.json());
app.use(express.static(__dirname));

app.get("/", (req, res) => {
  res.sendFile(path.join(__dirname, "index.html"));
});

app.get("/status", (req, res) => {
  res.json({
    jogo: "ONLINE",
    servidor: "ativo",
    status: true
  });
});

app.get("/players", (req, res) => {
  res.json({
    total: 0,
    jogadores: []
  });
});

const PORT = process.env.PORT || 3000;

app.listen(PORT, "0.0.0.0", () => {
  console.log("SERVIDOR DO JOGO ONLINE!");
  console.log("Porta:", PORT);
});
