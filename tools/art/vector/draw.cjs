// Coordinates relative to the vertical centerline. Artwork occupies y=20..980.
const { Resvg } = require('@resvg/resvg-js')
const fs = require('node:fs')
const out = __dirname + '/../../../assets/art/vector_samples'
fs.mkdirSync(out, {recursive:true})
const palettes = {
  gold:'ae4100 ff9d00 fff67b ffc000 ff9900 d85a00 ffb800',
  red:'77001a e90020 ff4252 ff0b20 db0018 920018',
  steel:'526182 c1d6fa ffffff ddeaff 99aed5 65769a',
  ebony:'151226 4a4f68 9096b4 34344a 131321 292439',
  ice:'0061cc 29caff d4ffff 72eaff 0280fb 003298',
  ruby:'ff8990 ff0828 b00025 6f0011',
  amber:'9b3200 f88800 ffb800 ef7000 983100'
}
const defs = Object.entries(palettes).map(([id,colors])=>{
  const stops=colors.split(' ')
  return '<linearGradient id="'+id+'">'+stops.map((c,i)=>'<stop offset="'+i/(stops.length-1)+'" stop-color="#'+c+'"/>').join('')+'</linearGradient>'
}).join('')
const ink='#321307'
const fill=c=>palettes[c]?'url(#'+c+')':c
const path=(d,c,w=0,s=ink)=>`<path d="${d}" fill="${fill(c)}" stroke="${s}" stroke-width="${w}"/>`
const band=(y,w,h,c,r=8,b=5)=>`<rect x="${-w/2}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="${fill(c)}" stroke="${ink}" stroke-width="${b}"/>`
const group=(t,a)=>'<g transform="'+t+'">'+a+'</g>'
const pair=a=>a+group('scale(-1 1)',a)
const shine=d=>path(d,'#fff')
const gem=(y,c)=>group('translate(0 '+y+')',
  path('M0 -40L34 0 0 40 -34 0Z','gold',5)+path('M0 -28L23 0 0 28 -23 0Z',c,3)+
  path('M-23 0L0 -28 0 0Z','#ffffff88')+path('M0 0L23 0 0 28Z','#24003066')+shine('M-16 -2L0 -23 -7 -5Z'))
function grip(y,w,h){
  let a=band(y,w,h,'red',9)
  for(let j=y+8;j<y+h-20;j+=24)
    a+=path(`M${-w/2+2} ${j} q${w*.52} 2 ${w-4} 19 q${-w*.5} -10 ${4-w} -12Z`,'#70001c',1)
  return a+band(y-5,w+10,15,'gold')+band(y+h-9,w+10,16,'gold')
}
const cloud=path('M-28 38C-48 13 -4 0 4 26C11 46 -15 52 -15 34C-9 40 1 34 -6 28C-14 20 -30 40 -10 54C13 69 30 45 30 45C36 66 15 83 -9 73C-41 59 -44 23 -28 38Z','gold',3,'#913100')
const cap=band(22,96,244,'amber',18,6)+[0,1,2].map(i=>group('translate(0 '+(43+i*63)+') scale('+(i===1?-1:1)+' 1)',cloud)).join('')+
  [24,245].map(y=>band(y,102,25,'gold',10)).join('')+band(50,94,10,'gold',4,3)+band(233,94,10,'gold',4,3)+shine('M-34 29H-12L-25 42H-39Z')
const staff=band(210,77,580,'red',4,7)+shine('M-26 290L-16 279 -21 497 -27 527Z')+grip(594,80,137)+cap+group('translate(0 1000) scale(1 -1)',cap)
const crescent=path('M98 139 Q276 257 98 375 Q171 257 98 139Z','steel',6)+
  path('M109 151 Q235 258 109 363 Q185 257 109 151Z','#6577a4')+
  shine('M120 160Q198 223 178 285L166 307Q200 235 120 160Z')
const spear=path('M0 19L47 169 24 209 25 254H-25L-24 209 -47 169Z','steel',6)+
  path('M0 32L34 167 0 205Z','#7083ad')+shine('M0 32L-34 167 0 137Z')
const curl=path('M12 0C32 -7 51 -38 36 -54C69 -41 70 -10 49 -4C33 0 31 -20 45 -20C34 -31 16 -8 41 7Q26 25 12 23Z','gold',4)
const halberd=band(277,38,684,'ebony',12,6)+grip(772,50,175)+band(948,54,26,'gold',12)+
  path('M0 360C-12 409 -82 417 -52 489L-30 463Q-37 495 0 525Q37 495 30 463L52 489C82 417 12 409 0 360Z','red',5)+
  pair(path('M6 396Q55 443 20 477Q33 446 6 396Z','#8f0015'))+
  band(244,310,26,'gold')+pair(group('translate(119 0)',band(235,20,44,'gold'))+crescent)+spear+
  band(205,61,165,'gold',26)+pair(group('translate(0 232)',curl)+group('translate(0 282) scale(1 -1)',curl))+
  gem(257,'ruby')+band(323,76,23,'gold')+band(350,60,20,'gold')
const guard=path('M0 664Q62 673 105 631C161 601 197 672 144 688C120 694 110 656 142 655C120 634 99 681 132 700C107 714 78 696 75 674Q60 710 0 715Z','gold',5)+
  shine('M102 639Q149 606 165 652Q145 622 102 647Z')
const sword=path('M0 24L48 152 48 666H-48V152Z','steel',6)+
  path('M0 38L33 161V659H-33V161Z','ice')+shine('M0 38L-44 153V541L-32 380V164Z')+
  path('M0 124L8 184V661H-8V184Z','#0057ce')+shine('M0 128L3 191 0 562 -3 191Z')+
  pair(group('translate(0 638) scale(.68 .83)',curl))+
  grip(703,58,222)+pair(guard)+band(678,75,42,'gold',16)+gem(686,'ice')+
  band(928,62,44,'gold',22)+group('translate(0 950) scale(.46)',gem(0,'ice'))
for(const [name,art] of Object.entries({ruyi_jingu_bang:staff,fangtian_halberd:halberd,yitian_sword:sword})){
  const svg=`<svg xmlns="http://www.w3.org/2000/svg" width="1254" height="1254" viewBox="-500 0 1000 1000" stroke-linejoin="round"><defs>${defs}</defs>${art}</svg>`
  fs.writeFileSync(out+'/'+name+'.svg',svg)
  fs.writeFileSync(out+'/'+name+'.png',new Resvg(svg).render().asPng())
}
