// 每个小图案都以 (0,0) 为中心，轮廓画在 ±14 内。共用团团的暖色描边。
const star = '<path d="M-3-6Q0-19 4-6Q20-6 9 3Q13 17 0 10Q-13 17-9 3Q-20-6-3-6Z" fill="#ffcf37"/><path d="M-2-4L1-8" stroke="#fff8b3"/>';
const wink = '<path d="M0-13Q1-1 10 0Q1 2 0 13Q-2 2-10 0Q-2-2 0-13Z" fill="#fff8ba" stroke="#d57924"/>';
const note = '<path d="M-3 4V-12Q5-10 10-3Q11 3 3-1V8C0 16-15 14-11 7Q-9 3-3 4Z" fill="#ff5681"/><path d="M-8 8L-6 7" stroke="#fff"/>';
const feather = '<path d="M-9 8C-12-3 1-18 10-11Q15-6 8 0L3 1L5 4Q-2 10-9 8Z" fill="#ffda52"/><path d="M-11 12Q-6 4 5-6" fill="none" stroke="#c46a21"/>';
const bolt = '<path d="M0-13H11L3-2H11L-7 14L-3 3H-11Z" fill="#ffcc22"/>';
const puff = '<path d="M-5 9C-16 10-17-5-9-5C-10-15 6-14 7-6C19-6 14 10 8 8C6 14-4 15-5 9Z" fill="#fff8df" stroke="#b67553"/>';
const bubble = '<circle r="10" fill="#89e4f1" stroke="#42669e"/><path d="M-6 0Q-6-5-2-6" stroke="#fff" stroke-width="3" fill="none"/><circle cx="4" cy="5" r="2" fill="#fff" stroke="none"/>';
const coin = '<circle r="12" fill="#ed9422"/><circle cy="-1" r="10" fill="#ffdb46" stroke="#cb6922"/><path d="M-4-6L0-1L4-6M0-1V5M-4-1H4M-4 2H4" stroke="#b8541d" fill="none"/>';
const petal = '<path d="M0 13Q-20-5-6-12L0-8L5-13C17-9 8 12 0 13Z" fill="#ff9fbe" stroke="#bd3864"/><path d="M0 9L-1 1" stroke="#e65d7c"/>';
const flower = '<path d="M-5-6Q0-20 5-6Q19-7 9 4Q13 17 0 10Q-13 17-9 4Q-20-7-5-6Z" fill="#ff5e8f" stroke="#af2e67"/><circle r="4" fill="#ffdb4f" stroke="#fff1da"/>';
const paper = '<path d="M-12-10L7-13Q6-2 12 9L-6 12Q-12 2-12-10Z" fill="#fff6d8"/><path d="M-7-5L3-7" stroke="#f04a50" stroke-width="3"/><path d="M-6 0L4-2M-4 5L2 4"/>';
const parcel = '<path d="M-12-7L0-12L12-7V7L0 13L-12 7Z" fill="#ffd189"/><path d="M-12-7L0-2L12-7M0-2V12" fill="none"/><path d="M-5-9L6-5V1" fill="none" stroke-width="4" stroke="#ff6d2b"/>';
const chili = '<path d="M-13 8Q-2 8 1-6Q5-14 11-6Q14 8-7 11Z" fill="#f63b35"/><path d="M0-6Q4-12 7-8L10-14L12-13L10-8L13-4L7-6L4-3L4-6Z" fill="#74c644"/><path d="M1 0L4-4" stroke="#ffd7ab"/>';
const ice = '<path d="M-11-7L-2-12L11-7V7L2 12L-11 7Z" fill="#b6efff" stroke="#3c659c"/><path d="M-10-6L2-2L10-6L2-2V10" fill="none" stroke="white"/>';
const splash = '<path d="M-3-13Q16 0 7 10Q-9 18-8 3Z" fill="#8c462c"/><path d="M-3 1Q-6 7-1 8" fill="none" stroke="#ffdaa7"/>';
const nut = '<path d="M-9 12Q-16-6 8-12Q15 8-9 12Z" fill="#ffbd51"/><path d="M-6 8L5-7" stroke="#c67829"/>';
const moon = '<path d="M5-13C-10-5 1 9 13 4C9 18-14 14-12-2Q-10-13 5-13Z" fill="#ffda4e"/>';
const egg = '<path d="M-11 5Q-17-3-8-8Q-3-16 6-9Q16-7 12 3Q13 13 1 12Q-9 13-11 5Z" fill="#fffbee"/><circle r="6" fill="#ffad1c" stroke="#ee8613"/><circle cx="-2" cy="-2" r="1.7" fill="white" stroke="none"/>';
const signal = '<path d="M-4-6Q4 0-4 6M2-12Q16 0 2 12" fill="none" stroke="#116581" stroke-width="5"/><circle cx="-10" r="3" fill="#61e5da"/>';

