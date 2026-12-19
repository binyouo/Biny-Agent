/**
 * 把人物画进圆底：立绘按深度图在 WebGL 里变形，五官贴在上面一起动；道具和符号再用 2D 画布叠上去。
 * 圆盘直径 D 时画布宽 D×1.0889，左上各伸出 D×0.0444，留给越过圆边的符号；下沿与圆盘齐平。
 */
import type { MascotArt } from "./assets.js";
import type { MascotFrame } from "./actor.js";
import { faceArea, MascotFace } from "./face.js";
import { drawMascotProps, drawMascotSymbols } from "./props.js";

const sourceSize = 1254;
/** 画布露出的原稿范围，以及圆盘的圆心和半径。 */
const view = { x: -108, y: -145, width: 1470, height: 1410, circle: [627, 590, 675] } as const;
/** 头比原稿低一点，圆里上方留出符号的位置；睡着时再往下趴。 */
const headDrop = 110;
const sleepDrop = 92;
const gridSize = 32;

const vertexSource = `#version 300 es
in vec2 corner;
uniform sampler2D depthMap;
uniform vec4 head;   // yaw, pitch, roll, 下移
uniform vec3 body;   // 发梢摆动, 呼吸, 前倾
uniform vec4 window;
out vec2 uv;
void main() {
  vec3 depth = texture(depthMap, corner).rgb;
  vec2 point = corner * ${sourceSize}.0;
  vec2 neck = vec2(625.0, 965.0);
  vec2 arm = point - neck;
  float c = cos(head.z), s = sin(head.z);
  vec2 turned = neck + vec2(c * arm.x - s * arm.y, s * arm.x + c * arm.y)
    + head.xy * ((depth.r - 0.35) * 95.0)
    + vec2(head.x * 22.0, head.y * 15.0 + body.z * 12.0 - body.y * 3.5);
  vec2 torso = point + vec2(head.x * 5.0, -(${sourceSize}.0 - point.y) * body.y * 0.012);
  vec2 world = mix(torso, turned, depth.g);
  world.x += body.x * depth.b * 40.0;
  world.y += head.w;
  uv = corner;
  gl_Position = vec4((world.x - window.x) / window.z * 2.0 - 1.0, 1.0 - (world.y - window.y) / window.w * 2.0, 0.0, 1.0);
}`;

const fragmentSource = `#version 300 es
precision highp float;
in vec2 uv;
uniform sampler2D baseMap, faceMap;
uniform float dim;
out vec4 color;
void main() {
  vec4 pixel = texture(baseMap, uv);
  vec2 face = (uv * ${sourceSize}.0 - vec2(${faceArea.x}.0, ${faceArea.y}.0)) / vec2(${faceArea.width}.0, ${faceArea.height}.0);
  if (face.x > 0.0 && face.y > 0.0 && face.x < 1.0 && face.y < 1.0) {
    vec4 features = texture(faceMap, face);
    pixel = features + pixel * (1.0 - features.a);
  }
  pixel.rgb *= mix(vec3(1.0), vec3(0.93, 0.92, 0.985), dim);
  color = pixel;
}`;

/** 变形用的 WebGL 部分；上下文丢失或创建失败时抛错，由调用方退回静态立绘。 */
class Warp {
  readonly canvas = document.createElement("canvas");
  private readonly gl: WebGL2RenderingContext;
  private readonly uniforms: Record<"head" | "body" | "window" | "dim", WebGLUniformLocation | null>;
  private readonly indexCount: number;

  constructor(art: MascotArt, private readonly face: HTMLCanvasElement) {
    const gl = this.canvas.getContext("webgl2", { alpha: true, premultipliedAlpha: true, antialias: true });
    if (!gl) throw new Error("WebGL2 is unavailable.");
    this.gl = gl;
    const program = gl.createProgram();
    for (const [type, source] of [[gl.VERTEX_SHADER, vertexSource], [gl.FRAGMENT_SHADER, fragmentSource]] as const) {
      const shader = gl.createShader(type)!;
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program) ?? "Mascot shader failed to link.");
    gl.useProgram(program);

