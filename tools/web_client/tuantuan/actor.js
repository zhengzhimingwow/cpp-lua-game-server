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
      node.material = new T.ShaderMaterial({
        uniforms: {
          kind: {value: node.material.name === "Face" ? 1 : 0},
          rival: {value: Number(rival)}, face: {value:this.face}, affect: {value:this.affect}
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
    const hurt = name === "Hit" ? soft(beat(u,.27,.47)) : 0;
    const down = name === "KO" ? Math.min(1, u*5) : 0;
    const joy = name === "Victory" ? Math.min(1,u*5) : 0;
    const phase = TAU * time * (lazy ? .43 : .77);
    const blink = soft(beat(time % 2.74, 1.48, .094));
    const droop = lazy ? .4 : 0;
    const squeeze = name === "Puff" ? soft(beat(u,.47,.19)) : name === "Heave" ? soft(beat(u,.31,.14)) : 0;
    const close = Math.max(blink,hurt,down,squeeze,shy ? force : 0,expression === "dizzy" ? .83 : 0);
    this.face.set(Math.max(droop, close), joy, .041 - .034*shy, .012 + joy*.046 - .055*shy);
    this.affect.set(Math.max(0, .38 + joy*.58 - .3*shy - .28*force - .38*close),0,Number(shy),0);
    const punchFollow = strike && !nose ? Math.sin((u-.46)*13)*Math.sin(Math.PI*u) : 0;
    const bounce = name === "Hop" ? Math.sin(TAU*u) : 0;
    const life = 1-down;
    // 鼻尖携物时保留关键帧中的弧线，限制性格动作对落点的影响。
    const free = nose ? .18 : 1;
    for (const [sign,side] of [[1,"L"],[-1,"R"]]) {
      const wave = Math.sin(phase - sign*.22);
      this.turn("Ear"+side, "y", -sign*(.19 + .06*wave + .29*shy - .19*force));
      this.turn("Ear"+side, "z", sign*(.061*wave*life - .091*lazy + .099*bounce));
      this.turn("EarTip"+side, "z", sign*life*(.13*Math.sin(phase-.72) + .2*punchFollow + .15*bounce));
      this.turn("Brow"+side, "z", sign*(.37*force - .26*shy - .23*hurt));
    }
    this.turn("Head", "z", life*free*((shy ? .142 : 0) + .022*Math.sin(phase-.58)));
    this.turn("Head", "x", life*free*(lazy ? .17 : shy ? .068 : 0));
    for (let i=1;i<=6;i++) {
      const lag = Math.sin(phase-.33*i);
      this.turn("Trunk0"+i, "x", life*free*(.028*lag+.039*punchFollow+.032*bounce+.035*lazy-.037*joy));
    }
    this.turn("Hair", "x", life*(.034*Math.sin(phase-.17)-.16*bounce-.18*punchFollow));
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
