// 每个道具的原点都在团团手心，+Y 指向道具顶部，+Z 是有图案的正面。
// 旋转时能看见厚度和背面。图案直接用几何体压印，两侧镜像时也能读懂。
const halfTurn = Math.PI;
const quarterTurn = Math.PI / 2;
const gold = "#ffbf3b";
const cream = "#fff3c9";
const ivory = "#fffdf2";
const coral = "#f44847";
const cocoa = "#723627";
const mint = "#26c5ad";
const navy = "#33344d";

// 在 XY 平面做圆润的薄浮雕，z 对应底面。
function relief({ T, add }, color, path, y, z, depth, bevel) {
  return add(new T.ExtrudeGeometry(path, {
    depth, curveSegments: 5, bevelSegments: 2, bevelSize: bevel, bevelThickness: bevel,
  }), color, 0, y, z);
}

// 截面绕 Y 轴旋转，半径与高度从底面中心向外再向上排列。
function pottery({ T, add }, color, profile, y) {
  return add(new T.LatheGeometry(profile.map(p => new T.Vector2(...p)), 32), color, 0, y);
}

function noodles(kit) {
  const { root, ball, tube, line, ring, star } = kit;
  // 朱红色汤碗，金边、蓝绿底座，正面是团团的星星。
  pottery(kit, "#e34438", [
    [0, -.07], [.29, -.07], [.39, .01], [.52, .12], [.64, .32],
    [.69, .5], [.68, .55], [.60, .54], [.57, .34], [0, .13],
  ], 0);
  tube("#258e90", 0, -.06, 0, .33, .32, .15);
  ring(gold, 0, .45, 0, .68, .026).rotation.x = quarterTurn;
  ring(cream, 0, .56, 0, .674, .058).rotation.x = quarterTurn;
  star(gold, 0, .246, .612, .155).rotation.x = .45;
  ball("#bd351e", 0, .533, 0, .626, .063, .626);

  // 面条绕过配菜，碗口向观众倾斜，避免正视时只剩筷子。
  for (let i = 0; i < 3; i++) {
    const z = .29 - i * .17;
    line("#ffdd78", [
      [-.52, .55, z], [-.40, .71, z], [-.17, .658, z+.04],
      [.05, .78, z], [.27, .66, z-.03], [.47, .57, z],
    ], .052);
  }
  for (let i = 0; i < 3; i++) {
    ball(i === 1 ? "#91d853" : "#40a84d", -.37+i*.08, .70, -.19,
      .115, .24, .082).rotation.z = .83-i*.52;
  }
  ball(ivory, .34, .692, .13, .202, .197, .069).rotation.x = -.34;
  ball("#ff9f0d", .33, .737, .183, .103, .108, .06);
  for (const [x,z] of [[-.21,.36],[.12,.23],[.16,.31]]) {
    ring("#5fa734", x, .691, z, .056, .024).rotation.x = 1.01;
  }
  for (const slope of [.22, .45]) {
    const stick = (y, r, h, color) => {
      tube(color, .17 + (y-.54) * Math.tan(slope), y, -.25, r, r*.86, h, 12).rotation.z = -slope;
    };
    stick(1.00, .042, 1.10, cocoa);
    stick(1.39, .048, .26, coral);
    stick(1.29, .052, .05, gold);
  }
  root.rotation.x = .29;
}

function payday(kit) {
  const { tube, ring, ball, box, line } = kit;
  const y = .98;
  box("#a25731", 0, .175, 0, .20, .88, .16, .065);
  box(gold, 0, .31, 0, .24, .12, .20);
  pottery(kit, "#f98f32", [
    [0,-.159], [.52,-.159], [.59,-.13], [.636,-.068], [.646,.052],
    [.609,.121], [.57,.153], [.51,.173], [0,.173],
  ], y).rotation.x = quarterTurn;
  tube("#ffe077", 0, y, .159, .508, .516, .056, 36).rotation.x = quarterTurn;
  ring("#d8791e", 0, y, .19, .483, .034);
  // 芝麻围满一圈，中心压出加薪符号。
  for (let i = 0; i < 14; i++) {
    const a = i * 2 * halfTurn / 14;
    ball(cream, .572*Math.sin(a), y+.572*Math.cos(a), .145, .025,.055,.021).rotation.z = .53-a;
  }
  const stamp = "#b4302b";
  for (const side of [-1,1]) {
    line(stamp, [[side*.232,y+.245,.206], [0,y+.01,.206]], .058);
    ball(stamp, side*.232,y+.245,.206,.058);
  }
  for (const h of [.025, -.125]) box(stamp, 0, y+h, .208, .49, .084, .067, .028);
  box(stamp, 0, y-.12, .21, .102, .356, .08, .031);
  kit.star("#ffca54", 0, y, -.164, .345, .042).rotation.y = halfTurn;
}