    const corners: number[] = [];
    const indices: number[] = [];
    for (let row = 0; row <= gridSize; row++) {
      for (let column = 0; column <= gridSize; column++) {
        corners.push(column / gridSize, row / gridSize);
        if (row === gridSize || column === gridSize) continue;
        const at = row * (gridSize + 1) + column;
        const below = at + gridSize + 1;
        indices.push(at, below, at + 1, at + 1, below, below + 1);
      }
    }
    this.indexCount = indices.length;
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(corners), gl.STATIC_DRAW);
    const corner = gl.getAttribLocation(program, "corner");
    gl.enableVertexAttribArray(corner);
    gl.vertexAttribPointer(corner, 2, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(indices), gl.STATIC_DRAW);

    this.texture(0, art.base, true, true);
    this.texture(1, art.depth, false, false);
    this.texture(2, face, true, false);
    for (const [unit, name] of ["baseMap", "depthMap", "faceMap"].entries()) gl.uniform1i(gl.getUniformLocation(program, name), unit);
    this.uniforms = {
      head: gl.getUniformLocation(program, "head"), body: gl.getUniformLocation(program, "body"),
      window: gl.getUniformLocation(program, "window"), dim: gl.getUniformLocation(program, "dim")
    };
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  }

  private texture(unit: number, source: TexImageSource, premultiply: boolean, mipmap: boolean): void {
    const { gl } = this;
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, mipmap ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    this.upload(source, premultiply, mipmap);
  }

  /** 深度图存的是数值，不能预乘也不要 mipmap；动态五官贴图免每帧 generateMipmap。 */
  private upload(source: TexImageSource, premultiply: boolean, mipmap: boolean): void {
    const { gl } = this;
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, premultiply);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
    if (mipmap) gl.generateMipmap(gl.TEXTURE_2D);
  }

  draw({ pose, sway, breath }: MascotFrame, drop: number, width: number, height: number): void {
    const { gl, uniforms } = this;
    if (gl.isContextLost()) throw new Error("The mascot WebGL context was lost.");
    if (this.canvas.width !== width || this.canvas.height !== height) { this.canvas.width = width; this.canvas.height = height; }
    // 五官贴图一直绑在 2 号单元
    this.upload(this.face, true, false);
    gl.viewport(0, 0, width, height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.uniform4f(uniforms.head, pose.yaw, pose.pitch, pose.roll, drop);
    gl.uniform3f(uniforms.body, sway, breath, pose.lean);
    gl.uniform4f(uniforms.window, view.x, view.y, view.width, view.height);
    gl.uniform1f(uniforms.dim, pose.dim);
    gl.drawElements(gl.TRIANGLES, this.indexCount, gl.UNSIGNED_SHORT, 0);
  }

  dispose(): void {
    this.gl.getExtension("WEBGL_lose_context")?.loseContext();
  }
}

export class MascotStage {
  private readonly face: MascotFace;
  private readonly warp: Warp;
  private readonly context: CanvasRenderingContext2D;

  constructor(private readonly canvas: HTMLCanvasElement, art: MascotArt) {
    this.context = canvas.getContext("2d")!;
    this.face = new MascotFace(art);
    this.warp = new Warp(art, this.face.canvas);
  }

  draw(frame: MascotFrame): void {
    const { context: c, canvas } = this;
    const { width, height } = canvas;
    const { pose, time } = frame;
    const drop = headDrop + pose.sink * sleepDrop;
    const scale = width / view.width;
    this.face.draw(pose, time);
    this.warp.draw(frame, drop, width, height);
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.clearRect(0, 0, width, height);
    c.setTransform(scale, 0, 0, scale, -view.x * scale, -view.y * scale);
    c.save();
    c.beginPath();
    c.arc(...view.circle, 0, Math.PI * 2);
    c.clip();
    c.drawImage(this.warp.canvas, view.x, view.y, view.width, height / scale);
    drawMascotProps(c, pose, time);
    c.restore();
    drawMascotSymbols(c, pose, time, drop - headDrop);
  }

  dispose(): void {
    this.warp.dispose();
  }
}
