/** 不跟着头变形的东西：枕着的胳膊、电脑、举的牌子，以及头旁的符号。符号都带白边，深浅底色上都看得见。坐标是原稿像素。 */
import type { MascotPose } from "./pose.js";

type Context = CanvasRenderingContext2D;
type Point = readonly [number, number];
const ink = "#3f3346";
const violet = "#7567b8";
const whiteEdge = "rgba(255,255,255,.95)";
const fullTurn = Math.PI * 2;
/** 道具立在这条线上。 */
const mascotLedge = 1190;
/** 圆底只有几十像素宽，符号放大一点才看得清。 */
const symbolScale = 1.35;

function roundRect(c: Context, x: number, y: number, width: number, height: number, radius: number): void {
  c.beginPath();
  c.roundRect(x, y, width, height, radius);
}

function fillCloth(c: Context, top: number, bottom: number): void {
  const gradient = c.createLinearGradient(0, top, 0, bottom);
  gradient.addColorStop(0, "#5c5b67");
  gradient.addColorStop(1, "#383741");
  c.fillStyle = gradient;
  c.fill();
}

function outline(c: Context, width: number, color = "#1d1c22"): void {
  c.strokeStyle = color;
  c.lineWidth = width;
  c.lineJoin = c.lineCap = "round";
  c.stroke();
}

function fillSkin(c: Context): void {
  c.fillStyle = "#fbdfd7";
  c.fill();
  outline(c, 5, "#74464c");
}

function lines(c: Context, ...segments: ReadonlyArray<readonly Point[]>): void {
  c.beginPath();
  for (const [start, ...rest] of segments) {
    c.moveTo(...start!);
    for (const point of rest) c.lineTo(...point);
  }
}

/** 三样道具都从圆底下面升上来。 */
export function drawMascotProps(c: Context, pose: MascotPose, time: number): void {
  if (pose.arms > 0.02) drawArms(c, (1 - pose.arms) * 270);
  if (pose.laptop > 0.02) drawLaptop(c, (1 - pose.laptop) * 260);
  if (pose.card > 0.02) drawCard(c, (1 - pose.card) * 620, time);
}

/** 袖子一直画到圆底外，下面不露出身体。 */
function drawArms(c: Context, offset: number): void {
  c.save();
  c.translate(0, offset);
  // 后面那只胳膊和手
  c.beginPath();
  c.moveTo(1112, 1280);
  c.bezierCurveTo(1112, 1092, 1020, 1034, 890, 1044);
  c.lineTo(500, 1070);
  c.lineTo(520, 1280);
  c.closePath();
  fillCloth(c, 1034, 1200);
  outline(c, 7);
  c.beginPath();
  c.moveTo(1010, 1090);
  c.quadraticCurveTo(985, 1120, 990, 1160);
  c.moveTo(950, 1080);
  c.quadraticCurveTo(936, 1102, 938, 1126);
  outline(c, 5);
  c.beginPath();
  c.moveTo(780, 1094);
  c.bezierCurveTo(840, 1078, 912, 1090, 926, 1120);
  c.bezierCurveTo(936, 1150, 900, 1178, 780, 1180);
  c.closePath();
  fillSkin(c);
  lines(c, [[852, 1112], [916, 1118]], [[850, 1136], [922, 1140]], [[846, 1160], [900, 1162]]);
  outline(c, 4, "#a46a6c");
  // 前面那只胳膊和袖口
  c.beginPath();
  c.moveTo(138, 1280);
  c.bezierCurveTo(138, 1100, 226, 1046, 356, 1054);
  c.lineTo(752, 1082);
  c.lineTo(752, 1194);
  c.lineTo(700, 1280);
  c.closePath();
  fillCloth(c, 1046, 1200);
  outline(c, 7);
  c.beginPath();
  c.moveTo(250, 1104);
  c.quadraticCurveTo(276, 1128, 272, 1168);
  c.moveTo(312, 1090);
  c.quadraticCurveTo(328, 1112, 326, 1136);
  outline(c, 5);
  roundRect(c, 738, 1074, 58, 124, 22);
  c.fillStyle = "#45444e";
  c.fill();
  outline(c, 6);
  lines(c, [[756, 1092], [756, 1180]], [[774, 1092], [774, 1180]]);
  outline(c, 4, "rgba(255,255,255,.10)");
  c.restore();
}

