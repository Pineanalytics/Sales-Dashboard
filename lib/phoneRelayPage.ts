// The phone app: one self-contained page (no framework, no build step, nothing external),
// served at /phone and installable on Android via "Add to Home screen" (or wrapped as a TWA).
// Written as a String.raw template so backslashes in the page's regexes survive; the embedded
// script therefore must not contain backticks or "${".
//
// Pairing: a one-time link generated on the PC (scripts\Show-Phone-Link.ps1):
//   https://<host>/phone#k=<phone key>&f=<fingerprint of the PC's public key>
// The fragment never leaves the phone. Opening the link pairs it; so does pasting the link into
// the app's own "Pair this phone" box (needed when the app keeps its own storage, e.g. a wrapper
// that doesn't share the browser's - it would otherwise start unpaired with no way to sign in).
// Once paired the page (a) authenticates to the relay with k and (b) refuses to encrypt a
// password/MFA code to any public key whose SHA-256 fingerprint isn't f - so a tampered relay
// can't substitute its own key and read the credentials.
//
// Sign-in only works through the automation process (it owns the browser session), so when that
// isn't running the page says why and offers the recovery that fits - Start, or Cancel a stuck
// backfill/login script - instead of just leaving the sign-in box missing.
export const PHONE_PAGE = String.raw`<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="theme-color" content="#2563eb"><link rel="manifest" href="/phone/manifest">
<link rel="icon" href="/phone-icon-192.png"><link rel="apple-touch-icon" href="/phone-icon-192.png">
<title>Reports Control</title>
<style>
:root{color-scheme:light dark;--bg:#f4f5f7;--card:#fff;--line:#e1e4ea;--text:#1c2330;--mute:#6b7280;--accent:#2563eb}
@media(prefers-color-scheme:dark){:root{--bg:#0f1218;--card:#181c25;--line:#2a3040;--text:#e6e9ef;--mute:#98a1b3}}
*{box-sizing:border-box}body{margin:0;padding:16px 16px 40px;background:var(--bg);color:var(--text);font:16px/1.45 -apple-system,Segoe UI,Roboto,sans-serif}
main{max-width:460px;margin:0 auto}h1{font-size:19px;margin:4px 0 12px}h2{font-size:13px;letter-spacing:.04em;text-transform:uppercase;color:var(--mute);margin:0 0 10px}
.card{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:16px;margin-bottom:12px}
.row{display:flex;gap:8px;align-items:center;flex-wrap:wrap}.chip{padding:4px 12px;border-radius:99px;font-size:13px;font-weight:600;background:#e5e7eb;color:#4b5563}
.ok{background:#dcfce7;color:#15803d}.warn{background:#fef3c7;color:#b45309}.bad{background:#fee2e2;color:#b91c1c}
input{width:100%;padding:13px;font-size:18px;border:1px solid var(--line);border-radius:10px;margin:8px 0 10px;background:var(--card);color:var(--text)}
button{padding:13px 16px;font-size:16px;font-weight:600;border:0;border-radius:10px;background:var(--accent);color:#fff;flex:1;min-width:120px}
button.alt{background:transparent;color:var(--text);border:1px solid var(--line)}button:disabled{opacity:.45}
button.link{background:none;border:0;color:var(--mute);text-decoration:underline;font-size:13px;font-weight:400;min-width:0;flex:none;padding:6px}
.mute{color:var(--mute);font-size:14px}.msg{color:#b45309;min-height:1.3em;margin:6px 2px}ul{list-style:none;margin:0;padding:0}li{padding:7px 0;border-top:1px solid var(--line);font-size:14px}li:first-child{border-top:0}
</style></head><body><main>
<h1>Reports Control</h1>
<div class="card" id="pairCard" hidden><h2>Pair this phone</h2>
<p class="mute">Paste the setup link here. On the PC, run <b>Show-Phone-Link.ps1</b> (in the scripts folder) and send yourself the link it prints.</p>
<input id="pairIn" type="text" placeholder="https://.../phone#k=...&amp;f=..." autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false">
<div class="row"><button id="pairGo">Pair</button></div></div>
<div class="card" id="statusCard" hidden><div class="row"><span id="pcChip" class="chip">Checking...</span><span id="stChip" class="chip" hidden></span></div><p id="stDetail" class="mute"></p><p id="warn" class="msg" style="color:#b91c1c"></p></div>
<div class="card" id="recCard" hidden><h2>Automation is not running</h2><p id="recWhy" class="mute"></p>
<div class="row"><button id="recStart" data-a="start" hidden>Start automation</button><button id="recCancel" data-a="cancel" class="alt" hidden>Cancel stuck task</button></div>
<p class="mute" style="margin-bottom:0">The sign-in box appears here as soon as it is running.</p></div>
<div class="card" id="pwCard" hidden><h2>Sign in</h2><label for="pw" class="mute">Password</label>
<input id="pw" type="password" autocomplete="current-password" autocapitalize="off" autocorrect="off"><p id="pwMsg" class="msg"></p><div class="row"><button id="pwGo">Sign in</button></div></div>
<div class="card" id="mfaCard" hidden><h2>MFA code</h2><label for="code" class="mute">6-digit code from your email</label>
<input id="code" inputmode="numeric" pattern="[0-9]*" maxlength="6" autocomplete="one-time-code"><p id="mfaMsg" class="msg"></p><div class="row"><button id="mfaGo">Confirm code</button></div></div>
<div class="card" id="actCard" hidden><h2>Actions</h2><div class="row"><button class="alt" data-a="start">Start</button><button class="alt" data-a="stop">Stop</button><button class="alt" data-a="push-uploads">Push uploads</button></div>
<p class="mute" style="margin:14px 0 4px">Backfill a date (both reports)</p><div class="row"><input id="bfDate" type="date" style="flex:1;margin:0"><button id="bfGo" style="flex:0 0 auto">Run</button></div><p id="bfHint" class="mute" style="margin:8px 0 0"></p></div>
<div class="card" id="srvCard" hidden><h2>Server (PINEFROSTSERVER)</h2><div class="row"><span id="srvChip" class="chip">Server offline</span></div><p id="srvDetail" class="mute" style="white-space:pre-line"></p>
<div class="row"><button class="alt" data-s="server-pull">Pull now</button><button class="alt" data-s="server-halt">Halt</button><button class="alt" data-s="server-resume">Resume</button></div>
<p class="mute" style="margin:14px 0 4px">Pull a specific date</p><div class="row"><input id="srvDate" type="date" style="flex:1;margin:0"><button id="srvGo" style="flex:0 0 auto">Run</button></div>
<label class="mute" style="display:flex;align-items:center;gap:8px;margin-top:10px"><input id="srvReplace" type="checkbox" style="width:auto;margin:0"> Replace the existing file for that date</label></div>
<p id="msg" class="msg"></p>
<div class="card" id="resCard" hidden><h2>Recent</h2><ul id="results"></ul></div>
<div class="row" style="justify-content:center"><span id="upd" class="mute"></span><button id="forget" class="link" hidden>Forget this phone</button></div>
</main><script>
var LS=window.localStorage,KEY='pr.k',FP='pr.f';
function $(i){return document.getElementById(i)}
function show(i,on){$(i).hidden=!on}
function pairFrom(text){var m=String(text||'').match(/[#&?]k=([A-Za-z0-9]+)&f=([A-Fa-f0-9]+)/);if(!m)return false;LS.setItem(KEY,m[1]);LS.setItem(FP,m[2].toLowerCase());return true}
(function(){if(location.hash&&pairFrom(location.hash))history.replaceState(null,'',location.pathname)})();
function b64ToBytes(b){var s=atob(b),a=new Uint8Array(s.length);for(var i=0;i<s.length;i++)a[i]=s.charCodeAt(i);return a}
function bytesToB64(a){var s='';for(var i=0;i<a.length;i++)s+=String.fromCharCode(a[i]);return btoa(s)}
function hex(buf){return Array.prototype.map.call(new Uint8Array(buf),function(x){return ('0'+x.toString(16)).slice(-2)}).join('')}
function api(path,opts){opts=opts||{};opts.headers=Object.assign({'Content-Type':'application/json','x-phone-relay-key':LS.getItem(KEY)||''},opts.headers||{});
  return fetch(path,opts).then(function(r){return r.json().then(function(j){j._http=r.status;return j})})}
var view=null,pinnedOk=false;
async function checkPin(spki){if(!spki)return false;var fp=hex(await crypto.subtle.digest('SHA-256',b64ToBytes(spki)));return fp===LS.getItem(FP)}
async function encryptFor(spki,type,value){
  var key=await crypto.subtle.importKey('spki',b64ToBytes(spki),{name:'RSA-OAEP',hash:'SHA-256'},false,['encrypt']);
  var n=hex(crypto.getRandomValues(new Uint8Array(12)).buffer);
  var data=new TextEncoder().encode(JSON.stringify({t:type,v:value,ts:Date.now(),n:n}));
  return bytesToB64(new Uint8Array(await crypto.subtle.encrypt({name:'RSA-OAEP'},key,data)))}
function chip(el,text,cls){el.textContent=text;el.className='chip '+(cls||'')}
function say(t){$('msg').textContent=t||''}
function showPairing(note){['statusCard','recCard','pwCard','mfaCard','actCard','srvCard','resCard','forget'].forEach(function(i){show(i,false)});show('pairCard',true);say(note||'')}
async function render(v){
  view=v;var auto=v.agents.automation,panel=v.agents.panel,srv=v.agents.server;
  var st=auto.status||{},ps=panel.status||{},ss=srv.status||{},autoUp=auto.online,panelUp=panel.online;
  pinnedOk=await checkPin(v.publicKey);
  show('pairCard',false);show('statusCard',true);show('actCard',true);show('srvCard',true);show('forget',true);
  chip($('pcChip'),autoUp?'Automation online':(panelUp?'Automation not running':'PC not reporting'),autoUp?'ok':(panelUp?'warn':'bad'));
  var stage=autoUp?st.stage:null,map={'logged-in':['Logged in','ok'],'need-password':['Login needed','warn'],'need-mfa':['Code needed','warn'],'working':['Working...','warn']};
  var m=map[stage]||(panelUp&&ps.automationStatus==='AUTHENTICATION_REQUIRED'?['Login needed','warn']:null);
  if(m){chip($('stChip'),m[0],m[1]);show('stChip',true)}else show('stChip',false);
  var newest=0;if(st.lastRun)Object.keys(st.lastRun).forEach(function(k){if(k.indexOf('document-listing-today')===0){var t=Date.parse(st.lastRun[k]);if(t>newest)newest=t}});
  $('stDetail').textContent=autoUp?(st.busy?'Running: '+st.busy:(newest?'Last today-report: '+new Date(newest).toLocaleString():'')):'';
  $('warn').textContent=(v.publicKey&&!pinnedOk)?'Security check failed: the PC key does not match the one pinned on this phone. Do not sign in. Pair again with a fresh setup link from the PC.':'';
  show('recCard',!autoUp);
  if(!autoUp){var why,cancel=false;
    if(!panelUp)why='The PC is not reporting. Check that it is switched on and that the Control Panel (tray icon) is running.';
    else if(ps.blocker){why='A "'+ps.blocker+'" task is holding the browser and has stopped the automation. If it is stuck waiting for a login, cancel it.';cancel=true}
    else if(ps.stopped)why='It was stopped on purpose, so it will not restart by itself.';
    else why='The PC restarts it automatically within a minute. You can also start it now.'+(ps.watchdog?' ('+ps.watchdog+')':'');
    $('recWhy').textContent=why;show('recStart',panelUp&&!ps.blocker);show('recCancel',cancel)}
  show('pwCard',stage==='need-password');show('mfaCard',stage==='need-mfa');
  $('pwMsg').textContent=stage==='need-password'?(st.message||''):'';$('mfaMsg').textContent=stage==='need-mfa'?(st.message||''):'';
  var working=stage==='working';$('pwGo').disabled=$('mfaGo').disabled=working||!pinnedOk;
  var canBf=autoUp&&stage==='logged-in'&&!st.busy;$('bfGo').disabled=!canBf;
  $('bfHint').textContent=canBf?'':(!autoUp?'The automation must be running.':(stage!=='logged-in'?'Sign in first.':'A report is running - try again when it finishes.'));
  chip($('srvChip'),srv.online?'Server online':'Server offline',srv.online?'ok':'bad');
  $('srvDetail').textContent=srv.online?[(ss.tasks||[]).map(function(t){return t.name+': '+t.state}).join('  '),ss.newestArchived?('Last archived: '+ss.newestArchived):'',ss.vpsOk===false?'VPS unreachable from the server':''].filter(Boolean).join('\n'):'The control panel on the server is not reporting.';
  var list=$('results');list.innerHTML='';v.results.forEach(function(r){var li=document.createElement('li');li.textContent=new Date(r.at).toLocaleTimeString()+'  '+(r.ok?'OK':'FAIL')+'  '+r.type+(r.message?' - '+r.message:'');list.appendChild(li)});
  show('resCard',v.results.length>0);$('upd').textContent='Updated '+new Date().toLocaleTimeString()}
async function poll(){
  if(!LS.getItem(KEY)){showPairing();return}
  try{var v=await api('/api/phone-relay/status');
    if(v._http===401){showPairing('This phone is not authorised - paste a fresh setup link.');return}
    if(v._http===429||v._http===503){show('statusCard',true);chip($('pcChip'),v.error||'Unavailable','bad');return}
    await render(v)}
  catch(e){show('statusCard',true);chip($('pcChip'),'No connection','bad')}}
async function send(type,extra){var r=await api('/api/phone-relay/commands',{method:'POST',body:JSON.stringify(Object.assign({type:type},extra||{}))});if(r.error)say(r.error);else say('Sent - waiting for the PC...');poll()}
$('pairGo').onclick=function(){if(pairFrom($('pairIn').value)){$('pairIn').value='';say('');poll()}else say('That does not look like a setup link - it should contain #k=... and &f=...')};
$('forget').onclick=function(){if(confirm('Forget this phone? You will need a setup link again to pair it.')){LS.removeItem(KEY);LS.removeItem(FP);view=null;showPairing()}};
$('pwGo').onclick=async function(){var p=$('pw').value;if(!p||!view||!pinnedOk)return;$('pwGo').disabled=true;say('');
  try{await send('login',{cipher:await encryptFor(view.publicKey,'login',p)})}catch(e){say('Could not encrypt - try again.')}$('pw').value=''};
$('mfaGo').onclick=async function(){var c=$('code').value.trim();if(!/^[0-9]{6}$/.test(c)){say('The code is 6 digits.');return}if(!view||!pinnedOk)return;$('mfaGo').disabled=true;say('');
  try{await send('mfa',{cipher:await encryptFor(view.publicKey,'mfa',c)})}catch(e){say('Could not encrypt - try again.')}$('code').value=''};
document.querySelectorAll('[data-a]').forEach(function(b){b.onclick=function(){var a=b.getAttribute('data-a');
  if(a==='stop'&&!confirm('Stop the automation? It will not restart by itself until you press Start.'))return;
  if(a==='cancel'&&!confirm('Cancel the stuck task? Its browser is closed and the automation is restarted.'))return;send(a)}});
$('bfGo').onclick=function(){var d=$('bfDate').value;if(!d){say('Pick a date.');return}if(confirm('Backfill both reports for '+d+'?'))send('backfill',{date:d})};
document.querySelectorAll('[data-s]').forEach(function(b){b.onclick=function(){var a=b.getAttribute('data-s');if(a==='server-halt'&&!confirm('Halt the EABL extraction tasks on the server?'))return;send(a)}});
$('srvGo').onclick=function(){var d=$('srvDate').value,r=$('srvReplace').checked;if(!d){say('Pick a date.');return}if(confirm('Pull the EABL export for '+d+(r?' (replacing the existing file)':'')+'?'))send('server-backfill',{date:d,replace:r})};
var y=new Date(Date.now()-86400000);$('srvDate').value=$('bfDate').value=y.getFullYear()+'-'+('0'+(y.getMonth()+1)).slice(-2)+'-'+('0'+y.getDate()).slice(-2);
if('serviceWorker' in navigator)navigator.serviceWorker.register('/phone/sw',{scope:'/phone'}).catch(function(){});
poll();setInterval(poll,3000);
</script></body></html>`;

export const PHONE_MANIFEST = {
  name: "Reports Control",
  short_name: "Reports",
  description: "Log in to and control the Scheduled Reports automation from your phone.",
  start_url: "/phone",
  scope: "/phone",
  display: "standalone",
  orientation: "portrait",
  background_color: "#f4f5f7",
  theme_color: "#2563eb",
  icons: [
    { src: "/phone-icon-192.png", sizes: "192x192", type: "image/png", purpose: "any maskable" },
    { src: "/phone-icon-512.png", sizes: "512x512", type: "image/png", purpose: "any maskable" },
  ],
};

// Minimal service worker: present only so Android treats the page as an installable app.
// It deliberately never caches or intercepts anything - login state must always be live.
export const PHONE_SW = "self.addEventListener('install',()=>self.skipWaiting());self.addEventListener('activate',e=>e.waitUntil(self.clients.claim()));self.addEventListener('fetch',()=>{});";
