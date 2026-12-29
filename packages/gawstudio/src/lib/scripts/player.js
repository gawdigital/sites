/* The before/after player (Player.svelte). Both versions are decoded whole and started at one moment of the audio clock, so they
   run in step to the sample; the switch only trades their volumes, in a few milliseconds, and nothing is ever sought. The sound
   is fetched on the first press of play. The clock (AudioContext) is made and woken inside the press itself: iPadOS and iOS
   allow sound only there. When the system stops the clock (a call, another app's sound), the player pauses at its place, and the
   next press wakes it again. */
(function(){var A=document.querySelector('.audio[data-before]');if(!A)return;
var T=A.querySelector('.toggle'),P=A.querySelector('.player'),N=A.querySelector('.note'),
FADE=.004,WAIT=30000,ctx,bufs,loading,stop,timer,now,at=0,after=true,want=false;
/* `now` is what sounds: its two sources, their volumes, and the clock's time and the song's place it started at; `at` is the
   place while nothing sounds; `want` is the visitor's last word, true while the sound still loads */
function say(t,bad){N.textContent=t||'';N.classList.toggle('sr',!bad)}
function show(busy){A.classList.toggle('on',want);A.classList.toggle('busy',!!busy);P.setAttribute('aria-label',want?%PAUSE%:%PLAY%);P.setAttribute('aria-busy',busy?'true':'false')}
function place(){return now?Math.min(now.end,now.at+Math.max(0,ctx.currentTime-now.t)):at}
/* from whatever the volume is at, in every browser, so quick presses do not click */
function fade(g,v){g.gain.setTargetAtTime(v,ctx.currentTime,FADE)}
function decode(b){return new Promise(function(ok,no){var p=ctx.decodeAudioData(b,ok,no);if(p&&p.catch)p.catch(no)})}
function load(){if(loading)return loading;stop=new AbortController();
loading=Promise.all([A.dataset.before,A.dataset.after].map(function(u){return fetch(u,{signal:stop.signal}).then(function(r){if(!r.ok)throw r.status;return r.arrayBuffer()}).then(decode)}))
.then(function(b){bufs=b},function(e){loading=null;throw e});return loading}
function start(){var end=Math.min(bufs[0].duration,bufs[1].duration),out=ctx.createGain(),t=ctx.currentTime+.02,me;if(at>=end)at=0;
out.gain.setValueAtTime(0,ctx.currentTime);out.gain.setTargetAtTime(1,t,FADE);out.connect(ctx.destination);
me=now={at:at,t:t,end:end,out:out,g:[],s:bufs.map(function(b,i){var s=ctx.createBufferSource(),g=ctx.createGain();s.buffer=b;g.gain.value=+(after==!!i);s.connect(g);g.connect(out);return s.g=g,s})};
me.s.forEach(function(s){s.start(t,me.at,end-me.at)});
me.s[0].onended=function(){if(now!==me)return;at=0;now=null;want=false;show();rest()}}
/* a clock left running keeps the device's sound busy */
function rest(){setTimeout(function(){if(!want&&ctx.state==='running')ctx.suspend().catch(function(){})},100)}
function pause(){if(!want)return;want=false;if(now){at=place();fade(now.out,0);now.s.forEach(function(s){s.stop(ctx.currentTime+.04)});now=null}say();show();if(ctx)rest()}
function fail(){if(!bufs&&stop)stop.abort();pause();say(%FAILED%,true)}
function play(){want=true;say(bufs?'':%LOADING%);show(true);clearTimeout(timer);timer=setTimeout(function(){if(want&&!now)fail()},WAIT);
try{/* heard with the ring switch on silent too, where Safari has this */if(navigator.audioSession)navigator.audioSession.type='playback'}catch(e){}
try{if(!ctx){ctx=new (window.AudioContext||window.webkitAudioContext)();ctx.onstatechange=function(){if(ctx.state==='running'){if(!want)rest()}else if(now)pause()}}
Promise.all([ctx.resume(),load()]).then(function(){if(!want||now)return;/* stopped again while the sound loaded */if(ctx.state!=='running')return pause();start();say();show()}).catch(function(){if(want)fail()})}catch(e){fail()}}
P.addEventListener('click',function(){if(want)pause();else play()});
T.addEventListener('click',function(){after=!after;T.classList.toggle('off',!after);T.querySelector('.now').textContent=after?%AFTER%:%BEFORE%;T.querySelector('.next').textContent=after?%TO_BEFORE%:%TO_AFTER%;
if(N.classList.contains('sr'))say(after?%AFTER%:%BEFORE%);if(now)now.s.forEach(function(s,i){fade(s.g,+(after==!!i))})});
addEventListener('pagehide',pause)})();
