import Metal
import UIKit

/// 立绘按深度图变形的 Metal 部分；整个 App 只建一份，各个头像共用贴图和管线。
final class MascotRenderer: @unchecked Sendable {
    struct Uniforms {
        /// yaw, pitch, roll, 下移
        var head: SIMD4<Float>
        /// 发梢摆动, 呼吸, 前倾, 压暗
        var body: SIMD4<Float>
        /// 画布露出的原稿范围
        var window: SIMD4<Float>
        var gray: Float
    }

    static let pixelFormat = MTLPixelFormat.bgra8Unorm
    private static let sourceSize = 1254
    private static let gridSize = 72

    let art: MascotArt
    let device: MTLDevice
    private let queue: MTLCommandQueue
    private let pipeline: MTLRenderPipelineState
    private let corners: MTLBuffer
    private let indices: MTLBuffer
    private let indexCount: Int
    private let base: MTLTexture
    private let depth: MTLTexture

    /// 解码分层和编译着色器要几十毫秒，放在后台做一次。
    static let shared = Task.detached(priority: .userInitiated) { try MascotRenderer(art: MascotArt.load()) }

    private init(art: MascotArt) throws {
        guard let device = MTLCreateSystemDefaultDevice(), let queue = device.makeCommandQueue() else { throw CocoaError(.featureUnsupported) }
        self.art = art
        self.device = device
        self.queue = queue
        // 着色器随 App 现编：几十行，不为它要求每台开发机另装 Metal 工具链。
        let library = try device.makeLibrary(source: Self.shader, options: nil)
        let descriptor = MTLRenderPipelineDescriptor()
        descriptor.vertexFunction = library.makeFunction(name: "warp")
        descriptor.fragmentFunction = library.makeFunction(name: "shade")
        let color = descriptor.colorAttachments[0]!
        color.pixelFormat = Self.pixelFormat
        color.isBlendingEnabled = true
        color.sourceRGBBlendFactor = .one
        color.sourceAlphaBlendFactor = .one
        color.destinationRGBBlendFactor = .oneMinusSourceAlpha
        color.destinationAlphaBlendFactor = .oneMinusSourceAlpha
        pipeline = try device.makeRenderPipelineState(descriptor: descriptor)

        let side = Self.gridSize + 1
        var points: [SIMD2<Float>] = []
        var triangles: [UInt16] = []
        for row in 0..<side {
            for column in 0..<side {
                points.append(SIMD2(Float(column), Float(row)) / Float(Self.gridSize))
                guard row < Self.gridSize, column < Self.gridSize else { continue }
                let at = UInt16(row * side + column)
                let below = at + UInt16(side)
                triangles += [at, below, at + 1, at + 1, below, below + 1]
            }
        }
        indexCount = triangles.count
        guard let corners = device.makeBuffer(bytes: points, length: points.count * MemoryLayout<SIMD2<Float>>.stride),
              let indices = device.makeBuffer(bytes: triangles, length: triangles.count * MemoryLayout<UInt16>.stride),
              let base = Self.texture(device, art.base, mipmapped: true), let depth = Self.texture(device, art.depth, mipmapped: false) else { throw CocoaError(.featureUnsupported) }
        self.corners = corners
        self.indices = indices
        self.base = base
        self.depth = depth
        if let buffer = queue.makeCommandBuffer(), let blit = buffer.makeBlitCommandEncoder() {
            blit.generateMipmaps(for: base)
            blit.endEncoding()
            buffer.commit()
        }
    }

    private static func texture(_ device: MTLDevice, _ image: CGImage, mipmapped: Bool) -> MTLTexture? {
        guard let context = MascotBitmap.context(width: image.width, height: image.height),
              let texture = makeTexture(device, width: image.width, height: image.height, mipmapped: mipmapped) else { return nil }
        context.interpolationQuality = .none
        context.draw(image, in: CGRect(x: 0, y: 0, width: image.width, height: image.height))
        upload(context, to: texture)
        return texture
    }

    private static func makeTexture(_ device: MTLDevice, width: Int, height: Int, mipmapped: Bool) -> MTLTexture? {
        device.makeTexture(descriptor: .texture2DDescriptor(pixelFormat: pixelFormat, width: width, height: height, mipmapped: mipmapped))
    }

    private static func upload(_ context: CGContext, to texture: MTLTexture) {
        guard let data = context.data else { return }
        texture.replace(region: MTLRegionMake2D(0, 0, context.width, context.height), mipmapLevel: 0, withBytes: data, bytesPerRow: context.bytesPerRow)
    }

