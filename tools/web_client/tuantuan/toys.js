// 道具的局部原点是团团的握点。Y 轴朝尖端，正面朝 +Z。
// 可动部分在合批时保留局部坐标，动画可按高度做挤压和回弹。
const ink = "#392e52", cream = "#fff7dc", lemon = "#ffda43", mango = "#ff9926";
const coral = "#fe4b5f", berry = "#bc2448", teal = "#21bfae", navy = "#364976";
const sides = [-1, 1];

function flyer({ball, box, ring, tube, star}) {
  // 卷口和右侧露出的纸沿。
  tube("#ffdc9e", 0, .635, 0, .225, .203, 1.72);
  tube(cream, 0, .645, 0, .229, .206, 1.67);
  box("#ffdda5", .174, .855, .15, .082, 1.26, .038, .016).rotation.y = .51;
  tube("#915a50", 0, 1.493, 0, .178, .178, .012);
  for (const [y, r] of [[1.49,.205], [1.502,.121], [-.21,.185]]) {
    ring(cream, 0, y, 0, r, .025).rotation.x = Math.PI / 2;
  }
  box(coral, 0, 1.289, .218, .298, .16, .051).rotation.z = .04;
  for (const [y, w] of [[1.10,.3], [.982,.247], [.864,.271]]) {
    box(navy, -.017, y, .222, w, .05, .039, .017);
  }
  tube(coral, 0, .603, 0, .242, .24, .163);
  for (const side of sides) {
    ball(coral, side * .195, .64, .206, .135, .12, .073).rotation.z = side * .46;
    box(berry, side * .115, .443, .247, .117, .309, .048).rotation.z = side * .49;
  }
  star(lemon, 0, .612, .309, .167);
}

function saddle({ball, tube, line, box}) {
  tube("#86a9c9", 0, .195, 0, .122, .094, .848);
  tube(navy, 0, .565, 0, .17, .155, .172);
  for (const side of sides) {
    line(navy, [[-.416,.78,side*.133],[0,.555,side*.074],[.398,.768,side*.106]], .047);
  }

  // 车座前窄后宽，侧影保留一条深色滚边。
  for (const [color, y, ry] of [[navy,.788,.171], ["#ffb420",.897,.212]]) {
    const cushion = ball(color, 0, y, 0, .731, ry, .473);
    const v = cushion.geometry.attributes.position;
    for (let i = 0; i < v.count; i++) {
      const x = v.getX(i);
      v.setY(i, v.getY(i) + .35*x*(x - 1));
      v.setZ(i, v.getZ(i) * (1 - .5*x));
    }
    cushion.geometry.computeVertexNormals();
  }
  line(cream, [[-.461,1.034,.429],[-.301,1.045,.447],[-.135,1.027,.419]], .026);
  box(coral, -.597, .821, 0, .154, .132, .396).rotation.z = -.23;
}

function stool({ball, box, line}) {
  // 交叠的两对凳脚在正反面都有转轴，旋转时仍能看到交叉结构。
  for (const z of [-.305, .305]) {
    for (const s of sides) {
      const color = s === 1 ? "#fc4959" : "#dc2747";
      box(color, 0, .347, z + s*.064, .168, 1.358, .13).rotation.z = s*.796;
      box(berry, s*.499, -.161, z+s*.064, .235, .121, .162);
    }
    const face = Math.sign(z);
    ball(cream, 0, .344, z + face*.127, .115, .115, .042);
    ball(mango, 0, .344, z + face*.169, .053, .053, .018);
  }
  for (const side of sides) {
    box(coral, side*.359, 0, 0, .125, .128, .698);
  }
  box(berry, 0, .854, 0, 1.268, .206, .854, .077);
  box(coral, 0, .957, 0, 1.362, .235, .944, .106);
  box("#fa7985", 0, 1.039, 0, 1.273, .101, .849);
  box(ink, 0, .943, .47, .504, .104, .033, .015);
  box(berry, 0, 1.091, 0, .606, .016, .186);
  line("#ffd2bc", [[-.562,1.039,.422], [-.492,1.058,.438], [-.304,1.058,.438]], .022);
}

function chicken({ball, tube}) {
  ball(lemon, 0, .208, 0, .318, .451, .281);
  ball("#fff29d", 0, .207, .17, .203, .314, .124);
  for (const s of sides) {
    ball(mango, s*.155, -.173, .082, .142, .092, .16);
    ball("#ffbb29", s*.283, .29, .016, .111, .225, .16).rotation.z = s*.54;
    ball(coral, s*.145, .65, .175, .142, .108, .089).rotation.z = s*.18;
  }
  tube(lemon, 0, .792, 0, .177, .146, .76);
  ball(berry, 0, .646, .227, .092, .083, .07);

  ball(lemon, 0, 1.176, 0, .345, .353, .302);
  for (const s of [-1,0,1]) {
    ball(coral, s*.131, 1.493 - .061*Math.abs(s), -.029, .086, .151, .099).rotation.z = -s*.47;
  }
  for (const s of sides) {
    // 鼓起来的眼睛和喙，侧面也能读到表情。
    ball(cream, s*.162, 1.279, .219, .137, .138, .121);
    ball(ink, s*.15, 1.282, .305, .081, .091, .06);
    ball("#ffffff", s*.151-.019, 1.316, .364, .027);
    ball("#ff8a52", s*.246, 1.134, .192, .063, .047, .044);
  }
  ball("#ff762d", 0, 1.041, .306, .194, .172, .166);
  ball(ink, 0, 1.042, .421, .14, .12, .066);
  ball("#ff7182", 0, .981, .462, .084, .045, .023);
}

