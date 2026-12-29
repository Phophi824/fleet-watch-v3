const http=require('node:http'),fs=require('node:fs'),crypto=require('node:crypto'),{DatabaseSync}=require('node:sqlite');
const db=new DatabaseSync(process.env.DB||'fleet.db');
db.exec(`CREATE TABLE IF NOT EXISTS users(name TEXT PRIMARY KEY,salt TEXT,hash TEXT,role TEXT,truck TEXT);
CREATE TABLE IF NOT EXISTS trucks(id TEXT PRIMARY KEY,plate TEXT,brand TEXT,company TEXT,goods TEXT,origin TEXT,destination TEXT,driver TEXT,lat REAL,lng REAL,photo TEXT);
CREATE TABLE IF NOT EXISTS alerts(id INTEGER PRIMARY KEY,truck TEXT,type TEXT,status TEXT DEFAULT 'open',at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS dash(id INTEGER PRIMARY KEY,v TEXT);
CREATE TABLE IF NOT EXISTS events(id INTEGER PRIMARY KEY,truck TEXT,who TEXT,what TEXT,at TEXT DEFAULT CURRENT_TIMESTAMP)`);
const one=(q,...a)=>db.prepare(q).get(...a),all=(q,...a)=>db.prepare(q).all(...a),run=(q,...a)=>db.prepare(q).run(...a);
const hash=(p,s)=>crypto.scryptSync(p,s,32).toString('hex');
if(!one('SELECT 1 FROM users')){
  run("INSERT INTO trucks(id,plate,brand,company,goods,origin,destination,lat,lng) VALUES('TRK-001','DEMO 001 L','Scania R460','Sample Freight','Fresh produce','Polokwane','Louis Trichardt',-23.9,29.45)");
  for(const [name,role,truck] of [['control','control',null],['driver1','driver','TRK-001']]){
    const pw=crypto.randomBytes(6).toString('hex'),salt=crypto.randomBytes(16).toString('hex');
    run('INSERT INTO users VALUES(?,?,?,?,?)',name,salt,hash(pw,salt),role,truck);
    console.log(`Created ${role} login: ${name} / ${pw}  (shown once, save it)`);
  }
}
// Destination of the sample truck (Louis Trichardt)
const DEST=[-23.044,29.903],cache=new Map();
const get=async u=>{const r=await fetch(u,{signal:AbortSignal.timeout(8000)});if(!r.ok)throw Error(r.status);return r.json()};
const sky=c=>c>=95?'Thunderstorm':c>=80?'Rain showers':c>=71&&c<=77?'Snow':c>=51?'Rain':c>=45?'Fog':c>=1?'Cloudy':'Clear';
const KIND={1:'Accident',2:'Fog',3:'Dangerous conditions',4:'Rain',5:'Ice',6:'Traffic jam',7:'Lane closed',8:'Road closed',9:'Road works',10:'Strong wind',11:'Flooding',14:'Broken-down vehicle'};
async function conditions(t){
  const key=`${t.lat.toFixed(2)},${t.lng.toFixed(2)}`,hit=cache.get(key);
  if(hit&&Date.now()-hit.at<3e5)return hit.data;
  const data={route:null,weather:null,traffic:null};
  try{const r=(await get(`https://router.project-osrm.org/route/v1/driving/${t.lng},${t.lat};${DEST[1]},${DEST[0]}?overview=full&geometries=geojson`)).routes[0];
    data.route={km:Math.round(r.distance/1000),mins:Math.round(r.duration/60),line:r.geometry.coordinates.map(([x,y])=>[y,x])}}catch{}
  const line=data.route?.line||[[t.lat,t.lng],DEST],at=f=>line[Math.round(f*(line.length-1))];
  try{const pts=[[t.lat,t.lng],data.route?at(.5):[(t.lat+DEST[0])/2,(t.lng+DEST[1])/2],DEST];
    const w=await get(`https://api.open-meteo.com/v1/forecast?latitude=${pts.map(p=>p[0])}&longitude=${pts.map(p=>p[1])}&current=temperature_2m,weather_code,wind_gusts_10m,visibility`);
    data.weather=w.map(({current:c},i)=>({place:['At the truck','Midway','Destination'][i],sky:sky(c.weather_code),temp:c.temperature_2m,gusts:c.wind_gusts_10m,bad:c.weather_code>=45&&c.weather_code!==51||c.wind_gusts_10m>=60||c.visibility<1000}))}catch{}
  if(process.env.TOMTOM_KEY&&data.route)try{
    const fields='{incidents{geometry{type,coordinates},properties{id,iconCategory,from,to,delay,events{description}}}}',found=new Map();
    // Check boxes along the route, then keep only incidents within about 1 km of it
    const n=Math.min(12,Math.ceil(data.route.km/35)+1);
    await Promise.all(Array.from({length:n},async(_,i)=>{const [y,x]=at(i/(n-1||1));
      const j=await get(`https://api.tomtom.com/traffic/services/5/incidentDetails?key=${process.env.TOMTOM_KEY}&bbox=${x-.2},${y-.2},${x+.2},${y+.2}&fields=${encodeURIComponent(fields)}&language=en-GB&timeValidityFilter=present`);
      for(const {geometry:g,properties:p} of j.incidents){const c=g.type==='Point'?[g.coordinates]:g.coordinates;
        if(c.some(([a,b])=>line.some(q=>Math.abs(q[0]-b)<.01&&Math.abs(q[1]-a)<.01)))found.set(p.id,{kind:KIND[p.iconCategory]||'Other incident',text:p.events?.[0]?.description||'',from:p.from,to:p.to,mins:Math.round((p.delay||0)/60)})}}));
    data.traffic=[...found.values()]}catch{}
  cache.set(key,{at:Date.now(),data});return data;
}
const sessions=new Map(),fails=new Map();
const log=(truck,who,what)=>run('INSERT INTO events(truck,who,what) VALUES(?,?,?)',truck,who,what);
const alert=(truck,type)=>{if(!one("SELECT 1 FROM alerts WHERE truck=? AND type=? AND status='open'",truck,type)){run('INSERT INTO alerts(truck,type) VALUES(?,?)',truck,type);log(truck,'system',type)}};
const body=req=>new Promise((ok,no)=>{let d='';req.on('data',c=>{d+=c;if(d.length>3e5){no(413);req.destroy()}});req.on('end',()=>{try{ok(JSON.parse(d||'{}'))}catch{no(400)}})});

