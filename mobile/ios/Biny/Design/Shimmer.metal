#include <metal_stdlib>
#include <SwiftUI/SwiftUI_Metal.h>
using namespace metal;

/// Lights the pixels of a view under a band centred at `center`, the way a
/// `highlight`-coloured gradient drawn over the text and clipped to its glyphs
/// would. Everything happens on the view's own pixels, so there is no second
/// copy of the text to fall out of step with the first.
[[ stitchable ]] half4 shimmerBand(float2 position, half4 color, float center, float halfWidth, half4 highlight) {
    float k = clamp(1.0 - abs(position.x - center) / halfWidth, 0.0, 1.0);
    // Source-over of the band, masked by the pixel's own coverage. Both
    // colours arrive premultiplied.
    half m = half(k) * color.a;
    half w = highlight.a * m;
    return half4(highlight.rgb * m + color.rgb * (1.0h - w), w + color.a * (1.0h - w));
}
