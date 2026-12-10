
const express = require("express");
const cors = require("cors");

const app = express();

app.use(cors());
app.use(express.json());

app.get("/", (req, res) => {
  res.json({
    jogo: "Ruby Fire",
    servidor: "online",
    status: " funcionando"
  });
});

app.get("/status", (req, res) => {
  res.json({
    online: true,
    jogo: "Ruby Fire"
  });
});

const PORT = process.env.PORT || 3000;

app.listen(PORT, "0.0.0.0", () => {
  console.log("Ruby Fire online na porta " + PORT);
});
