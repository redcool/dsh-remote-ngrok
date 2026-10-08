'use strict';
const test=require('node:test'), assert=require('node:assert/strict'), vm=require('node:vm');
const {EventEmitter}=require('node:events');
const fs=require('node:fs'), path=require('node:path');
const source=fs.readFileSync(path.join(__dirname,'server.js'),'utf8');
test('WebSocket upgrade preserves raw bytes without injecting timer frames',()=>{
  let handler, calls=0, timers=[];
  const socket=new EventEmitter(); socket.writable=true; socket.destroyed=false;
  const output=[]; socket.write=c=>output.push(Buffer.from(c)); socket.destroy=()=>{socket.destroyed=true;}; socket.setKeepAlive=(enabled)=>assert.equal(enabled,true);
  const section=source.slice(source.indexOf("server.on('upgrade'"), source.indexOf('\nloadSessions();'));
  const ctx={server:{on:(event,fn)=>{handler=fn;}},proxy:{ws:()=>{calls++;}},sessionOk:()=>true,clientIp:()=>'',logLine(){},TARGET:'http://unused',Date,Buffer,setInterval:fn=>{timers.push(fn);return 1;},clearInterval(){}};
  vm.runInNewContext(section,ctx);
  handler({headers:{origin:'https://example'},url:'/api/remote.mux'},socket,Buffer.alloc(0));
  for(const tick of timers)tick(); assert.equal(calls,1); assert.equal(output.length,0,'no bytes before upstream 101');
  const frame=Buffer.from([0x81,6,65,66,67,68,69,70]);socket.write(frame.subarray(0,4));for(const tick of timers)tick();socket.write(frame.subarray(4));
  assert.deepEqual(Buffer.concat(output),frame,'no control bytes inserted inside split data frame');
  socket.emit('close');
});
test('iOS Map upsert shim preserves undefined values and lazy callback semantics',()=>{
  const begin=source.indexOf('// ---- Map upsert helpers'), end=source.indexOf('// ---- ES2024 Iterator',begin);
  assert.ok(begin>0&&end>begin);
  const ctx=vm.createContext({});
  vm.runInContext('delete Map.prototype.getOrInsert; delete Map.prototype.getOrInsertComputed;',ctx);
  vm.runInContext(source.slice(begin,end),ctx);
  const result=vm.runInContext('(function(){var m=new Map(),calls=0;m.set("old",undefined);var a=m.getOrInsertComputed("old",function(){calls++;return 2;});var b=m.getOrInsertComputed("new",function(k){calls++;return k;});return [a,b,calls,m.getOrInsert("new",3),m.getOrInsert("x",4)];})()',ctx);
  assert.deepEqual(Array.from(result),[undefined,'new',1,'new',4]);
});
test('request logs retain bundle revision but redact tokens and session queries',()=>{
  const start=source.indexOf('function reqShort(req)'), end=source.indexOf('const server =',start);
  const ctx=vm.createContext({URL});vm.runInContext(source.slice(start,end)+';globalThis.short=reqShort;',ctx);
  assert.equal(ctx.short({method:'GET',url:'/?token=secret'}),'GET /');
  assert.equal(ctx.short({method:'GET',url:'/plugins/??a.js&rev=abcd'}),'GET /plugins/ rev=abcd');
  assert.equal(ctx.short({method:'GET',url:'/api/list?sessionId=private'}),'GET /api/list');
});