function fan(kit) {
  const { T, line, ball, box, star } = kit;
  box("#a94a31", 0, -.013, 0, .16, .50, .146);
  // 每个扇面单独成形。靠轴心窄、扇缘宽，重叠的金色边条连接扇骨。
  const count = 7;
  const step = .289;
  for (let i = 0; i < count; i++) {
    const a = (i - 3) * step;
    const petal = (color, height, radius, z) => {
      const path = new T.Shape();
      path.moveTo(-.036, .22);
      path.lineTo(-radius, height-.067);
      path.quadraticCurveTo(0, height+.061, radius, height-.067);
      path.lineTo(.036, .22);
      path.closePath();
      relief(kit, color, path, .075, z, .035, .012).rotation.z = a;
    };
    petal(gold, 1.39, .204, -.039);
    petal(i%2 ? "#dc3263" : "#fa4764", 1.31, .182, .022);
    petal(i%2 ? "#ef4560" : "#c52b55", 1.31, .175, -.094);
    const at = (h,z) => [-Math.sin(a)*h, Math.cos(a)*h+.075, z];
    ball("#ff9c9e", ...at(1.088,.064), .052, .086, .018).rotation.z = a;
  }
  for (let i = 0; i <= count; i++) {
    const a = (i-count/2)*step;
    const radius = i === 0 || i === count ? .044 : .026;
    line("#ffcf69", [[0,.075,.078], [-1.32*Math.sin(a),.075+1.32*Math.cos(a),.078]], radius);
  }
  ball(coral, 0, .068, .085, .178,.178,.062);
  star(gold, 0, .073, .137, .15);
}

function icedCoffee({ tube, ring, box, ball, line }) {
  tube("#64362a", 0, .413, 0, .438, .316, 1.122);
  tube("#9f5c39", 0, -.045, 0, .348, .325, .204);
  ring(cream, 0, -.143, 0, .295, .038).rotation.x = quarterTurn;
  tube("#11978f", 0, .31, 0, .393, .349, .425);
  ring(mint, 0, .526, 0, .39, .029).rotation.x = quarterTurn;
  ball(cream, 0, .31, .373, .184, .179, .053);
  ball(cocoa, 0, .31, .418, .083, .13, .025).rotation.z = -.50;
  line("#ffd89c", [[-.064,.212,.44], [-.014,.31,.445], [.058,.416,.44]], .017);

  // 冰块嵌在杯壁处，顶上是奶油色杯盖和弯吸管。
  for (const [x,y,z,a] of [[-.22,.79,.294,.38], [.014,.685,.368,-.19], [.219,.79,.312,-.61]]) {
    const ice = box("#a3e6fb", x,y,z, .185,.19,.155,.038);
    ice.rotation.set(-.17, x*2.8, a);
    ball(ivory, x-.021, y+.036,z+.076, .041,.025,.016);
  }
  tube(cream, 0, .981, 0, .47, .481, .096);
  tube(ivory, 0, 1.063, 0, .385, .437, .098);
  line(mint, [[.051,1.086,0], [.138,1.39,0], [.175,1.43,0], [.363,1.486,0]], .062);
}

