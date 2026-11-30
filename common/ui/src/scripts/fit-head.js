/* Between the phone layout and the design's width, the desktop frame is scaled to the window with a transform rather
   than with zoom: WebKit holds zoomed text at a 9 px minimum while the layout around it keeps shrinking, so small
   text overlapped and wrapped a word a line in Safari; a transform scales text and layout alike. This runs in the
   head, so the first paint is already scaled. The class `fit` on <html> turns the transform on and the zoom ladder
   (fit.ts, the fallback without JavaScript) off; --fit is the scale, and --fit-m the bottom margin that takes the
   height the frame lost out of the page, since a transform leaves the layout box as it was. The width is the window's
   less its scrollbar, which `fit` keeps in place, so a scale never moves the scrollbar that set it.
   The gutters shrink faster than the content: on screen they go from 120 px at 1440 to 32 px at 769, linearly, and
   the 1200 px column is scaled to fill the rest; the frame is laid out as wide as the window over the scale
   (--fit-w), with its gutters (--fit-g) what is left of it beside the column (fitScale in fit.ts is the same). */
(function(){var r=document.documentElement,W=1440,M=769,G0=32,G1=120,C=1200,fr=null;if(!window.matchMedia||!window.ResizeObserver)return;var Q='(min-width:769px)';
/* the query is asked afresh: in a resize handler WebKit still answers a kept MediaQueryList with the old width */
function wd(){return r.clientWidth||innerWidth}
function fit(){var w=wd(),on=matchMedia(Q).matches&&w<W;r.classList.toggle('fit',on);if(!on)return;
var g=G0+(G1-G0)*Math.max(0,w-M)/(W-M),s=Math.floor((w-2*g)/C*1e5)/1e5,f=Math.floor(w/s*64)/64;
r.style.setProperty('--fit',s);r.style.setProperty('--fit-w',f+'px');r.style.setProperty('--fit-g',(f-C)/2+'px');tail()}
function tail(){if(fr)r.style.setProperty('--fit-m',(fr.offsetHeight*((parseFloat(r.style.getPropertyValue('--fit'))||1)-1)).toFixed(2)+'px')}
/* called once the frame is parsed (fit.js): its height is known, and followed from then on. The observer only takes
   the new height; it never sets the scale, which would resize the frame it is reporting on */
window.gawFit=function(){if(!fr&&(fr=document.querySelector('.frame')))new ResizeObserver(tail).observe(fr);fit()};
fit();addEventListener('resize',fit)})();
