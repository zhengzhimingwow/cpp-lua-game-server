// 蒙皮后计算光照，眼睛、眼泪、怒纹和嘴巴使用头部绑定姿势的坐标，转身时随面部一起运动。
export const vertex = `
#include <common>
#include <colorspace_pars_fragment>
#include <skinning_pars_vertex>
uniform float rival;
varying vec3 pos, n, local, pig;
varying float occ;
void main(){
 #include <beginnormal_vertex>
 #include <skinbase_vertex>
 #include <skinnormal_vertex>
 #include <begin_vertex>
 #include <skinning_vertex>
 vec4 world = modelMatrix * vec4(transformed, 1.);
 n = normalize((vec4(normalMatrix * objectNormal,0.) * viewMatrix).xyz);
 pos = world.xyz;
 local = (position - vec3(0.,2.725,.07))/vec3(1.082,1.07,1.06);
 pig = sRGBTransferOETF(vec4(color.rgb,1.)).rgb;
 // Y05 明黄只用于领巾、结和飘带。先换成 G03 青柠绿，再与奶油边插值。
 if (rival > .5 && distance(pig * 255., vec3(255.,219.,22.)) < 1.) {
   pig = vec3(178.,213.,69.) / 255.;
 }
 occ = .28 * (1.-smoothstep(.08,.48,abs(pos.y-1.77)));
 gl_Position = projectionMatrix * viewMatrix * world;
}
`;