function mooncake(kit) {
  const { T, tube, ring, ball } = kit;
  const y = .54;
  const path = new T.Shape();
  const petals = 12;
  const edge = (i, r) => [r*Math.sin(i*2*halfTurn/petals), r*Math.cos(i*2*halfTurn/petals)];
  path.moveTo(...edge(0, .541));
  for (let i = 0; i < petals; i++) {
    path.quadraticCurveTo(...edge(i+.5,.738), ...edge(i+1,.541));
  }
  relief(kit, "#c15b22", path, y, -.187, .374, .032);
  relief(kit, "#ed9835", path, y, .202, .036, .027);
  tube("#994222", 0, y, .267, .453, .469, .036, 32).rotation.x = quarterTurn;
  ring("#ffd16a", 0, y, .284, .458, .034);
  for (let i = 0; i < 6; i++) {
    const a = halfTurn * i/3;
    ball("#ffa932", .24*Math.sin(a), y+.24*Math.cos(a), .296, .091,.149,.043).rotation.z = -a;
  }
  ball("#ffcd58", 0, y, .299, .12,.12,.058);
  ball("#c03f25", 0, y, .346, .065,.065,.028);
  ring("#9f4723", 0, y, -.208, .4, .034);
}

function skillet(kit) {
  const { T, box, tube, ring, ball } = kit;
  const y = 1.018;
  box(navy, 0, .178, 0, .209,.89,.164,.077);
  box("#e95648", 0, .055, 0, .218,.655,.177,.07);
  box(gold, 0, .328, 0, .231,.096,.187,.038);
  ball(navy, 0,-.158,.082,.048,.048,.025);
  pottery(kit, "#484663", [
    [0,-.112],[.411,-.112],[.498,-.089],[.578,.105],[.578,.137],
    [.53,.137],[.466,.034],[.409,.012],[0,.012],
  ], y).rotation.x = quarterTurn;
  ring("#98b1c8", 0,y,.13,.562,.035);
  tube(navy, 0,y,.014,.445,.452,.029,32).rotation.x = quarterTurn;
  ring("#9495b1", 0,y,-.11,.351,.024);

  const egg = new T.Shape();
  egg.moveTo(-.233, .287);
  egg.bezierCurveTo(-.074,.497, .15,.35, .207,.251);
  egg.bezierCurveTo(.452,.154, .427,-.114, .252,-.144);
  egg.bezierCurveTo(.163,-.397, -.156,-.464, -.289,-.243);
  egg.bezierCurveTo(-.446,-.123, -.404,.136, -.233,.287);
  relief(kit, ivory, egg, y, .036, .031, .025);
  ball("#ffad1e", -.019,y+.023,.085,.198,.195,.129);
  ball("#fff7a7", -.092,y+.105,.187,.055,.038,.021).rotation.z = .55;
}

function earbuds({ ball, box, T, add }) {
  // 后翻的盖子和两个独立耳塞。深色内托衬出白色壳体。
  const lid = (color, y,z,w,h,d,r) => {
    add(new T.RoundedBoxGeometry(w,h,d,3,r),color,0,y,z).rotation.x = -.28;
  };
  lid("#e7f5ff", .858,-.41,1.17,.81,.348,.172);
  lid("#9799bd", .845,-.266,1.042,.672,.155,.072);
  box("#567098", 0,.508,0,1.17,.248,.72,.115);
  add(new T.RoundedBoxGeometry(1.204,.666,.756,3,.23),"#f3f7ff",0,.224,0);
  for (const s of [-1,1]) {
    const x = s*.285;
    box(ivory,x,.733,.07,.149,.51,.18,.067).rotation.z = -.19*s;
    ball(ivory,x,.931,.075,.234,.215,.185);
    ball("#3d4060",s*.219,.949,.238,.066,.088,.024).rotation.z = .37*s;
    ball("#596787",s*.426,.907,.216,.023,.051,.016);
  }
  box(navy,0,.464,.351,.327,.058,.031,.012);
  ball("#11708a",0,.246,.372,.084,.084,.019);
  ball("#49efba",0,.25,.389,.054,.054,.015);
}

const builders = {1004: noodles, 1006: payday, 1008: fan, 1010: icedCoffee,
  1011: mooncake, 1014: skillet, 1015: earbuds};

export function goodie(id, kit) {
  builders[id]?.(kit);
}
