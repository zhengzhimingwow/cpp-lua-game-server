// ============================================================================
// 高颜值软萌「国潮奶凶猫」7 关节分层骨骼 v4
// 视觉升级：
//   - 温暖深巧克力棕描边 (#4a3228) 替代生硬纯黑线
//   - 奶油立体径向渐变 + 软糯包子脸腮红 + 水灵双高光大眼
//   - 待机手臂自然垂放在胖肚皮两侧（彻底告别僵尸/机器人横臂）
//   - 武器依然真实夹在掌心与前景肉垫猫爪之间，平时软萌、开打反差奶凶！
// ============================================================================

const LINE = 'stroke="#4a3228" stroke-width="2.8" stroke-linejoin="round" stroke-linecap="round"';
const LINE_THIN = 'stroke="#4a3228" stroke-width="2.1" stroke-linejoin="round" stroke-linecap="round"';

const CAT_SKINS = {
  1: {
    // 摸鱼三花猫：奶白大福 + 杏橘焦糖三花斑 + 青绿云纹盘扣睡衣 + 水润小蜜橘
    furHi: "#fffdf9", fur: "#fff5e6", furShade: "#eadbc8", belly: "#ffffff",
    stripe: "#ee964b", earIn: "#ffcad4", paw: "#fffaf0", pad: "#ff9ebb",
    eyeTop: "#7f4f24", eyeBot: "#e6b87d", blush: "#ff9ebb",
    headPatch: `
      <path d="M-31,-22 C-28,-37 -12,-39 -4,-26 C-12,-14 -26,-12 -31,-22 Z" fill="#f4a261" opacity="0.92"/>
      <path d="M12,-36 C26,-36 33,-24 31,-14 C20,-13 13,-22 12,-36 Z" fill="#5c534d" opacity="0.9"/>`,
    headAccessory: `
      <g transform="translate(0, -41)">
        <circle cx="0" cy="0" r="10.5" fill="#ff9f1c" ${LINE}/>
        <ellipse cx="-3" cy="-3.5" rx="3.2" ry="2" fill="#ffe599" opacity="0.85"/>
        <path d="M0,-10 Q9,-19 14,-11 Q7,-6 0,-10 Z" fill="#40c9a2" ${LINE_THIN}/>
      </g>`,
    bodyAccessory: `
      <path d="M-24,-14 Q0,-8 24,-14 C27,-2 28,10 25,18 Q0,23 -25,18 C-28,10 -27,-2 -24,-14 Z" fill="#52b788" ${LINE}/>
      <path d="M0,-10 L0,20" stroke="#4a3228" stroke-width="2.2"/>
      <path d="M-5,-3 L5,-3 M-5,4 L5,4 M-5,11 L5,11" stroke="#ffe599" stroke-width="2.6" stroke-linecap="round"/>
      <path d="M-18,2 Q-13,-4 -8,2 Q-13,6 -18,2 Z M9,8 Q14,2 19,8 Q14,12 9,8 Z" fill="#ff9f1c" opacity="0.85"/>`,
    shoe: "#ffd166",
    zenEyes: true,
  },
  2: {
    // 暴躁大橘猫：奶橘焦糖渐变 + 软白小圆肚 + 国潮红黑功夫发带 + 奶凶虎牙
    furHi: "#ffc178", fur: "#ffa447", furShade: "#e8822a", belly: "#fff8ec",
    stripe: "#c86419", earIn: "#ffb5c2", paw: "#fff8ec", pad: "#ff9ebb",
    eyeTop: "#8f4b00", eyeBot: "#ffd166", blush: "#ff8fa3",
    headPatch: `
      <path d="M-8,-35 L8,-35 M-6,-30 L6,-30 M0,-38 L0,-27" stroke="#c86419" stroke-width="2.8" stroke-linecap="round"/>
      <path d="M-32,-14 L-24,-13 M-32,-9 L-24,-9 M32,-14 L24,-13 M32,-9 L24,-9" stroke="#c86419" stroke-width="2.4" stroke-linecap="round"/>`,
    headAccessory: `
      <path d="M-31,-23 Q0,-30 31,-23 L30,-16 Q0,-22 -30,-16 Z" fill="#ef476f" ${LINE_THIN}/>
      <path d="M-29,-20 L-44,-26 L-40,-17 L-28,-17 Z" fill="#ef476f" ${LINE_THIN}/>
      <path d="M-29,-17 L-42,-10 L-37,-5 L-27,-14 Z" fill="#ff9f1c" ${LINE_THIN}/>`,
    bodyAccessory: `
      <path d="M-24,7 Q0,13 24,7 L23,14 Q0,19 -23,14 Z" fill="#4a3228" ${LINE_THIN}/>
      <path d="M-3,11 L-9,22 L-1,22 L2,13 L7,22 L14,19 L6,10 Z" fill="#ef476f" ${LINE_THIN}/>`,
    shoe: null,
  },
  3: {
    // 社畜狸花猫：奶灰软糯虎斑 + 委屈小黑眼圈 + 萌版白衬衫 + 歪歪红领带 + 迷你工牌
    furHi: "#d4dce6", fur: "#b0bcc9", furShade: "#8b98a8", belly: "#f8fafc",
    stripe: "#5b6777", earIn: "#f4b4c4", paw: "#f8fafc", pad: "#ff9ebb",
    eyeTop: "#3d5a80", eyeBot: "#98c1d9", blush: "#ff9ebb",
    headPatch: `
      <path d="M-8,-35 L8,-35 M-6,-30 L6,-30 M0,-38 L0,-27" stroke="#5b6777" stroke-width="2.8" stroke-linecap="round"/>
      <ellipse cx="-13" cy="-8" rx="8.5" ry="4" fill="#9d8df1" opacity="0.4"/>
      <ellipse cx="13" cy="-8" rx="8.5" ry="4" fill="#9d8df1" opacity="0.4"/>`,
    headAccessory: ``,
    bodyAccessory: `
      <path d="M-23,-15 Q0,-10 23,-15 C26,-3 26,9 24,18 Q0,22 -24,18 C-26,9 -26,-3 -23,-15 Z" fill="#ffffff" ${LINE}/>
      <polygon points="-9,-15 0,-8 -13,-6" fill="#edf2f4" ${LINE_THIN}/>
      <polygon points="9,-15 0,-8 13,-6" fill="#edf2f4" ${LINE_THIN}/>
      <path d="M-3,-9 L4,-9 L13,11 L7,16 L-2,-1 Z" fill="#ef476f" ${LINE_THIN}/>
      <path d="M-7,-12 L-10,4 M3,-12 L-7,4" stroke="#4cc9f0" stroke-width="2"/>
      <rect x="-17" y="3" width="13" height="15" rx="3" fill="#72efdd" ${LINE_THIN}/>
      <circle cx="-10.5" cy="9.5" r="2.8" fill="#fff"/>`,
    shoe: "#4a4e69",
  },
  4: {
    // 拆家奶牛猫：纯白软团 + 可爱斜刘海黑斑 + 梦幻水蓝大眼 + 粉嫩吐舌 + 红金小卫衣
    furHi: "#ffffff", fur: "#fafbff", furShade: "#e2e6f0", belly: "#ffffff",
    stripe: "#3a3f4b", earIn: "#ffc2d1", paw: "#ffffff", pad: "#ff9ebb",
    eyeTop: "#0077b6", eyeBot: "#90e0ef", blush: "#ff9ebb",
    headPatch: `
      <path d="M-32,-17 C-30,-36 -8,-39 -1,-30 C-10,-16 -24,-12 -32,-17 Z" fill="#3a3f4b"/>
      <path d="M5,-37 C26,-38 34,-25 32,-15 C20,-14 12,-23 5,-37 Z" fill="#3a3f4b"/>`,
    headAccessory: ``,
    bodyAccessory: `
      <path d="M-24,-15 Q0,-10 24,-15 C27,-2 27,10 25,18 Q0,22 -25,18 C-27,10 -27,-2 -24,-15 Z" fill="#ef476f" ${LINE}/>
      <path d="M-8,-12 L-8,19 M8,-12 L8,19" stroke="#ffd166" stroke-width="2.2" opacity="0.8"/>
      <rect x="-12" y="4" width="24" height="11" rx="5" fill="#d62828" ${LINE_THIN}/>
      <path d="M-5,-11 L-5,0 M5,-11 L5,0" stroke="#fff" stroke-width="2.2" stroke-linecap="round"/>`,
    shoe: "#ef476f",
    derpTongue: true,
  },
  5: {
    // 广场舞白猫：蓬松奶油白团子 + 复古酷萌猫眼墨镜 + 丝滑大红飘逸丝巾 + 珍珠耳钉
    furHi: "#ffffff", fur: "#fffdff", furShade: "#ebe7f2", belly: "#ffffff",
    stripe: "#d8d4e3", earIn: "#ffc8dd", paw: "#ffffff", pad: "#ff9ebb",
    eyeTop: "#5e60ce", eyeBot: "#a0c4ff", blush: "#ffb3c6",
    headPatch: ``,
    headAccessory: `
      <g transform="translate(0, -14)">
        <ellipse cx="-13" cy="0" rx="11" ry="8" fill="#2b2d42" ${LINE_THIN}/>
        <ellipse cx="13" cy="0" rx="11" ry="8" fill="#2b2d42" ${LINE_THIN}/>
        <path d="M-2,-1 Q0,-3 2,-1" fill="none" stroke="#4a3228" stroke-width="2.6"/>
        <path d="M-19,-3 L-12,3 M7,-3 L14,3" stroke="#fff" stroke-width="2.2" stroke-linecap="round" opacity="0.6"/>
      </g>
      <circle cx="-29" cy="-12" r="3.2" fill="#fff8e7" ${LINE_THIN}/>`,
    bodyAccessory: `
      <path d="M-22,-15 Q0,-7 22,-15 L23,-6 Q0,1 -23,-6 Z" fill="#ff4d6d" ${LINE_THIN}/>
      <path d="M-20,-10 Q-40,-16 -52,-5 Q-42,6 -20,-3 Z" fill="#ff4d6d" ${LINE_THIN}/>
      <path d="M-18,-5 Q-35,4 -44,14 Q-31,16 -14,2 Z" fill="#e63946" ${LINE_THIN}/>`,
    shoe: null,
  },
  6: {
    // 扛把子黑猫：丝绒黑煤球 + 闪耀琥珀金大眼 + 金链子 + 潮酷金边小背心 + 软萌大红拳套
    furHi: "#565d73", fur: "#3c4154", furShade: "#262936", belly: "#5a6178",
    stripe: "#1e212b", earIn: "#d094ea", paw: "#ff4d6d", pad: "#ffd166",
    eyeTop: "#d97706", eyeBot: "#fde047", blush: "#ff8fa3",
    headPatch: ``,
    headAccessory: `<circle cx="-28" cy="-14" r="4" fill="none" stroke="#ffd166" stroke-width="2.8"/>`,
    bodyAccessory: `
      <path d="M-21,-15 L-11,-15 Q0,-6 11,-15 L21,-15 C24,-3 24,9 22,18 Q0,22 -22,18 C-24,9 -24,-3 -21,-15 Z" fill="#232634" ${LINE}/>
      <path d="M-21,-15 L-11,-15 Q0,-6 11,-15 L21,-15" fill="none" stroke="#ffd166" stroke-width="2.5"/>
      <path d="M-13,-12 Q0,4 13,-12" fill="none" stroke="#ffd166" stroke-width="5" stroke-dasharray="4 3" stroke-linecap="round"/>`,
    shoe: "#343a40",
    boxingGlove: true,
  },
};