function drawLaptop(c: Context, offset: number): void {
  c.save();
  c.translate(0, offset);
  for (const [x, direction] of [[322, 1], [930, -1]] as const) {
    c.save();
    c.translate(x, mascotLedge);
    c.scale(direction, 1);
    roundRect(c, -80, -92, 170, 130, 50);
    fillCloth(c, -92, 10);
    outline(c, 6);
    c.restore();
  }
  roundRect(c, 366, 1012, 520, 200, 28);
  const lid = c.createLinearGradient(0, 1012, 0, 1200);
  lid.addColorStop(0, "#f1f0f5");
  lid.addColorStop(1, "#c6c3d0");
  c.fillStyle = lid;
  c.fill();
  outline(c, 6, "#4b4654");
  c.beginPath();
  c.arc(626, 1104, 24, 0, fullTurn);
  c.fillStyle = "#8f7fc4";
  c.fill();
  roundRect(c, 330, 1180, 592, 20, 10);
  c.fillStyle = "#a9a5b5";
  c.fill();
  outline(c, 5, "#4b4654");
  c.restore();
}

function drawCard(c: Context, offset: number, time: number): void {
  c.save();
  c.translate(1010, mascotLedge + offset);
  c.rotate(0.06 + Math.sin(time * 3) * 0.025);
  c.translate(-1010, -mascotLedge);
  lines(c, [[946, 1210], [962, 960], [1066, 960], [1092, 1210]]);
  c.closePath();
  fillCloth(c, 950, 1200);
  outline(c, 6);
  roundRect(c, 908, 690, 226, 206, 44);
  c.fillStyle = "#ffaa2b";
  c.fill();
  outline(c, 12, "#fff");
  roundRect(c, 901, 683, 240, 220, 50);
  outline(c, 5, ink);
  c.fillStyle = "#fff";
  roundRect(c, 1007, 724, 28, 88, 14);
  c.fill();
  c.beginPath();
  c.arc(1021, 846, 16, 0, fullTurn);
  c.fill();
  for (const finger of [0, 1, 2]) { roundRect(c, 966 + finger * 34, 882, 32, 78, 16); fillSkin(c); }
  roundRect(c, 950, 936, 130, 36, 16);
  c.fillStyle = "#45444e";
  c.fill();
  outline(c, 5);
  c.restore();
}

/** 描一遍当前路径：先铺白边再上色。 */
function halo(c: Context, width: number, color: string, fill?: string): void {
  outline(c, width + 14, whiteEdge);
  if (fill) { c.fillStyle = fill; c.fill(); }
  outline(c, width, color);
}

function drawBubble(c: Context, drop: number, amount: number, content: () => void): void {
  const scale = 0.92 * symbolScale * amount;
  c.save();
  c.translate(1120, 250 + drop * 0.5);
  c.scale(scale, scale);
  c.globalAlpha = Math.min(1, scale * 1.2);
  c.beginPath();
  c.roundRect(-104, -72, 208, 140, 66);
  c.moveTo(-66, 54);
  c.quadraticCurveTo(-92, 96, -126, 104);
  c.quadraticCurveTo(-74, 106, -24, 66);
  outline(c, 12, ink);
  c.fillStyle = "#fff";
  c.fill();
  content();
  c.restore();
}

/** `drop` 是头比平时低多少，符号跟着下移。 */
export function drawMascotSymbols(c: Context, pose: MascotPose, time: number, drop: number): void {
  if (pose.z > 0.03) drawSnores(c, pose.z, time, drop);
  if (pose.note > 0.03) drawNotes(c, pose.note, time, drop);
  if (pose.dots > 0.03) {
    drawBubble(c, drop, pose.dots, () => {
      c.fillStyle = violet;
      for (const dot of [0, 1, 2]) {
        c.beginPath();
        c.arc(-52 + dot * 52, -2 - Math.max(0, Math.sin(time * 5 - dot * 0.8)) * 16, 15, 0, fullTurn);
        c.fill();
      }
    });
  }
  if (pose.spin > 0.03) {
    drawBubble(c, drop, pose.spin, () => {
      c.beginPath();
      c.arc(0, -2, 36, 0, fullTurn);
      outline(c, 15, "#e6e2f1");
      c.beginPath();
      c.arc(0, -2, 36, time * 4, time * 4 + 1.7);
      outline(c, 15, "#ea6b17");
    });
  }
  if (pose.check > 0.03) drawBubble(c, drop, pose.check, () => { lines(c, [[-40, 0], [-10, 28], [44, -32]]); outline(c, 22, "#2f9e5b"); });
  if (pose.cross > 0.03) drawBubble(c, drop, pose.cross, () => { lines(c, [[-30, -32], [30, 28]], [[30, -32], [-30, 28]]); outline(c, 22, "#d91f37"); });
  if (pose.sweat > 0.03) {
    const slide = (time * 0.4) % 1;
    c.save();
    c.translate(905, 470 + drop + slide * 50);
    c.globalAlpha = Math.min(1, pose.sweat) * (slide > 0.8 ? (1 - slide) * 5 : 1);
    c.beginPath();
    c.moveTo(0, -56);
    c.bezierCurveTo(10, -26, 32, -4, 32, 16);
    c.arc(0, 16, 32, 0, Math.PI);
    c.bezierCurveTo(-32, -4, -10, -26, 0, -56);
    halo(c, 6, "#5f88ad", "#bfe2fb");
    c.restore();
  }
  if (pose.spark > 0.03) drawSparks(c, pose.spark, time, drop);
  if (pose.anger > 0.03) {
    const scale = symbolScale * pose.anger * (1 + Math.max(0, Math.sin(time * 6)) * 0.1);
    c.save();
    c.translate(300, 250 + drop);
    c.scale(scale, scale);
    c.beginPath();
    for (let quarter = 0; quarter < 4; quarter++) {
      const turn = ([x, y]: Point): Point => quarter === 0 ? [x, y] : quarter === 1 ? [-y, x] : quarter === 2 ? [-x, -y] : [y, -x];
      c.moveTo(...turn([16, -60]));
      c.quadraticCurveTo(...turn([16, -16]), ...turn([60, -16]));
    }
    halo(c, 15, "#e0485f");
    c.restore();
  }
  if (pose.bang > 0.03) {
    for (const [x, y, angle] of [[150, 260, -0.75], [235, 150, -0.4], [1095, 260, 0.75], [1015, 150, 0.4]] as const) {
      c.save();
      c.globalAlpha = Math.min(1, pose.bang);
      c.translate(x, y + drop);
      c.rotate(angle);
      lines(c, [[0, 26], [0, -34]]);
      halo(c, 15, ink);
      c.restore();
    }
  }
}

