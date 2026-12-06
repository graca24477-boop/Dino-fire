app.get("/", (_req, res) => {
  res.json({ name: "Servidor do Jogo", status: "online", websocket: "ready" });
});
