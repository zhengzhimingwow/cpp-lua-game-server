// Single, seeded background painting for the orthographic stage. Generate on resize only.
export function createMeadow(aspect, floor = .74) {
  const cvs = document.createElement('canvas');
  const W=1000*aspect, H=1000, S=Math.min(1.2,2048/W);
  cvs.width=Math.round(W*S); cvs.height=Math.round(H*S);
  const g=cvs.getContext('2d',{alpha:false,willReadFrequently:true});
  g.scale(S,S);
  let seed=2071;
  const rand=()=>((seed=Math.imul(1664525,seed)+1013904223>>>0)/4294967296);
  const pick=a=>a[Math.floor(rand()*a.length)];
  const {sin,cos,PI,pow,min,max}=Math;
  const tau=2*PI;
  const fill=(paint,a=1)=>{g.globalAlpha=a;g.fillStyle=paint;g.fill()};
  const oval=(x,y,w,h,paint,a=1,angle=0)=>{
    g.beginPath();g.ellipse(x,y,w,h,angle,0,tau);fill(paint,a);
  };
  const gradient=(top,bottom,...colors)=>{
    const gr=g.createLinearGradient(0,top,0,bottom);
    colors.forEach((c,i)=>gr.addColorStop(i/(colors.length-1),c));
    return gr;
  };
  function wash(x,y,w,h,tint,a){
    g.save();g.translate(x,y);g.scale(w,h);
    const gr=g.createRadialGradient(0,0,0,0,0,1);
    gr.addColorStop(0,tint);gr.addColorStop(1,tint+'00');
    oval(0,0,1,1,gr,a);
    g.restore();
  }
  const short=min(1,W/1080), edge=x=>Math.abs(2*x/W-1);
  g.fillStyle=gradient(0,638,'#b4dcd9','#e5ebd2','#ffefd0','#fff2c5');
  g.fillRect(0,0,W+1,H);
  wash(W*.53,387,W*.68,685,'#fff2d4',.94);
  wash(W*.2,340,W*.52,515,'#fff6ce',.83);
  wash(W*.46,571,W*.65,467,'#fffde7',.96);
  // Translucent edges of sunlit cloud banks
  function cloud(x,y,w,h){
    g.save();g.translate(x,y);g.scale(w,h);
    for(let layer=0;layer<4;layer++) {
      const dx=rand()*.064,dy=rand()*.07+layer*.044;
      g.beginPath();g.moveTo(-1.39,0);
      g.bezierCurveTo(-1.18,-.02,-1.17,-.36,-.93,-.28);
      g.bezierCurveTo(-.93,-.64,-.59,-.86,-.48,-.56);
      g.bezierCurveTo(-.37,-1.22,.03,-1.22,.13,-.57);
      g.bezierCurveTo(.29,-.74,.48,-.48,.48,-.25);
      g.bezierCurveTo(.76,-.33,.83,0,1.24,.035);
      g.bezierCurveTo(.44,.086,-.59,.067,-1.39,0);
      fill(gradient(-1,0,'#fffef0','#fffee4','#ffecc644'),.23);
      g.translate(dx,dy);
    }
    for(let k=0;k<22;k++)oval(rand()*2-1,rand()*.22-.10,.05+rand()*.29,rand()*.037,'#fff9db',.14);
    g.restore();
  }
  cloud(W*.092,259,201*short,97*short);
  cloud(W*.927,187,233*short,104*short);
  cloud(W*.784,368,142*short,52*short);
  cloud(W*.221,423,159*short,64*short);
  for(let i=0;i<65;i++)wash(rand()*W,rand()*540,28+rand()*221,18+rand()*56,pick(['#ffffe2','#fffaf2','#ffdeb8']),.108);
  // 预览面板会占据窄屏底部。让草地跟着脚底升高，保留天空的比例。
  const groundScale = min(1.85,max(1,(1-floor)/.26));
  g.translate(0,H*(1-groundScale));
  g.scale(1,groundScale);
  const ridge=(u,l)=>[552,608,655,706][l]-
    [116,86,72,63][l]*pow(Math.abs(2*u-1),1.44)
    +short*(sin(11*u+2*l)*23+sin(20*u+4*l)*13+cos(38*u+7*l)*4+sin(65*u)*1.45);
  // Broken, overlapping watercolor silhouettes of the distant tree line
  for(let layer=0;layer<4;layer++){
    const palette=[
      ['#a0cbd0','#d5e4d1','#fff4cb'],
      ['#7bb4bb','#b0d3ca','#e4edc8'],
      ['#78ad9f','#a4c8a0','#dfec9e'],
      ['#b7cd79','#e2e68a','#e5e7a7']
    ][layer];
    const horizon=x=>ridge(x/W,layer);
    for(let pass=0;pass<3;pass++){
      const dy=pass*5-8;
      g.beginPath();g.moveTo(-5,1010);
      for(let x=-5;x<W+6;x+=3) g.lineTo(x,horizon(x)+dy+rand()*2.5);
      g.lineTo(W+5,1010);g.closePath();
      fill(gradient(437+layer*47,682+layer*45,...palette),.51);
    }
    if(layer===1||layer===2) {
      const foliage=layer===1?['#8abdb7','#9fcab9','#a3d3b8']:['#76ae95','#83b88b','#9dbe73'];
      for(let i=0;i<W*.29;i++){
        let x=rand()*W, r=(5+rand()*25)*(.33+pow(edge(x),2))*short;
        let y=horizon(x)-r*(.15+rand()*.6)+rand()*33;
        oval(x,y,r*.87,r,pick(foliage),.37);
        for(let k=0;k<8;k++)oval(x+(rand()-.5)*r*1.9,y+(rand()-.9)*r*1.36,r*(.11+.36*rand()),r*(.12+rand()*.39),pick(foliage),.34);
        for(let k=0;k<7;k++)oval(x+(rand()-.5)*r*1.6,y-r*.93+rand()*r,r*(.08+rand()*.23),r*.12,'#f1ed92',.24);
      }
    }
  }
  g.globalAlpha=1;g.fillStyle=gradient(684,1000,'#e4eb9d00','#d2e389','#b4d371','#a7cc80');
  g.fillRect(0,684,W,316);
  for(let i=0;i<125;i++){
    const x=rand()*W,y=684+rand()*340;
    wash(x,y,27+rand()*145,14+rand()*58,pick(['#ffe48d','#81c777','#ffed8b','#77be96']),.26);
  }
  wash(W*.51,601,W*.528,308,'#fffde5',.75);
  wash(W*.50,863,W*.64,237,'#fff3b6',1);
  wash(W*.49,894,W*.41,195,'#ffefbc',.77);
  for(let i=0;i<440;i++){
    const x=rand()*W,y=685+rand()*320;
    oval(x,y,(1+rand()**2*44)*short,rand()*2.1+.5,pick(['#fff68a','#fffde3','#8db882','#ffbc68']),.15*(edge(x)+.15),rand()*.18-.09);
  }
  function leaf(x,y,dir,len,thick,paint,alpha) {
    g.save();g.translate(x,y);g.rotate(dir);
    g.beginPath();g.moveTo(0,0);g.quadraticCurveTo(thick,-.44*len,0,-len);
    g.quadraticCurveTo(-.60*thick,-.61*len,0,0);
    fill(paint,alpha);g.restore();
  }
  // Buttercups, seed heads, blades of grass. Keep the middle of the clearing quiet.
  for (let i=0;i<W*.81;i++){
    let x=rand()*W,y=651+rand()*354;
    if(edge(x)<.5+rand()*.36)continue;
    const h=short*(y-570)*.123;
    for(let j=0;j<5;j++)leaf(x,y,(rand()-.5)*2,h*(.3+.81*rand()),(.06+rand()*.16)*h,pick(['#59a579','#fff7a0','#fffebf','#78af59']),.33);
    if(rand()<.56) oval(x,y-h*.47,1+h*.084,1+h*.059,pick(['#fffbca','#ffcf48','#f6aa58','#fffee3']),.91,-.33);
  }
  const green=['#539e78','#78ad62','#b8ca52','#489574','#8ac65c','#accf64'];
  function daisy(x,y,r,tilt){
    const stem=1.9+r*.05,h=r*3.82;
    g.save();g.translate(x,y);g.rotate(tilt);
    g.beginPath();g.moveTo(0,0);g.quadraticCurveTo(r*.41,-h*.6,0,-h);g.strokeStyle='#619856';g.globalAlpha=.82;g.lineWidth=stem;g.stroke();
    leaf(.145*r,-h*.27,-1.06,r*1.85,r*.61,pick(green),.97);
    leaf(.185*r,-h*.38,.79,r*1.42,r*.49,pick(green),.95);
    g.translate(0,-h);g.scale(1,.54+rand()*.39);
    const n=8+Math.floor(rand()*4);
    for(let j=0;j<n;j++){
      const a=(j+rand()*.21)/n*tau;
      oval(r*.64*cos(a),r*.64*sin(a),r*(.44+rand()*.26),r*(.19+rand()*.085),pick(['#fffdf3','#fffcea','#fff8d9']),.99,a);
    }
    oval(0,0,r*.39,r*.36,'#f7a832');oval(0,-r*.09,r*.36,r*.31,'#ffd54c');oval(-.11*r,-.178*r,r*.131,r*.079,'#fff3a2');
    g.restore();
  }
  for(const s of [1,-1]) {
    const L=min(1,W/925), x=u=>(s>0?u:W-u);
    for(let i=0;i<110;i++){
      const u=rand()**1.73*268*L,y=1004+rand()*51;
      const len=L*(.26+rand()*.81)*(186-u/L*.48);
      leaf(x(u),y,s*(rand()*1.16-.54),len,rand()*22+3,pick(green),.5+rand()*.3);
    }
    const clusters=s>0?[[11,22,19,.31],[37,36,11,.07],[74,32,27,.23],[131,40,15,-.24],[161,7,19,.26],[236,24,11,-.28]]
      :[[9,67,17,.1],[36,17,29,.37],[94,49,14,.41],[125,1,21,.08],[194,18,15,.17]];
    for (let [u,v,r,t] of clusters) daisy(x(u*L),1000-v*L,r*L,s*t);
  }
  for(let k=0;k<74;k++){
    let x=rand()*W,y=rand()*769;
    if(edge(x)<.46)continue;
    wash(x,y,22,22,'#fffef5',.41);
    oval(x,y,.5+rand()*2.8,.5+rand()*2.8,'#fffef4',.81);
  }
  // Bind washes together with fine dry paper grain, pigment pooling and soft edge bleed.
  const w=cvs.width,h=cvs.height,img=g.getImageData(0,0,w,h),d=img.data,raw=d.slice();
  const bands=[6,17,54,117].map(k=>{
    const nx=Math.ceil(w/k)+2,ny=Math.ceil(h/k)+2;
    const field=Float32Array.from({length:nx*ny},()=>rand()-.5);
    const row=new Float32Array(w);
    const interp=Float32Array.from({length:k},(_,x)=>x*x*(3-2*x/k)/(k*k));
    return {row,sample(y){
      const weight=interp[y%k];
      const offset=Math.floor(y/k)*nx;
      let start=field[offset]*(1-weight)+field[offset+nx]*weight;
      for(let x=0,col=1;x<w;col++){
        const next=field[offset+col]*(1-weight)+field[offset+col+nx]*weight;
        const span=next-start;
        for(let u=0;u<k&&x<w;u++)row[x++]=start+interp[u]*span;
        start=next;
      }
    }};
  });
  const [a,b,c,e]=bands.map(n=>n.row);
  let grain=27158;
  for(let y=0,i=0;y<h;y++){
    for(let l=0;l<4;l++)bands[l].sample(y);
    for(let x=0;x<w;x++,i+=4){
      grain=(Math.imul(grain,1664525)+1013904223)|0;
      const delta=grain*(12/4294967296)+6*a[x]+9*b[x]+9*c[x]+7*e[x];
      const j=i+4*(Math.round(1.87*a[x])+w*Math.round(1.58*b[x]));
      const ix=j<0||j>=d.length||x<1||x>w-2?i:j;
      d[i]=raw[ix]+delta;d[i+1]=raw[ix+1]+delta;d[i+2]=raw[ix+2]+delta;
    }
  }
  g.putImageData(img,0,0);
  return cvs;
}
