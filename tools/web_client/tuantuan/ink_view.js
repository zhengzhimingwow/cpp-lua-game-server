// 舞台上的团团和离手的立体道具使用相同的正交投影与轮廓笔触。
import * as T from "./three.js";
import { outline } from "./ink.js";

export class InkView {
  constructor(canvas, span, center) {
    this.span = span;
    this.scene = new T.Scene();
    this.camera = new T.OrthographicCamera(-1,1,1,-1,.01,100);
    this.camera.position.set(0,center + 1.92,18);
    this.camera.lookAt(0,center,0);
    this.gl = new T.WebGLRenderer({canvas, alpha:true, antialias:true});
    this.buffer = new T.WebGLRenderTarget(1,1, {depthTexture:new T.DepthTexture(1,1), samples:4});
    this.pass = new T.Scene();
    this.screen = new T.Mesh(new T.PlaneGeometry(2,2),new T.ShaderMaterial({
      uniforms:{paint:{value:this.buffer.texture},depth:{value:this.buffer.depthTexture},px:{value:new T.Vector2()}},
      depthWrite:false,depthTest:false,
      vertexShader:"varying vec2 v;void main(){v=uv;gl_Position=vec4(position.xy,0.,1.);}",
      fragmentShader:outline
    }));
    this.screen.frustumCulled = false;
    this.pass.add(this.screen);
    this.resize();
  }

  resize() {
    const canvas = this.gl.domElement;
    const ratio = Math.min(2, Math.max(1, devicePixelRatio));
    const w = Math.round((canvas.clientWidth || 256) * ratio);
    const h = Math.round((canvas.clientHeight || 256) * ratio);
    const extent = this.span / 2;
    Object.assign(this.camera,{left:-extent*w/h,right:extent*w/h,top:extent,bottom:-extent});
    this.camera.updateProjectionMatrix();
    this.gl.setSize(w,h,false);
    this.buffer.setSize(w,h);
    const pen = Math.max(1.16, .014 * h / this.span);
    this.screen.material.uniforms.px.value.set(pen / w, pen / h);
  }

  paint() {
    this.gl.setRenderTarget(this.buffer);
    this.gl.render(this.scene,this.camera);
    this.gl.setRenderTarget(null);
    this.gl.render(this.pass,this.camera);
  }

  dispose() {
    this.buffer.dispose();
    this.screen.material.dispose();
    this.screen.geometry.dispose();
    this.gl.dispose();
    this.gl.forceContextLoss();
  }
}
