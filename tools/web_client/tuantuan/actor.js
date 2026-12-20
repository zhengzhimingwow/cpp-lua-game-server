// 同一份骨骼、关键帧和表情渲染同时用于动作预览与战报。
import * as T from "./three.js";
import { vertex, fragment } from "./ink.js";
import { InkView } from "./ink_view.js";
import { PropRig } from "./prop_motion.js";

export function readMood() {
  try {
    const mood = localStorage.getItem("tuantuan.mood");
    if (["shy", "sleepy"].includes(mood)) return mood;
  } catch { /* 隐私模式下沿用默认动作。 */ }
  return "lively";
}

let pending;
export function loadModel() {
  if (!pending) {
    // 文件版演示会内嵌模型，静态站点使用相对路径。
    const url = new URL("tuantuan.glb", import.meta.url);
    pending = new T.GLTFLoader().loadAsync(url.href).catch(error => {
      pending = null;
      throw error;
    });
  }
  return pending;
}

const TAU = Math.PI * 2;
const beat = (t, mid, width) => Math.max(0, 1 - Math.abs(t - mid) / width);
const soft = x => x * x * (3 - 2 * x);
const clamp01 = x => Math.max(0, Math.min(1, x));
const basis = {
  x: new T.Vector3(1, 0, 0), y: new T.Vector3(0, 1, 0), z: new T.Vector3(0, 0, 1),
};

export class Actor extends InkView {
  constructor(canvas, model, { rival = false, span = 7.2, center = 2.10, yaw = .78 } = {}) {
    super(canvas, span, center);
    this.yaw = yaw;
    this.props = new PropRig(this);
    this.body = T.clone(model.scene);
    this.scene.add(this.body);
    this.body.updateMatrixWorld(true);
    this.joints = {};
    this.face = new T.Vector4();
    this.affect = new T.Vector4();
    this.emotion = new T.Vector4();
    this.mixer = new T.AnimationMixer(this.body);
    this.clips = new Map(model.animations.map(c => [c.name, this.mixer.clipAction(c)]));
    this.body.traverse(node => {
      if (node.isBone) {
        const inverse = node.getWorldQuaternion(new T.Quaternion()).invert();
        this.joints[node.name] = {
          bone: node, saved: node.quaternion.clone(),
          x: basis.x.clone().applyQuaternion(inverse),
          y: basis.y.clone().applyQuaternion(inverse),
          z: basis.z.clone().applyQuaternion(inverse),
        };
      }
      if (!node.isSkinnedMesh) return;
      node.frustumCulled = false;
      const matKinds = { Velour: 0, Skin: 0, Paint: 0, Face: 1, Fur: 3, Accessory: 4, Cloth: 4, Hair: 3, Gloss: 5 };
      const kindVal = matKinds[node.material.name] ?? 0;
      node.material = new T.ShaderMaterial({
        uniforms: {
          kind: {value: kindVal},
          rival: {value: Number(rival)},
          face: {value: this.face},
          affect: {value: this.affect},
          emotion: {value: this.emotion},
        },
        side: T.DoubleSide, vertexColors: true, vertexShader: vertex, fragmentShader: fragment,
      });
    });
    this.offset = new T.Quaternion();
    this.adjusted = new Set();
  }

  // 在绑定姿势的角色坐标系中做附加旋转。下次采样前恢复，便于暂停和任意拖动。
  turn(name, axis, rad) {
    const j = this.joints[name];
    if (!this.adjusted.has(j)) {
      j.saved.copy(j.bone.quaternion);
      this.adjusted.add(j);
    }
    j.bone.quaternion.multiply(this.offset.setFromAxisAngle(j[axis],rad));
  }

  sample(name, u, time, mood = "lively", expression = "idle") {
    for (const j of this.adjusted) j.bone.quaternion.copy(j.saved);
    this.adjusted.clear();
    const clip = this.clips.get(name);
    if (this.current !== clip) {
      this.current?.stop();
      this.current = clip;
      clip.reset().play();
      clip.paused = true;
    }
    clip.time = clip.getClip().duration * Math.min(1,Math.max(0,u));
    this.mixer.update(0);
    this.body.rotation.y = this.yaw;
    this.act(name, u, time, mood, expression);
    this.props.update(name, u, time);
  }