// 大图案、小图案、笔触颜色。每次命中从同一组轨迹采样，慢放和回放也能对齐。
const motifs = {
  1001: [paper, wink, "#ff9341"], 1002: [puff, bolt, "#54bff2"],
  1003: [bolt, puff, "#fe595f"], 1004: [chili, puff, "#ff7733"],
  1005: [note, feather, "#f9aa25"], 1006: [coin, wink, "#ffac26"],
  1007: [parcel, star, "#18bddd"], 1008: [flower, petal, "#fc6b9d"],
  1009: [star, wink, "#c85efe"], 1010: [ice, splash, "#ae6742"],
  1011: [nut, moon, "#ea862a"], 1012: [moon, star, "#609af1"],
  1013: [bubble, puff, "#32c9c7"], 1014: [egg, star, "#ffbe27"],
  1015: [signal, note, "#3ad5ca"],
};

// x, y, 大小, 自转角。斜上方略密一些，留出脚下的影子。
const destinations = [
  [66,-65,.95,38], [-42,-79,.77,-69], [98,-7,.78,-52], [-81,-20,.67,52],
  [55,44,.60,-29], [19,-83,.70,84], [-34,43,.55,62],
];

function scatter(node, [x,y,size,turn], duration) {
  const keys = [0, .18, .42, .72, 1].map((t, i) => {
    const radius = 1 - (1-t) ** 3;
    const lift = 43*t*t - 28*t;
    const zoom = size * [.22,1.07,1,.91,.43][i];
    return {
      offset:t, opacity:[0,1,1,.92,0][i],
      transform:`translate(${x*radius}px,${y*radius+lift}px) rotate(${turn*(t-.32)}deg) scale(${zoom})`,
    };
  });
  node.animate(keys, {duration, fill:"both"});
}

// 一次只创建一层矢量粒子，所有路径来自本地常量。整组随攻方朝向镜像。
export function burst(layer, id, x, y, scale, dir, speed) {
  const [main, detail, color] = motifs[id] ?? [star, wink, "#ffb42d"];
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("viewBox", "-120 -120 240 240");
  svg.setAttribute("class", "prop-burst");
  const radius = 120 * scale;
  Object.assign(svg.style, {
    position:"absolute", left:`${x-radius}px`, top:`${y-radius}px`,
    width:`${2*radius}px`, height:`${2*radius}px`, pointerEvents:"none",
    transform:dir < 0 ? "scaleX(-1)" : "none",
  });
  const duration = 600 / speed;
  const marks = [main,detail,detail,main,wink,detail,wink];
  svg.innerHTML = `<g fill="${color}" stroke-linejoin="round" stroke="#fff4d2" stroke-width="1.5">
    <path d="M10-12Q37-47 56-42Q60-32 10-12M18 4Q57-2 62 10Q63 20 18 4M-7-20Q-30-62-18-62Q-10-65-7-20M-12 10Q-54 37-54 27Q-48 18-12 10Z"/>
    <path d="M-16-7L-46-13L-34-25ZM6 16L29 46L15 49Z" fill="#fff7be"/>
  </g>` + marks.map(mark =>
    `<g stroke="#693948" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${mark}</g>`
  ).join("");
  layer.appendChild(svg);
  const [flash, ...bits] = svg.children;
  for (const node of svg.children) node.style.transformOrigin = "0 0";
  flash.animate([
    {transform:"scale(.29) rotate(-18deg)", opacity:1},
    {transform:"scale(.94) rotate(-5deg)", opacity:1, offset:.32},
    {transform:"scale(1.23) rotate(3deg)", opacity:0},
  ], {duration:duration*.48, fill:"both"});
  bits.forEach((node,i) => scatter(node, destinations[i], duration*(1-i*.029)));
  svg.animate([{opacity:1}, {opacity:1, offset:.84}, {opacity:0}], duration).onfinish = () => svg.remove();
}

// 情绪漫画粒子：挨打飞溅的晶莹泪滴与发怒鼓起的暴怒青筋/气团。
const teardrop = '<path d="M0-13C6-4 11 2 9 8C7 14-7 14-9 8C-11 2-6-4 0-13Z" fill="#7be5ff" stroke="#2c66a8" stroke-width="2.2"/><ellipse cx="-3" cy="4" rx="2.2" ry="3.8" fill="#ffffff" stroke="none"/>';
const angerMark = '<g fill="none" stroke="#ef233c" stroke-width="3.6" stroke-linecap="round"><path d="M-11-4Q-4-4-4-11M11-4Q4-4 4-11M-11 4Q-4 4-4 11M11 4Q4 4 4 11"/></g>';
const steamPuff = '<path d="M-6 7C-13 7-13-4-7-4C-7-12 5-12 6-5C14-5 12 7 6 7Z" fill="#fff5eb" stroke="#c84b31" stroke-width="2"/>';

