import * as T from "./three.js";
import { propGeometry, propMaterial } from "./props.js";

// 只定义演出。挥击接触或投掷离手固定在动作中点，倍率与战斗结果来自战报。
// angles 依次是待机、蓄力、接触、随动、回收时相对于握点的倾角。
export const moves = {
  1001: {clip:"Swing", ms:415, label:"传单", angles:[-34,-85,63,111,-23], size:1, accent:"#ffc048"},
  1002: {clip:"Throw", ms:610, label:"车座", angles:[-22,-72,39,76,-17], size:1, accent:"#6dcffc", flight:520, turns:1.5},
  1003: {clip:"Heave", ms:776, label:"折凳", angles:[-43,-106,52,98,-34], size:1.08, accent:"#ff7355"},
  1004: {clip:"Puff", ms:825, label:"螺蛳粉", angles:[9,-13,21,38,5], size:.94, accent:"#ff6446", flight:546, turns:.68},
  1005: {clip:"Nose", ms:810, label:"尖叫鸡", angles:[30,-22,68,125,17], size:1.04, accent:"#ffbf20"},
  1006: {clip:"Heave", ms:880, label:"大饼", angles:[-38,-92,48,102,-21], size:1.04, accent:"#ffb318"},
  1007: {clip:"Heave", ms:960, label:"外卖箱", angles:[-53,-94,63,118,-30], size:1.07, accent:"#feb746"},
  1008: {clip:"Fans", ms:720, label:"双扇", angles:[-52,-92,64,76,-39], size:1.04, accent:"#ff6f9b"},
  1009: {clip:"Nose", ms:635, label:"星光笔", angles:[42,-15,83,119,24], size:.94, accent:"#b17cff"},
  1010: {clip:"Puff", ms:670, label:"冰美式", angles:[16,-21,28,50,11], size:.96, accent:"#b47548", flight:495, turns:.94},
  1011: {clip:"Throw", ms:582, label:"月饼", angles:[-32,-96,54,91,-35], size:1, accent:"#ffb55d", flight:438, turns:1.85},
  1012: {clip:"Swing", ms:590, label:"星星叉", angles:[-40,-75,81,102,-15], size:1, accent:"#71d2f8"},
  1013: {clip:"Nose", ms:738, label:"皮搋子", angles:[35,-19,77,89,41], size:.95, accent:"#ff7360"},
  1014: {clip:"Swing", ms:695, label:"平底锅", angles:[-50,-115,64,108,-42], size:1.08, accent:"#ffe045"},
  1015: {clip:"Throw", ms:530, label:"耳机盒", angles:[-17,-58,38,77,-12], size:1.05, accent:"#71e5dc", flight:470, turns:1.3},
};

// 掀桌狂扔能把任意道具扔出去。只改变这次演出的动作，不修改常规用法。
export function moveFor(id, toss=false) {
  const move = moves[id];
  if (!move || !toss || move.flight) return move;
  const nose = move.clip === "Nose";
  return {...move, clip:nose ? "Puff" : "Throw", ms:620, flight:440, turns:1.25,
    angles:nose ? [24,-16,44,80,10] : [-35,-77,54,98,-24]};
}

const radians = Math.PI / 180;
const ease = t => t*t*(3-2*t);
const pulse = (u,at,width) => ease(Math.max(0,1-Math.abs(u-at)/width));
const clamp = t => Math.min(1,Math.max(0,t));

function tilt(knots,t) {
  const times = [0,.29,.5,.65,.88,1];
  let i = 0;
  while (i < 4 && t > times[i+1]) i++;
  const mix = ease(clamp((t-times[i])/(times[i+1]-times[i])));
  return knots[i]*(1-mix) + knots[(i+1)%5]*mix;
}

export class PropRig {
  constructor(actor) {
    this.actor = actor;
    this.items = [];
    this.id = 0;
    this.amount = 1;
  }

  equip(id, toss=false) {
    if (this.id === id && this.toss === toss) return;
    for (const item of this.items) item.removeFromParent();
    this.items = [];
    this.id = id;
    this.toss = toss;
    this.amount = 1;
    this.move = moveFor(id,toss);
    if (!this.move) return;
    this.material ??= propMaterial();
    const geometry = propGeometry(id);
    this.center = geometry.boundingBox.getCenter(new T.Vector3());
    this.tip = new T.Vector3(0, geometry.boundingBox.max.y*.88, 0);
    for (let i=0; i<(this.move.clip === "Fans" ? 2 : 1); i++) {
      const mesh = new T.Mesh(geometry,this.material);
      this.actor.scene.add(mesh);
      this.items.push(mesh);
    }
  }

  update(clip,u,time) {
    if (!this.move) return;
    const {angles,size} = this.move;
    const active = clip === this.move.clip;
    const t = active ? u : 0;
    const nose = ["Nose","Puff"].includes(this.move.clip);
    const swish = Math.sin(t*Math.PI);
    const bounce = clip === "Hop" ? Math.sin(u*Math.PI*2) : 0;
    // 道具在角色坐标中随握点走，转身时和团团一起转，远侧扇会自然被身体挡住。
    for (let i=0; i<this.items.length; i++) {
      const item = this.items[i];
      const anchor = nose ? "Tip" : i ? "HandL" : "HandR";
      this.actor.joints[anchor].bone.getWorldPosition(item.position);
      // 重物先留在身后。手肘越过肩线时再抡过来，避免挡住眼睛。
      const angleTime = clip === "Heave" && t > .29 && t < .5
        ? .29 + .21*clamp((t-.378)/.122) : t;
      const swing = tilt(i ? [53,63,-75,50,60] : angles,angleTime);
      const drag = (nose ? 3 : 8)*bounce + 3*Math.sin(time*4)*(1-swish);
      const roll = -(swing+drag)*radians;
      const yaw = this.actor.yaw - .78 + .24*Math.sin(t*Math.PI*2);
      const pitch = this.id === 1002 ? .64 : .12+.18*swish;
      item.rotation.set(pitch, yaw, roll, "YZX");
      const s = size*this.amount;
      let stretch = 1;
      let spread = 1;
      if (this.id === 1008) {
        const phase = i ? 0 : .065;
        spread = .24 + .76*ease(clamp((t-phase)/.23))*ease(clamp((.8-t+phase)/.27));
      }
      if (this.id === 1005 || this.id === 1013) {
        stretch = 1 - .25*pulse(t,.27,.18) + .17*pulse(t,.435,.095)
          - .25*pulse(t,.54,.065) + .14*pulse(t,.63,.075) - .07*pulse(t,.74,.1);
      }
      item.scale.set(s*spread/Math.sqrt(stretch),s*stretch,s);
    }
  }

  // 离手后围绕质心旋转。抓取这一帧的完整姿态，避免切换画布时跳回手心。
  release() {
    const mesh = this.items[0];
    return {
      center: mesh.localToWorld(this.center.clone()),
      rotation: mesh.quaternion.clone(),
      scale: mesh.scale.clone(),
    };
  }

  contact() {
    return this.items[0].localToWorld(this.tip.clone());
  }

  dispose() {
    this.material?.dispose();
  }
}
