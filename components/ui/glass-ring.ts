// Glass Icon — Originkit. Lens adaptation for the Aceternity image pass.
// Reuse the same image sampler and canvas so the moving horizon lines up.
export function rotYX(yaw: number, pitch: number): Float32Array {
    const cy = Math.cos(yaw)
    const sy = Math.sin(yaw)
    const cx = Math.cos(pitch)
    const sx = Math.sin(pitch)
    const m = new Float32Array(9)
    // column 0
    m[0] = cy
    m[1] = 0
    m[2] = -sy
    // column 1
    m[3] = sy * sx
    m[4] = cx
    m[5] = cy * sx
    // column 2
    m[6] = sy * cx
    m[7] = -sx
    m[8] = cy * cx
    return m
}

export function transpose3(m: Float32Array): Float32Array {
    const o = new Float32Array(9)
    o[0] = m[0]
    o[1] = m[3]
    o[2] = m[6]
    o[3] = m[1]
    o[4] = m[4]
    o[5] = m[7]
    o[6] = m[2]
    o[7] = m[5]
    o[8] = m[8]
    return o
}

export function buildEnvCanvas(): HTMLCanvasElement | null {
    if (typeof document === "undefined") return null
    const canvas = document.createElement("canvas")
    canvas.width = 1024
    canvas.height = 512
    const ctx = canvas.getContext("2d")
    if (!ctx) return null
    ctx.fillStyle = "#1a1a1a"
    ctx.fillRect(0, 0, 1024, 512)

    const softbox = (x: number, y: number, w: number, h: number, intensity: number) => {
        const grd = ctx.createLinearGradient(x, y, x, y + h)
        grd.addColorStop(0, `rgba(255, 255, 255, ${intensity})`)
        grd.addColorStop(1, `rgba(50, 50, 50, ${intensity * 0.2})`)
        ctx.fillStyle = grd
        ctx.shadowColor = "#ffffff"
        ctx.shadowBlur = 80
        ctx.beginPath()
        const rr = (ctx as any).roundRect
        if (typeof rr === "function") rr.call(ctx, x, y, w, h, 60)
        else ctx.rect(x, y, w, h)
        ctx.fill()
    }
    softbox(50, 100, 300, 312, 1)
    softbox(674, 100, 300, 312, 1)
    softbox(350, -50, 324, 150, 0.9)
    ctx.shadowBlur = 0
    return canvas
}

