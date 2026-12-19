/** 人物分层，从 `build/icon-source.png` 切出，坐标都是原稿像素；iOS 打包同一个目录。内联成 data: 地址：打包后页面走 file://，直接引用的图片会被当成跨源，不能交给 WebGL。 */
import base from "../assets/mascot/base.webp?inline";
import depth from "../assets/mascot/depth.png?inline";
import irisLeft from "../assets/mascot/iris-left.png?inline";
import irisRight from "../assets/mascot/iris-right.png?inline";
import lashLeft from "../assets/mascot/lash-left.png?inline";
import lashRight from "../assets/mascot/lash-right.png?inline";
import rig from "../assets/mascot/rig.json";
import tipLeft from "../assets/mascot/tip-left.png?inline";
import tipRight from "../assets/mascot/tip-right.png?inline";
import whiteLeft from "../assets/mascot/white-left.png?inline";
import whiteRight from "../assets/mascot/white-right.png?inline";

export interface MascotEye {
  /** 分层在原稿里的位置 [x, y, 宽, 高]。 */
  box: readonly number[];
  /** 每一列上睫毛的下沿（原稿 y），0 表示这一列没有睫毛。 */
  low: readonly number[];
  /** 虹膜中心。 */
  iris: readonly [number, number];
  white: HTMLImageElement;
  irisImage: HTMLImageElement;
  lash: HTMLImageElement;
  /** 盖在眼睛前面的发梢。 */
  tip: HTMLImageElement;
}

export interface MascotArt {
  /** 抹掉眼、眉、嘴的立绘。 */
  base: HTMLImageElement;
  /** R 深度，G 跟着头动的程度，B 发梢摆动的程度。 */
  depth: HTMLImageElement;
  eyes: { left: MascotEye; right: MascotEye };
}

async function load(source: string): Promise<HTMLImageElement> {
  const image = new Image();
  image.src = source;
  await image.decode();
  return image;
}

export async function loadMascotArt(): Promise<MascotArt> {
  const eye = async (side: "left" | "right", sources: readonly [string, string, string, string]): Promise<MascotEye> => {
    const [white, irisImage, lash, tip] = await Promise.all([load(sources[0]), load(sources[1]), load(sources[2]), load(sources[3])]);
    const { box, low, iris } = rig.eyes[side];
    return { box, low, iris: [iris[0]!, iris[1]!], white, irisImage, lash, tip };
  };
  const [baseImage, depthImage, left, right] = await Promise.all([
    load(base), load(depth), eye("left", [whiteLeft, irisLeft, lashLeft, tipLeft]), eye("right", [whiteRight, irisRight, lashRight, tipRight])
  ]);
  return { base: baseImage, depth: depthImage, eyes: { left, right } };
}
