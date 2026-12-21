const http=require('http'),fs=require('fs'),crypto=require('crypto');
const SENHA=process.env.ADM_SENHA,P={},DB='dados.json';
try{Object.assign(P,JSON.parse(fs.readFileSync(DB)))}catch(e){}
const save=()=>fs.writeFile(DB,JSON.stringify(P),()=>{});
const FILES={'/':['index.html','text/html'],'/admin':['admin.html','text/html'],'/banner.jpg':['banner.jpg','image/jpeg']};
let erros=0;setInterval(()=>erros=0,60000);
const out=(r,c,o)=>{r.writeHead(c,{'content-type':'application/json'});r.end(JSON.stringify(o))};
const igual=a=>{const h=x=>crypto.createHash('sha256').update(String(x)).digest();return !!SENHA&&crypto.timingSafeEqual(h(a),h(SENHA))};
http.createServer((q,r)=>{
 const u=q.url.split('?')[0];
 if(q.method==='GET'){const f=FILES[u];if(!f)return out(r,404,{});r.writeHead(200,{'content-type':f[1]+';charset=utf-8'});return fs.createReadStream(__dirname+'/'+f[0]).pipe(r)}
 let b='';q.on('data',d=>{b+=d;if(b.length>5000)q.destroy()});
 q.on('end',()=>{let d;try{d=JSON.parse(b)}catch(e){return out(r,400,{})}
  if(u==='/api/ping'){
   if(!/^[a-z0-9]{8,40}$/.test(d.id)||(!P[d.id]&&Object.keys(P).length>=2000))return out(r,400,{});
   const p=P[d.id]=P[d.id]||{cmds:[]};
   p.nome=String(d.nome||'Sem nome').slice(0,20);p.coins=+d.coins||0;p.tk=+d.tk||0;p.visto=Date.now();
   p.cmds=p.cmds.filter(c=>c.n>(+d.ack||0));save();
   return out(r,200,{ban:!!p.ban,rain:!!p.rain,cmds:p.cmds})}
  if(u!=='/api/adm')return out(r,404,{});
  if(erros>10)return out(r,429,{});
  if(!igual(d.senha)){erros++;return out(r,401,{})}
  const alvos=d.id==='*'?Object.keys(P):P[d.id]?[d.id]:[];
  for(const id of alvos){const p=P[id];
   if(d.acao==='ban')p.ban=!p.ban;
   else if(d.acao==='rain')p.rain=!p.rain;
   else if(d.acao==='del')delete P[id];
   else if(['coins','tk','tudo','vf'].includes(d.acao))p.cmds.push({n:Date.now(),a:d.acao,v:Math.trunc(+d.v)||0})}
  if(d.acao)save();
  out(r,200,{lista:Object.entries(P).map(([id,p])=>({id,nome:p.nome,coins:p.coins,ban:!!p.ban,rain:!!p.rain,on:Date.now()-p.visto<20000}))})})
}).listen(process.env.PORT||3000);