export function emotionBurst(layer, kind, x, y, scale, dir, speed) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("viewBox", "-120 -120 240 240");
  svg.setAttribute("class", "emotion-burst");
  const radius = 105 * scale;
  Object.assign(svg.style, {
    position: "absolute", left: `${x - radius}px`, top: `${y - radius}px`,
    width: `${2 * radius}px`, height: `${2 * radius}px`, pointerEvents: "none",
    transform: dir < 0 ? "scaleX(-1)" : "none",
  });
  const isAnger = kind === "anger";
  const isStars = kind === "stars";
  const heavy = kind === "tears_heavy";
  const duration = (isStars ? 860 : isAnger ? 680 : heavy ? 720 : 560) / speed;

  if (isStars) {
    // 胜利转鼻子吹出的星星彩光
    const bits = [
      [star, 46, -56, .95, 54], [wink, -38, -68, .85, -42],
      [star, 78, -16, .78, 72], [wink, 24, -84, .72, -30],
      [star, -56, -24, .74, -64], [wink, 62, 26, .66, 48],
    ];
    svg.innerHTML = bits.map(([shape]) =>
      `<g stroke="#693948" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${shape}</g>`
    ).join("");
    layer.appendChild(svg);
    [...svg.children].forEach((node, i) => {
      node.style.transformOrigin = "0 0";
      const [, dx, dy, sz, rot] = bits[i];
      node.animate([
        { transform: "translate(0px,0px) scale(.2) rotate(0deg)", opacity: 0 },
        { transform: `translate(${dx * .62}px,${dy * .68}px) scale(${sz * 1.12}) rotate(${rot * .5}deg)`, opacity: 1, offset: .3 },
        { transform: `translate(${dx}px,${dy}px) scale(${sz}) rotate(${rot}deg)`, opacity: .95, offset: .72 },
        { transform: `translate(${dx * 1.2}px,${dy - 14}px) scale(${sz * .4}) rotate(${rot * 1.3}deg)`, opacity: 0 },
      ], { duration: duration * (1 - i * .03), fill: "both" });
    });
  } else if (isAnger) {
    svg.innerHTML = `<g>${angerMark}</g><g>${steamPuff}</g><g>${steamPuff}</g>`;
    layer.appendChild(svg);
    const [vein, p1, p2] = svg.children;
    for (const node of svg.children) node.style.transformOrigin = "0 0";
    vein.animate([
      { transform: "translate(18px,-36px) scale(.2) rotate(-18deg)", opacity: 0 },
      { transform: "translate(24px,-50px) scale(1.25) rotate(6deg)", opacity: 1, offset: .26 },
      { transform: "translate(26px,-54px) scale(1.05) rotate(-4deg)", opacity: 1, offset: .68 },
      { transform: "translate(28px,-64px) scale(.75) rotate(8deg)", opacity: 0 },
    ], { duration, fill: "both" });
    p1.animate([
      { transform: "translate(-16px,-34px) scale(.25)", opacity: 0 },
      { transform: "translate(-34px,-58px) scale(.85)", opacity: .95, offset: .35 },
      { transform: "translate(-48px,-82px) scale(.4)", opacity: 0 },
    ], { duration: duration * .88, fill: "both" });
    p2.animate([
      { transform: "translate(10px,-32px) scale(.25)", opacity: 0 },
      { transform: "translate(38px,-66px) scale(.72)", opacity: .9, offset: .4 },
      { transform: "translate(54px,-88px) scale(.35)", opacity: 0 },
    ], { duration: duration * .92, fill: "both" });
  } else {
    const drops = heavy
      ? [[-46, -54, .95, -52], [44, -52, .92, 48], [-74, -22, .80, -76], [70, -24, .76, 72], [-22, -68, .66, -24]]
      : [[-48, -46, .88, -50], [42, -44, .82, 46], [-66, -16, .68, -72]];
    svg.innerHTML = drops.map(() => `<g>${teardrop}</g>`).join("");
    layer.appendChild(svg);
    [...svg.children].forEach((node, i) => {
      node.style.transformOrigin = "0 0";
      const [dx, dy, sz, rot] = drops[i];
      node.animate([
        { transform: "translate(0px,-6px) scale(.25) rotate(0deg)", opacity: 0 },
        { transform: `translate(${dx * .55}px,${dy * .85}px) scale(${sz}) rotate(${rot * .6}deg)`, opacity: 1, offset: .28 },
        { transform: `translate(${dx}px,${dy + 26}px) scale(${sz * .92}) rotate(${rot}deg)`, opacity: .95, offset: .72 },
        { transform: `translate(${dx * 1.15}px,${dy + 62}px) scale(${sz * .45}) rotate(${rot * 1.2}deg)`, opacity: 0 },
      ], { duration: duration * (1 - i * .04), fill: "both" });
    });
  }
  svg.animate([{ opacity: 1 }, { opacity: 1, offset: .85 }, { opacity: 0 }], duration).onfinish = () => svg.remove();
}
