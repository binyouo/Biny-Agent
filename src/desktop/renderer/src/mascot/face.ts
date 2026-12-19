/** 每帧重画的五官：眼、眉、嘴、腮红和眼泪，画进一块单独的画布，再作为贴图跟着头一起变形。坐标是原稿像素。 */
import type { MascotArt, MascotEye } from "./assets.js";
import { clamp, type MascotPose } from "./pose.js";

/** 五官画布在原稿里的范围，`scale` 是画布像素与原稿像素之比。 */
export const faceArea = { x: 330, y: 430, width: 600, height: 470, scale: 0.75 } as const;
const fullTurn = Math.PI * 2;
const centerX = 625;

type Side = "left" | "right";
/** 左右脸共用一套坐标：右脸按中线镜像。 */
const mirror = (side: Side): ((x: number) => number) => x => centerX + (side === "left" ? x - centerX : centerX - x);

export class MascotFace {
  readonly canvas = document.createElement("canvas");
  private readonly context: CanvasRenderingContext2D;
  /** 眼白和虹膜先在这里按眼皮裁好，再贴到脸上。 */
  private readonly eye: CanvasRenderingContext2D;

  constructor(private readonly art: MascotArt) {
    this.canvas.width = faceArea.width * faceArea.scale;
    this.canvas.height = faceArea.height * faceArea.scale;
    this.context = this.canvas.getContext("2d")!;
    const eye = document.createElement("canvas");
    eye.width = art.eyes.left.box[2]!;
    eye.height = art.eyes.left.box[3]!;
    this.eye = eye.getContext("2d")!;
  }

  draw(pose: MascotPose, time: number): void {
    const c = this.context;
    const { scale, x, y } = faceArea;
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.clearRect(0, 0, this.canvas.width, this.canvas.height);
    c.setTransform(scale, 0, 0, scale, -x * scale, -y * scale);
    if (pose.blush > 0.02) drawBlush(c, pose.blush);
    this.drawEye("left", pose, pose.open);
    // wink 为正时右眼闭上，为负时在闭着的时候睁开一条缝
    this.drawEye("right", pose, pose.open * (1 - clamp(pose.wink, 0, 1)) - Math.min(0, pose.wink));
    if (pose.tear > 0.05) drawTears(c, pose.tear, time);
    drawMouth(c, pose, time);
    drawBrow(c, "left", pose);
    drawBrow(c, "right", pose);
  }

  private drawEye(side: Side, pose: MascotPose, openness: number): void {
    const c = this.context;
    const art = this.art.eyes[side];
    const [left = 0, top = 0, width = 0, height = 0] = art.box;
    const middle = left + width / 2 + (side === "left" ? -4 : 4);
    const open = clamp(openness, 0, 1.2);
    const shut = 1 - Math.min(1, open);
    const wide = Math.max(0, open - 1);
    const lidTop = (x: number): number => 594 + 24 * ((x - middle) / 92) ** 2;
    const closedLine = (x: number): number => {
      const u = clamp((x - middle) / 96, -1.1, 1.1);
      return pose.arc > 0 ? 664 - 44 * pose.arc * (1 - u * u) : 636 + 18 * (1 - u * u);
    };
    const shift = (x: number): number => (closedLine(x) - lidTop(x)) * shut - wide * 60 * (1 - ((x - middle) / 110) ** 2);
    if (open > 0.06) {
      this.drawEyeball(art, pose, wide, x => lidTop(x) + shift(x));
      c.drawImage(this.eye.canvas, left, top);
      drawLowerLashes(c, side, art.iris[0], open);
    }
    const crease = clamp((open - 0.12) / 0.5, 0, 1);
    if (crease > 0.02) {
      const at = mirror(side);
      const drop = shut * 16;
      c.save();
      c.globalAlpha = crease * 0.62;
      c.strokeStyle = "#8d5a5e";
      c.lineWidth = 2.2;
      c.lineCap = "round";
      c.beginPath();
      c.moveTo(at(420), 571 + drop);
      c.bezierCurveTo(at(452), 560 + drop, at(512), 558 + drop, at(541), 580 + drop);
      c.stroke();
      c.restore();
    }
    // 睫毛按列跟着眼皮走；眼皮线以下的部分是睫毛尖，合眼时压短
    for (let column = 0; column < width; column += 2) {
      const low = art.low[column] ? art.low[column]! - top : 0;
      if (low === 0) continue;
      const x = left + column;
      const drop = shift(x);
      const cut = Math.round(lidTop(x) + 5 - top);
      const overlap = Math.min(4, width - column);
      c.drawImage(art.lash, column, 0, overlap, Math.min(cut, height), x, top + drop, overlap, Math.min(cut, height));
      if (low > cut) c.drawImage(art.lash, column, cut, 2, low - cut, x, top + drop + cut - 0.5, 2.3, (low - cut) * Math.max(0.02, Math.min(1, open)));
    }
    c.drawImage(art.tip, left, top);
  }

