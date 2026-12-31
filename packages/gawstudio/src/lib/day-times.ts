// The days and times of a form that books the studio. A time that is not free on the chosen day cannot be chosen, which
// its tile says and shows; a day with none left is not valid, and names the nearest one that has some. A time that
// something else has ruled out (`data-only` on its input: no price in the chosen currency) is off as well. While a day
// is being typed it passes through others, so the time that was chosen comes back as soon as it is free again.
// Where the form has the choice of a technician (`rental`), the days are told apart by it, since a time can be blocked
// for one of the two alone.
// Called with the days (`BookableDays`) and the texts, where `{}` stands for a day; without the days it does the rest.
// After it has changed what is chosen it says so by a `change` event of the form itself.
export const DAY_TIMES = `(function(c){
var f=document.querySelector('.cform'),d=f.elements.date,m=f.querySelector('.fday'),T=[].slice.call(f.querySelectorAll('[name=time]')),j=c.days,g=f.elements.rental,kept='';
function text(y){return new Intl.DateTimeFormat(c.locale,{weekday:'long',day:'numeric',month:'long',timeZone:'UTC'}).format(new Date(y+'T00:00Z'))}
function away(y,i){var t=new Date(y+'T00:00Z');t.setUTCDate(t.getUTCDate()+i);return t.toISOString().slice(0,10)}
function why(y,v){return y<j.from||y>j.to?'taken':(j.taken[y]||{})[(g?g.value:'')+v]||''}
function full(y){return T.every(function(x){return why(y,x.value)})}
function nearest(y){for(var i=1;away(y,i)<=j.to||away(y,-i)>=j.from;i++){if(!full(away(y,i)))return away(y,i);if(!full(away(y,-i)))return away(y,-i)}}
function chosen(){return (d&&d.value>='1000'&&j&&d.value)||''}
function day(){var y=chosen(),t='',n;
if(y&&(y<j.from||y>j.to))t=c.range;
else if(y&&full(y)){n=nearest(y);t=n?(T.some(function(x){return why(y,x.value)==='pending'})?c.held:c.full).replace('{}',text(n)):c.none}
d.setCustomValidity(t);m.textContent=t}
function times(){var y=chosen(),was=T.filter(function(x){return x.checked})[0],now;
T.forEach(function(x){var o=x.dataset.only,w=o?'only':y&&why(y,x.value);x.disabled=!!w;x.dataset.why=w;x.nextElementSibling.lastElementChild.textContent=o||(w?c[w]:'');x.checked=!w&&x.value===kept;if(x.checked)now=x});
if(was!==now)f.dispatchEvent(new Event('change'))}
if(j){d.setAttribute('aria-describedby',((d.getAttribute('aria-describedby')||'')+' fday').trim());f.addEventListener('change',function(e){if(e.target===d){day();times()}},true);day()}
f.addEventListener('change',function(e){if(e.target===f)return;if(e.target.name==='time')kept=e.target.value;else if(e.target!==d){if(j&&e.target.name==='rental')day();times()}});
T.forEach(function(x){if(x.checked)kept=x.value});times()})`;
