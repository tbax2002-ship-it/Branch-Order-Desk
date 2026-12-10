import http from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID, createHash, timingSafeEqual } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const branches = {
  leeds: ['Paving Traders Leeds','leeds@pavingtraders.co.uk'],
  ellesmereport: ['Paving Traders Ellesmere Port','ellesmereport@pavingtraders.co.uk'],
  sunningdale: ['Paving Traders Sunningdale','sunningdale@pavingtraders.co.uk'],
  horsham: ['Paving Traders Horsham','horsham@pavingtraders.co.uk'],
  manchester: ['Paving ETC Manchester','sales@pavingetc.co.uk'],
  hull: ['East Yorkshire Stone Hull','sales@eastyorkshirestone.com']
};
const team = ['logisticsretail@pavingtraders.co.uk','meher@dnsglobal.co.uk','telma@dnsglobal.co.uk','tushar@dnsglobal.co.uk','anjali@dnsglobal.co.uk'];
const passwords = JSON.parse(process.env.BRANCH_PASSWORDS || '{}');
if (!process.env.RESEND_API_KEY || !process.env.ORDER_FROM ||
    Object.keys(branches).some(k=>typeof passwords[k]!=='string'||passwords[k].length<16) ||
    new Set(Object.keys(branches).map(k=>passwords[k])).size!==6)
  throw Error('Configure the sender, email key and six unique branch passwords (16+ characters).');
const dir = process.env.DATA_DIR || './data';
mkdirSync(dir,{recursive:true});
const db = new DatabaseSync(join(dir,'orders.sqlite'));
db.exec('CREATE TABLE IF NOT EXISTS orders(id TEXT PRIMARY KEY, branch TEXT, payload TEXT, created INTEGER, sent INTEGER DEFAULT 0)');
const html = readFileSync(new URL('./form.html',import.meta.url),'utf8');
const hash = v=>createHash('sha256').update(v).digest();
function authenticate(req) {
  const auth=req.headers.authorization || '';
  if (!auth.startsWith('Basic ')) return;
  const raw=Buffer.from(auth.slice(6),'base64').toString();
  const i=raw.indexOf(':'), k=raw.slice(0,i);
  if (i>0 && Object.hasOwn(branches,k) && timingSafeEqual(hash(raw.slice(i+1)),hash(passwords[k]))) return k;
}
let sending=false;
async function deliver(){
  if(sending) return;
  sending=true;
  try {
    for(const row of db.prepare('SELECT * FROM orders WHERE sent=0 ORDER BY created LIMIT 25').all()){
      const order=JSON.parse(row.payload);
      const [branch,cc]=branches[row.branch];
      const body=['Meher, please Reply all with approval or requested changes. Tushar handles logistics and Anjali coordinates release. Keep the branch copied on updates.',branch,...Object.entries(order).map(([k,v])=>k+': '+(v||'Not supplied'))].join('\n\n');
      const response=await fetch('https://api.resend.com/emails',{method:'POST',headers:{Authorization:'Bearer '+process.env.RESEND_API_KEY,'Content-Type':'application/json','Idempotency-Key':row.id},body:JSON.stringify({from:process.env.ORDER_FROM,to:['tbax2002@gmail.com'],reply_to:'tbax2002@gmail.com',subject:('Order approval | '+branch+' | '+order.Reference).replace(/[\r\n]/g,' '),text:body}),signal:AbortSignal.timeout(10000)});
      if(response.ok) db.prepare('UPDATE orders SET sent=1 WHERE id=?').run(row.id);
      else {console.error('Email delivery pending; provider HTTP',response.status);break;}
    }
  } catch {console.error('Email delivery pending; will retry.');}
  finally {sending=false;}
}
const required=['Reference','Products','Delivery','Customer','Address','Phone','Email','Tail lift','Pump truck'];
const allowed=[...required,'Batch','Preferred delivery','Notes'];
const server=http.createServer(async(req,res)=>{
  res.setHeader('Cache-Control','no-store');
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('Content-Security-Policy',"default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'");
  const finish=(status,msg,type='text/plain; charset=utf-8')=>{res.writeHead(status,{'Content-Type':type});res.end(msg);};
  if(req.url==='/health') return finish(200,'OK');
  const branch=authenticate(req);
  if(!branch){res.setHeader('WWW-Authenticate','Basic realm="Branch order desk", charset="UTF-8"');return finish(401,'Use your branch login.');}
  if(req.method==='GET' && req.url==='/')return finish(200,html.replace('{{branch}}',branches[branch][0]).replace('{{id}}',randomUUID()),'text/html; charset=utf-8');
  if(req.method!=='POST'||req.url!=='/orders')return finish(404,'Page not found.');
  try {
    const origin=req.headers.origin;
    if(!origin || new URL(origin).host!==req.headers.host)return finish(403,'Open the form directly and try again.');
    let body='';
    for await(const chunk of req){body+=chunk.toString('ascii');if(body.length>60000)return finish(413,'Order too large.');}
    const p=new URLSearchParams(body),id=p.get('id')||'';
    const order=Object.fromEntries(allowed.map(k=>[k,(p.get(k)||'').trim()]));
    if(!/^[a-f0-9-]{36}$/.test(id)||required.some(k=>!order[k])||allowed.some(k=>order[k].length>5000)||order.Reference.length>120||
      !['ECO Delivery','Next Day'].includes(order.Delivery)||!['Yes','No'].includes(order['Tail lift'])||!['Yes','No'].includes(order['Pump truck'])||!/^\S+@\S+\.\S+$/.test(order.Email))
      return finish(400,'Check required fields. Go back to correct the order.');
    const payload=JSON.stringify(order);
    db.prepare('INSERT OR IGNORE INTO orders(id,branch,payload,created) VALUES(?,?,?,?)').run(id,branch,payload,Date.now());
    const saved=db.prepare('SELECT branch,payload FROM orders WHERE id=?').get(id);
    if(saved.branch!==branch||saved.payload!==payload)return finish(409,'This form was already submitted. Open a new form for a different order.');
    void deliver();
    return finish(200,'Order recorded for '+branches[branch][0]+'. Reference: '+order.Reference+'. The team and your branch will receive the order by email. Approval follows by Reply all.');
  }catch{ return finish(500,'Could not confirm submission. Retry this same form.');}
});
server.listen(Number(process.env.PORT||8080),'0.0.0.0');
setInterval(deliver,60000).unref();
void deliver();
