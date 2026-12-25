#include <metal_stdlib>
#include <SwiftUI/SwiftUI_Metal.h>
using namespace metal;

/// A sent message's wave through one row: a ring leaves `origin` (the
/// composer, in the row's own space) at `speed` pt/s, and every point it
/// passes swings out along the ring's radius and settles, `amplitude` pt at
/// most, `frequency` rad/s, dying at `decay` per second. Neighbouring points
/// swing apart or together, so the text under the crest swells and shrinks
/// like it is seen through water; the crest lights up a little, in
/// proportion to what is there (added flat, it turned a dark bubble's fill
/// grey and back on every swing).
[[ stitchable ]] half4 sendRipple(float2 position, SwiftUI::Layer layer, float2 origin, float time,
                                  float amplitude, float frequency, float decay, float speed) {
    float2 away = position - origin;
    float distance = length(away);
    float t = max(0.0, time - distance / speed);
    float swing = amplitude * sin(frequency * t) * exp(-decay * t);
    float2 along = distance > 0.5 ? away / distance : float2(0.0);
    half4 color = layer.sample(position + swing * along);
    color.rgb *= half(1.0 + 0.12 * swing / amplitude);
    return color;
}