export const fragment = `
uniform float kind;
uniform vec4 face, affect, emotion;
// Draw the eyes, tears, anger mark, and mouth in head space.
float shape(float d){
 float softness = max(.0031, .625*fwidth(d));
 return 1.-smoothstep(-softness,softness,d);
}
float dotAt(vec2 q, vec2 center, float radius){ return shape(length(q-center)-radius); }
float seg(vec2 p, vec2 a, vec2 b){
 vec2 pa = p - a, ba = b - a;
 float h = clamp(dot(pa, ba) / max(dot(ba, ba), 1e-5), 0., 1.);
 return length(pa - ba * h);
}
float dropDist(vec2 p, vec2 c, float r){
 if (r < .002) return 1.;
 vec2 d = (p - c) / r;
 d.y += .22;
 float w = mix(1., .38, smoothstep(-.2, 1.35, d.y));
 return (length(vec2(d.x / w, d.y * .74)) - 1.) * r;
}
vec3 paintDrop(vec3 color, vec2 q, vec2 c, float r, float alpha){
 if (alpha < .01 || r < .004) return color;
 float d = dropDist(q, c, r);
 float rim = shape(d - .010) * alpha;
 float body = shape(d) * alpha;
 float shine = dotAt(q, c + vec2(-.24 * r, .14 * r), .28 * r) * alpha;
 color = mix(color, vec3(.22, .52, .84), rim * .82);
 color = mix(color, vec3(.75, .96, 1.), body * .92);
 color = mix(color, vec3(1., 1., 1.), shine);
 return color;
}

vec3 expression(vec3 color, vec3 p) {
 if(p.z<0.)return color;
 vec3 skinBase = color;
 vec3 ink=vec3(.171,.091,.126);
 float side=sign(p.x);
 vec2 q=vec2(abs(p.x),p.y);
 float blink=face.x, smile=face.y;
 float mouth=affect.x, clock=affect.y, shy=affect.z, dizzy=affect.w;
 float pain=emotion.x, tear=emotion.y, sad=emotion.z, angry=emotion.w;
 float upset=clamp(max(pain,max(sad,angry)),0.,1.);

 // 腮红：害羞、痛苦、发怒时脸颊泛红加深
 vec2 blush=(q-vec2(.704,-.386))*vec2(.83,1.);
 vec3 blushCol=mix(vec3(.99,.587,.487),vec3(.99,.34,.32),angry*.72+pain*.22);
 float blushAmt=(.82+.18*max(shy,max(angry,pain*.7)))*(1.-smoothstep(.085,.208+.045*angry,length(blush)));
 color=mix(color,blushCol,blushAmt);
 float freckle=dotAt(blush,vec2(.006,.025),.014)+dotAt(blush,vec2(.074,.009),.010)+dotAt(blush,vec2(-.054,.018),.009);
 color=mix(color,vec3(1.,.865,.702),freckle*.87);

 // 眼部区域：e.x < 0 靠鼻梁内眼角，e.x > 0 靠脸颊外眼角
 vec2 e=q-vec2(.509,-.081);
 e.x+=.088*e.y;
 float shut=max(max(blink,smile),pain);
 float eyeY=e.y+.016*shut-(.032-e.x*e.x*2.36)*smile;
 vec2 t=vec2(e.x,eyeY/max(1.-shut,.011));
 float ellipse=length(t/vec2(.211,.254));
 float eyeMask=shape(.207*(ellipse-1.));
 float top=.254*sqrt(max(.0,1.-pow(abs(e.x)/.211,2.)));

 // 悲伤/落泪时眼眶微颤、瞳孔水润；发怒时瞳孔锐利集中
 vec2 tremble=vec2(sin(clock*24.+side),cos(clock*21.))*.009*max(sad,tear*.65);
 float pupilScale=1.+.07*sad-.11*angry;
 vec3 sclera=mix(vec3(1.,.962,.846),vec3(.805,.663,.602),smoothstep(.107,.25,t.y));
 vec2 u=t-vec2(side*face.z-.042,face.w+.008)+tremble;
 float r=length(u/(vec2(.154,.218)*pupilScale));
 vec3 iris=mix(vec3(.198,.086,.085),vec3(.725,.366,.16),smoothstep(-.161,.208,-u.y));
 iris=mix(iris,ink,smoothstep(.897,.99,r));
 iris=mix(iris,vec3(.126,.066,.083),shape(length((u-vec2(.0,.025))*vec2(1.,.72))-.109*pupilScale));
 float hiMain=dotAt(u,vec2(-side*.059,.107),.038+.010*sad);
 float hiSub=dotAt(u,vec2(side*.053,-.098),.017+.016*max(sad,tear));
 iris=mix(iris,vec3(1.,1.,.925),max(hiMain,hiSub));
 vec3 paint=mix(sclera,iris,shape(.145*(r-1.)));

 // 眼中积水反光（落泪与悲伤时下眼眶泛起晶莹水光）
 float water=clamp(max(tear,sad*.82),0.,1.);
 if(water>.01){
  float wave=sin(e.x*16.+clock*7.)*.012;
  float poolLine=-.125+.068*water+wave;
  float poolMask=shape(e.y-poolLine)*smoothstep(-.255,-.19,e.y);
  paint=mix(paint,vec3(.74,.95,1.),poolMask*.68*water);
  float rimSpark=shape(abs(e.y-poolLine)-.014)*water;
  paint=mix(paint,vec3(1.,1.,1.),rimSpark*.85);
  float wetDot=max(dotAt(e,vec2(-.075,-.125),.030*water),dotAt(e,vec2(.085,-.115),.024*water));
  paint=mix(paint,vec3(1.,1.,1.),wetDot*.95);
 }

 // 眩晕螺旋眼
 if(dizzy>.05){
  float ang=atan(e.y,e.x);
  float dist=length(e);
  float swirl=sin(dist*34.-ang*2.-clock*12.*side);
  vec3 dizzyPaint=mix(vec3(1.,.96,.88),ink,smoothstep(-.1,.25,swirl)*smoothstep(.02,.05,dist));
  paint=mix(paint,dizzyPaint,dizzy);
 }

 // 发怒斜切上眼睑（内低外高 \ /）与悲伤八字上眼睑（内高外低 / \）
 float angryCut=mix(.30,.085+.54*e.x,angry);
 float sadCut=mix(.30,.125-.46*e.x,sad*(1.-angry));
 float cutY=min(angryCut,sadCut);
 float lidVis=shape(e.y-cutY);
 float lowCut=mix(-.30,-.175+.03*e.x*e.x*10.,max(sad*.8,tear*.65));
 float lowVis=shape(lowCut-e.y);
 float openFactor=(1.-smoothstep(.82,.985,shut));

 float lid=shape(.207*(ellipse-1.09))*lidVis*lowVis;
 color=mix(color,mix(vec3(.373,.23,.217),ink,smoothstep(-.13,.03,t.y)),lid*(1.-smoothstep(.84,.975,shut)));
 color=mix(color,paint,eyeMask*lidVis*lowVis*openFactor);

 // 发怒/悲伤时的倾斜上眼睑线与下眼睑含泪弧线
 float moodLid=max(angry,sad);
 if(moodLid>.03){
  float lidThick=mix(.014,.023,angry);
  float cutStroke=shape(abs(e.y-cutY)-lidThick)*shape(.207*(ellipse-1.15))*openFactor;
  color=mix(color,ink,cutStroke*smoothstep(.03,.32,moodLid));
  if(max(sad,tear)>.15){
   float lowStroke=shape(abs(e.y-lowCut)-.011)*shape(.207*(ellipse-1.08))*openFactor;
   color=mix(color,mix(ink,vec3(.34,.55,.80),tear*.55),lowStroke*smoothstep(.15,.45,max(sad,tear)));
  }
 }

 // 常规眨眼 / 胜利笑眼弧线（痛苦挤眼时让位给 > < 折线）
 float upper=abs(eyeY-top*(1.-shut))-.016-.010*smile;
 float wing=smoothstep(.13,.203,e.x);
 float normalShut=1.-smoothstep(.15,.55,pain);
 color=mix(color,ink,shape(upper)*(1.-smoothstep(.16,.224,abs(e.x)))*smoothstep(.24,.85,shut)*normalShut);
 // The lash turns up gently at the outer corner.
 float dx=e.x-.161;
 float lash=abs(eyeY-(.151+dx*.50+7.*dx*dx)*(1.-shut))-.013;
 color=mix(color,ink,shape(lash)*(1.-smoothstep(.041,.117,dx))*wing*(1.-shut)*lidVis);

 // 痛苦挤眼 > <（尖角朝内鼻梁，双臂朝外上下展开）
 if(pain>.12){
  float pa=smoothstep(.12,.52,pain);
  float scrunch=dotAt(e,vec2(-.02,-.01),.19);
  color=mix(color,mix(skinBase,vec3(.88,.54,.58),.35),scrunch*pa*.42);
  vec2 apex=vec2(-.135,-.01);
  vec2 topTip=vec2(.165,.122);
  vec2 botTip=vec2(.165,-.135);
  // 轻微弯曲让 > < 更生动有漫画张力
  vec2 ew=e+vec2(0.,-.022*pow(clamp((e.x+.135)/.30,0.,1.),2.)*sign(e.y+.01));
  float wince=min(seg(ew,apex,topTip),seg(ew,apex,botTip));
  color=mix(color,ink,shape(wince-.025)*pa);
 }

 // 落泪特效：外眼角涌出的饱满泪珠 + 顺脸颊滑落的晶莹泪痕与泪滴（闭眼挤泪与睁眼哭泣均清晰可见）
 if(tear>.04){
  float ta=smoothstep(.04,.28,tear);
  // 顺脸颊流下的半透明泪痕
  float trackX=.655+.018*sin(q.y*15.+clock*5.);
  float trackMask=shape(abs(q.x-trackX)-.034*ta)*smoothstep(-.18,-.26,q.y)*smoothstep(-.64,-.48,q.y);
  color=mix(color,vec3(.78,.96,1.),trackMask*.48*ta);
  // 外眼角大泪珠（随时间微微鼓动）
  float wobble=.014*sin(clock*11.+side);
  color=paintDrop(color,q,vec2(.705,-.195+wobble),.072*ta,ta);
  // 内眼角含泪珠
  color=paintDrop(color,q,vec2(.425,-.265),.044*ta,ta*.9);
  // 两颗交替滑落脸颊的动态泪滴
  float t1=fract(clock*1.35+side*.17);
  float t2=fract(clock*1.35+.5+side*.17);
  float r1=.052*ta*sin(3.14159*t1);
  float r2=.046*ta*sin(3.14159*t2);
  color=paintDrop(color,q,vec2(.66+.025*sin(t1*5.),mix(-.23,-.65,t1)),r1,ta);
  color=paintDrop(color,q,vec2(.64-.022*sin(t2*5.),mix(-.25,-.66,t2)),r2,ta);
 }

 // 额头暴怒青筋 💢（画在朝向镜头的近侧额角，在 45° 战斗视角与正视角度均正面醒目）
 if(angry>.55&&p.x<0.){
  float aa=smoothstep(.55,.82,angry);
  float pulse=1.+.10*sin(clock*15.);
  vec2 av=(p.xy-vec2(-.42,.47))/pulse;
  av=vec2(av.x*.94+av.y*.34,-av.x*.34+av.y*.94);
  vec2 a=abs(av);
  float arcD=abs(length(a-vec2(.112,.112))-.072);
  float crop=max(a.x-.116,a.y-.116);
  float dMark=max(arcD-.018,crop);
  float dHalo=max(arcD-.032,crop-.011);
  color=mix(color,vec3(1.,.94,.86),shape(dHalo)*aa*.86);
  color=mix(color,vec3(.94,.12,.18),shape(dMark)*aa);
 }

 // 嘴巴：开心为微笑弧，痛苦/悲伤/发怒反转为向下皱嘴、哭喊或咬牙怒吼
 float sx=q.x;
 float m=.316+.027*smile-.045*sad+.038*max(pain,angry);
 float v=clamp(sx/m,0.,1.);
 float quiver=(pain*.008+sad*.007)*sin(v*7.5+clock*22.)*(1.-v*.35);
 float happyRoof=-.55+.092*v*v-.020*mouth;
 float upsetRoof=-.515-.118*v*v+quiver;
 float roof=mix(happyRoof,upsetRoof,upset);
 float openAmp=mix(.151,.182,max(pain,angry));
 float floorY=roof-(1.-pow(v,mix(2.4,1.95,upset)))*(.002+openAmp*mouth);
 float inside=max(sx-m,max(p.y-roof,floorY-p.y));
 vec3 fill=mix(vec3(.37,.119,.11),vec3(.985,.471,.392),shape(length((q-vec2(.044,-.733))*vec2(.70,1.))-.084));
 // 发怒或痛喊张嘴时露出整齐卡通白牙（怒咬牙关）
 if(max(angry,pain*.7)>.3&&mouth>.22){
  float teeth=shape((roof-.048)-p.y)*smoothstep(.3,.65,max(angry,pain*.7));
  fill=mix(fill,vec3(1.,.98,.92),teeth*.92);
 }
 color=mix(color,ink,shape(inside-.013-.004*upset));
 color=mix(color,fill,shape(inside));
 // 微笑酒窝只在非负面情绪时保留
 color=mix(color,ink,shape(abs(length((q-vec2(m+.021,-.51))*vec2(.81,1.))-.052)-.010)*smoothstep(-.50,-.468,p.y)*(1.-upset));
 return color;
}

  varying vec3 pos,n,local,pig; varying float occ;
  float noise(vec2 v){
   vec3 a=fract(vec3(v.xyx)*vec3(.1051,.11369,.13787));
   a+=dot(a,a.yzx+19.19);return fract((a.x+a.y)*a.z);
  }
  void main(){
   vec3 N=normalize(n);
   vec3 eye=normalize(vec3(0.,.108,1.));
   if(dot(eye,N)<0.)N*=-1.;
   float up=dot(N,vec3(.0,1.,0.));
   float lit=dot(N,normalize(vec3(-.48,.87,.53)));

   float fr=pow(1.-clamp(dot(eye,N),0.,1.),2.);
   float rim=max(0.,dot(N,normalize(vec3(.68,.74,-.42))));
   float left=max(0.,dot(N,normalize(vec3(-.75,.54,-.51))));
   float contact=exp(-max(.0,pos.y)*10.);
   float ao=exp(-occ*.528-contact*.34);

   float step1=smoothstep(-.25,-.07,lit-.28*occ);
   float step2=smoothstep(.23,.49,lit-.21*occ);
   vec3 wash=vec3(.769,.747,.824)+vec3(.149,.151,.107)*step1+vec3(.088,.084,.064)*step2;
   vec3 b=pig*wash;
   b*=1.-.052*pow(abs(1.-dot(eye,N)),2.);
   b=mix(b,b*vec3(.875,.836,.902),smoothstep(.46,1.72,occ));
   vec3 sunshine=vec3(1.,.845,.56);
   float topLight=smoothstep(.61,.87,rim+.1*left+.20*fr);
   b=mix(b,sunshine,.65*topLight*ao);
   b=mix(b,vec3(1.,.911,.732),smoothstep(.55,.883,fr)*.772*smoothstep(.05,.64,up));
   b+=vec3(.063,.025,.012)*(1.-smoothstep(-.91,-.07,up));
   b=mix(b,vec3(.3,.255,.312),.29*contact);
   if(kind==1.)b=expression(b,local);


   float grain=noise(floor((local.xy+local.zy*vec2(.63,.26))*179.))-.5;
   b+=grain*.026;
   gl_FragColor=vec4(b,1.);

}
`;

