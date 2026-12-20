// NICI 阿马杜大象：一体化无缝毛绒/丝绒/冰蓝摇粒绒多材质着色器 + 实时呆萌表情系统。
export const vertex = `
#include <common>
#include <colorspace_pars_fragment>
#include <skinning_pars_vertex>
uniform float kind, rival;
varying vec3 pos, n, local, bindPos, pig;
varying float bakedAo;
void main(){
 #include <beginnormal_vertex>
 #include <skinbase_vertex>
 #include <skinnormal_vertex>
 #include <begin_vertex>
 #include <skinning_vertex>
 vec4 world = modelMatrix * vec4(transformed, 1.);
 n = normalize((vec4(normalMatrix * objectNormal,0.) * viewMatrix).xyz);
 pos = world.xyz;
 bindPos = position;
 // 阿马杜头部绑定中心 (0, 2.54, 0.04)，半径 (0.79, 0.72, 0.76)
 local = (position - vec3(0., 2.54, .04)) / vec3(.79, .72, .76);
 pig = sRGBTransferOETF(vec4(color.rgb, 1.)).rgb;
 #ifdef USE_COLOR_ALPHA
  bakedAo = clamp(color.a, .18, 1.);
 #else
  bakedAo = 1.;
 #endif
 // 皮肤/对手区分：Accessory 槽位（冰蓝冬帽卷边/毛球/围巾）在对手侧切为清新薄荷绒绿
 if (rival > .5 && kind > 3.5 && kind < 4.5) {
   float lum = dot(pig, vec3(.299, .587, .114));
   pig = mix(vec3(.56, .80, .44), vec3(.78, .93, .66), clamp((lum - .72) * 3.2, 0., 1.));
 }
 gl_Position = projectionMatrix * viewMatrix * world;
}
`;