  private drawEyeball(art: MascotEye, pose: MascotPose, wide: number, lid: (x: number) => number): void {
    const e = this.eye;
    const [left = 0, top = 0, width = 0, height = 0] = art.box;
    e.globalCompositeOperation = "source-over";
    e.clearRect(0, 0, width, height);
    e.drawImage(art.white, 0, 0);
    if (wide > 0) e.drawImage(art.white, 0, -wide * 70);
    e.globalCompositeOperation = "source-atop";
    const x = art.iris[0] - left;
    const y = art.iris[1] - top;
    e.save();
    e.translate(x + pose.gx * 17, y + pose.gy * (pose.gy < 0 ? 13 : 9));
    e.scale(pose.iris, pose.iris);
    e.translate(-x, -y);
    e.drawImage(art.irisImage, 0, 0);
    e.fillStyle = "#fff";
    e.beginPath();
    e.ellipse(x - 10, y - 23, 8.4, 9, 0, 0, fullTurn);
    if (pose.iris > 1.03 || pose.tear > 0.3) { e.moveTo(x + 20, y + 14); e.arc(x + 15, y + 14, 5, 0, fullTurn); }
    e.fill();
    e.restore();
    // 眼皮以上擦掉
    e.globalCompositeOperation = "destination-out";
    e.beginPath();
    e.moveTo(0, -40);
    for (let column = 0; column <= width; column += 6) e.lineTo(column, lid(column + left) - top - 3);
    e.lineTo(width, -40);
    e.fill();
  }
}

function drawLowerLashes(c: CanvasRenderingContext2D, side: Side, iris: number, open: number): void {
  const outward = side === "left" ? 1 : -1;
  c.save();
  c.globalAlpha = clamp((open - 0.06) * 5, 0, 1) * 0.75;
  c.strokeStyle = "#7a5260";
  c.lineCap = "round";
  c.lineWidth = 2.4;
  c.beginPath();
  c.moveTo(iris - 42, 664);
  c.quadraticCurveTo(iris, 668, iris + 40, 663);
  c.stroke();
  c.lineWidth = 3;
  c.beginPath();
  for (const step of [0, 10]) {
    c.moveTo(iris - outward * (54 + step), 660 - step * 0.6);
    c.lineTo(iris - outward * (59 + step), 664 - step * 0.6);
  }
  c.stroke();
  c.restore();
}

/** 笑的时候收成一道短弧，不是把直眉抬高。 */
function drawBrow(c: CanvasRenderingContext2D, side: Side, { brow, tilt, smile }: MascotPose): void {
  const at = mirror(side);
  const joy = tilt < -0.2 ? 0 : clamp(smile, 0, 1);
  const lift = -brow * 20;
  const inner = -tilt * (tilt > 0 ? 22 : 26) + joy * 6;
  const outer = tilt * (tilt > 0 ? 9 : 12) + joy * 5;
  const innerX = 528 - joy * 12;
  const innerY = 509 + lift + inner;
  const outerX = 378 + joy * 22;
  const outerY = 524 + lift + outer;
  const middleX = (innerX + outerX) / 2 + 8;
  const middleY = 500 + lift + (inner + outer) * 0.25 - joy * 21;
  const width = 4.2 + Math.abs(tilt) * 2.4;
  c.fillStyle = "rgba(78,64,86,0.8)";
  c.beginPath();
  c.moveTo(at(innerX), innerY - width * 0.45);
  c.quadraticCurveTo(at(middleX), middleY - width, at(outerX), outerY);
  c.quadraticCurveTo(at(middleX), middleY + width * 0.9, at(innerX), innerY + width * 0.75);
  c.closePath();
  c.fill();
}

