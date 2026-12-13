import * as T from "./three.js";
import { InkView } from "./ink_view.js";
import { propGeometry, propMaterial } from "./props.js";

const center = new T.Vector3();

// 飞行从交接帧的姿态开始，绕道具自身质心翻滚。战斗和旋转预览共用。
export function spin(mesh, release, turns, t) {
  const roll = Math.PI*2*turns*t;
  mesh.quaternion.copy(release.rotation);
  mesh.rotateZ(-roll);
  mesh.rotateY(.8*Math.sin(roll*.7));
  mesh.scale.copy(release.scale).multiplyScalar(1 + .14*Math.sin(t*Math.PI));
  mesh.geometry.boundingBox.getCenter(center);
  mesh.position.copy(center).negate().multiply(mesh.scale).applyQuaternion(mesh.quaternion);
}

// 离手物可以飞出角色局部画布。每场比赛按需创建一块小画布，所有投掷共用。
export class Flight extends InkView {
  constructor(canvas) {
    super(canvas, 3.6, 0);
    this.material = propMaterial();
  }

  launch(id, release, turns, size, direction) {
    if (this.mesh) this.scene.remove(this.mesh);
    this.mesh = new T.Mesh(propGeometry(id),this.material);
    this.scene.add(this.mesh);
    this.release = release ?? {scale:new T.Vector3(1,1,1), rotation:new T.Quaternion()};
    this.turns = turns;
    const el = this.gl.domElement;
    el.style.width = el.style.height = `${size * this.span / 7.2}px`;
    el.style.transform = `translate(-50%, -50%) scaleX(${direction})`;
    this.resize();
  }

  draw(t) {
    spin(this.mesh,this.release,this.turns,t);
    this.paint();
  }

  dispose() {
    this.material.dispose();
    super.dispose();
  }
}