export const fragment = `
uniform float kind;
uniform vec4 face, affect, emotion;
varying vec3 pos, n, local, bindPos, pig;
varying float bakedAo;

float shape(float d){
 float softness = max(.0035, .68 * fwidth(d));
 return 1. - smoothstep(-softness, softness, d);
}
float dotAt(vec2 q, vec2 center, float radius){ return shape(length(q - center) - radius); }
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
 float rim = shape(d - .011) * alpha;
 float body = shape(d) * alpha;
 float shine = dotAt(q, c + vec2(-.24 * r, .14 * r), .28 * r) * alpha;
 color = mix(color, vec3(.22, .52, .84), rim * .82);
 color = mix(color, vec3(.78, .97, 1.), body * .92);
 color = mix(color, vec3(1., 1., 1.), shine);
 return color;
}

// 3D 值噪声，用于长绒毛丝与摇粒绒微肌理（绑定空间坐标，随骨骼运动不漂移）
float hash3(vec3 p){
 p = fract(p * vec3(.1031, .1030, .0973));
 p += dot(p, p.yxz + 33.33);
 return fract((p.x + p.y) * p.z);
}
float vnoise(vec3 p){
 vec3 i = floor(p);
 vec3 f = fract(p);
 f = f * f * (3. - 2. * f);
 return mix(
  mix(mix(hash3(i + vec3(0,0,0)), hash3(i + vec3(1,0,0)), f.x),
      mix(hash3(i + vec3(0,1,0)), hash3(i + vec3(1,1,0)), f.x), f.y),
  mix(mix(hash3(i + vec3(0,0,1)), hash3(i + vec3(1,0,1)), f.x),
      mix(hash3(i + vec3(0,1,1)), hash3(i + vec3(1,1,1)), f.x), f.y), f.z);
}

// NICI 阿马杜原版呆萌五官：紧挨椭圆白底大眼、圆黑瞳、细短弯眉 + 四通道战斗情绪
vec3 expression(vec3 color, vec3 p) {
 if (p.z < .10) return color;
 vec3 ink = vec3(.16, .13, .13);
 float side = sign(p.x);
 vec2 q = vec2(abs(p.x), p.y);
 float blink = face.x, smile = face.y;
 float mouth = affect.x, clock = affect.y, shy = affect.z, dizzy = affect.w;
 float pain = emotion.x, tear = emotion.y, sad = emotion.z, angry = emotion.w;
 float upset = clamp(max(pain, max(sad, angry)), 0., 1.);

 // 柔和丝绒脸颊腮红（平时极淡，害羞/发怒/痛苦时泛红）
 vec2 blush = (q - vec2(.55, -.05)) * vec2(.88, 1.05);
 vec3 blushCol = mix(vec3(.92, .56, .52), vec3(.96, .30, .28), angry * .75 + pain * .22);
 float blushAmt = (.18 + .58 * max(shy, max(angry, pain * .75))) * (1. - smoothstep(.06, .28 + .06 * angry, length(blush)));
 color = mix(color, blushCol, blushAmt);

 // 阿马杜标志性紧挨椭圆白底大眼（位于粗鼻梁正上方两侧）
 vec2 e = q - vec2(.305, .235);
 e.x -= .085 * e.y; // 轻微向外斜的呆萌椭圆倾角
 float shut = max(max(blink, smile), pain);
 float eyeY = e.y + .018 * shut - (.032 - e.x * e.x * 2.4) * smile;
 vec2 t = vec2(e.x, eyeY / max(1. - shut, .012));
 float rx = .175, ry = .248;
 float ellipse = length(t / vec2(rx, ry));
 float eyeMask = shape(.185 * (ellipse - 1.));
 float eyeRim = shape(.185 * (ellipse - 1.055));

 // 悲伤/落泪时眼珠微颤放大，发怒时收缩锐利
 vec2 tremble = vec2(sin(clock * 24. + side), cos(clock * 21.)) * .009 * max(sad, tear * .65);
 float pupilScale = 1. + .08 * sad - .12 * angry;
 // 洁白软绒眼白（顶部带极柔和立体微影）
 vec3 sclera = mix(vec3(.99, .99, .995), vec3(.86, .85, .88), smoothstep(.10, .26, t.y));
 // 经典阿马杜呆萌圆黑瞳（略偏上、略靠内侧，自然憨萌）
 vec2 u = t - vec2(side * face.z * .75 - .022, face.w * .75 + .048) + tremble;
 float pr = length(u / (vec2(.094, .114) * pupilScale));
 vec3 pupilCol = mix(vec3(.07, .06, .065), vec3(.22, .16, .14), smoothstep(.55, 1., pr));
 // 晶莹白色圆高光 + 辅光
 float hiMain = dotAt(u, vec2(-side * .034, .048), .028 + .007 * sad);
 float hiSub = dotAt(u, vec2(side * .032, -.044), .012 + .010 * max(sad, tear));
 pupilCol = mix(pupilCol, vec3(1., 1., 1.), max(hiMain, hiSub));
 vec3 paint = mix(sclera, pupilCol, shape(.11 * (pr - 1.)));

 // 眼中积水反光（落泪与悲伤时眼眶泛起晶莹水光）
 float water = clamp(max(tear, sad * .82), 0., 1.);
 if (water > .01) {
  float wave = sin(e.x * 18. + clock * 7.) * .012;
  float poolLine = -.115 + .068 * water + wave;
  float poolMask = shape(e.y - poolLine) * smoothstep(-.245, -.18, e.y);
  paint = mix(paint, vec3(.74, .95, 1.), poolMask * .72 * water);
  float rimSpark = shape(abs(e.y - poolLine) - .013) * water;
  paint = mix(paint, vec3(1., 1., 1.), rimSpark * .88);
  float wetDot = max(dotAt(e, vec2(-.055, -.115), .028 * water), dotAt(e, vec2(.062, -.105), .022 * water));
  paint = mix(paint, vec3(1., 1., 1.), wetDot * .95);
 }

 // 眩晕螺旋眼
 if (dizzy > .05) {
  float ang = atan(e.y, e.x);
  float rad = length(e);
  float spiral = sin(rad * 40. - ang * 2. - clock * 11.);
  float ring = smoothstep(.18, .55, spiral) * smoothstep(.21, .02, rad);
  vec3 spCol = mix(vec3(.98, .98, .99), ink, ring);
  paint = mix(paint, spCol, dizzy);
 }

 // 发怒上眼睑斜压（形成气鼓鼓倒八怒目）
 float lidAng = angry * .95;
 if (lidAng > .02 && pain < .5) {
  float lidLine = .155 - .155 * lidAng + (.54 * lidAng) * e.x;
  float lidMask = shape(lidLine - e.y) * smoothstep(.02, .25, lidAng);
  paint = mix(paint, color * .88, lidMask);
  color = mix(color, ink, shape(abs(e.y - lidLine) - .016) * eyeMask * smoothstep(.05, .3, lidAng));
 }

 // 悲伤委屈斜垂眼睑（外眼角下垂）
 float sadLid = sad * (1. - angry) * (1. - pain);
 if (sadLid > .02) {
  float sLine = .18 - .095 * sadLid - (.40 * sadLid) * e.x;
  float sMask = shape(sLine - e.y) * smoothstep(.05, .3, sadLid);
  paint = mix(paint, color * .90, sMask);
 }

 // 绘制椭圆眼白与极柔和丝绒针脚暗边
 color = mix(color, ink * .95, eyeRim * .38 * (1. - shut * .85));
 color = mix(color, paint, eyeMask * (1. - shut * .92));

 // 闭眼/开心弯眼弧线（胜利转鼻 ^ ^ 笑眼）
 float laughW = max(smile, blink * (1. - pain)) * (1. - pain);
 if (laughW > .18) {
  float arcY = .04 - 2.2 * e.x * e.x;
  float arcD = abs(e.y - arcY) - .019;
  float arcCrop = max(arcD, abs(e.x) - .145);
  color = mix(color, ink, shape(arcCrop) * smoothstep(.18, .65, laughW));
 }

 // 痛苦挤压眼（> < 痛呼表情）
 if (pain > .12) {
  float px = smoothstep(.12, .52, pain);
  float dTop = seg(e, vec2(-.135, .105), vec2(.095, .005));
  float dBot = seg(e, vec2(-.135, -.095), vec2(.095, .005));
  float dWince = min(dTop, dBot) - .022;
  color = mix(color, ink, shape(dWince) * px);
  float dTearCorner = dotAt(e, vec2(.115, -.018), .046 * px);
  color = mix(color, vec3(.78, .96, 1.), dTearCorner * .92);
  color = mix(color, vec3(1., 1., 1.), dotAt(e, vec2(.102, .002), .017 * px));
 }

 // 阿马杜标志性细短弯眉（随情绪切换：平常细秀呆萌弯眉 / 悲伤八字眉 / 发怒倒八眉）
 vec2 bA = vec2(.185, .570 + .035 * sad - .055 * angry - .03 * pain);
 vec2 bM = vec2(.295, .608 - .015 * sad - .015 * angry);
 vec2 bB = vec2(.405, .565 - .055 * sad + .045 * angry + .02 * pain);
 float dBrow = min(seg(q, bA, bM), seg(q, bM, bB)) - (.012 + .007 * angry);
 color = mix(color, ink, shape(dBrow) * .88);

 // 流动泪滴（受击落泪 / 悲伤 / 倒地）
 if (tear > .08) {
  float ta = smoothstep(.08, .35, tear);
  float ph1 = fract(clock * 1.45 + (side > 0. ? .0 : .42));
  float ph2 = fract(clock * 1.45 + (side > 0. ? .52 : .88));
  vec2 c1 = vec2(.39 + .055 * ph1, .06 - .46 * ph1);
  vec2 c2 = vec2(.34 + .045 * ph2, .03 - .40 * ph2);
  color = paintDrop(color, q, c1, (.038 + .018 * sin(ph1 * 3.14159)) * ta, (1. - smoothstep(.78, 1., ph1)) * ta);
  color = paintDrop(color, q, c2, (.030 + .014 * sin(ph2 * 3.14159)) * ta, (1. - smoothstep(.75, 1., ph2)) * ta);
 }

 // 发怒额角漫画青筋 💢
 if (angry > .42) {
  float aa = smoothstep(.42, .72, angry);
  float pulse = 1. + .10 * sin(clock * 15.);
  vec2 av = (p.xy - vec2(-.48, .52)) / pulse;
  av = vec2(av.x * .94 + av.y * .34, -av.x * .34 + av.y * .94);
  vec2 a = abs(av);
  float arcD = abs(length(a - vec2(.095, .095)) - .062);
  float crop = max(a.x - .098, a.y - .098);
  color = mix(color, vec3(1., .95, .88), shape(max(arcD - .028, crop - .01)) * aa * .88);
  color = mix(color, vec3(.94, .12, .18), shape(max(arcD - .015, crop)) * aa);
 }

 // 平时无多余黑线（与版本 1 原版阿马杜一致，保持脸颊柔和干净），仅在发怒/痛呼张嘴时出现嘴角弧线
 if (upset > .35 && p.y < -.16 && p.y > -.58) {
  float mW = .34 + .04 * max(pain, angry);
  float sCurve = -.28 - .09 * (q.x / mW);
  float dMouth = abs(p.y - sCurve) - .014;
  float mouthMask = shape(max(dMouth, max(.22 - q.x, q.x - mW))) * smoothstep(.35, .65, upset);
  color = mix(color, ink, mouthMask * .72);
 }

 return color;
}

void main(){
 vec3 N = normalize(n);
 vec3 eye = normalize(vec3(0., .10, 1.));
 if (dot(eye, N) < 0.) N *= -1.;
 float ndv = clamp(dot(eye, N), 0., 1.);
 float up = dot(N, vec3(0., 1., 0.));
 vec3 keyDir = normalize(vec3(-.42, .84, .62));
 float lit = dot(N, keyDir);
 vec3 H = normalize(keyDir + eye);
 float nh = max(0., dot(N, H));

 float fr = pow(1. - ndv, 2.2);
 float rim = max(0., dot(N, normalize(vec3(.66, .70, -.42))));
 float left = max(0., dot(N, normalize(vec3(-.72, .52, -.48))));
 float contact = exp(-max(0., pos.y) * 8.5);
 float ao = clamp(bakedAo * (1. - .22 * contact), .22, 1.);

 float isFur = step(2.5, kind) * step(kind, 3.5);
 float isAcc = step(3.5, kind) * step(kind, 4.5);
 float isGloss = step(4.5, kind);
 float isVelour = step(kind, 1.5);

 // 柔和毛绒包裹漫反射（告别僵硬 2 阶塑料条带，呈现真实 NICI 软毛绒立体光影）
 float wrap = clamp((lit + .46) / 1.46, 0., 1.);
 wrap = mix(wrap, smoothstep(0., 1., wrap), .55);
 float litAo = clamp(wrap * (.58 + .42 * ao), 0., 1.);

 vec3 shadowCol = mix(vec3(.64, .59, .62), vec3(.62, .68, .76), isAcc);
 vec3 lightCol = vec3(1.06, 1.03, .99);
 vec3 baseLight = mix(shadowCol, lightCol, litAo);
 vec3 aoTint = mix(vec3(.58, .52, .56), vec3(1., 1., 1.), smoothstep(.20, .96, ao));

 vec3 col = pig;

 // 1) 长毛蓬松人造毛（身体/手臂/大腿/帽身）：3D 顺毛丝肌理 + 强烈绒毛背光晕
 if (isFur > .5) {
  vec3 fp = bindPos * vec3(28., 11., 28.); // 纵向拉伸呈现顺垂长毛绒丝感
  float f1 = vnoise(fp);
  float f2 = vnoise(fp * 2.3 + vec3(4.1, 1.7, 2.9));
  float strand = f1 * .65 + f2 * .35;
  col *= (.85 + .30 * strand);
  vec3 b = col * baseLight * aoTint;
  // 真实毛绒表层漫散射柔绒光（Charlie velvet fuzz）
  float fuzz = pow(1. - ndv, 1.95) * (.55 + .45 * strand) * ao;
  b += mix(vec3(.30, .28, .26), vec3(.42, .36, .28), smoothstep(-.1, .6, up)) * fuzz * .75;
  col = b;
 }
 // 2) 冰蓝/薄荷蓬松摇粒绒（冬帽卷边/大毛球/双层围巾）：细腻羊毛卷粒肌理 + 明亮绒边
 else if (isAcc > .5) {
  float fl1 = vnoise(bindPos * 32.);
  float fl2 = vnoise(bindPos * 64. + vec3(2.3, 5.1, 1.7));
  float fleece = fl1 * .6 + fl2 * .4;
  col *= (.90 + .20 * fleece);
  vec3 b = col * baseLight * aoTint;
  float fuzz = pow(1. - ndv, 2.0) * ao;
  b += (col * .42 + vec3(.14, .16, .18)) * fuzz;
  col = b;
 }
 // 3) 暖灰/奶油短丝绒（头部/大耳/长鼻/胖手脚）
 else if (isVelour > .5) {
  float vel = vnoise(bindPos * 55.) * .06 - .03;
  col *= (1. + vel);
  vec3 b = col * baseLight * aoTint;
  // 丝绒细腻柔边光泽（摸得到的柔和绒布感）
  float sheen = pow(1. - ndv, 2.35) * ao;
  b += (col * .32 + vec3(.12, .11, .10)) * sheen;
  // 极柔和球面高光
  b += vec3(1., .98, .95) * pow(nh, 18.) * .06 * ao;
  col = b;
 }
 // 4) 道具（kind == 2）与金属/釉面（kind == 5）
 else {
  vec3 b = col * baseLight * aoTint;
  if (isGloss > .5) {
   b += vec3(1., .97, .88) * pow(nh, 42.) * .65 + vec3(1., .88, .60) * pow(nh, 12.) * .20 * ao;
  } else {
   b += vec3(1., .96, .90) * pow(nh, 20.) * .10 * ao;
  }
  col = b;
 }

 // 日落天台自然融景光：暖金逆光绒边 + 柔和暖地面反光
 vec3 sunsetRim = vec3(1., .86, .62);
 float rimAmt = smoothstep(.52, .88, rim + .14 * left + .26 * fr) * ao;
 col = mix(col, sunsetRim, mix(.34, .22, isAcc) * rimAmt);
 col += vec3(.068, .036, .020) * (1. - smoothstep(-.85, -.05, up));
 col = mix(col, vec3(.22, .19, .20), .24 * contact);

 // 面部实时呆萌表情绘制（绘制在基础丝绒光照之上，眼神永远通透明亮）
 if (kind > .5 && kind < 1.5) {
  col = expression(col, local);
 }

 gl_FragColor = vec4(clamp(col, 0., 1.), 1.);
}
`;

// 仅做极柔和的外轮廓抗锯齿收边，彻底消除内部零件接缝黑线！
export const outline = `
uniform sampler2D paint, depth;
uniform vec2 px;
varying vec2 v;
void main(){
 vec4 sampleColor = texture2D(paint, v);
 if (sampleColor.a < .001) { gl_FragColor = vec4(0.); return; }
 vec3 color = sampleColor.rgb / sampleColor.a;
 float edge = 0.;
 for (int i = 0; i < 12; i++) {
  float a = float(i) * .5235988;
  vec2 off = px * 1.15 * vec2(cos(a), sin(a));
  edge += 1. - smoothstep(.05, .85, texture2D(paint, v + off).a);
 }
 float sil = clamp(edge / 6.5, 0., 1.);
 // 柔和暖棕灰外轮廓，仅勾勒最外圈毛绒剪影，内部零拼装黑线
 vec3 softEdge = color * .52 + vec3(.08, .06, .06);
 color = mix(color, softEdge, sil * .36);
 gl_FragColor = vec4(color * sampleColor.a, sampleColor.a);
}
`;