// The free ring and the camera's front element share one distance field.
// Refraction samples the full landscape in screen coordinates.
export const GLASS = `
uniform sampler2D uEnv;
uniform vec3 uRing;
uniform float uForm;
uniform mat3 uRot;
uniform mat3 uRotT;

const vec2 lensCenter = vec2(.045, -.04);
float box(vec3 p, vec3 halfSize, float bevel) {
  vec3 d = abs(p) - halfSize + bevel;
  return length(max(d, 0.)) + min(max(d.x, max(d.y, d.z)), 0.) - bevel;
}
float barrel(vec3 p, float radius, float depth, float bevel) {
  vec2 d = vec2(length(p.xy) - radius, abs(p.z) - depth) + bevel;
  return length(max(d, 0.)) + min(max(d.x, d.y), 0.) - bevel;
}
float housing(vec3 p) {
  vec3 body = p - vec3(0., -.055, -.105);
  float d = box(body, vec3(.805, .45, .163), .094);
  // Sloping viewfinder housing, shutter release and winding dial.
  vec3 finder = p - vec3(lensCenter.x, .45, -.105);
  finder.x = abs(finder.x) + clamp(finder.y, -.1, .13) * .55;
  d = min(d, box(finder, vec3(.222, .146, .145), .053));
  d = min(d, barrel((p - vec3(-.544, .421, -.09)).xzy, .119, .055, .02));
  d = min(d, barrel((p - vec3(.569, .409, -.11)).xzy, .125, .044, .014));
  return d;
}
float map(vec3 p) {
  vec3 ring = p - vec3(lensCenter,.312) * uForm;
  float rim = length(vec2(length(ring.xy) - mix(.8,.34,uForm), ring.z))
            - mix(.165,.054,uForm);
  if (uForm < .56) return rim;

  // Close the opening from the rim inward, then unfold the body behind it.
  vec3 lens = p - vec3(lensCenter, 0.);
  float aperture = (.80 - uForm) * 2.;
  float collar = barrel(lens - vec3(0.,0.,.079), .433, .067, .03);
  float tube = barrel(lens - vec3(0.,0.,.195), .384, .12, .021);
  float front = max(length(lens - vec3(0.,0.,-.033)) - .429, .29 - p.z);
  float optics = max(min(collar, min(tube,front)), aperture - length(lens.xy));
  float body = smoothstep(.72,1.,uForm);
  float d = min(rim, optics);
  if (body < .001) return d;
  return min(d, housing(p / body) * body);
}
vec3 mapNormal(vec3 p) {
  const float e = 0.0015;
  vec2 k = vec2(1.0, -1.0);
  return normalize(
    k.xyy * map(p + k.xyy * e) +
    k.yyx * map(p + k.yyx * e) +
    k.yxy * map(p + k.yxy * e) +
    k.xxx * map(p + k.xxx * e)
  );
}
vec3 glass(vec2 screenUv, vec3 landscape) {
  vec2 aspect = vec2(uCanvasAspect, 1.);
  vec2 ndc = (screenUv-uRing.xy)*aspect/uRing.z;
  if (dot(ndc, ndc) > 1.02) return landscape;

  vec3 rd = normalize(uRotT * vec3(ndc, -5.));
  vec3 ro = uRotT * vec3(0.,0.,5.);
  float bb = dot(ro,rd);
  float hh = bb*bb-dot(ro,ro)+0.94;
  if (hh < 0.) return landscape;
  hh = sqrt(hh);
  float t = -bb-hh;
  bool hit = false;
  for (int i=0; i<56; i++) {
    if (t > -bb+hh) break;
    float d = map(ro + rd*t);
    if (d < 0.001) { hit=true; break; }
    t+=d*0.92;
  }
  if (!hit) return landscape;

  vec3 point = ro + rd*t;
  vec3 normal = normalize(uRot*mapNormal(point));
  vec3 viewDir = normalize(vec3(-ndc,5.));
  float facing = clamp(dot(normal,viewDir),0.,1.);
  float fresnel = pow(1.-facing,4.);
  vec3 refractView = refract(-viewDir,normal,1./1.5);
  vec2 offset = (refractView.xy*.89 - ndc*.18*facing*facing)*uRing.z/aspect;

  vec3 reflectDir = reflect(-viewDir,normal);
  vec2 equirectUv = vec2(
    atan(reflectDir.z,reflectDir.x)/6.2831853 + 0.5,
    asin(clamp(reflectDir.y,-1.,1.))/3.14159265 + 0.5
  );
  vec3 reflection = texture2D(uEnv,equirectUv).rgb * 2.4;
  vec3 transmission;
  transmission.r = texture2D(uImage,cover(screenUv + offset*1.038)).r;
  transmission.g = texture2D(uImage,cover(screenUv + offset)).g;
  transmission.b = texture2D(uImage,cover(screenUv + offset*.962)).b;
  vec3 color = mix(transmission*vec3(1.07,1.15,1.19),reflection,0.07 + fresnel*.86);
  if (uForm < .001) return color;

  vec2 lens = point.xy - lensCenter;
  float r = length(lens);
  // Silver the bevels and reflect the sky in the coated lens.
  float edge = pow(1. - facing, 2.);
  vec3 crystal = color * vec3(.87,.95,1.) + vec3(.52,.75,1.) * (.08 + edge*.58);
  crystal += .20 * pow(max(normal.y,0.), 6.);
  if (point.z > .313 && r < .282) {
    float pupil = smoothstep(.092, .185, r);
    vec3 optics = vec3(.009,.031,.066) + transmission * (.08 + pupil*.43);
    optics += vec3(.37,.67,1.) * reflection * (.08 + pupil*.24);
    optics += vec3(.35,.63,1.) * (1. - smoothstep(.0,.012,abs(r-.232))) * .62;
    optics += pow(max(dot(reflectDir,normalize(vec3(-.53,.23,1.))),0.),128.) * .92;
    crystal = optics;
  }
  return mix(color,crystal,uForm);
}
`