function drawSnores(c: Context, amount: number, time: number, drop: number): void {
  for (let index = 0; index < 3; index++) {
    const rise = (time * 0.22 + index / 3) % 1;
    const half = (0.55 + rise * 0.75) * 33 * symbolScale;
    c.save();
    c.translate(950 + rise * 150 + Math.sin(rise * 7) * 14, 370 + drop - rise * 270);
    c.rotate(-0.12 + rise * 0.2);
    c.globalAlpha = Math.max(0, Math.min(1, amount) * Math.sin(Math.PI * Math.min(1, rise * 1.05)));
    lines(c, [[-half, -half], [half, -half], [-half, half], [half, half]]);
    halo(c, 15, violet);
    c.restore();
  }
}

function drawNotes(c: Context, amount: number, time: number, drop: number): void {
  for (const [side, phase, pair] of [[-1, 0, false], [1, 0.36, true], [-1, 0.68, true]] as const) {
    const rise = (time * 0.2 + phase) % 1;
    const x = side < 0 ? 190 - rise * 70 : 1040 + rise * 60;
    const heads = (): void => {
      c.beginPath();
      c.ellipse(-20, 34, 22, 17, -0.35, 0, fullTurn);
      if (pair) { c.moveTo(56, 22); c.ellipse(34, 22, 22, 17, -0.35, 0, fullTurn); }
    };
    const stem = (): void => {
      c.beginPath();
      c.moveTo(0, 30);
      c.lineTo(0, -46);
      if (pair) { c.lineTo(54, -58); c.lineTo(54, 18); } else c.quadraticCurveTo(26, -34, 30, -8);
    };
    c.save();
    c.translate(x + Math.sin(rise * 8 + phase * 9) * 18, 470 + drop - rise * 330);
    c.rotate(Math.sin(rise * 6) * 0.2);
    c.scale(symbolScale, symbolScale);
    c.globalAlpha = Math.min(1, amount) * Math.sin(Math.PI * rise);
    stem();
    outline(c, 26, whiteEdge);
    heads();
    outline(c, 14, whiteEdge);
    stem();
    outline(c, 12, violet);
    heads();
    c.fillStyle = violet;
    c.fill();
    c.restore();
  }
}

function drawSparks(c: Context, amount: number, time: number, drop: number): void {
  for (const [x, y, radius, phase] of [[190, 300, 62, 0], [1070, 250, 72, 2], [1110, 520, 44, 4]] as const) {
    const size = radius * amount * (0.65 + 0.35 * Math.abs(Math.sin(time * 2.6 + phase)));
    c.save();
    c.translate(x, y + drop);
    c.beginPath();
    c.moveTo(size, 0);
    for (const [endX, endY] of [[0, size], [-size, 0], [0, -size], [size, 0]] as const) c.quadraticCurveTo(0, 0, endX, endY);
    c.closePath();
    halo(c, 5, "#b9801a", "#ffcb52");
    c.restore();
  }
}
