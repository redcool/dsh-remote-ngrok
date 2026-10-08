'use strict';
// Pure in-memory regression: no ports, credentials, token files or running service changes.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const zlib = require('node:zlib');
const { Readable, Writable } = require('node:stream');
const { once } = require('node:events');
const source = fs.readFileSync(require('node:path').join(__dirname, 'server.js'), 'utf8');
const section = source.slice(source.indexOf('// ---------- 功能 8：保守'), source.indexOf('// 拦截响应做 polyfill 注入'));
assert.ok(section.length > 100, 'compression implementation located');
function fixture() {
  const context = vm.createContext({ URL, Buffer, zlib, TARGET: 'http://test.invalid', brCache: new Map(), logLine() {} });
  vm.runInContext(section + '\nglobalThis.api = { wantsBrotli, serveBrotli, brKey, brInflight };', context);
  return { ...context.api, cache: context.brCache };
}
function req(extra = {}) { return {method:'GET',url:'/plugins/??a.js,b.js&rev=abcdef123',headers:{host:'remote.example'},_clientAE:'gzip, br',...extra}; }
function upstream(headers = {}, statusCode = 200) { return { statusCode, headers:{'content-type':'text/javascript; charset=utf-8','content-length':'40000','cache-control':'public, max-age=3600, immutable',...headers} }; }
async function serve(f, request, body, headers = {}) {
  const up = Readable.from([body.subarray(0,17), body.subarray(17)]);
  Object.assign(up, upstream({'content-length': String(body.length),...headers}));
  const chunks = [];
  const out = new Writable({write(c,e,cb){ chunks.push(Buffer.from(c)); cb(); }});
  out.writeHead = function(status,h) { this.statusCode = status; this.headers = h; };
  const done = once(out,'finish');
  f.serveBrotli(up,request,out);
  await done;
  return {status:out.statusCode,headers:out.headers,body:Buffer.concat(chunks)};
}
async function warmed(f) {
  const deadline = Date.now()+3000;
  while (f.brInflight.size) { assert.ok(Date.now()<deadline, 'compression settled'); await new Promise(r=>setTimeout(r,5)); }
}
test('only eligible versioned static GET 200 accepts Brotli', () => {
  const f=fixture(); assert.equal(f.wantsBrotli(upstream(),req()),true);
  assert.equal(f.wantsBrotli(upstream(),req({url:'/assets/vendor-AbCd1234.js'})),true);
  for(const code of [204,206,304,401,403,404,500]) assert.equal(f.wantsBrotli(upstream({},code),req()),false);
  for(const method of ['POST','HEAD']) assert.equal(f.wantsBrotli(upstream(),req({method})),false);
  for(const ae of ['gzip','br;q=0','gzip, br;q=0.0','zebra']) assert.equal(f.wantsBrotli(upstream(),req({_clientAE:ae})),false);
});
test('dynamic, private, range and compressed responses bypass unchanged', () => {
  const f=fixture();
  for(const url of ['/api/history','/plugins/??a.js','/assets/unversioned.js']) assert.equal(f.wantsBrotli(upstream(),req({url})),false);
  for(const headers of [{'content-type':'application/json'},{'content-type':'text/event-stream'},{'content-encoding':'br'},{'vary':'Cookie'},{'set-cookie':['session=x']},{'cache-control':'private'},{'cache-control':'no-store'},{'cache-control':'no-transform'},{'content-range':'bytes 0-99/200'}]) assert.equal(f.wantsBrotli(upstream(headers),req()),false);
  assert.equal(f.wantsBrotli(upstream({'content-encoding':'gzip'}),req()),true);
  assert.equal(f.wantsBrotli(upstream(),req({headers:{range:'bytes=0-99'}})),false);
});
test('cold response preserves status MIME body and upstream cache policy',async()=>{
  const f=fixture(), body=Buffer.from('const test = 1;\n'.repeat(3000));
  const out=await serve(f,req(),body,{'cache-control':undefined});
  assert.equal(out.status,200); assert.match(out.headers['content-type'],/javascript/);
  assert.equal(out.headers['content-encoding'],undefined); assert.equal(out.headers['cache-control'],undefined);
  assert.equal(out.headers.vary,'Accept-Encoding'); assert.deepEqual(out.body,body);
  await warmed(f);
});
test('warm response has valid Brotli and strips original representation validators',async()=>{
  const f=fixture(), body=Buffer.from('window.test = 42;\n'.repeat(3000));
  await serve(f,req(),body); await warmed(f);
  const out=await serve(f,req(),body,{etag:'"identity-etag"','content-md5':'old'});
  assert.equal(out.headers['content-encoding'],'br'); assert.equal(Number(out.headers['content-length']),out.body.length);
  assert.equal(out.headers.etag,undefined); assert.equal(out.headers['content-md5'],undefined);
  assert.deepEqual(zlib.brotliDecompressSync(out.body),body);
});
test('gzip upstream transcodes to valid Brotli',async()=>{
  const f=fixture(), plain=Buffer.from('window.hmr = true;\n'.repeat(3000)), gzip=zlib.gzipSync(plain);
  const out=await serve(f,req(),gzip,{'content-encoding':'gzip'});
  assert.equal(out.status,200); assert.equal(out.headers['content-encoding'],'br');
  assert.deepEqual(zlib.brotliDecompressSync(out.body),plain);
});
test('invalid compressed body falls back byte-for-byte without cache',async()=>{
  const f=fixture(), body=Buffer.alloc(40000,65);
  const out=await serve(f,req(),body,{'content-encoding':'gzip'});
  assert.equal(out.headers['content-encoding'],'gzip'); assert.deepEqual(out.body,body);
  assert.equal(f.cache.size,0); assert.equal(f.brInflight.size,0);
});
test('oversized gzip wire stream falls back without truncating any bytes',async()=>{
  const f=fixture(), body=Buffer.alloc(25*1024*1024,65);
  const out=await serve(f,req(),body,{'content-encoding':'gzip','content-length':undefined});
  assert.equal(out.headers['content-encoding'],'gzip'); assert.deepEqual(out.body,body);
  assert.equal(f.cache.size,0); assert.equal(f.brInflight.size,0);
});
test('oversized inflated payload safely falls back to original gzip',async()=>{
  const f=fixture(), body=zlib.gzipSync(Buffer.alloc(25*1024*1024,65));
  const out=await serve(f,req(),body,{'content-encoding':'gzip'});
  assert.equal(out.headers['content-encoding'],'gzip'); assert.deepEqual(out.body,body);
  assert.equal(f.cache.size,0); assert.equal(f.brInflight.size,0);
});
test('busy compression slot passes original gzip without collecting',async()=>{
  const f=fixture(), r=req(), body=zlib.gzipSync(Buffer.alloc(40000,65));
  f.brInflight.add(f.brKey(r));
  const out=await serve(f,r,body,{'content-encoding':'gzip'});
  assert.equal(out.headers['content-encoding'],'gzip'); assert.deepEqual(out.body,body);
  assert.equal(f.brInflight.size,1); f.brInflight.clear();
});
test('cache authority and revision do not collide',async()=>{
  const f=fixture(), a=req(), b=req({headers:{host:'other.example'}}), c=req({url:'/plugins/??a.js,b.js&rev=next'});
  assert.notEqual(f.brKey(a),f.brKey(b)); assert.notEqual(f.brKey(a),f.brKey(c));
  const body=Buffer.alloc(40000,65); await serve(f,a,body); await warmed(f);
  const out=await serve(f,b,Buffer.alloc(40000,66)); assert.equal(out.headers['content-encoding'],undefined); assert.equal(out.body[0],66); await warmed(f);
});
test('unknown length oversized streams are forwarded but never cached',async()=>{
  const f=fixture(), body=Buffer.alloc(25*1024*1024,65);
  const out=await serve(f,req(),body,{'content-length':undefined});
  assert.equal(out.body.length,body.length); await warmed(f); assert.equal(f.cache.size,0); assert.equal(f.brInflight.size,0);
});
