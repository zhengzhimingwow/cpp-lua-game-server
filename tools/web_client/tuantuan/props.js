// 小道具都以握点为原点，+Y 沿道具向上，+Z 为装饰面。只在首次使用时建模。
import * as T from "./three.js";
import { toy } from "./toys.js";
import { goodie } from "./goodies.js";
import { vertex, fragment } from "./ink.js";

const shapes = new Map();

function makeKit() {
  const root = new T.Group();
  function add(geometry, color, x=0, y=0, z=0) {
    const mesh = new T.Mesh(geometry, null);
    mesh.userData.tint = new T.Color(color);
    mesh.position.set(x, y, z);
    root.add(mesh);
    return mesh;
  }
  return {
    T, root, add,
    ball(c,x,y,z,rx,ry=rx,rz=rx) {
      const m = add(new T.SphereGeometry(1,16,10), c,x,y,z);
      m.scale.set(rx,ry,rz);
      return m;
    },
    box(c,x,y,z,w,h,d,r=.04) {
      return add(new T.RoundedBoxGeometry(w,h,d,1,r), c,x,y,z);
    },
    tube(c,x,y,z,rt,rb,h,n=24) {
      return add(new T.CylinderGeometry(rt,rb,h,n), c,x,y,z);
    },
    ring(c,x,y,z,r,thickness) {
      return add(new T.TorusGeometry(r,thickness,8,24), c,x,y,z);
    },
    line(c,points,r) {
      const curve = new T.CatmullRomCurve3(points.map(p => new T.Vector3(...p)));
      return add(new T.TubeGeometry(curve,Math.max(6,points.length*3),r,8),c);
    },
    star(c,x,y,z,r,depth=.05) {
      const contour = new T.Shape();
      for (let i=0; i<10; i++) {
        const a = i*Math.PI/5, len = i%2 ? r*.51 : r;
        contour[i ? "lineTo" : "moveTo"](len*Math.sin(a),len*Math.cos(a));
      }
      contour.closePath();
      return add(new T.ExtrudeGeometry(contour,{depth,bevelEnabled:false}),c,x,y,z-depth/2);
    },
  };
}

// 把所有细节烘成一份带顶点色的几何体，每个道具只提交一次绘制。
export function propGeometry(id) {
  if (shapes.has(id)) return shapes.get(id);
  const kit = makeKit();
  if ([1004,1006,1008,1010,1011,1014,1015].includes(id)) goodie(id,kit);
  else toy(id,kit);
  const pieces = [];
  kit.root.updateMatrixWorld(true);
  kit.root.traverse(child => {
    if (!child.isMesh) return;
    const src = child.geometry;
    const part = src.index ? src.toNonIndexed() : src.clone();
    part.deleteAttribute("uv");
    part.applyMatrix4(child.matrixWorld);
    const rgb = new Float32Array(part.attributes.position.count * 3);
    for (let i=0; i<rgb.length; i+=3) child.userData.tint.toArray(rgb,i);
    part.setAttribute("color",new T.Float32BufferAttribute(rgb,3));
    pieces.push(part);
  });
  const geometry = T.mergeGeometries(pieces);
  geometry.computeBoundingBox();
  shapes.set(id,geometry);
  return geometry;
}

export function propMaterial() {
  return new T.ShaderMaterial({
    uniforms: {kind:{value:2}, rival:{value:0}, face:{value:new T.Vector4()}, affect:{value:new T.Vector4()}},
    side:T.DoubleSide, vertexColors:true, vertexShader:vertex, fragmentShader:fragment,
  });
}