    /// 复用两张非 mipmap 贴图交替上传五官，避免每帧分配新 MTLTexture 与生成 mipmap。
    func draw(to layer: CAMetalLayer, _ uniforms: Uniforms, face: CGContext?, faceTextures: inout [MTLTexture], faceIndex: inout Int) -> Bool {
        guard let buffer = queue.makeCommandBuffer() else { return false }
        if let face {
            if faceTextures.count < 2 || faceTextures[0].width != face.width || faceTextures[0].height != face.height {
                if let first = Self.makeTexture(device, width: face.width, height: face.height, mipmapped: false),
                   let second = Self.makeTexture(device, width: face.width, height: face.height, mipmapped: false) {
                    faceTextures = [first, second]
                    faceIndex = 0
                }
            }
            if !faceTextures.isEmpty {
                faceIndex = (faceIndex + 1) % faceTextures.count
                Self.upload(face, to: faceTextures[faceIndex])
            }
        }
        guard !faceTextures.isEmpty, let drawable = layer.nextDrawable() else { return false }
        let faceTexture = faceTextures[faceIndex]
        let pass = MTLRenderPassDescriptor()
        pass.colorAttachments[0].texture = drawable.texture
        pass.colorAttachments[0].loadAction = .clear
        pass.colorAttachments[0].clearColor = MTLClearColor(red: 0, green: 0, blue: 0, alpha: 0)
        pass.colorAttachments[0].storeAction = .store
        guard let encoder = buffer.makeRenderCommandEncoder(descriptor: pass) else { return false }
        var uniforms = uniforms
        encoder.setRenderPipelineState(pipeline)
        encoder.setVertexBuffer(corners, offset: 0, index: 0)
        encoder.setVertexBytes(&uniforms, length: MemoryLayout<Uniforms>.stride, index: 1)
        encoder.setFragmentBytes(&uniforms, length: MemoryLayout<Uniforms>.stride, index: 1)
        encoder.setVertexTexture(depth, index: 0)
        encoder.setFragmentTexture(base, index: 0)
        encoder.setFragmentTexture(faceTexture, index: 1)
        encoder.drawIndexedPrimitives(type: .triangle, indexCount: indexCount, indexType: .uint16, indexBuffer: indices, indexBufferOffset: 0)
        encoder.endEncoding()
        // 和道具那层在同一次界面提交里上屏，两层不会错开一帧。
        buffer.commit()
        buffer.waitUntilScheduled()
        drawable.present()
        return true
    }

    /// 与桌面端 mascot/stage.ts 的着色器同一套算式。
    private static let shader = """
    #include <metal_stdlib>
    using namespace metal;
    struct Uniforms { float4 head; float4 body; float4 window; float gray; };
    struct Varying { float4 position [[position]]; float2 uv; };
    constexpr sampler smooth(filter::linear, mip_filter::linear, address::clamp_to_edge);

    vertex Varying warp(uint id [[vertex_id]], const device float2 *corners [[buffer(0)]], constant Uniforms &u [[buffer(1)]], texture2d<float> depthMap [[texture(0)]]) {
      float2 corner = corners[id];
      float3 depth = depthMap.sample(smooth, corner, level(0)).rgb;
      float2 point = corner * \(sourceSize).0;
      float2 neck = float2(625.0, 965.0);
      float2 arm = point - neck;
      float c = cos(u.head.z), s = sin(u.head.z);
      float2 turned = neck + float2(c * arm.x - s * arm.y, s * arm.x + c * arm.y)
        + u.head.xy * ((depth.r - 0.35) * 95.0)
        + float2(u.head.x * 22.0, u.head.y * 15.0 + u.body.z * 12.0 - u.body.y * 3.5);
      float2 torso = point + float2(u.head.x * 5.0, -(\(sourceSize).0 - point.y) * u.body.y * 0.012);
      float2 world = mix(torso, turned, depth.g);
      world.x += u.body.x * depth.b * 40.0;
      world.y += u.head.w;
      Varying out;
      out.position = float4((world.x - u.window.x) / u.window.z * 2.0 - 1.0, 1.0 - (world.y - u.window.y) / u.window.w * 2.0, 0.0, 1.0);
      out.uv = corner;
      return out;
    }

    fragment float4 shade(Varying in [[stage_in]], constant Uniforms &u [[buffer(1)]], texture2d<float> baseMap [[texture(0)]], texture2d<float> faceMap [[texture(1)]]) {
      float4 pixel = baseMap.sample(smooth, in.uv);
      float2 face = (in.uv * \(sourceSize).0 - float2(\(MascotFace.area.minX), \(MascotFace.area.minY))) / float2(\(MascotFace.area.width), \(MascotFace.area.height));
      float4 features = faceMap.sample(smooth, face);
      if (all(face > 0.0) && all(face < 1.0)) pixel = features + pixel * (1.0 - features.a);
      float light = dot(pixel.rgb, float3(0.3, 0.59, 0.11));
      pixel.rgb = mix(pixel.rgb, float3(light) * 0.94 + pixel.a * 0.03, u.gray);
      pixel.rgb *= mix(float3(1.0), float3(0.93, 0.92, 0.985), u.body.w);
      return pixel;
    }
    """
}