async function api(req,res,path){
  const send=(code,data,h={})=>{res.writeHead(code,{'Content-Type':'application/json',...h});res.end(JSON.stringify(data))};
  const b=req.method==='POST'?await body(req):{};
  if(req.method==='POST'&&!/^application\/json/.test(req.headers['content-type']||''))return send(415,{error:'JSON only'});
  if(path==='/api/register'){
    const name=String(b.name||'').trim(),pw=String(b.password||'');
    if(!/^[A-Za-z0-9_]{3,20}$/.test(name))return send(400,{error:'Name: 3 to 20 letters, numbers or _ (no spaces)'});
    if(pw.length<8||pw.length>100)return send(400,{error:'Password must be 8 to 100 characters'});
    if(one('SELECT 1 FROM users WHERE lower(name)=lower(?)',name))return send(409,{error:'That name is taken'});
    if(one("SELECT count(*) n FROM users WHERE role='pending'").n>=20)return send(429,{error:'Too many accounts waiting for approval'});
    const salt=crypto.randomBytes(16).toString('hex');
    run("INSERT INTO users VALUES(?,?,?,'pending',NULL)",name,salt,hash(pw,salt));
    return send(200,{ok:true});
  }
  if(path==='/api/login'){
    const ip=req.socket.remoteAddress,f=fails.get(ip)||{n:0,t:Date.now()};
    if(Date.now()-f.t>6e5){f.n=0;f.t=Date.now()}
    if(f.n>=5)return send(429,{error:'Too many attempts. Wait 10 minutes.'});
    const u=one('SELECT * FROM users WHERE name=?',String(b.name));
    if(!u||hash(String(b.password),u.salt)!==u.hash){f.n++;fails.set(ip,f);return send(401,{error:'Wrong name or password'})}
    if(u.role==='pending')return send(403,{error:'Your account is waiting for control room approval'});
    const id=crypto.randomBytes(32).toString('hex');sessions.set(id,{name:u.name,role:u.role,truck:u.truck,exp:Date.now()+288e5});
    return send(200,{role:u.role},{'Set-Cookie':`sid=${id}; HttpOnly; SameSite=Strict; Path=/; Max-Age=28800`});
  }
  const me=sessions.get(/sid=([a-f0-9]+)/.exec(req.headers.cookie||'')?.[1]);
  if(!me||me.exp<Date.now())return send(401,{error:'Please log in'});
  if(path==='/api/state'){
    const mine=me.role==='driver';
    return send(200,{me,pending:mine?[]:all("SELECT name FROM users WHERE role='pending'"),trucks:mine?all('SELECT * FROM trucks WHERE id=?',me.truck):all('SELECT * FROM trucks'),
      alerts:mine?[]:all("SELECT * FROM alerts WHERE status='open' ORDER BY id DESC"),events:mine?[]:all('SELECT * FROM events ORDER BY id DESC LIMIT 30')});
  }
  if(path==='/api/logout'){sessions.delete(/sid=([a-f0-9]+)/.exec(req.headers.cookie)[1]);return send(200,{ok:true})}
  if(path==='/api/dash'&&me.role==='control'){run('INSERT OR REPLACE INTO dash VALUES(1,?)',typeof b.v==='string'?b.v:null);return send(200,{ok:true})}
  if(path==='/api/conditions')return send(200,{...await conditions(one("SELECT * FROM trucks WHERE id='TRK-001'")),hasKey:!!process.env.TOMTOM_KEY});
  if(me.role==='driver'){
    const t=one('SELECT * FROM trucks WHERE id=?',me.truck);
    if(path==='/api/clock'){const d=b.on?me.name:null;if(d!==t.driver){run('UPDATE trucks SET driver=? WHERE id=?',d,t.id);log(t.id,me.name,b.on?'clocked in':'clocked out')}}
    else if(path==='/api/panic')alert(t.id,'PANIC button pressed');
    else if(path==='/api/gps'){
      const {lat,lng}=b;if(!(Math.abs(lat)<=90&&Math.abs(lng)<=180))return send(400,{error:'Bad position'});
      // 0.001 degrees is roughly 100 m, enough to ignore normal GPS drift
      if(!t.driver&&Math.hypot(lat-t.lat,lng-t.lng)>0.001)alert(t.id,'Moved without driver sign-in');
      run('UPDATE trucks SET lat=?,lng=? WHERE id=?',lat,lng,t.id);
    }
    else if(path==='/api/photo'&&/^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(b.photo))run('UPDATE trucks SET photo=? WHERE id=?',b.photo,t.id);
    else return send(404,{error:'Not found'});
    return send(200,{ok:true});
  }
  if(path==='/api/approve'){
    run("UPDATE users SET role='driver',truck='TRK-001' WHERE name=? AND role='pending'",String(b.name));log('TRK-001',me.name,'approved driver '+String(b.name));
    return send(200,{ok:true});
  }
  if(path==='/api/respond'){
    const a=one('SELECT * FROM alerts WHERE id=?',Number(b.id));if(!a)return send(404,{error:'No such alert'});
    const status=b.fault?'fault':'help sent';run('UPDATE alerts SET status=? WHERE id=?',status,a.id);log(a.truck,me.name,`${a.type}: ${status}`);
    return send(200,{ok:true});
  }
  send(404,{error:'Not found'});
}
http.createServer((req,res)=>{
  const path=req.url.split('?')[0];
  if(path.startsWith('/api/'))return api(req,res,path).catch(e=>{res.statusCode=typeof e==='number'?e:500;res.end()});
  const html={'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'};
  if(path==='/dashboard'){
    const me=sessions.get(/sid=([a-f0-9]+)/.exec(req.headers.cookie||'')?.[1]);
    if(!me||me.exp<Date.now()||me.role!=='control'){res.writeHead(302,{Location:'/'});return res.end()}
    const saved=JSON.stringify(one('SELECT v FROM dash')?.v??null).replace(/</g,'\\u003c');
    res.writeHead(200,html);return res.end(fs.readFileSync(__dirname+'/public/dashboard.html','utf8').replace('<script>',()=>`<script>window.SAVED=${saved}</script><script>`));
  }
  res.writeHead(200,html);res.end(fs.readFileSync(__dirname+'/public/index.html'));
}).listen(process.env.PORT||3000,()=>console.log('Fleet Watch on http://localhost:'+(process.env.PORT||3000)));