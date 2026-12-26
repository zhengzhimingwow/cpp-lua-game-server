// Premium staff. Local cross section centered at x=0; y=500 is the midpoint.
const fs = require('node:fs')
const {Resvg} = require('@resvg/resvg-js')
const out = __dirname + '/../../../assets/art/vector_samples/ruyi_premium'
const palettes = {
  metal: '994000 f09a00 ffe455 fffad3 ffd541 ffb200 f69500 c45300 8c3000 ffad00',
  relief: 'd46800 ffc320 fff691 ffd632 ffa000 e87700 ffb627',
  inset: '552000 953100 e37500 c45000 862300 591506 923400',
  lacquer: '630618 b5001a ff2433 ff5660 f90920 ea0010 c50014 85001a 56071a ed1621',
  silk: '790520 e32b38 ff6965 ff2135 d40822 930015 5e0720',
  gem: 'ff9163 ff1623 c00119 62001a'
}
const gradients = Object.entries(palettes).map(([id,colors])=>{
  const list = colors.split(' ')
  return '<linearGradient id="'+id+'">'+list.map((c,i)=>
    '<stop offset="'+i/(list.length-1)+'" stop-color="#'+c+'"/>').join('')+'</linearGradient>'
}).join('')
const ink='#350c08'
const color=c=>palettes[c]?'url(#'+c+')':c
const p=(d,c,w=0,s=ink)=>`<path d="${d}" fill="${color(c)}" stroke="${color(s)}" stroke-width="${w}"/>`
const line=(d,c,w)=>p(d,'none',w,c)
const g=(t,a)=>`<g transform="${t}">${a}</g>`
const at=(y,a)=>g('translate(0 '+y+')',a)
const mirror=a=>a+g('scale(-1 1)',a)
const ends=a=>a+g('translate(0 1000) scale(1 -1)',a)
function ring(y,r,h){
  const edge=`M-${r} 4 Q-${r} 0 -${r-5} 0 H${r-5} Q${r} 0 ${r} 4 V${h-4} Q${r} ${h+3} 0 ${h+3} T-${r} ${h-4}Z`
  return at(y,p(edge,'metal',4)+
    line(`M-${r-3} ${h-5} Q0 ${h+5} ${r-3} ${h-5}`,'#a53c00',3)+
    line(`M-${r-5} 4 H${r-5}`,'#ffe679',2)+
    p(`M-36 3 H-15 L-25 ${h-4} H-44Z`,'#fffde2'))
}
// Raised gold scrolls over a recessed amber field.
function carving(d,w){
  return at(3,line(d,'#581302',w+5))+line(d,'#803000',w+4)+
    line(d,'relief',w)+at(-w*.27,line(d,'#fff19a',w*.19))
}
const scroll=carving('M-46 49 C-28 54 -22 35 -15 22 C-1 -7 38 -1 34 21 C32 39 7 40 9 25 C10 19 16 18 18 21',11)+
  carving('M-45 25 C-40 2 -17 1 -21 16 C-22 21 -29 23 -31 19',7)+
  p('M-15 55 Q-3 38 15 43 Q35 49 47 27 Q44 56 16 54 Q0 51 -15 55Z','relief',2,'#833000')
const jewel=p('M0 -25L24 0 0 25 -24 0Z','metal',4)+p('M0 -17L16 0 0 17 -16 0Z','gem',2)+
  p('M-14 0L0 -15V0Z','#ffad79')+p('M0 0H14L0 15Z','#890019')+p('M-10 -2L0 -13 -4 -4Z','white')
const collar=mirror(p('M0 5 Q17 16 48 4 L43 24 Q20 22 0 42Z','metal',4)+
  p('M5 21L40 12 36 17Z','#fff8a1'))+at(22,jewel)
const cap=p('M-53 35H53V226H-53Z','inset',6)+
  [0,1,2].map(i=>at(50+56*i,g('scale('+(i===1?-1:1)+' 1)',scroll))).join('')+
  mirror(line('M-50 44V221','#ffbd29',2))+
  ring(20,58,22)+ring(43,54,10)+ring(216,55,12)+at(242,collar)+ring(229,59,20)
const shaft=p('M-42 245H42V755H-42Z','lacquer',6)+
  p('M-27 274L-17 280 -21 481 -27 518Z','#ffb893')+
  p('M-26 293L-21 307 -24 419 -26 442Z','white')+
  p('M-37 520L33 427 33 442 -37 550Z','#ffffff16')+
  p('M-37 561L33 451 33 457 -37 573Z','#ffffff23')+
  line('M35 294V580','#ff6555',1.6)
function braid(i){
  const ribbon=p('M-43 -20L43 16V36L-43 0Z','silk',3)+
    line('M-41 -16L41 18','#ffac42',2)+line('M-40 -1L40 32','#7b0716',2)
  return at(601+35*i,g('scale('+(i%2?-1:1)+' 1)',g('scale(-1 1)',ribbon)+ribbon))
}
const grip=p('M-44 590H44V728H-44Z','#48071a',5)+
  '<g clip-path="url(#wrap)">'+[0,1,2,3].map(braid).join('')+'</g>'+
  ring(578,47,15)+ring(719,46,12)
const svg=`<svg xmlns="http://www.w3.org/2000/svg" width="1254" height="1254" viewBox="-500 0 1000 1000" stroke-linecap="round" stroke-linejoin="round">
<defs>${gradients}<clipPath id="wrap"><rect x="-44" width="88" y="590" height="135"/></clipPath></defs>
${shaft+at(-28,grip)+ends(cap)}</svg>`
fs.writeFileSync(out+'.svg',svg)
fs.writeFileSync(out+'.png',new Resvg(svg).render().asPng())
