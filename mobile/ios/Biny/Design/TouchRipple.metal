#include <metal_stdlib>
#include <SwiftUI/SwiftUI_Metal.h>
using namespace metal;

// Keep in step with TouchRipples in TouchRipple.swift (and TouchRipple.kt).
constant float kRefract = 1.8;   // pt the text bends per unit of slope, per cell
constant float kMaxShift = 3.0;  // pt, the effect's maxSampleOffset
constant float kShade = 0.07;    // how much a slope darkens or lightens what is under it

/// The water's height at a point in global space: the surface is a grid of
/// `cell`-sized cells (`grid` of them), its heights the alpha of `heights`
/// (0.5 is still water), sampled smoothly between cells.
static float surface(texture2d<half> heights, float2 at, float cell, float2 grid) {
    constexpr sampler smooth(coord::normalized, address::clamp_to_edge, filter::linear);
    return (float(heights.sample(smooth, (at / cell + 0.5) / grid).a) - 0.5) * 2.0;
}

static float2 slope(texture2d<half> heights, float2 at, float cell, float2 grid) {
    float2 dx = float2(cell, 0.0), dy = float2(0.0, cell);
    return 0.5 * float2(surface(heights, at + dx, cell, grid) - surface(heights, at - dx, cell, grid),
                        surface(heights, at + dy, cell, grid) - surface(heights, at - dy, cell, grid));
}

/// Text seen through the water: each point shows what lies a little down
/// the surface's slope, so a swell passing over a line bends it as a whole,
/// slowly, never letter by letter. `origin` is this view's top left in
/// global space.
[[ stitchable ]] half4 touchRipple(float2 position, SwiftUI::Layer layer, float2 origin, float cell, float2 grid,
                                   texture2d<half> heights) {
    float2 shift = -slope(heights, position + origin, cell, grid) * kRefract * cell;
    float len = length(shift);
    if (len > kMaxShift) shift *= kMaxShift / len;
    return layer.sample(position + shift);
}

/// The water itself, laid over the page: a slope facing away from the light
/// (from the top left) darkens a touch, one facing it lightens, and still
/// water is clear.
[[ stitchable ]] half4 touchRippleShade(float2 position, half4 color, float2 origin, float cell, float2 grid,
                                        texture2d<half> heights) {
    float2 g = slope(heights, position + origin, cell, grid);
    float light = clamp((g.x * 0.6 + g.y * 0.8) * 5.0, -1.0, 1.0);
    half a = half(kShade * abs(light));
    return light > 0.0 ? half4(0.0, 0.0, 0.0, a) : half4(a, a, a, a);
}
