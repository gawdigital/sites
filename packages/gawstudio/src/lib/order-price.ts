// The price in an order's or a booking's form. It follows the currency, the engineer, the switch and the songs, or the
// currency, the time booked and whether our technician is there (`rental`); every price was worked out by the server, this only looks one up. An engineer or a time
// without a price in the chosen currency cannot be chosen (a time's tile is `day-times.ts`'s, told by `data-only`; that
// script runs after this one), and the switch can be used only with one who prepares the tracks too. The choice of
// currency is shown by the script, since without one nothing would follow it, and kept in localStorage `currency`.
// Called with the prices per currency and the texts, where `{}` stands for an amount.
export const ORDER_PRICE = `(function(c){
var f=document.querySelector('.cform'),e=f.elements,s=f.querySelector('.fsum'),g=e.engineer,z=e.currency,w=e.rental,p=e.preprocess,T=[].slice.call(f.querySelectorAll('[name=time]')),n={};
function chosen(){return g?g.value:(T.filter(function(x){return x.checked})[0]||{value:''}).value}
function way(){return w?w.value:''}
function currency(){return z?z.value:c.currency}
function list(){return c.lists[currency()]}
function m(a){var y=currency();n[y]=n[y]||new Intl.NumberFormat(c.locale,{style:'currency',currency:y});return n[y].format(a/100)}
function q(k){return s.querySelector(k)}
function put(k,t){q(k).textContent=t}
function sold(){var l=list(),o=c.only[currency()];
T.forEach(function(x){var k=way()+x.value;x.dataset.only=l.rows[k]?'':Object.keys(c.lists).some(function(y){return c.lists[y].rows[k]})?o:c.unsold});
if(!g)return;var b=g.value;
[].forEach.call(g.options,function(x){if(!x.value)return;var name=x.dataset.name=x.dataset.name||x.text;x.disabled=!l.rows[x.value];x.text=x.disabled?name+' · '+o:name;if(x.disabled&&x.value===b)b=''});
if(b!==g.value){g.value='';g.dispatchEvent(new Event('change'))}}
function price(){var l=list(),id=g?chosen()||c.anyone:way()+(chosen()||c.anyone);
if(p){p.disabled=!l.prepared[id];if(p.disabled)p.checked=false}
var r=(p&&p.checked?l.prepared:l.rows)[id];s.hidden=!r;if(!r)return;r=r[e.tracks?e.tracks.value-1:0];
put('.fprice',chosen()?m(r.total):c.from.replace('{}',m(r.total)));
put('.fvat',c.vat.replace('{}',m(r.net)).replace('{}',m(r.vat)));
if(q('.feach'))put('.feach',c.each.replace('{}',m(r.each)));
q('.fwas').hidden=r.before===undefined;put('.fwas s',m(r.before||0));
[].forEach.call(s.querySelectorAll('.fcuts li'),function(l){var d=r.discounts.filter(function(x){return x.id===l.dataset.id})[0];l.hidden=!d;l.lastElementChild.textContent=d?'\u2212'+m(d.amount):''});
q('.flow').hidden=r.lowest===undefined;put('.flow',c.lowest.replace('{}',m(r.lowest||0)))}
if(z){f.querySelector('.fcur').hidden=false;try{var y=localStorage.getItem('currency');if(c.lists[y])z.value=y}catch(x){}}
f.addEventListener('change',function(v){if(v.target.name==='currency'){try{localStorage.setItem('currency',currency())}catch(x){}sold()}else if(v.target.name==='rental')sold();price()});
sold();price()})`;
