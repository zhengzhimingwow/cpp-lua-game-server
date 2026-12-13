// 将网页中的同一套网格导出为 Blender 可导入的独立道具。每件的原点保留在握点。
import { writeFile } from "node:fs/promises";
import { Scene, Mesh, MeshStandardMaterial } from "three";
import { GLTFExporter } from "three/examples/jsm/exporters/GLTFExporter.js";
import { mergeVertices } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { propGeometry } from "../web_client/tuantuan/props.js";
import { WEAPONS } from "../web_client/game_data.js";

const path = process.argv[2];
if (!path) throw new Error("Usage: node tools/tuantuan/export_props.mjs output.glb");

// GLTFExporter 的无贴图二进制输出只需要异步读取 Blob。
globalThis.FileReader ??= class {
  async readAsArrayBuffer(blob) {
    this.result = await blob.arrayBuffer();
    this.onloadend();
  }
};

const scene = new Scene();
const material = new MeshStandardMaterial({ vertexColors:true, roughness:.76 });
for (const [index, prop] of Object.values(WEAPONS).entries()) {
  const geometry = mergeVertices(propGeometry(prop.id), .00001);
  const mesh = new Mesh(geometry, material);
  mesh.name = `${prop.id} ${prop.name}`;
  mesh.position.set((index%5-2)*2.6, (1-Math.floor(index/5))*2.4, 0);
  scene.add(mesh);
}
const data = await new GLTFExporter().parseAsync(scene, {binary:true});
await writeFile(path, new Uint8Array(data));
