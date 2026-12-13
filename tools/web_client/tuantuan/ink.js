// 蒙皮后计算光照，眼睛和嘴巴使用头部绑定姿势的坐标，转身时随面部一起运动。
export const vertex = `
#include <common>
#include <colorspace_pars_fragment>
#include <skinning_pars_vertex>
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
 occ = .28 * (1.-smoothstep(.08,.48,abs(pos.y-1.77)));
 gl_Position = projectionMatrix * viewMatrix * world;
}
`;

export const fragment = `
uniform float kind, rival;
uniform vec4 face, affect;
// Draw the eyes and smile in head space. The gaze stays on the rounded face as it turns.
float shape(float d){
 float softness = max(.0031, .625*fwidth(d));
 return 1.-smoothstep(-softness,softness,d);
}
float dotAt(vec2 q, vec2 center, float radius){ return shape(length(q-center)-radius); }
vec3 expression(vec3 color, vec3 p) {
 if(p.z<0.)return color;
 vec3 ink=vec3(.171,.091,.126);
 float side=sign(p.x);
 vec2 q=vec2(abs(p.x),p.y);
 vec2 blush=(q-vec2(.704,-.386))*vec2(.83,1.);
 color=mix(color,vec3(.99,.587,.487),(.82+.18*affect.z)*(1.-smoothstep(.085,.208,length(blush))));
 float freckle=dotAt(blush,vec2(.006,.025),.014)+dotAt(blush,vec2(.074,.009),.010)+dotAt(blush,vec2(-.054,.018),.009);
 color=mix(color,vec3(1.,.865,.702),freckle*.87);
 float blink=face.x, smile=face.y;
 vec2 e=q-vec2(.509,-.081);
 e.x+=.088*e.y;
 float shut=max(blink,smile);
 float eyeY=e.y+.016*shut-(.032-e.x*e.x*2.36)*smile;
 vec2 t=vec2(e.x,eyeY/max(1.-shut,.011));
 float ellipse=length(t/vec2(.211,.254));
 float eyeMask=shape(.207*(ellipse-1.));
 float top=.254*sqrt(max(.0,1.-pow(abs(e.x)/.211,2.)));
 vec3 sclera=mix(vec3(1.,.962,.846),vec3(.805,.663,.602),smoothstep(.107,.25,t.y));
 vec2 u=t-vec2(side*face.z-.042,face.w+.008);
 float r=length(u/vec2(.154,.218));
 vec3 iris=mix(vec3(.198,.086,.085),vec3(.725,.366,.16),smoothstep(-.161,.208,-u.y));
 iris=mix(iris,ink,smoothstep(.897,.99,r));
 iris=mix(iris,vec3(.126,.066,.083),shape(length((u-vec2(.0,.025))*vec2(1.,.72))-.109));
 iris=mix(iris,vec3(1.,1.,.925),max(dotAt(u,vec2(-side*.059,.107),.038),dotAt(u,vec2(side*.053,-.098),.017)));
 vec3 paint=mix(sclera,iris,shape(.145*(r-1.)));
 float lid=shape(.207*(ellipse-1.09));
 color=mix(color,mix(vec3(.373,.23,.217),ink,smoothstep(-.13,.03,t.y)),lid*(1.-smoothstep(.84,.975,shut)));
 color=mix(color,paint,eyeMask*(1.-smoothstep(.82,.985,shut)));
 float upper=abs(eyeY-top*(1.-shut))-.016-.010*smile;
 float wing=smoothstep(.13,.203,e.x);
 color=mix(color,ink,shape(upper)*(1.-smoothstep(.16,.224,abs(e.x)))*smoothstep(.24,.85,shut));
 // The lash turns up gently at the outer corner.
 float dx=e.x-.161;
 float lash=abs(eyeY-(.151+dx*.50+7.*dx*dx)*(1.-shut))-.013;
 color=mix(color,ink,shape(lash)*(1.-smoothstep(.041,.117,dx))*wing*(1.-shut));
 float sx=q.x;
 float mouth=affect.x;
 float m=.316+.027*smile;
 float v=clamp(sx/m,0.,1.);
 float roof=-.55+.092*v*v-.020*mouth;
 float floorY=roof-(1.-pow(v,2.4))*(.002+.151*mouth);
 float inside=max(sx-m,max(p.y-roof,floorY-p.y));
 vec3 fill=mix(vec3(.37,.119,.11),vec3(.985,.471,.392),shape(length((q-vec2(.044,-.733))*vec2(.70,1.))-.084));
 color=mix(color,ink,shape(inside-.013));
 color=mix(color,fill,shape(inside));
 color=mix(color,ink,shape(abs(length((q-vec2(m+.021,-.51))*vec2(.81,1.))-.052)-.010)*smoothstep(-.50,-.468,p.y));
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

   vec3 albedo=pig;
   // 保留奶油饰边，只有对手的橙色领巾变为蓝绿色。
   float fabric=smoothstep(.31,.45,pig.r-pig.g)*(1.-smoothstep(.22,.37,pig.b));
   albedo=mix(albedo,vec3(.11,.65,.634),rival*fabric);
   float step1=smoothstep(-.25,-.07,lit-.28*occ);
   float step2=smoothstep(.23,.49,lit-.21*occ);
   vec3 wash=vec3(.769,.747,.824)+vec3(.149,.151,.107)*step1+vec3(.088,.084,.064)*step2;
   vec3 b=albedo*wash;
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