function drawMouth(c: CanvasRenderingContext2D, { mouth, smile, round, wave }: MascotPose, time: number): void {
  const x = 624;
  const y = 815;
  const open = clamp(mouth, 0, 1);
  const half = (42 + Math.max(0, smile) * 8 - Math.max(0, -smile) * 8) * (1 - round * 0.52);
  const ink = "#5c2c34";
  c.save();
  c.lineCap = c.lineJoin = "round";
  c.strokeStyle = ink;
  if (open < 0.05) {
    c.lineWidth = 5;
    c.beginPath();
    for (let step = 0; step <= 20; step++) {
      const u = step / 10 - 1;
      c.lineTo(x + u * half, y - smile * 4 + (1 - u * u) * smile * 17 + wave * 4 * Math.sin(u * 8 + time * 5));
    }
    if (Math.abs(smile) < 0.14 && wave < 0.1) {
      // 平静时嘴中间淡下去，只剩两个嘴角
      const gradient = c.createLinearGradient(x - half, 0, x + half, 0);
      gradient.addColorStop(0, ink);
      gradient.addColorStop(0.42, "rgba(92,44,52,.12)");
      gradient.addColorStop(0.58, "rgba(92,44,52,.12)");
      gradient.addColorStop(1, ink);
      c.strokeStyle = gradient;
    }
    c.stroke();
  } else {
    const height = 10 + open * 56;
    const shape = new Path2D();
    if (round > 0.5) shape.ellipse(x, y + height * 0.28, Math.max(9, half * (0.75 + open * 0.5)), height * 0.62, 0, 0, fullTurn);
    else {
      shape.moveTo(x - half, y - smile * 5);
      shape.quadraticCurveTo(x, y - 4 + smile * 7, x + half, y - smile * 5);
      shape.bezierCurveTo(x + half * 0.8, y + height, x - half * 0.8, y + height, x - half, y - smile * 5);
    }
    shape.closePath();
    c.fillStyle = "#8a3743";
    c.fill(shape);
    c.save();
    c.clip(shape);
    c.fillStyle = "#ef9aa0";
    c.beginPath();
    c.ellipse(x, y + height * 0.86, half * 0.75, height * 0.42, 0, 0, fullTurn);
    c.fill();
    c.restore();
    c.lineWidth = 4.5;
    c.stroke(shape);
  }
  c.restore();
}

function drawBlush(c: CanvasRenderingContext2D, blush: number): void {
  for (const x of [466, 782]) {
    const gradient = c.createRadialGradient(x, 0, 4, x, 0, 66);
    gradient.addColorStop(0, `rgba(246,120,140,${0.5 * Math.min(1, blush)})`);
    gradient.addColorStop(1, "rgba(246,120,140,0)");
    c.save();
    c.translate(0, 722);
    c.scale(1, 0.5);
    c.fillStyle = gradient;
    c.fillRect(x - 70, -70, 140, 140);
    c.restore();
    if (blush <= 0.7) continue;
    c.strokeStyle = `rgba(206,82,104,${Math.min(1, (blush - 0.7) * 2.4)})`;
    c.lineWidth = 4;
    c.lineCap = "round";
    c.beginPath();
    for (const step of [-20, 0, 20]) { c.moveTo(x + step - 5, 731); c.lineTo(x + step + 5, 714); }
    c.stroke();
  }
}

function drawTears(c: CanvasRenderingContext2D, tear: number, time: number): void {
  for (const [x, phase] of [[424, 0], [824, 0.5]] as const) {
    const fall = (time * 0.35 + phase) % 1;
    c.save();
    c.globalAlpha = Math.min(1, tear) * (1 - fall * fall);
    c.translate(x, 672 + fall * 90);
    c.beginPath();
    c.moveTo(0, -20);
    c.bezierCurveTo(4, -8, 12, 0, 12, 8);
    c.arc(0, 8, 12, 0, Math.PI);
    c.bezierCurveTo(-12, 0, -4, -8, 0, -20);
    c.fillStyle = "#b9e0fb";
    c.fill();
    c.strokeStyle = "#6d93b8";
    c.lineWidth = 3;
    c.stroke();
    c.restore();
  }
}