// 屏幕空间深度差为轮廓描边。透明底可以叠在对战场地或动作预览背景上。
export const outline = `
uniform sampler2D paint,depth;
uniform vec2 px;
varying vec2 v;
void main(){
 vec4 sampleColor=texture2D(paint,v);
 if(sampleColor.a<.001){gl_FragColor=vec4(0.); return;}
 vec3 color=sampleColor.rgb/sampleColor.a;
 float z=texture2D(depth,v).r;
 float outer=0.;float inner=0.;
 if(z<.95){
  for(int i=0;i<10;i++){
   float a=float(i)*.628318;
   vec2 off=px*vec2(cos(a),sin(a));
   float dz=texture2D(depth,v+off).r-z;
   outer+=smoothstep(.001,.004,dz);
   inner+=smoothstep(.0007,.0017,dz);
  }
  float w=clamp(.214*outer+.106*inner,0.,1.);
  vec3 outline=mix(vec3(.198,.179,.306),vec3(.46,.177,.114),smoothstep(.0,.29,color.r-color.b));
  color=mix(color,outline,w*.764);
 }
 float paper=fract(52.982*fract(dot(gl_FragCoord.xy,vec2(.06711056,.00583715))))-.5;
 gl_FragColor=vec4((color+paper*.022)*sampleColor.a,sampleColor.a);
}
`;