function courier({box, line, ring, star}) {
  box("#174d81", 0, .06, 0, .245, .481, .248, .081);
  box("#158ec0", 0, .668, 0, 1.302, 1.043, .958, .12);
  box("#32c4df", 0, .691, .01, 1.316, .902, .973, .105);
  line(navy, [[-.28,1.25,0],[-.199,1.438,0],[.199,1.438,0],[.28,1.25,0]], .062);
  box(navy, 0, 1.083, 0, 1.354, .234, 1.018, .084);
  box("#168bd9", 0, 1.179, 0, 1.398, .196, 1.041, .092);

  for (const s of sides) {
    box(navy, s*.501, .622, .49, .093, .772, .034);
    box(mango, s*.501, .961, .516, .12, .128, .055);
    box(cream, s*.661, .662, 0, .03, .146, .794, .014);
  }
  // 星星快递徽章和两道速度线。
  for (const [y,w] of [[.773,.367],[.622,.244]]) {
    box(cream, -.2, y, .499, w, .092, .044);
  }
  ring(navy, .104, .679, .516, .208, .058);
  star(lemon, .104, .683, .575, .243);
}

function lightPen({ball, box, star, tube}) {
  tube("#817cd0", 0, .253, 0, .164, .129, .928);
  ball(navy, 0, -.194, 0, .142, .078, .14);
  box("#ff5489", 0, .403, .153, .126, .245, .049);
  tube(navy, 0, .705, 0, .191, .172, .127);
  tube(lemon, 0, .796, 0, .114, .187, .097);
  tube("#ff5997", 0, 1.048, 0, .051, .093, .44);
  star("#ff5c8b", 0, 1.241, -.005, .361, .113);
  star(lemon, 0, 1.247, .096, .285, .085);
  for (const s of sides) {
    ball(ink, s*.074, 1.247, .142, .027, .039, .016);
  }
  ball(cream, -.092, 1.278, .151, .016);
}

function moonToy({tube, ball, line, star}) {
  // 月牙形泡棉玩具，圆头饰以两颗糖果色小星星。
  tube("#83c5f5", 0, .279, 0, .119, .111, .972);
  ball(navy, 0, -.201, 0, .146, .084, .142);
  tube(navy, 0, .488, 0, .159, .147, .202);
  tube(lemon, 0, .62, 0, .166, .152, .093);
  line("#5e81dc", [[-.472,1.335,0],[-.365,.921,0],[0,.781,0],[.365,.921,0],[.472,1.335,0]], .115);
  line("#beeefb", [[-.428,1.123,.072],[-.302,.944,.072],[0,.845,.072],[.302,.944,.072],[.428,1.123,.072]], .063);
  for (const s of sides) {
    ball(coral, s*.47, 1.347, 0, .174, .201, .172);
    star(lemon, s*.47, 1.362, .146, .13);
  }
  star(lemon, 0, .801, .146, .213);
}

function plunger({T, add, tube, ball, ring, line}) {
  tube("#ffb867", 0, .364, 0, .105, .12, 1.178);
  ball("#cc7144", 0, -.166, 0, .131, .112, .131);
  tube(teal, 0, .772, 0, .142, .131, .169);
  tube(berry, 0, .962, 0, .189, .174, .224);
  const profile = [[0,.959],[.167,.959],[.235,1.018],[.366,1.064],[.472,1.172],
    [.516,1.294],[.532,1.392],[.431,1.392],[.41,1.293],[.37,1.215],[.247,1.126],[0,1.085]];
  add(new T.LatheGeometry(profile.map(([r,y]) => new T.Vector2(r,y)), 28), coral);
  ring(berry, 0, 1.388, 0, .503, .079).rotation.x = Math.PI / 2;
  ring("#ff5269", 0, 1.423, 0, .5, .064).rotation.x = Math.PI / 2;
  line("#ffb69f", [[-.342,1.281,.378],[-.27,1.193,.398],[-.142,1.123,.416]], .031);
}

export function toy(id, kit) {
  switch (id) {
    case 1001: return flyer(kit);
    case 1002: return saddle(kit);
    case 1003: return stool(kit);
    case 1005: return chicken(kit);
    case 1007: return courier(kit);
    case 1009: return lightPen(kit);
    case 1012: return moonToy(kit);
    case 1013: return plunger(kit);
  }
}