  render(name, u, time, mood, expression) {
    this.sample(name, u, time, mood, expression);
    this.paint();
  }

  act(name, u, time, mood, expression) {
    const lazy = mood === "sleepy", shy = mood === "shy";
    const nose = name === "Nose" || name === "Puff";
    const strike = nose || ["Punch","Jab","Swing","Throw","Heave","Fans"].includes(name);
    const force = strike ? soft(beat(u,.52,.30)) : 0;
    const isHit = name === "Hit";
    const hurt = isHit ? clamp01(soft(beat(u,.34,.56)) * 1.18) : 0;
    const down = name === "KO" ? Math.min(1, u*5) : 0;
    const joy = name === "Victory" ? Math.min(1, u*5) : 0;
    const twirlW = name === "Victory" ? Math.max(0, u - .14) : 0;
    const twirl = name === "Victory" ? soft(Math.min(1, twirlW / .24)) : 0;
    // 胜利时平滑起速并持续 360° 转鼻子（u > 1 时无缝延续庆祝循环）
    const spin = twirlW > 0 ? TAU * 1.65 * (twirlW * twirlW / (twirlW + .16)) : 0;
    const phase = TAU * time * (lazy ? .43 : .77);
    const blink = soft(beat(time % 2.74, 1.48, .094));
    const droop = lazy ? .4 : 0;
    const squeeze = name === "Puff" ? soft(beat(u,.47,.19)) : name === "Heave" ? soft(beat(u,.31,.14)) : 0;

    // 情绪通道：痛苦(pain) / 落泪(tear) / 悲伤(sad) / 发怒(angry) / 眩晕(dizzy)
    let pain = 0, tear = 0, sad = 0, angry = 0, dizzy = 0;
    if (joy < .05) {
      if (down > 0 || expression === "ko_cry") {
        const k = Math.max(down, expression === "ko_cry" ? 1 : 0);
        pain = k;
        tear = k;
        sad = k * .75;
      } else if (expression === "pain" || expression === "cry") {
        pain = isHit ? Math.max(hurt, u < .78 ? .95 : (1 - u) * 4.2) : 1;
        tear = 1;
        sad = expression === "cry" ? .85 : .45;
      } else if (isHit) {
        // 动作预览等直接播放 Hit 片段时，自动呈现痛呼挤眼 -> 含泪委屈过渡
        pain = clamp01(hurt * 1.15);
        tear = clamp01(soft(beat(u, .48, .50)) * 1.25);
        sad = clamp01(soft(beat(u, .76, .34)) * .95);
      } else if (expression === "sad") {
        sad = 1;
        tear = .95;
      } else if (expression === "angry_cry") {
        angry = 1;
        tear = .9;
      } else if (expression === "angry") {
        angry = 1;
      } else if (expression === "dizzy") {
        dizzy = 1;
        sad = .35;
      } else if (expression === "attack") {
        // 常规出招带坚定微怒神情（不触发暴怒额纹 💢）
        angry = .24 + .26 * force;
      }
    }

    const upset = Math.max(pain, sad, angry);
    const close = Math.max(
      dizzy > .5 ? 0 : blink,
      pain,
      down,
      squeeze,
      shy && !upset ? force : 0
    );
    const gazeX = .041 - .034 * shy + .018 * angry;
    const gazeY = .012 + joy * .046 - .055 * shy - .048 * sad + .015 * angry;
    this.face.set(Math.max(upset > .3 ? 0 : droop, close), joy, gazeX, gazeY);

    let mouthOpen = Math.max(0, .38 + joy * .58 - .3 * shy - .28 * force - .38 * close);
    if (pain > .25) {
      // 痛苦挨打时张口痛呼，倒地时微张哭泣
      mouthOpen = down > .2 ? .34 : (.46 + .34 * pain);
    } else if (angry > .55) {
      // 发怒时低吼或咬牙怒喊
      mouthOpen = .18 + .54 * Math.max(force, expression === "angry_cry" ? .55 : .28);
    } else if (sad > .3) {
      // 委屈悲伤时微抿抖动小嘴
      mouthOpen = .22 + .07 * Math.sin(time * 9);
    } else if (dizzy > .5) {
      mouthOpen = .28;
    }
    this.affect.set(mouthOpen, time, Number(shy), dizzy);
    this.emotion.set(pain, tear, sad, angry);

    const punchFollow = strike && !nose ? Math.sin((u-.46)*13)*Math.sin(Math.PI*u) : 0;
    const bounce = name === "Hop" ? Math.sin(TAU*u) : 0;
    const life = 1-down;
    // 鼻尖携物时保留关键帧中的弧线，限制性格动作对落点的影响。
    const free = nose ? .18 : 1;
    const browSad = Math.max(pain, sad, down);
    const browAngry = angry * (1 - pain * .7);
    const shiver = pain > .3 ? Math.sin(time * 42) * .04 * pain : 0;
    for (const [sign,side] of [[1,"L"],[-1,"R"]]) {
      const wave = Math.sin(phase - sign*.22);
      this.turn("Ear"+side, "y", -sign*(.19 + .06*wave + .29*shy - .19*force - .24*browAngry + .22*pain));
      this.turn("Ear"+side, "z", sign*(.061*wave*life - .091*lazy + .099*bounce - .26*sad - .16*pain));
      this.turn("EarTip"+side, "z", sign*life*(.13*Math.sin(phase-.72) + .2*punchFollow + .15*bounce - .18*sad));
      this.turn("Brow"+side, "z", sign*(.37*force + .42*browAngry - .26*shy - .46*browSad));
    }
    this.turn("Head", "z", life*free*((shy ? .142 : 0) + .022*Math.sin(phase-.58) + shiver));
    this.turn("Head", "x", life*free*((lazy ? .17 : shy ? .068 : 0) + .14*sad - .08*browAngry));
    if (twirl > 0) {
      // 胜利欢呼：绕 Victory 抬起的鼻轴整圈 360° 挥转，外展中段拉大旋转圆环，并加逐节弹性甩尾
      this.turn("Trunk01", "x", -.08 * twirl);
      this.turn("Trunk01", "z", spin);
      this.turn("Trunk02", "y", .16 * twirl);
      this.turn("Trunk02", "x", .10 * twirl);
      for (let i = 3; i <= 6; i++) {
        const lag = spin - .42 * (i - 2);
        const flex = .07 * twirl * (i / 6);
        // 轻微舒展末端内勾，让整个象鼻在前上方甩出饱满醒目的大圆圈
        const stretch = i === 5 || i === 6 ? .12 * twirl : 0;
        this.turn("Trunk0" + i, "x", stretch + flex * Math.sin(lag));
        this.turn("Trunk0" + i, "y", flex * Math.cos(lag));
      }
      // 欢呼转鼻时双耳和头毛跟着节拍轻快颤动
      const cheer = Math.sin(spin) * twirl;
      for (const [sign, side] of [[1, "L"], [-1, "R"]]) {
        this.turn("Ear" + side, "z", sign * .11 * cheer);
        this.turn("EarTip" + side, "z", sign * .15 * Math.sin(spin - .4));
      }
      this.turn("Head", "z", .06 * Math.cos(spin) * twirl);
    } else {
      for (let i=1;i<=6;i++) {
        const lag = Math.sin(phase-.33*i);
        this.turn("Trunk0"+i, "x", life*free*(.028*lag+.039*punchFollow+.032*bounce+.035*lazy-.037*joy+.048*sad-.045*pain));
      }
    }
    this.turn("Hair", "x", life*(.034*Math.sin(phase-.17)-.16*bounce-.18*punchFollow-.22*browAngry+.12*sad));
    this.turn("Ribbon","z", life*(.09*Math.sin(phase-.38)+.19*punchFollow+.20*bounce));
  }

  // 用骨骼屏幕投影决定手持道具、投掷起点和受击特效的位置。
  point(name) {
    const p = this.joints[name].bone.getWorldPosition(new T.Vector3()).project(this.camera);
    return {x:(1+p.x)/2, y:(1-p.y)/2};
  }

  dispose() {
    this.mixer.stopAllAction();
    this.mixer.uncacheRoot(this.body);
    this.body.traverse(node => {
      if (node.isSkinnedMesh) {
        node.material.dispose();
        node.skeleton.dispose();
      }
    });
    this.props.dispose();
    super.dispose();
  }
}
