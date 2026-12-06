# Servidor online do jogo

## Publicar no Render
1. Extraia este ZIP.
2. Envie `server.js` e `package.json` para um repositório GitHub.
3. No Render, crie um **New Web Service** e conecte esse repositório.
4. Use:
   - Build Command: `npm install`
   - Start Command: `npm start`
5. Aguarde o serviço ficar Live.

## Endereço
Quando o Render publicar, copie o endereço HTTPS do serviço, por exemplo:
`https://seu-servidor.onrender.com`

No `index.html`, troque:
`const SRV='wss://SEU-SERVIDOR.onrender.com';`

por:
`const SRV='wss://SEU-SERVIDOR.onrender.com';`

Substitua `seu-servidor` pelo nome real do serviço. O endereço WebSocket usa `wss://`, não `https://`.

## Teste
Abrir `https://SEU-SERVIDOR.onrender.com/health` deve mostrar:
`{"status":"ok"}`

Este servidor mantém salas em memória e permite até 2 jogadores por sala. Salas e jogadores são apagados quando todos saem ou o serviço reinicia.
