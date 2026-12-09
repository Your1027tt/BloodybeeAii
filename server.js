const express=require('express'),Database=require('better-sqlite3'),crypto=require('crypto');
const db=new Database(process.env.DB||'data.db');
db.exec(`create table if not exists users(id integer primary key,email text unique,pw text,cash real default 10000,risk real default 1);
create table if not exists signals(id integer primary key,uid int,ts int,data text);
create table if not exists trades(id integer primary key,uid int,sym text,side text,qty real,entry real,sl real,tp real,status text default 'open',exit real,pnl real,ts int,cts int);`);
const SECRET=process.env.SECRET||crypto.randomBytes(32).toString('hex');
const SYMS=['BTCUSDT','ETHUSDT','SOLUSDT','BNBUSDT','XRPUSDT','DOGEUSDT'],IV=['1m','5m','15m','1h','4h'];
// Market data adapter: swap this block for another provider (stocks, exchanges) later.
const B='https://data-api.binance.vision/api/v3';
const bj=async p=>{const r=await fetch(B+p);if(!r.ok)throw new Error('Market data unavailable ('+r.status+')');return r.json()};
const candles=async(s,i)=>(await bj(`/klines?symbol=${s}&interval=${i}&limit=150`)).map(k=>({t:k[0],o:+k[1],h:+k[2],l:+k[3],c:+k[4],v:+k[5]}));
const price=async s=>+(await bj('/ticker/price?symbol='+s)).price;
const ema=(a,n)=>{const k=2/(n+1);let e=a[0];return a.map(x=>e=x*k+e*(1-k))};
function ind(cs){const c=cs.map(x=>x.c),n=c.length,p=c[n-1],e20=ema(c,20)[n-1],e50=ema(c,50)[n-1];
let g=0,l=0,atr=0;for(let i=n-14;i<n;i++){const d=c[i]-c[i-1];d>0?g+=d:l-=d;atr+=Math.max(cs[i].h-cs[i].l,Math.abs(cs[i].h-c[i-1]),Math.abs(cs[i].l-c[i-1]))}
atr/=14;const rsi=l?100-100/(1+g/l):100,vr=cs[n-1].v/(cs.slice(-21,-1).reduce((a,x)=>a+x.v,0)/20),lo=[],hi=[];
for(let i=3;i<n-3;i++){const w=cs.slice(i-3,i+4);if(cs[i].l===Math.min(...w.map(x=>x.l)))lo.push(cs[i].l);if(cs[i].h===Math.max(...w.map(x=>x.h)))hi.push(cs[i].h)}
const sup=Math.max(...lo.filter(x=>x<p)),res=Math.min(...hi.filter(x=>x>p)),mom=(p/c[n-11]-1)*100,
trend=p>e20&&e20>e50?'up':p<e20&&e20<e50?'down':'sideways',
sc=50+(trend=='up'?20:trend=='down'?-20:0)+Math.max(-20,Math.min(20,mom*5))+(rsi-50)/2.5;
return{price:p,ema20:e20,ema50:e50,rsi,atr,atrPct:atr/p*100,volRatio:vr,support:isFinite(sup)?sup:null,resistance:isFinite(res)?res:null,momentum:mom,trend,sentiment:Math.round(Math.max(0,Math.min(100,sc)))}}
async function ai(system,messages,max=700){const key=process.env.GEMINI_API_KEY||'';const m=process.env.MODEL||'gemini-2.0-flash';
const r=await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent`,{method:'POST',headers:{'x-goog-api-key':key,'content-type':'application/json'},body:JSON.stringify({systemInstruction:{parts:[{text:system}]},contents:messages.map(x=>({role:x.role=='assistant'?'model':'user',parts:[{text:x.content}]})),generationConfig:{maxOutputTokens:max}})});
const j=await r.json();if(!r.ok)throw new Error(j.error?.message||'AI service error');return (j.candidates?.[0]?.content?.parts||[]).map(p=>p.text||'').join('')}
const sign=u=>{const b=Buffer.from(u+'.'+(Date.now()+6048e5)).toString('base64url');return b+'.'+crypto.createHmac('sha256',SECRET).update(b).digest('base64url')};
const verify=t=>{const[b,h]=(t||'').split('.');if(!h||crypto.createHmac('sha256',SECRET).update(b).digest('base64url')!==h)return;const[u,e]=Buffer.from(b,'base64url').toString().split('.');return+e>Date.now()?+u:null};
const hash=(p,s=crypto.randomBytes(16).toString('hex'))=>s+':'+crypto.scryptSync(p,s,32).toString('hex');
const auth=(q,s,n)=>{const u=verify((q.headers.authorization||'').slice(7));if(!u)return s.status(401).json({error:'Please log in'});q.uid=u;n()};
const hits={};const lim=u=>{const n=Date.now(),a=(hits[u]=(hits[u]||[]).filter(t=>n-t<6e4));if(a.length>=15)throw new Error('Too many AI requests. Wait a minute.');a.push(n)};
const chk=b=>{if(!SYMS.includes(b.symbol)||!IV.includes(b.interval))throw new Error('Unsupported market');return b};
const app=express();app.use(express.json({limit:'50kb'}));app.use(express.static('public'));
const W=f=>(q,s)=>f(q,s).catch(e=>s.status(500).json({error:e.message}));
app.post('/api/signup',W(async(q,s)=>{const{email,password}=q.body;if(!/^\S+@\S+\.\S+$/.test(email||'')||(password||'').length<8)return s.status(400).json({error:'Valid email and 8+ character password required'});
try{const r=db.prepare('insert into users(email,pw) values(?,?)').run(email.toLowerCase(),hash(password));s.json({token:sign(r.lastInsertRowid)})}catch{s.status(400).json({error:'Email already registered'})}}));
app.post('/api/login',W(async(q,s)=>{const u=db.prepare('select * from users where email=?').get((q.body.email||'').toLowerCase());
if(!u||hash(q.body.password||'',u.pw.split(':')[0])!==u.pw)return s.status(401).json({error:'Wrong email or password'});s.json({token:sign(u.id)})}));
app.get('/api/tickers',W(async(q,s)=>{const r=await bj('/ticker/24hr?symbols='+encodeURIComponent(JSON.stringify(SYMS)));s.json(r.map(x=>({symbol:x.symbol,price:+x.lastPrice,chg:+x.priceChangePercent,vol:+x.quoteVolume})))}));
app.get('/api/market',W(async(q,s)=>{chk(q.query);const cs=await candles(q.query.symbol,q.query.interval);s.json({candles:cs.slice(-90),ind:ind(cs)})}));
app.post('/api/signal',auth,W(async(q,s)=>{const{symbol,interval}=chk(q.body);lim(q.uid);const cs=await candles(symbol,interval),i=ind(cs);
const t=await ai('You are a cautious crypto technical analyst. Use ONLY the data provided. Reply with JSON only, no markdown: {"action":"BUY|SELL|WAIT","confidence":0-100,"reasoning":"3-4 plain-language sentences on why, and what would invalidate it"}. Prefer WAIT when indicators conflict. Confidence is a rough estimate, not a probability.',[{role:'user',content:JSON.stringify({symbol,interval,...i,last10Closes:cs.slice(-10).map(x=>x.c)})}]);
let j;try{j=JSON.parse(t.replace(/```json|```/g,'').trim())}catch{throw new Error('AI returned an unreadable answer. Try again.')}
const a=['BUY','SELL'].includes(j.action)?j.action:'WAIT',d=a=='BUY'?1:a=='SELL'?-1:0,g={symbol,interval,action:a,price:i.price,confidence:Math.round(j.confidence)||0,reasoning:j.reasoning,ts:Date.now()};
if(d){g.entry=i.price;g.sl=i.price-d*1.5*i.atr;g.tp=i.price+d*3*i.atr;g.rr=2}s.json(g)}));
app.post('/api/chat',auth,W(async(q,s)=>{const{symbol,interval}=chk(q.body);lim(q.uid);const cs=await candles(symbol,interval),i=ind(cs);
const m=(q.body.messages||[]).slice(-10).map(x=>({role:x.role=='assistant'?'assistant':'user',content:String(x.content).slice(0,1500)}));
s.json({reply:await ai(`You are a trading assistant inside a paper-trading terminal. Explain in simple language, concise. Base market claims ONLY on this live data for ${symbol} ${interval}: ${JSON.stringify({...i,last20Closes:cs.slice(-20).map(x=>x.c)})}. Never promise outcomes; say when a call is uncertain. Short-term price moves cannot be predicted reliably, so frame answers as scenarios and risk. Not financial advice.`,m,600)})}));
app.post('/api/signals',auth,(q,s)=>{db.prepare('insert into signals(uid,ts,data) values(?,?,?)').run(q.uid,Date.now(),JSON.stringify(q.body));s.json({ok:1})});
app.get('/api/signals',auth,(q,s)=>s.json(db.prepare('select data from signals where uid=? order by id desc limit 30').all(q.uid).map(r=>JSON.parse(r.data))));
async function sweep(uid){const o=db.prepare("select * from trades where uid=? and status='open'").all(uid),px={};
for(const t of o){px[t.sym]??=await price(t.sym);const p=px[t.sym],d=t.side=='buy'?1:-1,hit=d*(p-t.sl)<=0?t.sl:d*(p-t.tp)>=0?t.tp:null;
if(hit!==null){const pnl=(hit-t.entry)*d*t.qty;db.prepare("update trades set status='closed',exit=?,pnl=?,cts=? where id=?").run(hit,pnl,Date.now(),t.id);db.prepare('update users set cash=cash+? where id=?').run(t.qty*t.entry+pnl,uid)}}
const u=db.prepare('select cash,risk from users where id=?').get(uid),open=db.prepare("select * from trades where uid=? and status='open'").all(uid).map(t=>({...t,px:px[t.sym]}));
const eq=u.cash+open.reduce((a,t)=>a+t.qty*t.entry+(t.px-t.entry)*(t.side=='buy'?1:-1)*t.qty,0);
return{cash:u.cash,risk:u.risk,equity:eq,open,closed:db.prepare("select * from trades where uid=? and status='closed' order by cts desc limit 30").all(uid)}}
app.get('/api/paper',auth,W(async(q,s)=>s.json(await sweep(q.uid))));
app.post('/api/paper/order',auth,W(async(q,s)=>{const{symbol,side,sl,tp}=q.body;if(!SYMS.includes(symbol)||!['buy','sell'].includes(side))throw new Error('Invalid order');
const p=await price(symbol),d=side=='buy'?1:-1;if(!(d*(p-sl)>0&&d*(tp-p)>0))throw new Error('Stop loss and take profit are on the wrong side of the price');
const u=db.prepare('select * from users where id=?').get(q.uid),eq=(await sweep(q.uid)).equity;let qty=eq*u.risk/100/Math.abs(p-sl);qty=Math.min(qty,u.cash/p);
if(qty*p<10)throw new Error('Not enough simulated cash for this order');
db.prepare('update users set cash=cash-? where id=?').run(qty*p,q.uid);db.prepare('insert into trades(uid,sym,side,qty,entry,sl,tp,ts) values(?,?,?,?,?,?,?,?)').run(q.uid,symbol,side,qty,p,sl,tp,Date.now());s.json(await sweep(q.uid))}));
app.post('/api/paper/close',auth,W(async(q,s)=>{const t=db.prepare("select * from trades where id=? and uid=? and status='open'").get(q.body.id,q.uid);if(!t)throw new Error('Position not found');
const p=await price(t.sym),pnl=(p-t.entry)*(t.side=='buy'?1:-1)*t.qty;db.prepare("update trades set status='closed',exit=?,pnl=?,cts=? where id=?").run(p,pnl,Date.now(),t.id);db.prepare('update users set cash=cash+? where id=?').run(t.qty*t.entry+pnl,q.uid);s.json(await sweep(q.uid))}));
app.post('/api/settings',auth,(q,s)=>{const r=Math.max(.1,Math.min(5,+q.body.risk||1));db.prepare('update users set risk=? where id=?').run(r,q.uid);s.json({risk:r})});
app.post('/api/paper/reset',auth,(q,s)=>{db.prepare('delete from trades where uid=?').run(q.uid);db.prepare('update users set cash=10000 where id=?').run(q.uid);s.json({ok:1})});
app.listen(process.env.PORT||3000,()=>console.log('Running on port '+(process.env.PORT||3000)));
