// The H5 client is a static directory. Rebuild after updating Three.js.
import { build } from "esbuild";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const dir = fileURLToPath(new URL(".", import.meta.url));
const license = readFileSync(new URL("node_modules/three/LICENSE", import.meta.url), "utf8");
await build({
  absWorkingDir: dir, bundle: true, minify: true, format: "esm",
  banner: { js: "/*!\n" + license + "\n*/" },
  stdin: {
    resolveDir: dir,
    contents: `
      export { AnimationMixer, LoopOnce, Scene, OrthographicCamera, Mesh, PlaneGeometry,
        ShaderMaterial, WebGLRenderer, WebGLRenderTarget, DepthTexture, DoubleSide,
        Vector2, Vector3, Vector4, Quaternion, Group, NoColorSpace, Color, Float32BufferAttribute,
        Shape, ExtrudeGeometry, SphereGeometry, CylinderGeometry, TorusGeometry,
        BoxGeometry, LatheGeometry, TubeGeometry, CatmullRomCurve3, Object3D } from "three";
      export { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
      export { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
      export { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
      export { clone } from "three/examples/jsm/utils/SkeletonUtils.js";`
  },
  outfile: "../web_client/tuantuan/three.js"
});