// 水灵大眼 + 奶凶动态表情
export function renderCatFace(speciesId, expr = "idle") {
  const sk = CAT_SKINS[Number(speciesId)] || CAT_SKINS[2];
  const lx = -13, rx = 13, y = -13;

  const blushHtml = `
    <ellipse cx="${lx - 7}" cy="${y + 7}" rx="6.5" ry="3.6" fill="${sk.blush}" opacity="0.52"/>
    <ellipse cx="${rx + 7}" cy="${y + 7}" rx="6.5" ry="3.6" fill="${sk.blush}" opacity="0.52"/>`;

  let eyesHtml = "";
  if (expr === "hit") {
    eyesHtml = `
      <path d="M${lx - 5},${y - 4} L${lx + 4},${y} L${lx - 5},${y + 4}" fill="none" stroke="#4a3228" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"/>
      <path d="M${rx + 5},${y - 4} L${rx - 4},${y} L${rx + 5},${y + 4}" fill="none" stroke="#4a3228" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"/>
      <path d="M-34,-6 Q-44,-10 -40,1 Q-36,6 -34,-6 Z" fill="#72efdd" stroke="#4a3228" stroke-width="1.8"/>
      <path d="M34,-6 Q44,-10 40,1 Q36,6 34,-6 Z" fill="#72efdd" stroke="#4a3228" stroke-width="1.8"/>`;
  } else if (expr === "dizzy") {
    eyesHtml = `
      <g stroke="#4a3228" stroke-width="2.5" fill="none" stroke-linecap="round">
        <circle cx="${lx}" cy="${y}" r="5.5"/><circle cx="${lx}" cy="${y}" r="1.8"/>
        <circle cx="${rx}" cy="${y}" r="5.5"/><circle cx="${rx}" cy="${y}" r="1.8"/>
      </g>
      <g transform="translate(0, -49)">
        <ellipse cx="0" cy="0" rx="28" ry="7" fill="none" stroke="#ffd166" stroke-width="2.4" stroke-dasharray="5 4"/>
        <text x="-30" y="5" font-size="14">⭐</text><text x="16" y="-2" font-size="14">💫</text>
      </g>`;
  } else if (expr === "ko") {
    eyesHtml = `
      <g stroke="#4a3228" stroke-width="3" fill="none" stroke-linecap="round">
        <path d="M${lx - 4},${y - 4} L${lx + 4},${y + 4} M${lx + 4},${y - 4} L${lx - 4},${y + 4}"/>
        <path d="M${rx - 4},${y - 4} L${rx + 4},${y + 4} M${rx + 4},${y - 4} L${rx - 4},${y + 4}"/>
      </g>`;
  } else if (expr === "victory") {
    eyesHtml = `
      <path d="M${lx - 6},${y + 1} Q${lx},${y - 7} ${lx + 6},${y + 1}" fill="none" stroke="#4a3228" stroke-width="3.2" stroke-linecap="round"/>
      <path d="M${rx - 6},${y + 1} Q${rx},${y - 7} ${rx + 6},${y + 1}" fill="none" stroke="#4a3228" stroke-width="3.2" stroke-linecap="round"/>
      <text x="-10" y="-46" font-size="19">👑</text>`;
  } else if (sk.zenEyes && expr === "idle") {
    eyesHtml = `
      <path d="M${lx - 6},${y} Q${lx},${y + 3} ${lx + 6},${y}" fill="none" stroke="#4a3228" stroke-width="3" stroke-linecap="round"/>
      <path d="M${rx - 6},${y} Q${rx},${y + 3} ${rx + 6},${y}" fill="none" stroke="#4a3228" stroke-width="3" stroke-linecap="round"/>`;
  } else {
    // 水灵灵双高光萌系猫眼（attack 时加奶凶小眉头与 💢）
    const eyeFill = (cx) => `
      <ellipse cx="${cx}" cy="${y}" rx="6.6" ry="7.2" fill="#2d201c"/>
      <ellipse cx="${cx}" cy="${y + 2.2}" rx="4.6" ry="3.4" fill="${sk.eyeBot}" opacity="0.9"/>
      <circle cx="${cx}" cy="${y - 0.5}" r="3.4" fill="#2d201c"/>
      <circle cx="${cx - 2.2}" cy="${y - 2.8}" r="2.3" fill="#ffffff"/>
      <circle cx="${cx + 2.2}" cy="${y + 2.4}" r="1.1" fill="#ffffff"/>`;
    const angryBrows = expr === "attack"
      ? `<path d="M${lx - 7},${y - 10} L${lx + 6},${y - 6} M${rx + 7},${y - 10} L${rx - 6},${y - 6}" stroke="#4a3228" stroke-width="3" stroke-linecap="round"/>
         <path d="M24,-35 Q28,-35 28,-39 M32,-39 Q32,-35 36,-35 M36,-31 Q32,-31 32,-27 M28,-27 Q28,-31 24,-31"
               fill="none" stroke="#ff4d6d" stroke-width="3" stroke-linecap="round"/>`
      : ``;
    eyesHtml = `${eyeFill(lx)}${eyeFill(rx)}${angryBrows}`;
  }

  let mouthHtml = "";
  if (expr === "attack") {
    mouthHtml = `
      <path d="M-7,-1 Q0,-7 7,-1 Q6,6 0,6 Q-6,6 -7,-1 Z" fill="#ff5d8f" ${LINE_THIN}/>
      <polygon points="-4,-1 -1,-1 -2.5,2.5" fill="#fff"/>
      <polygon points="1,-1 4,-1 2.5,2.5" fill="#fff"/>`;
  } else if (expr === "hit" || expr === "ko") {
    mouthHtml = `<ellipse cx="0" cy="0" rx="5" ry="4.2" fill="#ff5d8f" ${LINE_THIN}/>`;
  } else if (sk.derpTongue) {
    mouthHtml = `
      <path d="M-6,-2 Q-3,1 0,-2 Q3,1 6,-2" fill="none" stroke="#4a3228" stroke-width="2.4" stroke-linecap="round"/>
      <path d="M0,-1 Q4,8 8,3 Q9,-1 4,-2 Z" fill="#ff8fa3" ${LINE_THIN}/>`;
  } else {
    // 软萌 W 猫嘴 + 可爱迷你小尖牙
    mouthHtml = `
      <path d="M-7,-2 Q-3.5,2.5 0,-1.5 Q3.5,2.5 7,-2" fill="none" stroke="#4a3228" stroke-width="2.4" stroke-linecap="round"/>
      <polygon points="3.5,-1 6,-1 4.8,2.2" fill="#fff"/>`;
  }

  return `${blushHtml}${eyesHtml}
    <path d="M-2.8,-6.5 Q0,-8.5 2.8,-6.5 Q0,-3.5 -2.8,-6.5 Z" fill="#ff8fa3" stroke="#4a3228" stroke-width="1.3"/>
    ${mouthHtml}`;
}

let uidSeq = 0;

// 构造高颜值软萌 7 关节分层猫骨骼
export function buildRigSVG(speciesId) {
  const sid = Number(speciesId) || 2;
  const sk = CAT_SKINS[sid] || CAT_SKINS[2];
  const gid = `cat_${sid}_${++uidSeq}`;

  const legDraw = (isFront) => {
    const footFill = sk.shoe || sk.paw;
    return `
      <path d="M-7,-2 C-8,9 -6,16 0,17 C7,17 9,9 8,-2 Z" fill="${isFront ? `url(#${gid}_fur)` : sk.furShade}" ${LINE}/>
      <ellipse cx="3" cy="17" rx="10.5" ry="6" fill="${footFill}" ${LINE}/>
      ${sk.shoe ? `<path d="M-4,19 Q3,21 11,19" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round"/>`
                : `<circle cx="9" cy="17" r="1.4" fill="#4a3228" opacity="0.45"/>`}`;
  };

  // 软糯圆润猫爪（盖在武器柄上方，平时自然下垂时像毛绒小短手）
  const frontGripFingers = sk.boxingGlove
    ? `<ellipse cx="1" cy="1" rx="11" ry="9.5" fill="#ff4d6d" ${LINE}/>
       <path d="M-5,-4 Q-3,4 -5,7" stroke="#4a3228" stroke-width="2.2" fill="none"/>
       <ellipse cx="4" cy="-3" rx="3.2" ry="2" fill="#ff9ebb" opacity="0.7"/>`
    : `<g>
         <ellipse cx="1" cy="1" rx="8.8" ry="7.6" fill="${sk.paw}" ${LINE}/>
         <circle cx="3" cy="2" r="3" fill="${sk.pad}" opacity="0.65"/>
         <path d="M-1,-4 Q1,0 0,5 M4,-4 Q6,0 5,5" fill="none" stroke="#4a3228" stroke-width="1.8" stroke-linecap="round"/>
       </g>`;

  const backPaw = sk.boxingGlove
    ? `<circle cx="20" cy="2" r="10.5" fill="#e63946" ${LINE}/>`
    : `<circle cx="20" cy="2" r="8.2" fill="${sk.paw}" ${LINE}/>
       <circle cx="21" cy="3" r="3.2" fill="${sk.pad}" opacity="0.8"/>`;

  return `<svg viewBox="-75 -92 270 232" class="rig-svg" overflow="visible">
    <defs>
      <radialGradient id="${gid}_fur" cx="38%" cy="30%" r="68%">
        <stop offset="0%" stop-color="${sk.furHi}"/>
        <stop offset="65%" stop-color="${sk.fur}"/>
        <stop offset="100%" stop-color="${sk.furShade}"/>
      </radialGradient>
      <radialGradient id="${gid}_belly" cx="50%" cy="35%" r="65%">
        <stop offset="0%" stop-color="#ffffff"/>
        <stop offset="100%" stop-color="${sk.belly}"/>
      </radialGradient>
    </defs>
    <g class="bone-root" transform="translate(60, 124)">
      <g class="bone-pelvis" transform="translate(0, -22)">
        <!-- 1. 蓬松软摇猫尾 -->
        <g class="bone-tail" transform="translate(-20, 4)">
          <path d="M0,0 C-18,2 -36,-10 -30,-30 C-26,-39 -14,-37 -16,-26 C-18,-15 -10,-8 0,-8"
                fill="url(#${gid}_fur)" ${LINE}/>
          <path d="M-27,-16 L-19,-18 M-28,-25 L-19,-26" stroke="${sk.stripe}" stroke-width="3" stroke-linecap="round"/>
        </g>

        <!-- 2. 后腿 -->
        <g class="bone-leg-back" transform="translate(-11, 12)">
          ${legDraw(false)}
        </g>

        <!-- 3. 后短手（待机自然垂在身右侧 64°，末端 x≈+30 完整露出不被肚皮挡住） -->
        <g class="bone-arm-back" transform="translate(21, -8) rotate(64)">
          <path d="M0,0 Q10,-1 19,2" stroke="#4a3228" stroke-width="14.5" stroke-linecap="round"/>
          <path d="M0,0 Q10,-1 19,2" stroke="${sk.furShade}" stroke-width="9" stroke-linecap="round"/>
          ${backPaw}
        </g>

        <!-- 4. 圆糯软萌胖肚皮躯干 + 都市穿搭 -->
        <g class="bone-torso">
          <path d="M-23,-16 C-29,2 -28,18 -14,22 L14,22 C28,18 29,2 23,-16 Z" fill="url(#${gid}_fur)" ${LINE}/>
          <ellipse cx="3" cy="5" rx="16.5" ry="15" fill="url(#${gid}_belly)"/>
          ${sk.bodyAccessory}
        </g>

        <!-- 5. 前腿 -->
        <g class="bone-leg-front" transform="translate(10, 12)">
          ${legDraw(true)}
        </g>

        <!-- 6. 黄金萌系大圆包子猫头 -->
        <g class="bone-head" transform="translate(1, -28)">
          <!-- 圆润小猫耳 -->
          <path d="M-26,-18 Q-32,-47 -6,-34 Z" fill="url(#${gid}_fur)" ${LINE}/>
          <path d="M26,-18 Q32,-47 6,-34 Z" fill="url(#${gid}_fur)" ${LINE}/>
          <path d="M-22,-23 Q-25,-39 -11,-32 Z" fill="${sk.earIn}"/>
          <path d="M22,-23 Q25,-39 11,-32 Z" fill="${sk.earIn}"/>
          <!-- 软糯包子腮帮大圆脸 -->
          <path d="M-33,-10 C-35,-29 -20,-39 0,-39 C20,-39 35,-29 33,-10 C36,1 27,13 0,13 C-27,13 -36,1 -33,-10 Z"
                fill="url(#${gid}_fur)" ${LINE}/>
          <!-- 奶白下巴 -->
          <path d="M-23,-4 Q0,-10 23,-4 Q21,10 0,10 Q-21,10 -23,-4 Z" fill="url(#${gid}_belly)" opacity="0.9"/>
          ${sk.headPatch}
          <!-- 软萌小胡须 -->
          <path d="M-35,-7 L-24,-6 M-35,-1 L-24,-1 M35,-7 L24,-6 M35,-1 L24,-1" stroke="#4a3228" stroke-width="1.9" stroke-linecap="round"/>
          <!-- 水灵大眼表情层 -->
          <g class="face-layer">${renderCatFace(sid, "idle")}</g>
          <!-- 头部穿搭插槽 -->
          ${sk.headAccessory}
        </g>

        <!-- 7. 前短手（主攻击手：待机自然垂在身左侧 116°，末端 x≈-30 与右爪对称露出） -->
        <g class="bone-arm-front" transform="translate(-21, -8) rotate(116)">
          <g class="punch-lines" opacity="0">
            <line x1="-22" y1="-8" x2="10" y2="-6" stroke="#fff3b0" stroke-width="4" stroke-linecap="round"/>
            <line x1="-28" y1="2" x2="14" y2="2" stroke="#ff9f1c" stroke-width="5" stroke-linecap="round"/>
            <line x1="-18" y1="11" x2="8" y2="9" stroke="#fff3b0" stroke-width="3.5" stroke-linecap="round"/>
          </g>
          <path d="M0,0 Q11,-1 21,2" stroke="#4a3228" stroke-width="15" stroke-linecap="round"/>
          <path d="M0,0 Q11,-1 21,2" stroke="url(#${gid}_fur)" stroke-width="9.5" stroke-linecap="round"/>
          <g class="bone-hand" transform="translate(23, 2)">
            <circle cx="-1" cy="1" r="7.5" fill="${sk.furShade}" stroke="#4a3228" stroke-width="2"/>
            <g class="weapon-socket"></g>
            <g class="paw-grip-front">${frontGripFingers}</g>
          </g>
        </g>
      </g>
    </g>
  </svg>`;
}

// 供选角卡、大厅、Boss 列表复用的高颜值软萌猫猫全身图（拉近取景让猫猫更大更清晰）
export function animalSVG(speciesId) {
  return buildRigSVG(speciesId).replace('viewBox="-75 -92 270 232"', 'viewBox="-6 -4 136 142"');
}

// ==================== 15 把温暖粗墨线国潮质感武器 ====================
export function weaponSVG(id) {
  const s = 'stroke="#4a3228" stroke-width="2.6" stroke-linejoin="round" stroke-linecap="round"';
  switch (Number(id)) {
    case 1001:
      return `<svg viewBox="0 0 64 64">
        <rect x="24" y="5" width="16" height="53" rx="6" fill="#fff8dc" ${s}/>
        <rect x="24" y="5" width="5" height="53" rx="3" fill="#ebd9a7"/>
        <ellipse cx="32" cy="8" rx="7.5" ry="3.2" fill="#f1faee" ${s}/>
        <rect x="27" y="16" width="10" height="5" fill="#ef476f"/>
        <line x1="27" y1="26" x2="37" y2="26" stroke="#3d5a80" stroke-width="2.4"/>
        <line x1="27" y1="32" x2="36" y2="32" stroke="#3d5a80" stroke-width="2.4"/>
        <line x1="27" y1="38" x2="35" y2="38" stroke="#3d5a80" stroke-width="2.4"/>
      </svg>`;
    case 1002:
      return `<svg viewBox="0 0 64 64">
        <rect x="28" y="30" width="8" height="28" rx="3" fill="#adb5bd" ${s}/>
        <path d="M10,24 Q28,10 54,19 Q56,31 38,33 L18,33 Q8,32 10,24 Z" fill="#ffb703" ${s}/>
        <path d="M16,22 Q32,16 48,21" fill="none" stroke="#fff3b0" stroke-width="2.6" stroke-linecap="round"/>
      </svg>`;
    case 1003:
      return `<svg viewBox="0 0 64 64">
        <path d="M14,12 L50,12 L55,54 L44,54 L41,28 L23,28 L20,54 L9,54 Z" fill="#ef476f" ${s}/>
        <path d="M16,16 L48,16 L47,23 L17,23 Z" fill="#ff9ebb" opacity="0.5"/>
        <ellipse cx="32" cy="19" rx="7" ry="2.8" fill="#4a3228"/>
      </svg>`;
    case 1004:
      return `<svg viewBox="0 0 64 64">
        <path d="M9,28 L55,28 Q50,55 32,55 Q14,55 9,28 Z" fill="#f4a261" ${s}/>
        <ellipse cx="32" cy="28" rx="23" ry="7.5" fill="#e76f51" ${s}/>
        <path d="M19,27 Q26,23 32,27 Q39,23 45,27" fill="none" stroke="#ffd166" stroke-width="3"/>
        <path d="M20,18 Q16,10 22,5 M32,16 Q28,8 34,3 M44,18 Q40,10 46,5" fill="none" stroke="#52b788" stroke-width="3.2" stroke-linecap="round"/>
      </svg>`;
    case 1005:
      return `<svg viewBox="0 0 64 64">
        <path d="M26,58 L27,32 Q20,10 34,8 Q46,9 43,28 L39,58 Z" fill="#ffd60a" ${s}/>
        <ellipse cx="40" cy="20" rx="8" ry="5.5" fill="#ef476f" ${s}/>
        <circle cx="31" cy="15" r="2.8" fill="#4a3228"/><circle cx="30" cy="14" r="1" fill="#fff"/>
      </svg>`;
    case 1006:
      return `<svg viewBox="0 0 64 64">
        <rect x="29" y="42" width="6" height="17" rx="2" fill="#8d5b34" ${s}/>
        <circle cx="32" cy="26" r="22" fill="#f4a261" ${s}/>
        <circle cx="32" cy="26" r="16" fill="#ffd166" stroke="#b5651d" stroke-width="2.2" stroke-dasharray="4 3"/>
        <text x="32" y="32" text-anchor="middle" font-size="14" font-weight="900" fill="#9b2226">加薪</text>
      </svg>`;
    case 1007:
      return `<svg viewBox="0 0 64 64">
        <path d="M22,12 Q32,4 42,12" fill="none" stroke="#4a3228" stroke-width="4" stroke-linecap="round"/>
        <rect x="10" y="13" width="44" height="40" rx="6" fill="#00b4d8" ${s}/>
        <rect x="10" y="13" width="44" height="11" rx="4" fill="#0077b6" ${s}/>
        <text x="32" y="42" text-anchor="middle" font-size="15" font-weight="900" fill="#fff">急送</text>
      </svg>`;
    case 1008:
      return `<svg viewBox="0 0 64 64">
        <path d="M32,54 L6,20 Q32,2 58,20 Z" fill="#ff4d6d" ${s}/>
        <path d="M32,54 L18,16 M32,54 L32,10 M32,54 L46,16" stroke="#ffd166" stroke-width="2.2"/>
        <circle cx="32" cy="52" r="4" fill="#ffd166" ${s}/>
      </svg>`;
    case 1009:
      return `<svg viewBox="0 0 64 64">
        <rect x="26" y="26" width="12" height="32" rx="5" fill="#6c757d" ${s}/>
        <rect x="28" y="34" width="4" height="10" rx="2" fill="#ff4d6d"/>
        <line x1="32" y1="26" x2="32" y2="4" stroke="#ff006e" stroke-width="5" stroke-linecap="round"/>
        <circle cx="32" cy="5" r="4.5" fill="#ff006e"/>
      </svg>`;
    case 1010:
      return `<svg viewBox="0 0 64 64">
        <polygon points="18,16 46,16 41,56 23,56" fill="#6f4e37" ${s}/>
        <rect x="14" y="12" width="36" height="6" rx="3" fill="#ffffff" ${s}/>
        <line x1="37" y1="2" x2="32" y2="26" stroke="#40c9a2" stroke-width="4" stroke-linecap="round"/>
        <rect x="24" y="24" width="8" height="8" rx="1.5" fill="#caf0f8" opacity="0.85"/>
        <rect x="33" y="33" width="7" height="7" rx="1.5" fill="#caf0f8" opacity="0.85"/>
      </svg>`;
    case 1011:
      return `<svg viewBox="0 0 64 64">
        <circle cx="32" cy="32" r="22" fill="#bc6c25" ${s}/>
        <circle cx="32" cy="32" r="16" fill="#dda15e" stroke="#603808" stroke-width="2.4"/>
        <text x="32" y="38" text-anchor="middle" font-size="14" font-weight="900" fill="#582f0e">五仁</text>
      </svg>`;
    case 1012:
      return `<svg viewBox="0 0 64 64">
        <rect x="28.5" y="24" width="7" height="36" rx="3" fill="#ced4da" ${s}/>
        <rect x="27" y="42" width="10" height="14" rx="2" fill="#495057" ${s}/>
        <path d="M13,5 Q13,27 32,27 Q51,27 51,5" fill="none" stroke="#4a3228" stroke-width="9" stroke-linecap="round"/>
        <path d="M13,5 Q13,27 32,27 Q51,27 51,5" fill="none" stroke="#e9ecef" stroke-width="4.5" stroke-linecap="round"/>
      </svg>`;
    case 1013:
      return `<svg viewBox="0 0 64 64">
        <rect x="28.5" y="24" width="7" height="35" rx="3" fill="#e6be9a" ${s}/>
        <path d="M12,24 Q32,2 52,24 Z" fill="#ef476f" ${s}/>
        <path d="M18,21 Q32,8 42,16" fill="none" stroke="#ff9ebb" stroke-width="2.5" stroke-linecap="round"/>
      </svg>`;
    case 1014:
      return `<svg viewBox="0 0 64 64">
        <rect x="28" y="36" width="8" height="23" rx="3.5" fill="#6c757d" ${s}/>
        <circle cx="32" cy="22" r="19" fill="#343a40" ${s}/>
        <circle cx="32" cy="22" r="13" fill="#495057" stroke="#adb5bd" stroke-width="1.8"/>
      </svg>`;
    case 1015:
      return `<svg viewBox="0 0 64 64">
        <rect x="16" y="12" width="32" height="38" rx="11" fill="#ffffff" ${s}/>
        <line x1="16" y1="25" x2="48" y2="25" stroke="#4a3228" stroke-width="2.2"/>
        <circle cx="32" cy="36" r="3.2" fill="#40c9a2"/>
      </svg>`;
    default: {
      const emojiMap = {
        2001: "💥", 2002: "🐾", 2003: "🛌", 2004: "🫳", 2005: "💢",
        2006: "💪", 2007: "💨", 2008: "⚡", 2009: "📓", 2010: "🍖",
        9001: "🔥", 9002: "🌀", 9003: "🚀", 9004: "❤️",
      };
      const ch = emojiMap[Number(id)] || "✨";
      return `<svg viewBox="0 0 64 64">
        <circle cx="32" cy="32" r="26" fill="#fff3b0" ${s}/>
        <text x="32" y="42" text-anchor="middle" font-size="28">${ch}</text>
      </svg>`;
    }
  }
}

export function weaponInHandInner(id) {
  if (!id) return "";
  const raw = weaponSVG(id);
  const inner = raw.replace(/^<svg[^>]*>/, "").replace(/<\/svg>$/, "");
  return `<g class="weapon-held" transform="rotate(14) scale(1.16) translate(-32, -52)">${inner}</g>`;
}
