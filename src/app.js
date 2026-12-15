// QJ/OS application entry point. Browser-native JavaScript; no bundler required.
'use strict';
const $ = id => document.getElementById(id);
const IS_MOBILE = (() => {
    try {
        const uaMobile = navigator.userAgentData?.mobile || /Android|iPhone|iPad|iPod|Mobi/i.test(navigator.userAgent);
        const touchFirst = (navigator.maxTouchPoints || 0) > 0 && matchMedia('(pointer: coarse)').matches;
        const smallScreen = Math.min(screen.width, screen.height) <= 1100;
        return !!(uaMobile || (touchFirst && smallScreen));
    }
    catch {
        return false;
    }
})();
document.documentElement.classList.toggle('mobile', IS_MOBILE);
const stage = $('stage'), canvas = $('gl'), statusEl = $('status'), viewState = $('viewState');
const sliceCanvas = $('slice2d');
const gl = canvas.getContext('webgl2', { antialias: false, alpha: false, depth: false, stencil: false, powerPreference: 'high-performance' });
if (!gl) {
    $('gpuName').textContent = 'UNAVAILABLE';
    statusEl.textContent = 'WEBGL2 NOT AVAILABLE';
    throw new Error('WebGL2 required');
}
const vertex = `#version 300 es
in vec2 aPos;
void main() {
    gl_Position=vec4(aPos, 0.0, 1.0);
}
`;
const fragment = `#version 300 es
precision highp float;
out vec4 outColor;
uniform int uCoverageMode, uAudioSync;
uniform vec2 uResolution;
uniform float uViewportX, uEyeOffset, uPanX, uPanY, uYaw, uPitch, uZoom, uSlice, uBailout, uTime, uColorCycle, uColorSpeed, uColorScale, uAsciiCell, uAudioColorMix;
uniform vec3 uPalA, uPalB, uPalC, uPalD;
// Colour phases integrated on the CPU each frame (see updateAudioColorState), so a change of
// speed or loudness changes how fast colours drift instead of making the phase jump.
uniform float uAudioPhase, uWavePhase, uAudioHueManual, uAudioEnergySmooth;
// Edge smoothing (anti-aliasing) strength: 0 = original hard edges, 1 = default, 1.5 = softest.
uniform float uEdgeSmooth;
// Final brightness multiplier (1 = unchanged); applied after the render mode, so it also lifts CRT.
uniform float uBrightness;
// Sub-pixel ray offset in pixels (0 for normal frames; varies per sample while supersampling).
uniform vec2 uJitter;
uniform vec4 uAudioBands;
uniform int uIterations, uMaxSteps;
uniform int uRenderMode;
uniform vec4 uC;
vec4 qmul(vec4 a, vec4 b) {
    return vec4(a.x*b.x-dot(a.yzw, b.yzw), a.x*b.y+b.x*a.y+a.z*b.w-a.w*b.z, a.x*b.z+b.x*a.z+a.w*b.y-a.y*b.w, a.x*b.w+b.x*a.w+a.y*b.z-a.z*b.y);
}
float de(vec3 p) {
    vec4 z=vec4(p, uSlice);
    float dr=1.0, r2=0.0, bail2=uBailout*uBailout;
    for(int i=0;i<30;i++) {
        if(i>=uIterations)break;
        r2=dot(z, z);
        if(r2>bail2)break;
        float r=sqrt(max(r2, 1e-12));
        dr=2.0*r*dr;
        z=qmul(z, z)+uC;
    }
    r2=dot(z, z);
    if(r2<=bail2)return 0.0;
    float r=sqrt(r2);
    return 0.5*r*log(max(r, 1.00001))/max(dr, 1e-8);
}
vec3 normalAt(vec3 p) {
    // Tetrahedral gradient: four DE evaluations instead of six, with scale-aware sampling.
    float e=clamp(0.00125+0.00024*length(p), 0.00125, 0.00235);
    vec3 k1=vec3(1.0, -1.0, -1.0), k2=vec3(-1.0, -1.0, 1.0), k3=vec3(-1.0, 1.0, -1.0), k4=vec3(1.0, 1.0, 1.0);
    vec3 n=k1*de(p+e*k1)+k2*de(p+e*k2)+k3*de(p+e*k3)+k4*de(p+e*k4);
    float nlen=length(n);
    return nlen>1e-8?n/nlen:vec3(0.0, 1.0, 0.0);
}
mat3 cameraBasis(float yaw, float pitch) {
    vec3 f=normalize(vec3(cos(pitch)*sin(yaw), sin(pitch), cos(pitch)*cos(yaw)));
    vec3 r=normalize(cross(vec3(0.0, 1.0, 0.0), f));
    vec3 u=normalize(cross(f, r));
    return mat3(r, u, f);
}
vec3 rainbow(float phase) {
    return clamp(uPalA+uPalB*cos(6.2831853*(uPalC*phase+uPalD)), 0.0, 1.0);
}
float asciiGlyph(int code, int x, int y) {
    // 5x7 ordered character ramp: . : - + * x % #. Dense, legible at a small cell size.
    if(x<0||x>4||y<0||y>6)return 0.0;
    bool on=false;
    if(code==0) on=(x==2&&y==5);
    else if(code==1) on=(x==2&&(y==1||y==5));
    else if(code==2) on=(y==3&&(x==1||x==2||x==3));
    else if(code==3) on=((x==2&&y>=1&&y<=5)||(y==3&&x>=1&&x<=3));
    else if(code==4) on=((x==2&&y>=1&&y<=5)||(y==3&&x>=1&&x<=3)||(x==1&&y==2)||(x==3&&y==4));
    else if(code==5) on=(x==y-1||x==5-y||x==2||y==3);
    else if(code==6) on=(x==0||x==4||y==1||y==3||y==5||x==2);
    else on=(x==0||x==4||y==0||y==2||y==4||y==6||x==2);
    return on?1.0:0.0;
}
float hash21(vec2 p) {
    return fract(sin(dot(p, vec2(127.1, 311.7)))*43758.5453);
}
// Surface shading for a ray that reached (or passed within a pixel of) the fractal at p, distance t.
vec3 shadeSurface(vec3 p, vec3 rd, float t) {
    vec3 n=normalAt(p);
    vec3 light=normalize(vec3(-0.55, 0.8, -0.6));
    float diff=max(dot(n, light), 0.0);
    float rim=pow(1.0-max(dot(n, -rd), 0.0), 3.0);
    float ao=clamp(1.0-t*0.035, 0.35, 1.0);
    // Base colour: the palette's average tone (its cosine centre), so every palette tints the fractal. The
    // intensity / drive sliders set how strongly the palette's colour bands stand out from that tone. Blending
    // toward a flat tone (not toward a still copy of the bands) keeps the bands moving at full speed at any
    // intensity: crossfading still and moving bands made low intensity look like slow waves.
    vec3 base=clamp(uPalA, 0.0, 1.0);
    float audioEnergy=clamp(dot(uAudioBands.xyz, vec3(0.42, 0.36, 0.22)), 0.0, 1.0);
    float audioAccent=clamp(uAudioBands.w, 0.0, 1.0);
    vec3 wave;
    float audioGlow;
    if(uAudioSync==1) {
        // Audio-sync owns its own palette and colour phase. It deliberately ignores
        // Color Waves toggle/intensity/speed/scale and follows the live spectrum instead.
        // Hue follows smoothed spectrum (uAudioPhase); beats only pulse the glow, never the hue.
        wave=rainbow(length(p)*0.43+0.16*n.y+uAudioPhase);
        float musicBlend=clamp((0.38+uAudioEnergySmooth*0.40)*clamp(uAudioColorMix, 0.0, 1.35), 0.0, 0.92);
        base=mix(base, wave, musicBlend);
        audioGlow=clamp(audioEnergy*0.34+audioAccent*0.46, 0.0, 0.72)*clamp(uAudioColorMix, 0.0, 1.35);
    }
    else {
        wave=rainbow(length(p)*uColorScale*0.48+0.16*n.y+uWavePhase+uAudioHueManual);
        float audioBlend=clamp(uAudioColorMix*(audioEnergy*0.48+audioAccent*0.34), 0.0, 0.82);
        float colorBlend=max(uColorCycle, audioBlend);
        base=mix(base, wave, colorBlend);
        audioGlow=clamp(audioEnergy*0.32+audioAccent*0.42, 0.0, 0.62)*uAudioColorMix;
    }
    vec3 col=base*(0.22+0.9*diff)*ao+mix(base, wave, 0.75+audioGlow*0.25)*rim*(0.8+audioGlow);
    col=pow(max(col, 0.0), vec3(0.85));
    return col;
}
void main() {
    vec2 frag=gl_FragCoord.xy-vec2(uViewportX, 0.0);
    vec2 asciiCell=vec2(uAsciiCell, uAsciiCell*1.34);
    vec2 sampleFrag=frag;
    if(uRenderMode==2) {
        sampleFrag=floor(frag/asciiCell)*asciiCell+asciiCell*0.5;
    }
    vec2 uv=(sampleFrag+uJitter-0.5*uResolution)/uResolution.y;
    if(uRenderMode==1) {
        float r2=dot(uv, uv);
        uv*=1.0+0.19*r2;
    }
    mat3 basis=cameraBasis(radians(uYaw), radians(uPitch));
    vec3 ro=basis*vec3(uPanX+uEyeOffset, uPanY, -uZoom);
    vec3 rd=basis*normalize(vec3(uv, 1.6));
    const float sphereR=3.2;
    float b=dot(ro, rd), c=dot(ro, ro)-sphereR*sphereR, h=b*b-c;
    float t=0.0, tEnd=0.0, d=0.0;
    vec3 p=vec3(0.0);
    bool hit=false;
    // Width of one pixel per unit of ray distance: uv advances 1/uResolution.y per pixel at focal length 1.6.
    float pixelCone=1.0/(1.6*uResolution.y);
    float nearCov=1e9, nearT=0.0;
    if(h>=0.0) {
        float root=sqrt(h);
        t=max(0.0, -b-root);
        tEnd=-b+root;
        for(int i=0;i<256;i++) {
            if(i>=uMaxSteps||t>tEnd)break;
            p=ro+rd*t;
            d=de(p);
            float footprint=pixelCone*t;
            // Stop at about a third of a pixel. Resolving detail finer than a pixel cannot be displayed
            // and only makes neighbouring pixels land on different filaments (jagged, shimmering edges).
            float hitEps=max(0.00022+t*0.000010, footprint*0.35*uEdgeSmooth);
            if(d<hitEps) {
                hit=true;
                break;
            }
            // Remember the closest approach relative to the pixel size, for edge coverage below.
            float cov=d/footprint;
            if(cov<nearCov) {
                nearCov=cov;
                nearT=t;
            }
            t+=max(d*0.46, 0.00018);
        }
    }
    vec3 bg=vec3(0.006, 0.012, 0.016);
    vec3 col=bg;
    if(hit) {
        col=shadeSurface(p, rd, t);
    }
    else if(uEdgeSmooth>0.001&&nearCov<uEdgeSmooth&&uCoverageMode==0) {
        // Edge anti-aliasing: a ray that passed within a pixel of the surface gets the surface colour
        // weighted by the fraction of the pixel the surface would cover, instead of a hard cut-off.
        // uEdgeSmooth scales how far (in pixels) the soft edge reaches.
        float coverage=1.0-smoothstep(0.35*uEdgeSmooth, uEdgeSmooth, nearCov);
        col=mix(bg, shadeSurface(ro+rd*nearT, rd, nearT), coverage);
    }
    float vignette=1.0-0.22*dot(uv, uv);
    col*=vignette;
    if(uRenderMode==1) {
        // Visible CRT treatment: scanlines, RGB shadow mask, curved glass, moving scan band and rounded corners.
        float scan=0.54+0.46*(0.5+0.5*cos(frag.y*3.14159265));
        float stripe=mod(floor(frag.x), 3.0);
        vec3 shadowMask=stripe<1.0?vec3(1.0, .34, .34):(stripe<2.0?vec3(.34, 1.0, .34):vec3(.34, .42, 1.0));
        vec2 screenUV=frag/uResolution*2.0-1.0;
        vec2 cornerQ=abs(screenUV)-vec2(.94, .94);
        float cornerSdf=length(max(cornerQ, vec2(0.0)))+min(max(cornerQ.x, cornerQ.y), 0.0)-.055;
        float roundedGlass=1.0-smoothstep(-.006, .018, cornerSdf);
        float vignette=1.0-.54*smoothstep(.10, .82, dot(uv, uv));
        float scanBand=1.0-.22*exp(-pow((fract((frag.y-uTime*18.0)/max(uResolution.y, 1.0))-.5)*38.0, 2.0));
        float flicker=.982+.018*sin(uTime*29.0);
        float noise=(hash21(floor(frag)+floor(uTime*13.0))-.5)*.009;
        vec3 phosphor=col*scan*shadowMask*roundedGlass*vignette*scanBand*flicker;
        col=phosphor+max(phosphor-vec3(.32), vec3(0.0))*.28+phosphor*.06+vec3(noise);
    }
    else if(uRenderMode==2) {
        float lum=dot(col, vec3(.2126, .7152, .0722));
        if(!hit||lum<.014) {
            col=vec3(.0015, .004, .006);
        }
        else {
            int glyph=int(clamp(floor(lum*8.5), 0.0, 7.0));
            vec2 cp=mod(frag, asciiCell);
            int gx=int(floor(cp.x/asciiCell.x*5.0));
            int gy=int(floor(cp.y/asciiCell.y*7.0));
            float ink=asciiGlyph(glyph, gx, gy);
            // Keep the fractal's actual palette; character strokes are coloured by the sampled surface.
            vec3 inkColor=clamp(col*(1.22+lum*.52)+vec3(.006), 0.0, 1.0);
            col=mix(vec3(.0015, .004, .006), inkColor, ink);
        }
    }
    else if(uRenderMode==3) {
        float bands=1.0-smoothstep(.015, .075, abs(fract(t*2.4)-.5));
        vec3 contourColor=vec3(.22, .82, .78);
        col=mix(col, contourColor, bands*(hit?0.68:0.0));
        col*=hit?1.0:0.52;
    }
    col*=uBrightness;
    if(any(isnan(col))||any(isinf(col)))col=vec3(0.006, 0.012, 0.016);
    if(uCoverageMode==1)col=hit?vec3(1.0):vec3(0.0);
    outColor=vec4(max(col, 0.0), 1.0);
}
`;
function compile(type, src) { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS))
    throw new Error(gl.getShaderInfoLog(s)); return s; }
let program, vao, U, pos;
function initMainGl() {
program = gl.createProgram();
const vs = compile(gl.VERTEX_SHADER, vertex), fs = compile(gl.FRAGMENT_SHADER, fragment);
gl.attachShader(program, vs);
gl.attachShader(program, fs);
gl.linkProgram(program);
gl.deleteShader(vs);
gl.deleteShader(fs);
if (!gl.getProgramParameter(program, gl.LINK_STATUS))
    throw new Error(gl.getProgramInfoLog(program));
gl.useProgram(program);
vao = gl.createVertexArray();
gl.bindVertexArray(vao);
const buffer = gl.createBuffer();
gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]), gl.STATIC_DRAW);
pos = gl.getAttribLocation(program, 'aPos');
gl.enableVertexAttribArray(pos);
gl.vertexAttribPointer(pos, 2, gl.FLOAT, false, 0, 0);
U = Object.fromEntries(uNames.map(n => [n, gl.getUniformLocation(program, n)]));
}
const uNames = ['uResolution', 'uViewportX', 'uEyeOffset', 'uPanX', 'uPanY', 'uYaw', 'uPitch', 'uZoom', 'uSlice', 'uBailout', 'uTime', 'uColorCycle', 'uColorSpeed', 'uColorScale', 'uAudioColorMix', 'uAudioBands', 'uAudioPhase', 'uWavePhase', 'uAudioHueManual', 'uAudioEnergySmooth', 'uEdgeSmooth', 'uBrightness', 'uJitter', 'uPalA', 'uPalB', 'uPalC', 'uPalD', 'uIterations', 'uMaxSteps', 'uAsciiCell', 'uRenderMode', 'uCoverageMode', 'uAudioSync', 'uC'];
initMainGl();
let renderMode = 'NORMAL';
const renderModes = ['NORMAL', 'CRT', 'ASCII', 'CONTOUR'];
try {
    const savedMode = localStorage.getItem('qjos.renderMode');
    if (renderModes.includes(savedMode))
        renderMode = savedMode;
}
catch { }
const state = { iterations: 14, bailout: 4, slice: 0, cx: -.2, cy: .7, cz: .2, cw: 0, yaw: 35, pitch: 20, zoom: 4.2, eyeSeparation: .12, colorSpeed: .18, colorScale: 1.1, quality: 1.15, volume: .55, bassMix: .68, bassHz: 42, filterHz: 1900, modDepth: .34, motionAmount: .9, colorMix: .82, audioColorMix: .82, beatZoomAmount: 1.15, edgeSmoothing: 1, brightness: 1 };
// Independent W coordinate for the 2D cross-section windows. Does not affect the main 3D viewport.
let slice2dOffset = (() => { try {
    const n = Number(localStorage.getItem('qjos.slice2dOffset'));
    return Number.isFinite(n) ? Math.max(-1.5, Math.min(1.5, n)) : state.slice;
}
catch {
    return state.slice;
} })();
const specs = [
    { id: 'iterations', label: 'ITERATIONS', min: 5, max: 30, step: 1, fmt: v => String(Math.round(v)) },
    { id: 'bailout', label: 'BAILOUT RADIUS', min: 2, max: 10, step: .1, fmt: v => v.toFixed(1) },
    { id: 'slice', label: '4D SLICE / W', min: -1.5, max: 1.5, step: .01, fmt: v => v.toFixed(2) },
    { id: 'cx', label: 'C / REAL X', min: -1.2, max: 1.2, step: .01, fmt: v => v.toFixed(2) },
    { id: 'cy', label: 'C / IMAG Y', min: -1.2, max: 1.2, step: .01, fmt: v => v.toFixed(2) },
    { id: 'cz', label: 'C / J Z', min: -1.2, max: 1.2, step: .01, fmt: v => v.toFixed(2) },
    { id: 'cw', label: 'C / K W', min: -1.2, max: 1.2, step: .01, fmt: v => v.toFixed(2) },
    { id: 'yaw', label: 'CAMERA YAW', min: -180, max: 180, step: 1, fmt: v => v.toFixed(0) + '°' },
    { id: 'pitch', label: 'CAMERA PITCH', min: -85, max: 85, step: 1, fmt: v => v.toFixed(0) + '°' },
    { id: 'zoom', label: 'CAMERA DISTANCE', min: 2.2, max: 9, step: .1, fmt: v => v.toFixed(1) },
    { id: 'eyeSeparation', label: 'STEREO SEPARATION', min: 0, max: 1.5, step: .005, fmt: v => v.toFixed(3) },
    { id: 'colorSpeed', label: 'COLOR WAVE SPEED', min: 0, max: 1.5, step: .01, fmt: v => v.toFixed(2) },
    { id: 'colorScale', label: 'COLOR WAVE SCALE', min: .2, max: 2.5, step: .05, fmt: v => v.toFixed(2) },
    { id: 'colorMix', label: 'COLOR WAVE INTENSITY', min: 0, max: 1, step: .02, fmt: v => Math.round(v * 100) + '%' },
    { id: 'volume', label: 'MASTER VOLUME', min: 0, max: 1, step: .02, fmt: v => Math.round(v * 100) + '%' },
    { id: 'bassMix', label: 'BASS MIX', min: 0, max: 1, step: .02, fmt: v => Math.round(v * 100) + '%' },
    { id: 'bassHz', label: 'SUB FREQUENCY', min: 32, max: 68, step: 1, fmt: v => v.toFixed(0) + ' Hz' },
    { id: 'filterHz', label: 'PAD FILTER', min: 250, max: 6000, step: 50, fmt: v => v.toFixed(0) + ' Hz' },
    { id: 'modDepth', label: 'FILTER MOTION', min: 0, max: 1, step: .02, fmt: v => Math.round(v * 100) + '%' },
    { id: 'motionAmount', label: 'AUDIO REACTIVITY', min: 0, max: 2, step: .05, fmt: v => v.toFixed(2) + 'x' },
    { id: 'audioColorMix', label: 'AUDIO COLOR DRIVE', min: 0, max: 1.5, step: .05, fmt: v => Math.round(v * 100) + '%' },
    { id: 'beatZoomAmount', label: 'BEAT ZOOM DEPTH', min: 0, max: 2, step: .05, fmt: v => v.toFixed(2) + 'x' },
    { id: 'quality', label: 'RENDER SCALE', min: .5, max: 1.6, step: .05, fmt: v => v.toFixed(2) + 'x' },
    { id: 'edgeSmoothing', label: 'EDGE SMOOTHING', min: 0, max: 1.5, step: .05, fmt: v => Math.round(v * 100) + '%' },
    { id: 'brightness', label: 'BRIGHTNESS', min: .5, max: 2.5, step: .05, fmt: v => Math.round(v * 100) + '%' }
];
if (IS_MOBILE)
    state.quality = .8;
const defaults = { ...state };
// Display preferences persist across visits under qjos.<id> (fractal and camera parameters do not).
const PERSISTED_PARAMS = ['edgeSmoothing', 'brightness'];
for (const id of PERSISTED_PARAMS) {
    try {
        const raw = localStorage.getItem('qjos.' + id), spec = specs.find(x => x.id === id), saved = Number(raw);
        if (raw !== null && spec && Number.isFinite(saved))
            state[id] = Math.max(spec.min, Math.min(spec.max, saved));
    }
    catch { }
}
let selected = 0, page = 'system', pageIndex = 0, stereo = false, crossEye = false, colorEnabled = false, autoRunning = false, audioEnabled = false, mouseOrbit = true, dragging = false, interacting = false, lastX = 0, lastY = 0, panX = 0, panY = 0;
let autoBase = null, autoStart = 0, animationActive = false, lastAnimatedFrame = 0, sliceDirty = true, lastSliceTime = 0, lastAudioSync = 0;
const AUTO_IDLE_DELAY_MS = 12000;
const AUTO_CONTROL_PARAMS = new Set(['iterations', 'bailout', 'slice', 'cx', 'cy', 'cz', 'cw', 'yaw', 'pitch', 'zoom']);
let idleAutoEnabled = (() => { try {
    return localStorage.getItem('qjos.idleAutoEnabled') !== 'false';
}
catch {
    return true;
} })();
let lastManualControlAt = performance.now(), idleAutoTimer = 0;
// Audio subsystem state. These must exist before the first renderPage()/draw() call,
// even when the user has not enabled audio yet.
let audioContext = null, audioAnalyser = null, audioSpectrumData = null, audioOutput = null, audioGraph = null;
let audioReactiveEnabled = false, audioMotionBase = null, audioMotionApplying = false;
let randomScenePalettes = (() => { try {
    return localStorage.getItem('qjos.randomScenePalettes') !== 'false';
}
catch {
    return true;
} })();
let recentScenePaletteIndices = [];
let audioInputElement = null, audioInputNode = null, audioInputUrl = null, audioInputStream = null, audioStreamNode = null;
let tabCaptureStartedAt = 0, lastNowPlayingUpdate = 0, audioTrackName = '';
let audioInputKind = 'NONE';
const audioBands = { bass: 0, mid: 0, high: 0, level: 0, beatPulse: 0, fastBass: 0, slowBass: 0, beatCount: 0, lastBeat: 0, lastUpdate: 0 };
const colorThemes = [
    { name: 'AURORA', a: [.50, .50, .50], b: [.48, .48, .48], c: [1, 1, 1], d: [0, .10, .20] },
    { name: 'EMBER', a: [.52, .40, .30], b: [.48, .32, .23], c: [1, .82, .62], d: [0, .08, .15] },
    { name: 'ABYSS', a: [.34, .48, .58], b: [.34, .44, .46], c: [1, 1, 1], d: [.50, .40, .18] },
    { name: 'ULTRAVIOLET', a: [.40, .32, .56], b: [.38, .32, .46], c: [.92, 1.08, .82], d: [.36, .62, .88] },
    { name: 'TOXIC', a: [.38, .50, .30], b: [.35, .50, .30], c: [1, 1, 1], d: [.22, .42, .08] },
    { name: 'ROSE GOLD', a: [.56, .38, .43], b: [.42, .30, .34], c: [1, .92, .78], d: [.02, .12, .58] },
    { name: 'NEON', a: [.48, .46, .56], b: [.48, .48, .44], c: [1, 1, 1], d: [.35, .62, .95] },
    { name: 'MONOCHROME', a: [.42, .42, .42], b: [.40, .40, .40], c: [1, 1, 1], d: [0, 0, 0] }
];
let colorThemeIndex = (() => { try {
    const n = parseInt(localStorage.getItem('qjos.colorTheme') || '0', 10);
    return Number.isInteger(n) && n >= 0 && n < colorThemes.length ? n : 0;
}
catch {
    return 0;
} })(), paletteTransition = null;
paletteTransition = { from: colorThemes[colorThemeIndex], to: colorThemes[colorThemeIndex], start: 0, duration: 1 };
const audioScenes = [
    { name: 'VERDANT CATHEDRAL', cx: -.18, cy: .72, cz: .28, cw: -.12, slice: .08, iterations: 19, bailout: 4.0, yaw: 48, pitch: 14, zoom: 4.1, theme: 4 },
    { name: 'CRIMSON REEF', cx: .46, cy: -.32, cz: .82, cw: -.42, slice: -.28, iterations: 22, bailout: 4.6, yaw: -70, pitch: 22, zoom: 4.8, theme: 1 },
    { name: 'VIOLET SPIRAL', cx: -.72, cy: .14, cz: -.55, cw: .68, slice: .42, iterations: 17, bailout: 5.2, yaw: 132, pitch: -12, zoom: 3.6, theme: 3 },
    { name: 'AMBER BLOOM', cx: .82, cy: .55, cz: -.12, cw: .35, slice: -.64, iterations: 24, bailout: 3.8, yaw: -155, pitch: 31, zoom: 5.1, theme: 5 },
    { name: 'DEEP OCEAN', cx: -.40, cy: -.86, cz: .46, cw: .76, slice: .72, iterations: 20, bailout: 6.0, yaw: 20, pitch: -28, zoom: 4.4, theme: 2 },
    { name: 'CRYSTAL FOLD', cx: .12, cy: .96, cz: -.84, cw: -.72, slice: -.88, iterations: 27, bailout: 4.3, yaw: 92, pitch: 12, zoom: 3.25, theme: 6 },
    { name: 'OBSIDIAN WAVE', cx: .96, cy: -.72, cz: .15, cw: -.24, slice: .24, iterations: 16, bailout: 5.8, yaw: -35, pitch: 41, zoom: 5.4, theme: 7 },
    { name: 'AURORA FIELD', cx: -.95, cy: -.12, cz: .72, cw: .20, slice: -.52, iterations: 23, bailout: 4.1, yaw: 165, pitch: -6, zoom: 4.0, theme: 0 },
    { name: 'FRACTAL MONSOON', cx: .33, cy: -.98, cz: -.38, cw: .92, slice: .58, iterations: 26, bailout: 5.5, yaw: -112, pitch: 8, zoom: 3.75, theme: 4 },
    { name: 'GLASS HORIZON', cx: -.58, cy: .48, cz: .94, cw: -.08, slice: -.18, iterations: 18, bailout: 3.5, yaw: 76, pitch: -35, zoom: 5.65, theme: 6 }
];
let proceduralMode = true, proceduralSequence = 0;
const proceduralHistory = [], proceduralThemeHistory = [];
const recentCameraMotionStyles = [], recentZoomMotionStyles = [];
const CAMERA_MOTION_STYLES = ['WIDE ORBIT', 'QUICK SWEEP', 'PENDULUM', 'CORKSCREW', 'FIGURE EIGHT', 'TUMBLE'];
const ZOOM_MOTION_STYLES = ['QUICK DIVE', 'SLOW DIVE', 'SNAP REVEAL', 'SLOW REVEAL', 'CLOSE FLOAT', 'WIDE DRIFT'];
const MIN_VISIBLE_COVERAGE = 0.012;
const AUDIO_SILENCE_THRESHOLD = 0.008;
// Soft limiter: gently reduce audio modulation when the current rendered surface gets too sparse.
// It never rewrites scene state, resets a transition, or emits recovery log messages.
let audioVisibilityDamping = 1, audioVisibilityTarget = 1, lastVisibilityProbeAt = 0;
let sceneDirector = { active: false, index: -1, name: 'STANDBY', from: null, to: null, transitionStart: 0, transitionDuration: 8500, motionStart: 0, phase: 0, phase2: 0, phase3: 0, beatsInPhrase: 0, phraseLength: 8, lastSceneAt: 0, nextSceneAt: 0, lastBeatSeen: 0, zoomOffset: 0, zoomTarget: 0, zoomEase: .9, lastZoomChange: 0, nextZoomChange: 0, lastMotionTime: 0, beatZoomKick: 0, lastZoomBeatSeen: 0, orbitDirection: 1, orbitRate: 16, orbitAmpA: 28, orbitAmpB: 18, orbitAmpC: 10, orbitFreqA: .17, orbitFreqB: .29, orbitFreqC: .071, pitchAmpA: 17, pitchAmpB: 9, pitchFreqA: .13, pitchFreqB: .23 };
let orbitVelocityYaw = 0, orbitVelocityPitch = 0, inertiaActive = false, lastInertiaFrame = 0, lastPointerTime = 0;
const musicViz = $('musicViz'), musicVizCtx = musicViz.getContext('2d');
const musicVizPeaks = new Float32Array(48);
const sceneKeys = ['cx', 'cy', 'cz', 'cw', 'slice', 'iterations', 'bailout', 'yaw', 'pitch', 'zoom'];
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const actionLabels = { panLeft: 'Camera / pan left', panRight: 'Camera / pan right', panUp: 'Camera / pan up', panDown: 'Camera / pan down', yawLeft: 'Camera / yaw left', yawRight: 'Camera / yaw right', pitchUp: 'Camera / pitch up', pitchDown: 'Camera / pitch down', zoomIn: 'Camera / zoom in', zoomOut: 'Camera / zoom out', paramPrev: 'Parameter / previous', paramNext: 'Parameter / next', paramDec: 'Parameter / decrease', paramInc: 'Parameter / increase', stereoToggle: 'Stereo / enable or disable', stereoSwap: 'Stereo / parallel ↔ cross-eye', colorToggle: 'Color waves / toggle', autoToggle: 'Auto explore / toggle', audioToggle: 'Local synth / toggle (external music unaffected)', mouseToggle: 'Mouse orbit / toggle' };
const defaultBindings = { panLeft: 'ArrowLeft', panRight: 'ArrowRight', panUp: 'ArrowUp', panDown: 'ArrowDown', yawLeft: 'KeyQ', yawRight: 'KeyE', pitchUp: 'KeyR', pitchDown: 'KeyF', zoomIn: 'KeyI', zoomOut: 'KeyK', paramPrev: 'BracketLeft', paramNext: 'BracketRight', paramDec: 'KeyM', paramInc: 'Comma', stereoToggle: 'KeyV', stereoSwap: 'KeyX', colorToggle: 'KeyC', autoToggle: 'KeyG', audioToggle: 'KeyU', mouseToggle: 'KeyB' };
let bindings = { ...defaultBindings };
try {
    const saved = JSON.parse(localStorage.getItem('qjos.bindings') || 'null');
    if (saved && typeof saved === 'object') {
        const legacyDefaults = { yawLeft: 'KeyQ', yawRight: 'KeyE', pitchUp: 'KeyR', pitchDown: 'KeyF', zoomIn: 'Equal', zoomOut: 'Minus', paramDec: 'BracketLeft', paramInc: 'BracketRight', paramPrev: 'PageUp', paramNext: 'PageDown', autoToggle: 'KeyA', mouseToggle: 'KeyM' };
        for (const [k, v] of Object.entries(saved))
            if (k in defaultBindings && typeof v === 'string')
                bindings[k] = (legacyDefaults[k] === v ? defaultBindings[k] : ((k === 'paramPrev' && v === 'PageUp') ? 'BracketLeft' : (k === 'paramNext' && v === 'PageDown') ? 'BracketRight' : v));
    }
}
catch { }
let bindCapture = null, bindIndex = 0, paramDrag = null;
const pageNames = ['system', 'fractal', 'camera', 'audio', 'input', 'help', 'hud'];
// On-screen key hints read the live key map, so they stay correct after a rebind (Input tab or `bind`).
function keycap(action) { return `<span class="keycap">${keyName(bindings[action])}</span>`; }
function updateStageHint() {
    const el = $('stageHint');
    if (!el)
        return;
    const k = action => keyName(bindings[action]);
    const arrows = bindings.panLeft === 'ArrowLeft' && bindings.panRight === 'ArrowRight' && bindings.panUp === 'ArrowUp' && bindings.panDown === 'ArrowDown';
    const pan = arrows ? 'ARROWS' : `${k('panLeft')}/${k('panRight')}/${k('panUp')}/${k('panDown')}`;
    el.innerHTML = `PAN <b>${pan}</b> · ORBIT <b>${k('yawLeft')}/${k('yawRight')} ${k('pitchUp')}/${k('pitchDown')}</b> · ZOOM <b>${k('zoomIn')} ${k('zoomOut')}</b><br>STEREO <b>${k('stereoToggle')}</b> · SWAP <b>${k('stereoSwap')}</b> · SYNTH <b>${k('audioToggle')}</b> · TERMINAL <b>²</b><br>LAYOUT <b>DRAG DIVIDER</b> · SLICE <b>DRAG CORNER</b>`;
}
function keyName(code) { const azerty = { KeyQ: 'A', KeyW: 'Z', KeyA: 'Q', KeyZ: 'W', KeyM: ',', Comma: ';', Period: ':', Semicolon: 'M', Quote: 'Ù', BracketLeft: '^', BracketRight: '$', Backquote: '²', Equal: '+', Digit6: '−' }; const aliases = { ArrowLeft: '←', ArrowRight: '→', ArrowUp: '↑', ArrowDown: '↓', BracketLeft: '^', BracketRight: '$', Comma: ';', Period: ':', Minus: '−', Equal: '+', Digit6: '−', Space: 'ESPACE', Escape: 'ÉCHAP', Enter: 'ENTRÉE', Backquote: '²', NumpadAdd: 'NUM +', NumpadSubtract: 'NUM −', Slash: '/', }; if (azerty[code])
    return azerty[code]; if (aliases[code])
    return aliases[code]; if (/^Key[A-Z]$/.test(code))
    return code.slice(3); if (/^Digit\d$/.test(code))
    return code.slice(5); return code.replace(/^Numpad/, 'NUM ').replace(/^F(\d+)$/, 'F$1').toUpperCase(); }
function codeFromToken(token) { const t = token.toLowerCase(); const map = { left: 'ArrowLeft', right: 'ArrowRight', up: 'ArrowUp', down: 'ArrowDown', comma: 'KeyM', period: 'Period', semicolon: 'Comma', colon: 'Period', apostrophe: 'Quote', quote: 'Quote', slash: 'Slash', space: 'Space', plus: 'Equal', minus: 'Digit6', '^': 'BracketLeft', '$': 'BracketRight', '²': 'Backquote', ',': 'KeyM', '.': 'Period', ';': 'Comma', ':': 'Period', "'": 'Quote', '/': 'Slash', '+': 'Equal' }; if (map[t])
    return map[t]; if (/^f[1-9]$/.test(t))
    return t.toUpperCase(); if (/^key[a-z]$/.test(t))
    return 'Key' + t.slice(-1).toUpperCase(); if (/^arrow(left|right|up|down)$/.test(t))
    return 'Arrow' + t.slice(5, 6).toUpperCase() + t.slice(6); const azertyLetters = { a: 'KeyQ', z: 'KeyW', e: 'KeyE', r: 'KeyR', t: 'KeyT', y: 'KeyY', u: 'KeyU', i: 'KeyI', o: 'KeyO', p: 'KeyP', q: 'KeyA', s: 'KeyS', d: 'KeyD', f: 'KeyF', g: 'KeyG', h: 'KeyH', j: 'KeyJ', k: 'KeyK', l: 'KeyL', m: 'Semicolon', w: 'KeyZ', x: 'KeyX', c: 'KeyC', v: 'KeyV', b: 'KeyB', n: 'KeyN' }; if (azertyLetters[t])
    return azertyLetters[t]; if (/^digit\d$/.test(t))
    return 'Digit' + t.slice(-1); if (/^numpad(add|subtract)$/.test(t))
    return t === 'numpadadd' ? 'NumpadAdd' : 'NumpadSubtract'; return token; }
function log(message) { const box = $('log'); const lines = box.querySelectorAll('.logline'); if (lines.length >= 4)
    lines[0].remove(); const el = document.createElement('div'); el.className = 'logline'; el.textContent = '> ' + message; box.appendChild(el); }
function setPage(next) { if (!pageNames.includes(next))
    return; page = next; if (next === 'hud')
    hudEditMode = hudLayoutMode(); document.querySelectorAll('.tab').forEach(t => t.classList.toggle('active', t.dataset.page === page)); renderPage(); }
function fmt(id) { const s = specs.find(x => x.id === id); return s ? s.fmt(state[id]) : String(state[id]); }
function paramRows(ids) { return `<div class="paramRows">${ids.map(id => { const s = specs.find(x => x.id === id), i = specs.indexOf(s), pct = ((state[id] - s.min) / (s.max - s.min)) * 100; return `<div class="paramRow ${i === selected ? 'selected' : ''}" data-param="${id}" role="slider" tabindex="0" aria-label="${s.label}" aria-valuemin="${s.min}" aria-valuemax="${s.max}" aria-valuenow="${state[id]}" style="--fill:${pct.toFixed(1)}%"><span class="num">${String(i + 1).padStart(2, '0')}</span><span>${s.label}</span><span class="val">${s.fmt(state[id])}</span></div>`; }).join('')}</div>`; }
function metric(label, value) { return `<div class="metricLine"><span>${label}</span><span>${value}</span></div>`; }
function renderPage() {
    updateStageHint();
    const inspector = $('inspector');
    inspector.classList.toggle('audioMode', page === 'audio');
    inspector.classList.toggle('hasAudioFile', !!audioInputElement);
    $('page').classList.toggle('audioPage', page === 'audio');
    if (page === 'audio' && (audioInputElement || audioInputStream) && $('page').querySelector('.sourcePanel')) {
        refreshParameterRows();
        refreshAudioPanel();
        return;
    }
    let title = '', sub = '', body = '';
    if (page === 'system') {
        title = 'SYSTEM MONITOR';
        sub = '1 / OVERVIEW';
        body = `<div class="readGrid"><div class="readCell"><small>RENDER PIPELINE</small><strong>WEBGL2 / GPU</strong></div><div class="readCell"><small>FRACTAL CORE</small><strong>QUATERNION JULIA</strong></div><div class="readCell"><small>VIEW MODE</small><strong>${stereo ? (crossEye ? 'CROSS-EYE SBS' : 'PARALLEL SBS') : 'MONOCULAR'}</strong></div><div class="readCell"><small>SONIFICATION</small><strong>${audioEnabled ? 'RUNNING' : 'STANDBY'}</strong></div></div><div class="info">QJ/OS is an interactive quaternion Julia laboratory. The main viewport is rendered by a WebGL2 fragment shader. Audio is synthesized locally with the Web Audio API.</div>${metric('GPU BACKEND', $('gpuName').textContent)}${metric('GPU TIMER', gpuTimerExt ? 'SUPPORTED' : 'NOT EXPOSED BY BROWSER')}${metric('COLOR FIELD', colorEnabled ? 'ANIMATED' : 'STATIC')}${metric('AUTO EXPLORER', autoRunning ? 'RUNNING' : (idleAutoEnabled ? 'IDLE RESUME ARMED' : 'MANUALLY DISABLED'))}${metric('MOUSE ORBIT', mouseOrbit ? 'ENABLED' : 'DISABLED')}<div class="info" style="margin-top:auto">Switch tabs with <span class="keycap">1–7</span> (AZERTY: <span class="keycap">SHIFT+1–7</span>) or click a tab.</div>`;
    }
    if (page === 'fractal') {
        title = 'FRACTAL PARAMETERS';
        sub = '2 / SELECT + TUNE';
        body = `<div class="renderModeControl"><label for="renderModeSelect">RENDER MODE</label><select id="renderModeSelect">${renderModes.map(m => `<option value="${m}" ${m === renderMode ? 'selected' : ''}>${m}</option>`).join('')}</select></div>${paramRows(['iterations', 'bailout', 'slice', 'cx', 'cy', 'cz', 'cw', 'colorMix', 'colorSpeed', 'colorScale', 'quality', 'edgeSmoothing', 'brightness'])}<div class="fractalQuickInfo"><span>SELECTED <b id="selectedParamLabel" class="accent">${specs[selected].label}</b> <b id="selectedParamValue" class="amber">${fmt(specs[selected].id)}</b></span><span>${keycap('paramPrev')}/${keycap('paramNext')} SELECT · ${keycap('paramDec')}/${keycap('paramInc')} TUNE · DRAG</span><span>AUDIO SYNC BYPASSES COLOR WAVES · MUSIC SPECTRUM DRIVES ITS OWN PALETTE</span></div>`;
    }
    if (page === 'camera') {
        title = 'VIEW / STEREOSCOPY';
        sub = '3 / CAMERA & EYE GEOMETRY';
        body = `<div class="readGrid"><div class="readCell"><small>YAW / PITCH</small><strong id="cameraYawPitch">${state.yaw.toFixed(0)}° / ${state.pitch.toFixed(0)}°</strong></div><div class="readCell"><small>CAMERA DISTANCE</small><strong id="cameraDistance">${state.zoom.toFixed(2)}</strong></div><div class="readCell"><small>PAN X / Y</small><strong id="cameraPan">${panX.toFixed(2)} / ${panY.toFixed(2)}</strong></div><div class="readCell"><small>BASE / CROSS-EYE Δ</small><strong id="cameraStereoSeparation">${state.eyeSeparation.toFixed(3)} / ${(state.eyeSeparation * .62).toFixed(3)}</strong></div></div><div class="info">STEREO OUTPUT<br><b class="accent">${stereo ? (crossEye ? 'CROSS-EYE' : 'PARALLEL') : 'MONO'}</b><br>Left screen: <b>${stereo ? (crossEye ? 'RIGHT eye' : 'LEFT eye') : '—'}</b><br>Right screen: <b>${stereo ? (crossEye ? 'LEFT eye' : 'RIGHT eye') : '—'}</b></div>${paramRows(['eyeSeparation', 'zoom', 'yaw', 'pitch'])}<div class="info" style="margin-top:auto">${keycap('stereoToggle')} mono / stereo · ${keycap('stereoSwap')} swap the two rendered eye images (also enables stereo) · cross-eye uses 62% of base separation; range 0.000–1.500 (large values can make fusion difficult). Drag the separation row to tune it. Drag any parameter row to adjust it; use ${keyName(bindings.paramDec)} / ${keyName(bindings.paramInc)} for fine changes.</div>`;
    }
    if (page === 'audio') {
        title = 'AUDIO / INPUT & SYNTH';
        sub = '4 / MUSIC + FRACTAL DRIVE';
        body = `<div class="readGrid audioStats"><div class="readCell"><small>SYNTH / U KEY</small><strong id="synthState">${audioEnabled ? 'ACTIVE' : 'STANDBY'}</strong></div><div class="readCell"><small>INPUT SOURCE</small><strong id="audioSourceStatus">${audioInputKind}</strong></div><div class="readCell"><small>ROOT NOTE</small><strong id="rootNoteRead">${sonifiedFrequency().toFixed(1)} Hz</strong></div><div class="readCell"><small>VISUAL DRIVE</small><strong id="reactiveStatus">${audioReactiveEnabled ? 'ON' : 'OFF'}</strong></div></div>${paramRows(['volume', 'bassMix', 'bassHz', 'filterHz', 'modDepth', 'motionAmount', 'audioColorMix', 'beatZoomAmount'])}<div class="sourcePanel compactSource"><div class="sourceHead"><span>EXTERNAL MUSIC / LIVE ANALYSIS</span><strong id="inputState">${audioInputKind}</strong></div><div class="sourceRow fileSourceRow"><input id="audioFile" type="file" accept="audio/*" aria-label="Choose an audio file"></div><div class="sourceRow audioActions"><button id="captureTabAudio" style="flex:1 1 100%">CAPTURE TAB AUDIO</button></div><div class="sourceRow audioActions"><button id="reactiveToggle" class="${audioReactiveEnabled ? 'active' : ''}">${audioReactiveEnabled ? 'DRIVE ON' : 'DRIVE OFF'}</button><button id="stopInput">STOP INPUT</button><button id="nextAudioScene">NEXT SCENE ↗</button><button id="procModeToggle" class="${proceduralMode ? 'active' : ''}">${proceduralMode ? 'PROC ON' : 'PROC OFF'}</button></div><div class="sourceMeters"><div><div class="sourceMeterLabel"><span>BASS</span><b id="bassRead">${Math.round(audioBands.bass * 100)}%</b></div><div class="sourceMeter"><i id="bassMeter" style="width:${audioBands.bass * 100}%"></i></div></div><div><div class="sourceMeterLabel"><span>MID</span><b id="midRead">${Math.round(audioBands.mid * 100)}%</b></div><div class="sourceMeter"><i id="midMeter" style="width:${audioBands.mid * 100}%"></i></div></div><div><div class="sourceMeterLabel"><span>HIGH</span><b id="highRead">${Math.round(audioBands.high * 100)}%</b></div><div class="sourceMeter"><i id="highMeter" style="width:${audioBands.high * 100}%"></i></div></div></div><div class="metricLine"><span>SCENE</span><span><b id="sceneName">${sceneDirector.name || 'STANDBY'}</b></span></div><div class="metricLine" style="align-items:center;gap:6px"><span>PALETTE / RANDOM SCENE</span><span style="display:flex;align-items:center;gap:7px"><b id="colorThemeName">${colorThemes[colorThemeIndex].name}</b><input id="randomScenePalettes" type="checkbox" aria-label="Random palette on scene change" title="Random palette on scene change" ${randomScenePalettes ? 'checked' : ''} style="accent-color:var(--green);width:14px;height:14px"></span></div><div class="metricLine"><span>BEAT / PHRASE</span><span id="beatRead">${sceneDirector.beatsInPhrase || 0} / ${sceneDirector.phraseLength || 8}</span></div><div class="audioFootnote">PROC ON generates evolving colour harmonies for each scene; your manual palette returns when PROC is OFF. When AUDIO SYNC is ON, Color Waves toggle, speed, scale and intensity are bypassed. Bass, mids, highs and beat transients generate a separate, smoothly evolving music palette. AUDIO COLOR DRIVE controls the strength of the music response. When AUDIO SYNC is OFF, the Fractal tab's Color Waves settings work normally. BEAT ZOOM adds a strong dive on beat 1 and a pullback on beat 3; adjust its depth above.</div></div>`;
    }
    if (page === 'input') {
        title = 'INPUT / KEY MAP';
        sub = '5 / REMAP CONTROLS';
        const actions = Object.keys(actionLabels);
        const visible = actions.slice(Math.max(0, Math.min(bindIndex - 5, actions.length - 10)), Math.max(10, Math.min(actions.length, bindIndex + 5)));
        body = `<div class="bindingRows">${visible.map((a) => { const i = actions.indexOf(a); return `<div class="bindingRow ${i === bindIndex ? 'selected' : ''}"><span class="num">${String(i + 1).padStart(2, '0')}</span><span>${actionLabels[a]}</span><span class="val">${keyName(bindings[a])}</span></div>`; }).join('')}</div>${bindCapture ? `<div class="captureNotice">WAITING FOR KEY — press any key to assign it to “${actionLabels[bindCapture]}”. ESC cancels.</div>` : `<div class="info"><span class="keycap">↑</span>/<span class="keycap">↓</span> choose action · <span class="keycap">ENTER</span> capture new key.</div>`}<div class="info" style="margin-top:auto">Bindings persist in this browser. You can also use <span class="accent">bind KeyJ param.dec</span> in the command line.</div>`;
    }
    if (page === 'hud') {
        const mode = hudEditMode || hudLayoutMode();
        title = 'VIEWPORT / HUD CONTROL';
        sub = '7 / DISPLAY & LAYOUT';
        body = `<div class="hudModeRow"><label for="hudProfileSelect">EDIT PROFILE</label><select id="hudProfileSelect"><option value="regular" ${mode === 'regular' ? 'selected' : ''}>REGULAR VIEW</option><option value="presentation" ${mode === 'presentation' ? 'selected' : ''}>PRESENTATION MODE</option></select></div>
  <div class="info hudIntro">Show or hide individual viewport windows. Layouts and visibility are saved separately for Regular and Presentation modes. Audio panels appear when an audio source is active.</div>
  <div class="hudPanelList">${hudPanelCatalog.map(item => `<label class="hudPanelRow"><span class="hudPanelCopy"><b>${item.label}</b><small>${item.description}</small></span><span class="hudPanelToggle"><input type="checkbox" data-hud-toggle="${item.id}" ${isHudVisible(item.id, mode) ? 'checked' : ''}><i></i></span></label>`).join('')}</div>
  <div class="hudResetArea"><button type="button" class="hudResetPrimary" data-hud-action="reset-profile">RESET ${mode === 'regular' ? 'REGULAR' : 'PRESENTATION'} LAYOUT</button><button type="button" class="hudResetSecondary" data-hud-action="reset-both">RESET BOTH MODES</button></div>
  <div class="hudFootnote">Reset restores default positions and sizes, and makes every panel visible again. You can always return here to recover a hidden or misplaced window.</div>`;
    }
    if (page === 'help') {
        title = 'COMMAND REFERENCE';
        sub = '6 / TERMINAL MANUAL';
        body = `<div class="info"><b class="accent">SYSTEM</b><br><span class="amber">help</span> · <span class="amber">page audio</span> · <span class="amber">clear</span> · <span class="amber">preset</span><br><br><b class="accent">FRACTAL</b><br><span class="amber">set cx -0.35</span> · <span class="amber">inc iterations 2</span> · <span class="amber">reset fractal</span><br><span class="amber">P / present</span> · presentation mode keeps visual HUD, spectrum, formula and 2D slice<br><span class="amber">render normal|crt|ascii|contour</span> · <span class="amber">render adaptive on|off</span> · <span class="amber">M</span> / click RENDER badge to cycle<br><span class="amber">Drag workspace divider to resize side panel</span> · Resize complex slice from its lower-right corner.<br><br><b class="accent">VIEW</b><br><span class="amber">stereo parallel</span> · <span class="amber">stereo cross</span> · <span class="amber">stereo off</span><br><span class="amber">stereo sep 0.45</span> · <span class="amber">export</span> · <span class="amber">camera reset</span><br><br><b class="accent">AUDIO</b><br><span class="amber">sound on</span> · <span class="amber">sound off</span> · <span class="amber">sound bass 0.8</span> · <span class="amber">sound sub 46</span><br><span class="amber">sound volume 0.6</span> · <span class="amber">sound filter 2200</span><br><br><b class="accent">INPUT</b><br><span class="amber">bind comma param.dec</span> · <span class="amber">bind semicolon param.inc</span> · <span class="amber">bind reset</span><br><br><b class="accent">PERFORMANCE</b><br><span class="amber">Viewport HUD</span> shows FPS, frame interval, GPU timer (if exposed) and render resolution. Browser pages cannot read GPU temperature or total utilization reliably.<br><br><b class="accent">MOTION</b><br><span class="amber">scene next</span> · <span class="amber">scene list</span> · <span class="amber">proc on|off</span> · <span class="amber">theme next</span> · <span class="amber">theme list</span> · <span class="amber">auto</span> · <span class="amber">colors</span> · <span class="amber">mouse on</span> · <span class="amber">reactive on</span> · <span class="amber">music stop</span></div><div class="info" style="margin-top:auto">Focus terminal with <span class="keycap">²</span>, switch tabs with <span class="keycap">1–7</span> (AZERTY: <span class="keycap">SHIFT+1–7</span>), run with <span class="keycap">ENTER</span>, leave with <span class="keycap">ESC</span>. U toggles the local synth only; external music is independent. Use music stop to stop an imported source.</div>`;
    }
    $('page').innerHTML = `<div class="pageHead"><span class="pageTitle">${title}</span><span class="pageSub">${sub}</span></div><div class="pageBody">${body}</div>`;
    updateTabs();
}
function updateTabs() { document.querySelectorAll('.tab').forEach(t => t.classList.toggle('active', t.dataset.page === page)); }
const gpuRenderer = String(gl.getParameter(gl.RENDERER) || 'WEBGL2').replace(/^ANGLE \(/, '').replace(/\)$/, '').slice(0, 23);
const gpuTimerExt = gl.getExtension('EXT_disjoint_timer_query_webgl2');
let gpuTimerQueries = [], gpuLastMs = null, gpuTimerFrame = 0, perfFrames = 0, perfWindowStart = performance.now(), perfLastDrawAt = 0, perfFrameMs = 0, perfLastHud = 0;
let adaptiveQualityEnabled = true, adaptiveRenderScale = 1, adaptiveLastAdjust = 0, adaptiveLastFps = 60;
function beginGpuTimer() { if (!gpuTimerExt || gpuTimerQueries.length >= 3)
    return null; try {
    const q = gl.createQuery();
    gl.beginQuery(gpuTimerExt.TIME_ELAPSED_EXT, q);
    return q;
}
catch {
    return null;
} }
function endGpuTimer(q) { if (!q)
    return; try {
    gl.endQuery(gpuTimerExt.TIME_ELAPSED_EXT);
    gpuTimerQueries.push(q);
}
catch {
    try {
        gl.deleteQuery(q);
    }
    catch { }
} }
function pollGpuTimers() { if (!gpuTimerExt || !gpuTimerQueries.length)
    return; let disjoint = false; try {
    disjoint = !!gl.getParameter(gpuTimerExt.GPU_DISJOINT_EXT);
}
catch { } for (let i = gpuTimerQueries.length - 1; i >= 0; i--) {
    const q = gpuTimerQueries[i];
    let ready = false;
    try {
        ready = gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE);
    }
    catch { }
    if (!ready)
        continue;
    try {
        const ns = gl.getQueryParameter(q, gl.QUERY_RESULT);
        if (!disjoint && Number.isFinite(ns))
            gpuLastMs = ns / 1e6;
    }
    catch { }
    try {
        gl.deleteQuery(q);
    }
    catch { }
    gpuTimerQueries.splice(i, 1);
} }
function updatePerfHud(now) {
    perfFrames++;
    const dt = now - perfWindowStart, fpsEl = $('perfFps');
    if (!animationActive) {
        if (fpsEl)
            fpsEl.textContent = 'IDLE';
    }
    else if (dt >= 700) {
        const fps = perfFrames * 1000 / dt;
        perfFrames = 0;
        perfWindowStart = now;
        adaptiveLastFps = fps;
        if (fpsEl)
            fpsEl.textContent = fps.toFixed(1) + ' FPS';
        // Slow, hysteretic scaling avoids visible quality pumping: lower quickly, recover gradually.
        if (adaptiveQualityEnabled && now - adaptiveLastAdjust > 1100) {
            if (fps < 46)
                adaptiveRenderScale = Math.max(.52, adaptiveRenderScale - .09);
            else if (fps < 52)
                adaptiveRenderScale = Math.max(.62, adaptiveRenderScale - .045);
            else if (fps > 58 && adaptiveRenderScale < 1)
                adaptiveRenderScale = Math.min(1, adaptiveRenderScale + .025);
            adaptiveLastAdjust = now;
        }
    }
    // Count every rendered frame, but update the diagnostics DOM at ~4 Hz only.
    if (now - perfLastHud < 240)
        return;
    const f = $('perfFrame'), g = $('perfGpu'), a = $('perfScale');
    if (f)
        f.textContent = animationActive && perfLastDrawAt ? perfFrameMs.toFixed(1) + ' ms' : 'STATIC';
    if (g) {
        const gpu = gpuLastMs === null ? 'n/a' : gpuLastMs.toFixed(1) + ' ms';
        g.textContent = gpu + ' / ' + canvas.width + '×' + canvas.height;
    }
    if (a)
        a.textContent = (adaptiveQualityEnabled ? 'AUTO ' : 'MANUAL ') + adaptiveRenderScale.toFixed(2) + '×';
    perfLastHud = now;
}
function updateAudioGlobalStatus() { const el = $('audioGlobalStatus'); if (!el)
    return; const parts = []; if (audioInputStream)
    parts.push('TAB AUDIO');
else if (audioInputElement)
    parts.push(audioInputElement.paused ? 'FILE READY' : 'FILE PLAY'); if (audioEnabled)
    parts.push('SYNTH'); el.textContent = parts.join(' + ') || 'OFF'; }
function updateStatus() { updateAudioGlobalStatus(); $('gpuName').textContent = gpuRenderer; $('topMode').textContent = stereo ? (crossEye ? 'CROSS' : 'PARALLEL') : 'MONO'; viewState.textContent = stereo ? `SBS / ${crossEye ? 'CROSS-EYE' : 'PARALLEL'}` : 'MONO / LIVE'; statusEl.textContent = `QJ/OS · ${canvas.width}×${canvas.height} · ${stereo ? '2 VIEWPORTS' : '1 VIEWPORT'}`; stage.classList.toggle('stereo', stereo); $('leftEyeLabel').textContent = stereo ? (crossEye ? 'LEFT SCREEN ← RIGHT EYE' : 'LEFT SCREEN ← LEFT EYE') : 'LEFT EYE'; $('rightEyeLabel').textContent = stereo ? (crossEye ? 'RIGHT SCREEN ← LEFT EYE' : 'RIGHT SCREEN ← RIGHT EYE') : 'RIGHT EYE'; }
// ---- 2D slice panels on the GPU ----
// The slices used to be computed per pixel in JavaScript: ~60 ms per redraw at large panel sizes, on the
// main thread, which stalled the whole app several frames at a time whenever the formula changed. Each slice
// canvas now gets its own small WebGL2 context running the same iteration; the CPU loop stays as fallback.
const SLICE_FRAGMENT = `#version 300 es
precision highp float;
uniform vec2 uRes;
uniform vec4 uC;
uniform float uSlice, uBail2, uSpanY, uAnim, uAudioPhase;
uniform int uMaxIter, uPlane;
uniform vec3 uPalA, uPalB, uPalC, uPalD;
out vec4 outColor;
void main() {
    float spanX=uSpanY*uRes.x/uRes.y;
    float u=((gl_FragCoord.x-0.5)/(uRes.x-1.0)-0.5)*spanX;
    float v=((gl_FragCoord.y-0.5)/(uRes.y-1.0)-0.5)*uSpanY;
    float a=u, b=uPlane==1?0.0:v, c=uPlane==1?v:0.0, d=uSlice, r2=0.0;
    int it=0;
    for(int i=0;i<32;i++) {
        if(i>=uMaxIter)break;
        r2=a*a+b*b+c*c+d*d;
        if(r2>uBail2)break;
        float na=a*a-b*b-c*c-d*d+uC.x, nb=2.0*a*b+uC.y, nc=2.0*a*c+uC.z, nd=2.0*a*d+uC.w;
        a=na;
        b=nb;
        c=nc;
        d=nd;
        it=i+1;
    }
    if(it>=uMaxIter) {
        outColor=vec4(4.0/255.0, 12.0/255.0, 17.0/255.0, 1.0);
        return;
    }
    float mag=sqrt(max(r2, 1.000001));
    float smoothIt=float(it)+1.0-log(log(mag))/log(2.0);
    float p=smoothIt/float(uMaxIter)*2.7+uAnim+0.04*(u-v)+uAudioPhase;
    vec3 rgb=clamp(uPalA+uPalB*cos(6.2831853*(uPalC*p+uPalD)), 0.0, 1.0);
    float shade=0.32+0.68*min(1.0, float(it)/10.0);
    outColor=vec4(rgb*shade, 1.0);
}
`;
const sliceGpuRenderers = new Map();
function sliceGpuRenderer(targetCanvas) {
    if (sliceGpuRenderers.has(targetCanvas))
        return sliceGpuRenderers.get(targetCanvas);
    if (!targetCanvas.dataset.lossHandled) {
        targetCanvas.dataset.lossHandled = '1';
        targetCanvas.addEventListener('webglcontextlost', e => { e.preventDefault(); sliceGpuRenderers.set(targetCanvas, 'lost'); });
        targetCanvas.addEventListener('webglcontextrestored', () => { sliceGpuRenderers.delete(targetCanvas); sliceDirty = true; renderSlicePreview(); });
    }
    let renderer = null;
    try {
        const g = targetCanvas.getContext('webgl2', { antialias: false, alpha: false, depth: false, stencil: false, preserveDrawingBuffer: true });
        if (g) {
            const build = (type, src) => { const sh = g.createShader(type); g.shaderSource(sh, src); g.compileShader(sh); if (!g.getShaderParameter(sh, g.COMPILE_STATUS))
                throw new Error(g.getShaderInfoLog(sh)); return sh; };
            const prog = g.createProgram(), vs = build(g.VERTEX_SHADER, vertex), fs = build(g.FRAGMENT_SHADER, SLICE_FRAGMENT);
            g.attachShader(prog, vs);
            g.attachShader(prog, fs);
            g.linkProgram(prog);
            g.deleteShader(vs);
            g.deleteShader(fs);
            if (!g.getProgramParameter(prog, g.LINK_STATUS))
                throw new Error(g.getProgramInfoLog(prog));
            const vao = g.createVertexArray();
            g.bindVertexArray(vao);
            g.bindBuffer(g.ARRAY_BUFFER, g.createBuffer());
            g.bufferData(g.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]), g.STATIC_DRAW);
            const aPos = g.getAttribLocation(prog, 'aPos');
            g.enableVertexAttribArray(aPos);
            g.vertexAttribPointer(aPos, 2, g.FLOAT, false, 0, 0);
            const loc = Object.fromEntries(['uRes', 'uC', 'uSlice', 'uBail2', 'uSpanY', 'uAnim', 'uAudioPhase', 'uMaxIter', 'uPlane', 'uPalA', 'uPalB', 'uPalC', 'uPalD'].map(n => [n, g.getUniformLocation(prog, n)]));
            renderer = { g, prog, vao, loc };
        }
    }
    catch (e) {
        console.warn('2D slice GPU renderer unavailable, using CPU fallback:', e);
        renderer = null;
    }
    sliceGpuRenderers.set(targetCanvas, renderer);
    return renderer;
}
function slicesOnGpu() { return !!sliceGpuRenderer(sliceCanvas); }  // 'lost' counts as GPU: skip, never CPU-draw
function renderSlicePlane(targetCanvas, plane, time = performance.now() / 1000) {
    const w = targetCanvas.width, h = targetCanvas.height;
    const { cx, cy, cz, cw, bailout, iterations } = state, slice = slice2dOffset, bail2 = bailout * bailout, maxIter = Math.min(32, Math.round(iterations) + 10), spanY = 3.5, spanX = spanY * w / h, audioSyncActive = audioReactiveEnabled && hasLiveAudioSource(), anim = !audioSyncActive && colorEnabled ? time * state.colorSpeed * .075 : 0, pal = displayPaletteAt(performance.now());
    const gpu = sliceGpuRenderer(targetCanvas);
    if (gpu === 'lost')
        return;
    if (gpu) {
        const { g, prog, vao, loc } = gpu, audioLive = hasLiveAudioSource();
        g.viewport(0, 0, w, h);
        g.useProgram(prog);
        g.bindVertexArray(vao);
        g.uniform2f(loc.uRes, w, h);
        g.uniform4f(loc.uC, cx, cy, cz, cw);
        g.uniform1f(loc.uSlice, slice);
        g.uniform1f(loc.uBail2, bail2);
        g.uniform1f(loc.uSpanY, spanY);
        g.uniform1f(loc.uAnim, anim);
        g.uniform1f(loc.uAudioPhase, audioSyncActive ? audioColorState.syncPhase : (audioLive ? audioColorState.manualHue : 0));
        g.uniform1i(loc.uMaxIter, maxIter);
        g.uniform1i(loc.uPlane, plane === 'xz' ? 1 : 0);
        g.uniform3fv(loc.uPalA, pal.a);
        g.uniform3fv(loc.uPalB, pal.b);
        g.uniform3fv(loc.uPalC, pal.c);
        g.uniform3fv(loc.uPalD, pal.d);
        g.drawArrays(g.TRIANGLES, 0, 6);
        return;
    }
    const ctx = targetCanvas.getContext('2d', { alpha: false }), img = ctx.createImageData(w, h), data = img.data;
    for (let py = 0; py < h; py++) {
        const v = (.5 - py / (h - 1)) * spanY;
        for (let px = 0; px < w; px++) {
            const u = (px / (w - 1) - .5) * spanX;
            let a = u, b = plane === 'xz' ? 0 : v, c = plane === 'xz' ? v : 0, d = slice, r2 = 0, it = 0;
            for (; it < maxIter; it++) {
                r2 = a * a + b * b + c * c + d * d;
                if (r2 > bail2)
                    break;
                const na = a * a - b * b - c * c - d * d + cx, nb = 2 * a * b + cy, nc = 2 * a * c + cz, nd = 2 * a * d + cw;
                a = na;
                b = nb;
                c = nc;
                d = nd;
            }
            const k = (py * w + px) * 4;
            if (it === maxIter) {
                data[k] = 4;
                data[k + 1] = 12;
                data[k + 2] = 17;
            }
            else {
                const mag = Math.sqrt(Math.max(r2, 1.000001)), smooth = it + 1 - Math.log(Math.log(mag)) / Math.log(2), audioLive = hasLiveAudioSource(), audioPhase = audioSyncActive ? audioColorState.syncPhase : (audioLive ? audioColorState.manualHue : 0), p = (smooth / maxIter) * 2.7 + anim + .04 * (u - v) + audioPhase, rgb = [0, 1, 2].map(j => clamp(pal.a[j] + pal.b[j] * Math.cos(Math.PI * 2 * (pal.c[j] * p + pal.d[j])), 0, 1)), shade = .32 + .68 * Math.min(1, it / 10);
                data[k] = Math.round(255 * rgb[0] * shade);
                data[k + 1] = Math.round(255 * rgb[1] * shade);
                data[k + 2] = Math.round(255 * rgb[2] * shade);
            }
            data[k + 3] = 255;
        }
    }
    ctx.putImageData(img, 0, 0);
}
function renderSlicePreview(time = performance.now() / 1000) { renderSlicePlane(sliceCanvas, 'xy', time); const orth = $('sliceOrth2d'); if (orth)
    renderSlicePlane(orth, 'xz', time); sliceDirty = false; lastSliceTime = performance.now(); }
let lastFormulaHudUpdate = 0;
function updateFormulaHud(now = performance.now()) {
    if (now - lastFormulaHudUpdate < 90)
        return;
    lastFormulaHudUpdate = now;
    updateMathHud();
    const c = $('formulaC'), m = $('formulaMeta'), cam = $('formulaCamera');
    if (c)
        c.textContent = `c = (${state.cx >= 0 ? '+' : ''}${state.cx.toFixed(2)}, ${state.cy >= 0 ? '+' : ''}${state.cy.toFixed(2)}, ${state.cz >= 0 ? '+' : ''}${state.cz.toFixed(2)}, ${state.cw >= 0 ? '+' : ''}${state.cw.toFixed(2)})`;
    if (m)
        m.textContent = `w=${state.slice.toFixed(2)} · ITER=${Math.round(state.iterations)} · BAIL=${state.bailout.toFixed(1)}`;
    if (cam)
        cam.textContent = `YAW=${state.yaw.toFixed(0)}° · PITCH=${state.pitch.toFixed(0)}° · ZOOM=${state.zoom.toFixed(2)}`;
    const comps = [['Cx', state.cx], ['Cy', state.cy], ['Cz', state.cz], ['Cw', state.cw]];
    for (const [key, value] of comps) {
        const v = $('fd' + key), bar = $('fdBar' + key);
        if (v)
            v.textContent = value.toFixed(2);
        if (bar)
            bar.style.width = (clamp((value + 1.2) / 2.4, 0, 1) * 100).toFixed(1) + '%';
    }
    const badge = $('renderModeBadge');
    if (badge)
        badge.textContent = renderMode;
}
// Colour phases for the shader, integrated over time rather than computed as rate × uTime. A rate × uTime
// product turns every small change in loudness (or in the Color Speed slider) into a phase jump that grows
// with session length, which reads as rapid colour flashing.
const AUDIO_COLOR_BAND_SMOOTH_S = 1.2, AUDIO_COLOR_HUE_SMOOTH_S = 2.6;
const audioColorState = { last: 0, phase: 0, wavePhase: 0, bass: 0, mid: 0, high: 0, energy: 0, hue: 0, syncPhase: 0, manualHue: 0 };
function updateAudioColorState(now, audioLive) {
    const s = audioColorState, dt = s.last ? clamp((now - s.last) / 1000, 0, .1) : 0;
    s.last = now;
    if (colorEnabled)
        s.wavePhase += dt * state.colorSpeed * .34;
    const kBand = 1 - Math.exp(-dt / AUDIO_COLOR_BAND_SMOOTH_S), kHue = 1 - Math.exp(-dt / AUDIO_COLOR_HUE_SMOOTH_S);
    s.bass += ((audioLive ? audioBands.bass : 0) - s.bass) * kBand;
    s.mid += ((audioLive ? audioBands.mid : 0) - s.mid) * kBand;
    s.high += ((audioLive ? audioBands.high : 0) - s.high) * kBand;
    s.energy = clamp(s.bass * .42 + s.mid * .36 + s.high * .22, 0, 1);
    // Spectral "tint": a bounded, continuous offset (no fract), so it never wraps around the wheel in one frame.
    s.hue += ((s.bass * .19 + s.mid * .34 + s.high * .47) - s.hue) * kHue;
    const drive = clamp(state.audioColorMix, 0, 1.35);
    // Louder music drifts the colours faster, but always as a speed, never as a jump.
    s.phase += dt * (.018 + (s.energy * .105 + s.high * .035) * drive);
    s.syncPhase = s.phase + (s.hue * .72 + (s.mid - s.bass) * .18) * drive;
    s.manualHue = audioLive ? ((s.bass - s.high) * .22 + (s.mid - .28) * .16) * state.audioColorMix : 0;
}
// Renders every viewport (one, or two in stereo) into the currently bound framebuffer.
// jitterX/jitterY shift each pixel's ray by a sub-pixel amount, used by progressive supersampling.
let lastViewRender = null;
function renderViews(v, jitterX, jitterY) {
    const { w, h, q, marchSteps, time, audioLive, audioSyncActive } = v;
    const count = stereo ? 2 : 1, half = Math.floor(w / 2);
    for (let slot = 0; slot < count; slot++) {
        const x = stereo ? slot * half : 0, vw = stereo ? (slot === 0 ? half : w - half) : w;
        gl.viewport(x, 0, vw, h);
        gl.uniform2f(U.uResolution, vw, h);
        gl.uniform1f(U.uViewportX, x);
        const physicalEye = stereo ? (crossEye ? 1 - slot : slot) : 0;
        const stereoBaseline = state.eyeSeparation * (crossEye ? .62 : 1);
        const eyeOffset = stereo ? (physicalEye === 0 ? -1 : 1) * stereoBaseline * .5 : 0;
        gl.uniform1f(U.uEyeOffset, eyeOffset);
        gl.uniform1f(U.uPanX, panX);
        gl.uniform1f(U.uPanY, panY);
        gl.uniform1f(U.uYaw, state.yaw);
        gl.uniform1f(U.uPitch, state.pitch);
        gl.uniform1f(U.uZoom, state.zoom);
        gl.uniform1f(U.uSlice, state.slice);
        gl.uniform1f(U.uBailout, state.bailout);
        gl.uniform1i(U.uIterations, Math.round(state.iterations));
        gl.uniform1i(U.uRenderMode, renderModes.indexOf(renderMode));
        gl.uniform1i(U.uCoverageMode, 0);
        gl.uniform1i(U.uMaxSteps, marchSteps);
        gl.uniform1f(U.uAsciiCell, Math.max(2.35, 3.35 * q));
        gl.uniform4f(U.uC, state.cx, state.cy, state.cz, state.cw);
        gl.uniform1f(U.uTime, time);
        // Intensity = strength of the palette bands, whether Color Waves is moving them or not (off = frozen).
        gl.uniform1f(U.uColorCycle, state.colorMix);
        gl.uniform4f(U.uAudioBands, audioLive ? audioBands.bass : 0, audioLive ? audioBands.mid : 0, audioLive ? audioBands.high : 0, audioLive ? audioBands.beatPulse : 0);
        gl.uniform1i(U.uAudioSync, audioSyncActive ? 1 : 0);
        gl.uniform1f(U.uAudioColorMix, state.audioColorMix);
        gl.uniform1f(U.uColorSpeed, colorEnabled ? state.colorSpeed : 0);
        gl.uniform1f(U.uColorScale, state.colorScale);
        gl.uniform1f(U.uAudioPhase, audioColorState.syncPhase);
        gl.uniform1f(U.uWavePhase, audioColorState.wavePhase);
        gl.uniform1f(U.uAudioHueManual, audioColorState.manualHue);
        gl.uniform1f(U.uAudioEnergySmooth, audioColorState.energy);
        gl.uniform1f(U.uEdgeSmooth, state.edgeSmoothing);
        gl.uniform1f(U.uBrightness, state.brightness);
        gl.uniform2f(U.uJitter, jitterX, jitterY);
        gl.drawArrays(gl.TRIANGLES, 0, 6);
    }
}
function draw(scale = 1, time = performance.now() / 1000) {
    const frameNow = performance.now();
    if (perfLastDrawAt)
        perfFrameMs = frameNow - perfLastDrawAt;
    perfLastDrawAt = frameNow;
    if (gl.isContextLost())
        return;
    const dpr = Math.min(devicePixelRatio || 1, IS_MOBILE ? 1.5 : 2);
    let q = dpr * state.quality * scale * (adaptiveQualityEnabled ? adaptiveRenderScale : 1);
    const cssPixels = Math.max(1, canvas.clientWidth * canvas.clientHeight);
    const pixelCapScale = Math.min(1, Math.sqrt(gpuPixelBudget() / (cssPixels * q * q)));
    q *= pixelCapScale;
    const w = Math.max(2, Math.floor(canvas.clientWidth * q)), h = Math.max(2, Math.floor(canvas.clientHeight * q));
    if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
    }
    gl.useProgram(program);
    gl.bindVertexArray(vao);
    gl.clearColor(.006, .012, .016, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    const audioLive = hasLiveAudioSource(), audioSyncActive = audioReactiveEnabled && audioLive;
    updateAudioColorState(frameNow, audioLive);
    const pal = displayPaletteAt(frameNow);
    gl.uniform3fv(U.uPalA, pal.a);
    gl.uniform3fv(U.uPalB, pal.b);
    gl.uniform3fv(U.uPalC, pal.c);
    gl.uniform3fv(U.uPalD, pal.d);
    const stepQuality = clamp(q / (dpr * Math.max(.5, state.quality)), .42, 1.0);
    const marchSteps = clamp(Math.round(164 + 54 * stepQuality - (stereo ? 12 : 0) - (interacting ? 24 : 0) - (renderMode === 'ASCII' ? 14 : 0)), 112, 218);
    const query = (++gpuTimerFrame % 6 === 0) ? beginGpuTimer() : null;
    lastViewRender = { w, h, q, marchSteps, time, audioLive, audioSyncActive, pal };
    renderViews(lastViewRender, 0, 0);
    endGpuTimer(query);
    pollGpuTimers();
    gl.viewport(0, 0, w, h);
    updatePerfHud(frameNow);
    updateFormulaHud(frameNow);
    supersampleOnSceneDraw(scale);
}
// ---- Progressive supersampling ----
// Once nothing has redrawn the scene for SUPERSAMPLE_IDLE_DELAY_MS, re-render the same frame with the ray
// shifted to different sub-pixel positions and keep a running average, one sample per animation frame.
// Any normal draw() (camera, sliders, music, animation) cancels it and shows the live single-sample frame.
const SUPERSAMPLE_SAMPLES = IS_MOBILE ? 6 : 16, SUPERSAMPLE_IDLE_DELAY_MS = IS_MOBILE ? 400 : 180;
let supersampleSupported = !!gl.getExtension('EXT_color_buffer_float');
const ss = { tex: null, fb: null, w: 0, h: 0, count: 0, timer: 0, raf: 0, copyProgram: null, copyTexLoc: null };
// ---- GPU context loss ----
// Phones (and desktops under memory pressure) can drop the WebGL context, e.g. when one frame takes too long.
// Without handling, the canvas stays blank for good. Ask the browser to restore it, rebuild everything, and
// render at a lower pixel budget from then on so the same overload does not repeat.
const GPU_PIXEL_BUDGET = IS_MOBILE ? 520000 : 7000000;
let gpuBudgetScale = 1, gpuContextLosses = 0;
function gpuPixelBudget() { return GPU_PIXEL_BUDGET * gpuBudgetScale; }
canvas.addEventListener('webglcontextlost', e => {
    e.preventDefault();
    gpuContextLosses++;
    gpuBudgetScale = Math.max(.2, gpuBudgetScale * .5);
    Object.assign(ss, { tex: null, fb: null, w: 0, h: 0, count: 0, copyProgram: null, copyTexLoc: null });
    clearTimeout(ss.timer);
    cancelAnimationFrame(ss.raf);
    ss.timer = ss.raf = 0;
    if (statusEl)
        statusEl.textContent = 'GPU RESET — RECOVERING…';
    try { log('GPU context lost (the browser reset the graphics). Recovering at a lower resolution…'); } catch { }
});
canvas.addEventListener('webglcontextrestored', () => {
    try {
        initMainGl();
        supersampleSupported = !!gl.getExtension('EXT_color_buffer_float');
        log('GPU context restored · pixel budget now ' + Math.round(gpuBudgetScale * 100) + '% (' + gpuContextLosses + ' reset' + (gpuContextLosses > 1 ? 's' : '') + ' this session).');
    }
    catch (err) {
        log('GPU context could not be rebuilt: ' + err.message + ' — reload the page.');
        return;
    }
    requestRender();
});
function halton(index, base) { let f = 1, r = 0; while (index > 0) {
    f /= base;
    r += f * (index % base);
    index = Math.floor(index / base);
} return r; }
function supersampleEnsureTarget(w, h) {
    if (ss.fb && ss.w === w && ss.h === h)
        return true;
    if (ss.fb) {
        gl.deleteFramebuffer(ss.fb);
        gl.deleteTexture(ss.tex);
        ss.fb = ss.tex = null;
    }
    // Half-float keeps the running average precise; an 8-bit buffer would drift by a few levels over 16 samples.
    const tex = gl.createTexture(), fb = gl.createFramebuffer();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, w, h, 0, gl.RGBA, gl.HALF_FLOAT, null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    const ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.bindTexture(gl.TEXTURE_2D, null);
    if (!ok) {
        gl.deleteFramebuffer(fb);
        gl.deleteTexture(tex);
        return false;
    }
    Object.assign(ss, { tex, fb, w, h });
    if (!ss.copyProgram) {
        const copyFragment = `#version 300 es
precision highp float;
uniform sampler2D uTex;
out vec4 outColor;
void main() {
    outColor=vec4(texelFetch(uTex, ivec2(gl_FragCoord.xy), 0).rgb, 1.0);
}
`;
        const p = gl.createProgram(), cvs = compile(gl.VERTEX_SHADER, vertex), cfs = compile(gl.FRAGMENT_SHADER, copyFragment);
        gl.attachShader(p, cvs);
        gl.attachShader(p, cfs);
        gl.bindAttribLocation(p, pos, 'aPos');
        gl.linkProgram(p);
        gl.deleteShader(cvs);
        gl.deleteShader(cfs);
        if (!gl.getProgramParameter(p, gl.LINK_STATUS))
            return false;
        ss.copyProgram = p;
        ss.copyTexLoc = gl.getUniformLocation(p, 'uTex');
    }
    return true;
}
function supersampleIdle() {
    return !animationActive && !renderFramePending && !dragging && !interacting && !paramDrag && !document.hidden && renderMode !== 'ASCII';
}
function supersampleCancel() {
    ss.count = 0;
    if (ss.raf)
        cancelAnimationFrame(ss.raf);
    ss.raf = 0;
    clearTimeout(ss.timer);
    ss.timer = 0;
}
// Called at the end of every normal draw(): the live frame replaces any refined image, and refinement
// restarts once the scene has been still for a moment. Reduced-resolution interaction frames never refine.
function supersampleOnSceneDraw(scale) {
    supersampleCancel();
    if (!supersampleSupported || scale !== 1)
        return;
    ss.timer = setTimeout(() => { ss.timer = 0; if (supersampleIdle())
        ss.raf = requestAnimationFrame(supersampleStep); }, SUPERSAMPLE_IDLE_DELAY_MS);
}
function supersampleStep() {
    ss.raf = 0;
    const v = lastViewRender;
    if (!v || !supersampleIdle() || canvas.width !== v.w || canvas.height !== v.h || !supersampleEnsureTarget(v.w, v.h))
        return;
    const n = ss.count;
    // Sample 0 is the pixel centre (identical to the live frame); later samples follow a Halton(2,3) pattern.
    const jx = n === 0 ? 0 : halton(n, 2) - .5, jy = n === 0 ? 0 : halton(n, 3) - .5;
    gl.useProgram(program);
    gl.bindVertexArray(vao);
    gl.uniform3fv(U.uPalA, v.pal.a);
    gl.uniform3fv(U.uPalB, v.pal.b);
    gl.uniform3fv(U.uPalC, v.pal.c);
    gl.uniform3fv(U.uPalD, v.pal.d);
    gl.bindFramebuffer(gl.FRAMEBUFFER, ss.fb);
    // Running average: new = sample/(n+1) + old·n/(n+1). With n = 0 the sample simply replaces the buffer.
    gl.enable(gl.BLEND);
    gl.blendColor(0, 0, 0, 1 / (n + 1));
    gl.blendFunc(gl.CONSTANT_ALPHA, gl.ONE_MINUS_CONSTANT_ALPHA);
    renderViews(v, jx, jy);
    gl.disable(gl.BLEND);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, v.w, v.h);
    gl.useProgram(ss.copyProgram);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, ss.tex);
    gl.uniform1i(ss.copyTexLoc, 0);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
    gl.bindTexture(gl.TEXTURE_2D, null);
    gl.useProgram(program);
    gl.uniform2f(U.uJitter, 0, 0);
    ss.count = n + 1;
    const fps = $('perfFps');
    if (fps)
        fps.textContent = ss.count < SUPERSAMPLE_SAMPLES ? `REFINING ${ss.count}/${SUPERSAMPLE_SAMPLES}` : `STILL · ${SUPERSAMPLE_SAMPLES}× AA`;
    if (ss.count < SUPERSAMPLE_SAMPLES)
        ss.raf = requestAnimationFrame(supersampleStep);
}
let coverageProbeTarget = null;
function ensureCoverageProbeTarget() {
    const aspect = Math.max(.65, Math.min(2.4, (canvas.clientWidth || stage.clientWidth || 1) / (canvas.clientHeight || stage.clientHeight || 1)));
    const width = 64, height = clamp(Math.round(width / aspect), 32, 64);
    if (coverageProbeTarget && coverageProbeTarget.width === width && coverageProbeTarget.height === height)
        return coverageProbeTarget;
    if (coverageProbeTarget) {
        gl.deleteFramebuffer(coverageProbeTarget.framebuffer);
        gl.deleteTexture(coverageProbeTarget.texture);
        coverageProbeTarget = null;
    }
    const texture = gl.createTexture(), framebuffer = gl.createFramebuffer();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
    const ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.bindTexture(gl.TEXTURE_2D, null);
    if (!ok) {
        gl.deleteFramebuffer(framebuffer);
        gl.deleteTexture(texture);
        return null;
    }
    coverageProbeTarget = { width, height, texture, framebuffer, pixels: new Uint8Array(width * height * 4) };
    return coverageProbeTarget;
}
function probeSceneCoverage(candidate) {
    const target = ensureCoverageProbeTarget();
    if (!target)
        return null;
    const savedState = { ...state }, savedPanX = panX, savedPanY = panY, savedFramebuffer = gl.getParameter(gl.FRAMEBUFFER_BINDING), savedViewport = Array.from(gl.getParameter(gl.VIEWPORT));
    try {
        for (const key of Object.keys(savedState))
            if (candidate[key] !== undefined)
                state[key] = candidate[key];
        panX = candidate.panX ?? 0;
        panY = candidate.panY ?? 0;
        gl.bindFramebuffer(gl.FRAMEBUFFER, target.framebuffer);
        gl.viewport(0, 0, target.width, target.height);
        gl.useProgram(program);
        gl.bindVertexArray(vao);
        gl.clearColor(0, 0, 0, 1);
        gl.clear(gl.COLOR_BUFFER_BIT);
        const pal = colorThemes[colorThemeIndex];
        gl.uniform3fv(U.uPalA, pal.a);
        gl.uniform3fv(U.uPalB, pal.b);
        gl.uniform3fv(U.uPalC, pal.c);
        gl.uniform3fv(U.uPalD, pal.d);
        gl.uniform2f(U.uResolution, target.width, target.height);
        gl.uniform1f(U.uViewportX, 0);
        gl.uniform1f(U.uEyeOffset, 0);
        gl.uniform1f(U.uPanX, panX);
        gl.uniform1f(U.uPanY, panY);
        gl.uniform1f(U.uYaw, state.yaw);
        gl.uniform1f(U.uPitch, state.pitch);
        gl.uniform1f(U.uZoom, state.zoom);
        gl.uniform1f(U.uSlice, state.slice);
        gl.uniform1f(U.uBailout, state.bailout);
        gl.uniform1i(U.uIterations, Math.round(state.iterations));
        gl.uniform1i(U.uRenderMode, 0);
        gl.uniform1i(U.uCoverageMode, 1);
        gl.uniform1i(U.uMaxSteps, 196);
        gl.uniform1f(U.uAsciiCell, 4.0);
        gl.uniform4f(U.uC, state.cx, state.cy, state.cz, state.cw);
        gl.uniform1f(U.uTime, 0);
        gl.uniform1f(U.uColorCycle, 0);
        gl.uniform1f(U.uColorSpeed, 0);
        gl.uniform1f(U.uColorScale, state.colorScale);
        gl.uniform4f(U.uAudioBands, 0, 0, 0, 0);
        gl.uniform1f(U.uAudioColorMix, 0);
        gl.drawArrays(gl.TRIANGLES, 0, 6);
        gl.readPixels(0, 0, target.width, target.height, gl.RGBA, gl.UNSIGNED_BYTE, target.pixels);
        let visible = 0;
        for (let i = 0; i < target.pixels.length; i += 4)
            if (target.pixels[i] > 200)
                visible++;
        return visible / (target.width * target.height);
    }
    catch (err) {
        console.warn('Coverage probe unavailable:', err);
        return null;
    }
    finally {
        Object.assign(state, savedState);
        panX = savedPanX;
        panY = savedPanY;
        gl.bindFramebuffer(gl.FRAMEBUFFER, savedFramebuffer);
        gl.viewport(...savedViewport);
    }
}
function isSceneTransitionVisible(from, to) {
    // A few points are enough to reject transitions whose interpolation crosses empty space.
    const fractions = [.33, .67, 1];
    for (const t of fractions) {
        const candidate = {};
        for (const key of sceneKeys) {
            const a = from[key] ?? state[key], b = to[key] ?? a;
            candidate[key] = key === 'yaw' ? lerpAngle(a, b, t) : lerp(a, b, t);
        }
        candidate.panX = lerp(from.panX ?? 0, to.panX ?? 0, t);
        candidate.panY = lerp(from.panY ?? 0, to.panY ?? 0, t);
        const coverage = probeSceneCoverage(candidate);
        // If coverage readback is unavailable, preserve normal animation rather than blocking it.
        if (coverage !== null && coverage < MIN_VISIBLE_COVERAGE)
            return false;
    }
    return true;
}
function updateAudioVisibilityDamping(now) {
    const audible = hasLiveAudioSource() && audioBands.level >= AUDIO_SILENCE_THRESHOLD;
    if (audible && now - lastVisibilityProbeAt >= 950) {
        lastVisibilityProbeAt = now;
        const coverage = probeSceneCoverage(captureSceneState());
        if (coverage !== null)
            audioVisibilityTarget = coverage < MIN_VISIBLE_COVERAGE ? .18 : 1;
    }
    if (!audible)
        audioVisibilityTarget = 1;
    const response = audioVisibilityTarget < audioVisibilityDamping ? .045 : .008;
    audioVisibilityDamping += (audioVisibilityTarget - audioVisibilityDamping) * response;
    audioVisibilityDamping = clamp(audioVisibilityDamping, .18, 1);
}
function chooseVisibleZoom(sceneValue, desired) {
    // Keep the requested zoom when it already exposes enough of the fractal.
    const initial = { ...sceneValue, zoom: desired };
    let coverage = probeSceneCoverage(initial);
    if (coverage === null || coverage >= MIN_VISIBLE_COVERAGE)
        return desired;
    // Try several scales around the scene. The coverage probe tests actual raymarched
    // surface hits, so a candidate is accepted only when the geometry is visible.
    const alternatives = [
        randRange(2.25, 2.9), randRange(3.0, 4.4),
        randRange(4.2, 5.8), randRange(5.7, 7.0),
        randRange(6.6, 7.8), randRange(2.4, 3.35)
    ];
    let bestZoom = desired, bestCoverage = coverage;
    for (const zoom of alternatives) {
        const nextCoverage = probeSceneCoverage({ ...sceneValue, zoom });
        if (nextCoverage === null)
            return desired;
        if (nextCoverage > bestCoverage) {
            bestCoverage = nextCoverage;
            bestZoom = zoom;
        }
        if (nextCoverage >= MIN_VISIBLE_COVERAGE)
            return zoom;
    }
    // If none of the alternatives is safe, hold the scene's existing zoom rather
    // than forcing a new, potentially empty camera destination.
    return bestCoverage >= MIN_VISIBLE_COVERAGE ? bestZoom : null;
}
function requestRender(scale = 1) { draw(scale); updateFormulaHud(performance.now()); updateNowPlayingHud(performance.now()); if (sliceDirty)
    renderSlicePreviewThrottled(); }
// Input events (sliders, drags) can arrive far faster than a frame. Coalesce them into one render per
// animation frame instead of drawing synchronously on every event, which backs up the main thread.
let renderFramePending = false;
function scheduleRender() {
    if (renderFramePending)
        return;
    renderFramePending = true;
    requestAnimationFrame(() => { renderFramePending = false; requestRender(interacting ? .65 : 1); });
}
// On the GPU the 2D slices redraw every frame. On the CPU fallback (~10+ ms) they refresh at most every
// SLICE_MIN_INTERVAL_MS while values change, with a trailing refresh so the final value is shown.
const SLICE_MIN_INTERVAL_MS = 90;
let sliceTrailingTimer = 0;
function renderSlicePreviewThrottled() {
    const wait = (slicesOnGpu() ? 0 : SLICE_MIN_INTERVAL_MS) - (performance.now() - lastSliceTime);
    if (wait <= 0) {
        renderSlicePreview();
        return;
    }
    if (!sliceTrailingTimer)
        sliceTrailingTimer = setTimeout(() => { sliceTrailingTimer = 0; if (sliceDirty)
            renderSlicePreview(); }, wait);
}
function updateAll() { renderPage(); updateStatus(); if (audioEnabled)
    syncAudio(); sliceDirty = true; if (colorEnabled || autoRunning)
    ensureAnimation();
else
    requestRender(interacting ? .65 : 1); }
function refreshParameterRows() { document.querySelectorAll('.paramRow[data-param]').forEach(row => { const id = row.dataset.param, s = specs.find(x => x.id === id); if (!s)
    return; const pct = ((state[id] - s.min) / (s.max - s.min)) * 100; row.style.setProperty('--fill', pct.toFixed(1) + '%'); const value = row.querySelector('.val'); if (value)
    value.textContent = fmt(id); row.setAttribute('aria-valuenow', state[id]); row.classList.toggle('selected', specs.indexOf(s) === selected); }); const root = $('rootNoteRead'); if (root)
    root.textContent = sonifiedFrequency().toFixed(1) + ' Hz'; const src = $('inputState'); if (src)
    src.textContent = audioInputKind; const sel = specs[selected]; const sl = $('selectedParamLabel'), sv = $('selectedParamValue'); if (sel && sl)
    sl.textContent = sel.label; if (sel && sv)
    sv.textContent = fmt(sel.id); const cq = $('currentQuaternion'); if (cq)
    cq.textContent = `(${state.cx.toFixed(2)}, ${state.cy.toFixed(2)}, ${state.cz.toFixed(2)}, ${state.cw.toFixed(2)})`; const yp = $('cameraYawPitch'); if (yp)
    yp.textContent = `${state.yaw.toFixed(0)}° / ${state.pitch.toFixed(0)}°`; const cd = $('cameraDistance'); if (cd)
    cd.textContent = state.zoom.toFixed(2); const cp = $('cameraPan'); if (cp)
    cp.textContent = `${panX.toFixed(2)} / ${panY.toFixed(2)}`; const cs = $('cameraStereoSeparation'); if (cs)
    cs.textContent = `${state.eyeSeparation.toFixed(3)} / ${(state.eyeSeparation * .62).toFixed(3)}`; }
function refreshAudioPanel() { updatePaletteHud(); updateAudioGlobalStatus(); const src = $('inputState'); if (src)
    src.textContent = audioInputKind; const sum = $('audioSourceStatus'); if (sum)
    sum.textContent = audioInputKind; const synth = $('synthState'); if (synth)
    synth.textContent = audioEnabled ? 'ACTIVE' : 'STANDBY'; const reactive = $('reactiveStatus'); if (reactive)
    reactive.textContent = audioReactiveEnabled ? 'ON' : 'OFF'; const btn = $('reactiveToggle'); if (btn) {
    btn.textContent = audioReactiveEnabled ? 'DRIVE ON' : 'DRIVE OFF';
    btn.classList.toggle('active', audioReactiveEnabled);
} const proc = $('procModeToggle'); if (proc) {
    proc.textContent = proceduralMode ? 'PROC ON' : 'PROC OFF';
    proc.classList.toggle('active', proceduralMode);
} const scene = $('sceneName'); if (scene)
    scene.textContent = sceneDirector.name || 'STANDBY'; const beat = $('beatRead'); if (beat)
    beat.textContent = (sceneDirector.beatsInPhrase || 0) + ' / ' + (sceneDirector.phraseLength || 8) + '  ·  ' + Math.round(audioBands.beatPulse * 100) + '%'; }
function setRenderMode(mode) { if (!renderModes.includes(mode))
    return; renderMode = mode; try {
    localStorage.setItem('qjos.renderMode', mode);
}
catch { } const badge = $('renderModeBadge'); if (badge)
    badge.textContent = mode; const select = $('renderModeSelect'); if (select)
    select.value = mode; updateStatus(); if (colorEnabled || autoRunning || audioReactiveEnabled || hasLiveAudioSource())
    ensureAnimation();
else
    requestRender(1); log('Viewport render mode → ' + mode + '.'); }
function setParam(id, v) { const s = specs.find(x => x.id === id); if (!s || !Number.isFinite(v))
    return; if (AUTO_CONTROL_PARAMS.has(id) && !audioMotionApplying)
    registerManualControlActivity(); state[id] = clamp(v, s.min, s.max); if (PERSISTED_PARAMS.includes(id))
    try {
        localStorage.setItem('qjos.' + id, String(state[id]));
    }
    catch { } if (audioReactiveEnabled && !audioMotionApplying && audioMotionBase && id in audioMotionBase)
    audioMotionBase[id] = state[id]; if (paramDrag || page === 'audio')
    refreshParameterRows();
else
    renderPage(); sliceDirty = true; if (audioGraph)
    syncAudio(); if (colorEnabled || autoRunning || audioReactiveEnabled)
    ensureAnimation();
else
    scheduleRender(); }
function visibleParamIds() { return page === 'fractal' ? ['iterations', 'bailout', 'slice', 'cx', 'cy', 'cz', 'cw', 'colorMix', 'colorSpeed', 'colorScale', 'quality', 'edgeSmoothing', 'brightness'] : page === 'camera' ? ['eyeSeparation', 'zoom', 'yaw', 'pitch'] : page === 'audio' ? ['volume', 'bassMix', 'bassHz', 'filterHz', 'modDepth', 'motionAmount', 'audioColorMix', 'beatZoomAmount'] : specs.map(s => s.id); }
function changeSelection(dir) { const ids = visibleParamIds(), current = specs[selected]?.id, at = ids.indexOf(current), next = ids[(at < 0 ? 0 : (at + dir + ids.length) % ids.length)]; selected = specs.findIndex(s => s.id === next); renderPage(); }
function changeSelected(dir, mult = 1) { const s = specs[selected]; if (!s)
    return; setParam(s.id, state[s.id] + s.step * dir * mult); }
// Audio engine: a continuously evolving synth and a shared analyser for external music.
function ensureAudioContext() {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC)
        throw new Error('Web Audio API not supported in this browser.');
    if (!audioContext) {
        audioContext = new AC();
        audioAnalyser = audioContext.createAnalyser();
        audioAnalyser.fftSize = 4096;
        audioAnalyser.smoothingTimeConstant = .38;
        audioAnalyser.minDecibels = -92;
        audioAnalyser.maxDecibels = -18;
        audioOutput = audioContext.createGain();
        audioOutput.gain.value = 1;
        audioAnalyser.connect(audioOutput);
        audioOutput.connect(audioContext.destination);
        audioSpectrumData = new Float32Array(audioAnalyser.frequencyBinCount);
    }
    return audioContext;
}
function createSynthGraph() {
    if (audioGraph)
        return audioGraph;
    const ctx = ensureAudioContext(), master = ctx.createGain(), comp = ctx.createDynamicsCompressor(), pan = ctx.createStereoPanner(), padFilter = ctx.createBiquadFilter(), bassFilter = ctx.createBiquadFilter(), bassGain = ctx.createGain(), echo = ctx.createDelay(.8), feedback = ctx.createGain(), echoGain = ctx.createGain(), padGain = ctx.createGain();
    master.gain.value = 0;
    comp.threshold.value = -22;
    comp.knee.value = 18;
    comp.ratio.value = 3.5;
    comp.attack.value = .012;
    comp.release.value = .28;
    padFilter.type = 'lowpass';
    padFilter.Q.value = .85;
    bassFilter.type = 'lowpass';
    bassFilter.frequency.value = 170;
    bassFilter.Q.value = .9;
    bassGain.gain.value = state.bassMix * .14;
    padGain.gain.value = .20;
    echo.delayTime.value = .27;
    feedback.gain.value = .2;
    echoGain.gain.value = .09;
    padFilter.connect(padGain);
    padGain.connect(pan);
    padGain.connect(echo);
    echo.connect(feedback);
    feedback.connect(echo);
    echo.connect(echoGain);
    echoGain.connect(pan);
    bassFilter.connect(bassGain);
    bassGain.connect(pan);
    pan.connect(master);
    master.connect(comp);
    comp.connect(audioAnalyser);
    const mk = (type, f, g, dest) => { const o = ctx.createOscillator(), a = ctx.createGain(); o.type = type; o.frequency.value = f; a.gain.value = g; o.connect(a); a.connect(dest); o.start(); return o; };
    const pad1 = mk('sine', 110, .6, padFilter), pad2 = mk('triangle', 165, .16, padFilter), pad3 = mk('sine', 220, .065, padFilter), bassSub = mk('sine', 42, .78, bassFilter), bassHarm = mk('triangle', 84, .2, bassFilter);
    // Independent LFOs keep the sound alive even when the fractal is perfectly still.
    const lfo = ctx.createOscillator(), lfoGain = ctx.createGain();
    lfo.type = 'sine';
    lfo.frequency.value = .065;
    lfoGain.gain.value = 180;
    lfo.connect(lfoGain);
    lfoGain.connect(padFilter.frequency);
    lfo.start();
    const breathe = ctx.createOscillator(), breatheGain = ctx.createGain();
    breathe.type = 'sine';
    breathe.frequency.value = .083;
    breatheGain.gain.value = .045;
    breathe.connect(breatheGain);
    breatheGain.connect(padGain.gain);
    breathe.start();
    const drift = ctx.createOscillator(), driftGain = ctx.createGain();
    drift.type = 'triangle';
    drift.frequency.value = .019;
    driftGain.gain.value = 2.2;
    drift.connect(driftGain);
    driftGain.connect(pad2.frequency);
    drift.start();
    const subPulse = ctx.createOscillator(), subPulseGain = ctx.createGain();
    subPulse.type = 'sine';
    subPulse.frequency.value = .047;
    subPulseGain.gain.value = .025;
    subPulse.connect(subPulseGain);
    subPulseGain.connect(bassGain.gain);
    subPulse.start();
    audioGraph = { master, comp, pan, padFilter, bassFilter, bassGain, padGain, echo, feedback, echoGain, pad1, pad2, pad3, bassSub, bassHarm, lfo, lfoGain, breathe, breatheGain, drift, driftGain, subPulse, subPulseGain };
    return audioGraph;
}
function midiToHz(m) { return 440 * Math.pow(2, (m - 69) / 12); }
function smoothParam(p, v, tc = .16) { if (!audioContext || !p)
    return; const n = audioContext.currentTime; p.cancelScheduledValues(n); p.setTargetAtTime(v, n, tc); }
function sonifiedFrequency() { const x = (state.cx + 1.2) / 2.4, y = (state.cy + 1.2) / 2.4, z = (state.cz + 1.2) / 2.4, w = (state.cw + 1.2) / 2.4, idx = clamp(Math.round(x * 8 + y * 6 + z * 4 + w * 2), 0, 20), scale = [0, 2, 3, 5, 7, 9, 10, 12, 14, 15, 17, 19, 21, 22, 24, 26, 27, 29, 31, 33, 36]; return midiToHz(36 + scale[idx]); }
function syncAudio() { if (!audioGraph || !audioContext)
    return; const f = sonifiedFrequency(), ratios = [1.2, 1.25, 1.3333, 1.5, 1.6667], r = ratios[clamp(Math.floor((state.cz + 1.2) / 2.4 * 5), 0, 4)], sub = clamp(state.bassHz * Math.pow(2, (state.cx + state.cw * .45) / 3.2), 30, 90), shape = clamp((state.iterations - 5) / 25, 0, 1); smoothParam(audioGraph.pad1.frequency, f, .22); smoothParam(audioGraph.pad2.frequency, f * r, .22); smoothParam(audioGraph.pad3.frequency, f * (1.98 + state.cw * .025), .24); smoothParam(audioGraph.bassSub.frequency, sub, .2); smoothParam(audioGraph.bassHarm.frequency, sub * 2.01, .2); smoothParam(audioGraph.padFilter.frequency, state.filterHz * (.72 + shape * .5), .2); smoothParam(audioGraph.bassGain.gain, state.bassMix * .14, .25); smoothParam(audioGraph.master.gain, audioEnabled ? state.volume * .24 : 0, .12); smoothParam(audioGraph.pan.pan, clamp(Math.sin(state.yaw * Math.PI / 180) * .65, -1, 1), .2); smoothParam(audioGraph.lfoGain.gain, state.modDepth * (90 + shape * 260), .3); smoothParam(audioGraph.lfo.frequency, .045 + shape * .045, .4); smoothParam(audioGraph.breathe.frequency, .055 + Math.abs(state.slice) * .035, .5); smoothParam(audioGraph.drift.frequency, .012 + Math.abs(state.cz) * .016, .5); smoothParam(audioGraph.subPulse.frequency, .035 + state.bassMix * .035, .4); }
async function toggleAudio() { try {
    const ctx = ensureAudioContext();
    await ctx.resume();
    const graph = createSynthGraph();
    audioEnabled = !audioEnabled;
    updatePaletteHud();
    smoothParam(graph.master.gain, audioEnabled ? state.volume * .24 : 0, .12);
    if (audioEnabled)
        syncAudio();
    updateAudioGlobalStatus();
    if (page === 'audio') {
        refreshAudioPanel();
        refreshParameterRows();
    }
    else
        renderPage();
    updateStatus();
    if (audioReactiveEnabled)
        ensureAnimation();
    log(audioEnabled ? 'Synth online: sub + independent modulation + evolving harmonic pad.' : 'Local synth muted. External music input continues playing.');
}
catch (e) {
    console.error(e);
    log('Audio initialization failed: ' + e.message);
} }
function setAudioReactive(on) { const next = !!on; registerManualControlActivity(); if (next && autoRunning)
    stopAuto(true); if (!next && audioReactiveEnabled)
    releaseProceduralPaletteOverride(performance.now()); audioReactiveEnabled = next; updatePaletteHud(); if (audioReactiveEnabled) {
    audioMotionBase = captureSceneState();
    startSceneDirector();
    ensureAnimation();
}
else {
    sceneDirector.active = false;
    if (audioMotionBase) {
        audioMotionApplying = true;
        for (const k of Object.keys(audioMotionBase)) {
            if (k === 'panX')
                panX = audioMotionBase[k];
            else if (k === 'panY')
                panY = audioMotionBase[k];
            else if (k in state)
                state[k] = audioMotionBase[k];
        }
        audioMotionApplying = false;
        audioMotionBase = null;
    }
    requestRender();
} if (page === 'audio') {
    refreshAudioPanel();
    refreshParameterRows();
}
else
    renderPage(); log('Audio-reactive visual drive ' + (audioReactiveEnabled ? 'enabled · scene director active.' : 'disabled.')); scheduleIdleAutoResume(); }
function setProceduralMode(on) { registerManualControlActivity(); const next = !!on, now = performance.now(); if (next && autoRunning)
    stopAuto(true); if (next && !proceduralMode) {
    beginProceduralPaletteOverride(now);
}
else if (!next && proceduralMode) {
    releaseProceduralPaletteOverride(now);
} proceduralMode = next; if (!audioReactiveEnabled) {
    audioReactiveEnabled = true;
    audioMotionBase = captureSceneState();
} startSceneDirector(); ensureAnimation(); updatePaletteHud(); if (page === 'audio')
    refreshAudioPanel();
else
    renderPage(); log('Procedural audio director ' + (proceduralMode ? 'enabled · generating non-repeating scenes and music-driven palettes.' : 'disabled · using curated scenes and the manual palette.')); scheduleIdleAutoResume(); }
function captureSceneState() { return { cx: state.cx, cy: state.cy, cz: state.cz, cw: state.cw, slice: state.slice, iterations: state.iterations, bailout: state.bailout, yaw: state.yaw, pitch: state.pitch, zoom: state.zoom, panX, panY }; }
function wrapAngle(a) { return ((a + 180) % 360 + 360) % 360 - 180; }
function lerp(a, b, t) { return a + (b - a) * t; }
function lerpAngle(a, b, t) { let d = ((b - a + 540) % 360) - 180; return a + d * t; }
// Palette phase (d) is periodic with period 1, so blend it the short way round the colour wheel.
function lerpPhase(a, b, t) { return a + ((((b - a) % 1) + 1.5) % 1 - .5) * t; }
function blendPalette(a, b, t) { const out = {}; for (const k of ['a', 'b', 'c', 'd'])
    out[k] = a[k].map((v, i) => k === 'd' ? lerpPhase(v, b[k][i], t) : lerp(v, b[k][i], t)); return out; }
function paletteAt(now = performance.now()) { const p = paletteTransition, t = clamp((now - p.start) / Math.max(1, p.duration), 0, 1); return blendPalette(p.from, p.to, t); }
let proceduralPaletteState = { from: null, to: null, start: 0, duration: 1, nextChange: 0 };
function musicPaletteOverrideActive() { return proceduralMode && audioReactiveEnabled && hasLiveAudioSource(); }
let recentProceduralPaletteIndices = [];
function buildProceduralMusicPalette() {
    const b = audioBands;
    const recent = recentProceduralPaletteIndices.slice(-2);
    const choices = colorThemes.map((_, i) => i).filter(i => !recent.includes(i));
    const index = pickOne(choices.length ? choices : colorThemes.map((_, i) => i));
    recentProceduralPaletteIndices.push(index);
    if (recentProceduralPaletteIndices.length > 10)
        recentProceduralPaletteIndices.shift();
    const source = colorThemes[index], pal = { a: [...source.a], b: [...source.b], c: [...source.c], d: [...source.d] };
    // Keep the selected palette's identity; vary lift, contrast and harmonic phase with the music.
    const hueShift = randRange(-.075, .075) + (b.bass - .35) * .025 - (b.high - .35) * .018;
    const contrast = randRange(.88, 1.12) + b.level * .035;
    const lift = randRange(-.035, .035) + (b.mid - .35) * .018;
    const channelOffsets = [0, randRange(-.035, .035), randRange(-.045, .045)];
    pal.a = pal.a.map((v, i) => clamp(v + lift + channelOffsets[i], .24, .68));
    pal.b = pal.b.map((v, i) => clamp(v * contrast * (.94 + (i === 0 ? b.bass : i === 1 ? b.mid : b.high) * .12), .16, .54));
    pal.c = pal.c.map(v => clamp(v * randRange(.94, 1.07), .72, 1.22));
    pal.d = pal.d.map((v, i) => v + hueShift + (i === 0 ? 0 : i === 1 ? randRange(-.035, .035) : randRange(-.05, .05)));
    return pal;
}
function rawProceduralPaletteAt(now) {
    const p = proceduralPaletteState;
    if (!p.to)
        return paletteAt(now);
    const t = clamp((now - p.start) / Math.max(1, p.duration), 0, 1), ease = t * t * (3 - 2 * t);
    return blendPalette(p.from || paletteAt(now), p.to, ease);
}
function retargetProceduralPalette(now = performance.now()) {
    const from = proceduralPaletteState.to ? rawProceduralPaletteAt(now) : paletteAt(now);
    proceduralPaletteState = { from, to: buildProceduralMusicPalette(), start: now, duration: randRange(4800, 8200), nextChange: now + randRange(8500, 14500) };
}
function proceduralPaletteAt(now = performance.now()) {
    if (!proceduralPaletteState.to)
        retargetProceduralPalette(now);
    else if (now >= proceduralPaletteState.nextChange)
        retargetProceduralPalette(now);
    const pal = rawProceduralPaletteAt(now), b = audioBands;
    // A slow hue drift plus band- and beat-linked phase offsets keep the generated palette alive between scene changes.
    const hueDrift = (b.bass * .036 + b.mid * .022 - b.high * .029 + b.beatPulse * .058) + Math.sin(now * .00013 + proceduralSequence * .71) * .015;
    pal.d = pal.d.map((v, i) => v + hueDrift * (i === 0 ? 1 : i === 1 ? .82 : 1.17));
    const vibrance = .90 + b.level * .22 + b.beatPulse * .07;
    pal.b = pal.b.map(v => clamp(v * vibrance, .20, .52));
    return pal;
}
let audioSyncPaletteCurrent = null, audioSyncPaletteLast = 0;
function audioSyncPaletteAt(now = performance.now()) {
    const b = audioBands, energy = clamp(b.level, 0, 1);
    // No beatPulse in the hue: beats pulse brightness in the shader instead of yanking the palette around.
    const hue = ((.57 + b.bass * .19 + b.mid * .27 + b.high * .39) % 1 + 1) % 1;
    const target = {
        a: [.37 + energy * .10, .36 + b.mid * .10, .40 + b.high * .09],
        b: [.27 + b.bass * .10, .27 + b.mid * .11, .29 + b.high * .12],
        c: [1.0, .92 + b.mid * .16, .90 + b.high * .20],
        d: [hue, (hue + .13 + b.bass * .045) % 1, (hue + .31 + b.high * .065) % 1]
    };
    if (!audioSyncPaletteCurrent) {
        audioSyncPaletteCurrent = { a: [...target.a], b: [...target.b], c: [...target.c], d: [...target.d] };
        audioSyncPaletteLast = now;
        return audioSyncPaletteCurrent;
    }
    const dt = clamp((now - audioSyncPaletteLast) / 1000, 0, .12);
    audioSyncPaletteLast = now;
    // ~1.6 s time constant: the palette glides with the music instead of snapping 4.8×/s on every beat.
    const amount = 1 - Math.exp(-dt * .62);
    for (const key of ['a', 'b', 'c', 'd']) {
        for (let i = 0; i < 3; i++) {
            let delta = target[key][i] - audioSyncPaletteCurrent[key][i];
            if (key === 'd')
                delta = ((delta + .5) % 1 + 1) % 1 - .5;
            audioSyncPaletteCurrent[key][i] += delta * amount;
            if (key === 'd')
                audioSyncPaletteCurrent[key][i] = (audioSyncPaletteCurrent[key][i] % 1 + 1) % 1;
        }
    }
    return audioSyncPaletteCurrent;
}
// Which palette owns the screen: the manual/global palette, the live spectrum (Audio Sync),
// or the procedural music palette (Audio Sync in procedural mode).
function paletteSource() {
    if (!(audioReactiveEnabled && hasLiveAudioSource()))
        return 'manual';
    return proceduralMode ? 'procedural' : 'spectral';
}
function clonePalette(p) { return { a: [...p.a], b: [...p.b], c: [...p.c], d: [...p.d] }; }
let shownPalette = null, shownPaletteSource = null, paletteSourceFade = null;
const PALETTE_SOURCE_FADE_MS = 1800;
// The palette that is actually drawn this frame. When the source changes, it crossfades from
// whatever was last on screen, so switching audio, Audio Sync or procedural mode never jumps.
function displayPaletteAt(now = performance.now()) {
    const source = paletteSource();
    if (source !== shownPaletteSource) {
        if (shownPalette)
            paletteSourceFade = { from: clonePalette(shownPalette), start: now, duration: PALETTE_SOURCE_FADE_MS };
        shownPaletteSource = source;
    }
    let pal = source === 'procedural' ? proceduralPaletteAt(now) : source === 'spectral' ? audioSyncPaletteAt(now) : paletteAt(now);
    if (paletteSourceFade) {
        const t = clamp((now - paletteSourceFade.start) / paletteSourceFade.duration, 0, 1), ease = t * t * (3 - 2 * t);
        pal = blendPalette(paletteSourceFade.from, pal, ease);
        if (t >= 1)
            paletteSourceFade = null;
    }
    shownPalette = clonePalette(pal);
    return pal;
}
// True while the displayed palette still has to move: a pending source change or a running crossfade.
function paletteSourceFadeActive(now = performance.now()) {
    return paletteSource() !== shownPaletteSource || (!!paletteSourceFade && now < paletteSourceFade.start + paletteSourceFade.duration);
}
function beginProceduralPaletteOverride(now = performance.now()) {
    proceduralPaletteState = { from: paletteAt(now), to: buildProceduralMusicPalette(), start: now, duration: randRange(3600, 5200), nextChange: now + randRange(8500, 14500) };
}
function releaseProceduralPaletteOverride() {
    // displayPaletteAt() fades out from the palette that was on screen; only the generator state is reset here.
    proceduralPaletteState = { from: null, to: null, start: 0, duration: 1, nextChange: 0 };
}
function updatePaletteHud() {
    const select = $('paletteSelect');
    if (select) {
        if (select.options.length !== colorThemes.length) {
            select.replaceChildren();
            colorThemes.forEach((theme, i) => { const option = document.createElement('option'); option.value = String(i); option.textContent = theme.name; select.appendChild(option); });
        }
        select.value = String(colorThemeIndex);
    }
    // Single owner of the palette labels; mirrors paletteSource(), which decides what is drawn.
    const source = paletteSource(), headBadge = document.querySelector('#paletteHud .floatHead b');
    if (headBadge)
        headBadge.textContent = source === 'manual' ? 'GLOBAL / MANUAL' : 'MUSIC / AUDIO SYNC';
    const name = $('paletteCurrentName');
    if (name)
        name.textContent = source === 'procedural' ? 'PROCEDURAL' : source === 'spectral' ? 'LIVE SPECTRUM' : colorThemes[colorThemeIndex].name;
    const audioName = $('colorThemeName');
    if (audioName)
        audioName.textContent = source === 'procedural' ? 'PROCEDURAL / MUSIC SYNC' : source === 'spectral' ? 'SPECTRAL / MUSIC SYNC' : colorThemes[colorThemeIndex].name;
}
function setColorTheme(index, quiet = false, now = performance.now()) {
    index = ((index % colorThemes.length) + colorThemes.length) % colorThemes.length;
    const from = paletteAt(now);
    colorThemeIndex = index;
    paletteTransition = { from, to: colorThemes[index], start: now, duration: 1100 };
    sliceDirty = true;
    try {
        localStorage.setItem('qjos.colorTheme', String(index));
    }
    catch { }
    updatePaletteHud();
    if (page === 'audio')
        refreshAudioPanel();
    if (page === 'fractal')
        refreshParameterRows();
    ensureAnimation();
    if (!quiet)
        log('Global fractal palette → ' + colorThemes[index].name + '.');
}
function nextColorTheme() { setColorTheme(colorThemeIndex + 1); }
function pickRandomScenePalette(now = performance.now()) {
    const recent = recentScenePaletteIndices.slice(-2);
    const choices = colorThemes.map((_, i) => i).filter(i => i !== colorThemeIndex && !recent.includes(i));
    const index = pickOne(choices.length ? choices : colorThemes.map((_, i) => i).filter(i => i !== colorThemeIndex));
    recentScenePaletteIndices.push(index);
    if (recentScenePaletteIndices.length > 8)
        recentScenePaletteIndices.shift();
    setColorTheme(index, true, now);
}
function paletteTransitionActive(now = performance.now()) { return now < paletteTransition.start + paletteTransition.duration; }
function randRange(min, max) { return min + Math.random() * (max - min); }
function pickOne(items) { return items[Math.floor(Math.random() * items.length)]; }
function randomZoomDistance(bands = audioBands) {
    // Keep a broad range of camera scales; the coverage probe below rejects empty destinations
    // while music is present, but deliberately relaxes this when the track is nearly silent.
    const r = Math.random(), bass = bands?.bass || 0;
    if (bass > .58 && r < .42)
        return randRange(2.22, 2.88);
    if (r < .28)
        return randRange(2.22, 2.95);
    if (r < .53)
        return randRange(7.0, 8.85);
    if (r < .75)
        return randRange(5.8, 7.35);
    return randRange(3.0, 6.5);
}
function pickNonRepeatingStyle(pool, history, avoid = 2) {
    const recent = history.slice(-avoid), choices = pool.filter(x => !recent.includes(x));
    const picked = pickOne(choices.length ? choices : pool);
    history.push(picked);
    if (history.length > 12)
        history.shift();
    return picked;
}
function planZoomMotion(d, now, sceneValue, bands = audioBands, quickOnly = false) {
    const stylePool = quickOnly ? ['QUICK DIVE', 'SNAP REVEAL'] : ZOOM_MOTION_STYLES;
    const style = pickNonRepeatingStyle(stylePool, recentZoomMotionStyles, quickOnly ? 1 : 2);
    const durations = {
        'QUICK DIVE': randRange(520, 1150), 'SLOW DIVE': randRange(3600, 6500),
        'SNAP REVEAL': randRange(650, 1350), 'SLOW REVEAL': randRange(4300, 7600),
        'CLOSE FLOAT': randRange(2600, 4600), 'WIDE DRIFT': randRange(3300, 5600)
    };
    let destination;
    if (style.includes('DIVE') || style === 'CLOSE FLOAT')
        destination = style === 'CLOSE FLOAT' ? randRange(2.9, 4.15) : randRange(2.22, 3.05);
    else if (style.includes('REVEAL') || style === 'WIDE DRIFT')
        destination = style === 'WIDE DRIFT' ? randRange(5.9, 7.5) : randRange(7.0, 8.85);
    else
        destination = randomZoomDistance(bands);
    const allowEmpty = !hasLiveAudioSource() || (bands?.level ?? 0) < AUDIO_SILENCE_THRESHOLD;
    if (!allowEmpty) {
        const verified = chooseVisibleZoom(sceneValue, destination);
        if (verified === null) {
            d.zoomStartOffset = d.zoomOffset || 0;
            d.zoomTarget = d.zoomStartOffset;
            d.zoomMoveStart = now;
            d.zoomMoveDuration = 1;
            d.nextZoomChange = now + randRange(2200, 3800);
            return false;
        }
        destination = verified;
    }
    d.zoomStyle = style;
    d.zoomStartOffset = d.zoomOffset || 0;
    d.zoomTarget = destination - (sceneValue.zoom ?? state.zoom);
    d.zoomMoveStart = now;
    d.zoomMoveDuration = durations[style] || randRange(1500, 3500);
    d.zoomCurve = style.startsWith('QUICK') || style === 'SNAP REVEAL' ? 'outCubic' : 'smooth';
    d.nextZoomChange = now + d.zoomMoveDuration + randRange(550, 1800);
    d.lastZoomChange = now;
    return true;
}
function buildProceduralCandidate() {
    return {
        cx: randRange(-1.08, 1.08), cy: randRange(-1.08, 1.08), cz: randRange(-1.08, 1.08), cw: randRange(-1.08, 1.08),
        slice: randRange(-1.2, 1.2), iterations: Math.round(randRange(15, 29)), bailout: randRange(3.35, 6.25),
        yaw: randRange(-180, 180), pitch: randRange(-48, 48), zoom: randRange(2.7, 6.1)
    };
}
function createProceduralScene() {
    const ranges = { cx: 2.2, cy: 2.2, cz: 2.2, cw: 2.2, slice: 2.5, yaw: 360, pitch: 104, zoom: 6.5 };
    const nearSilent = !hasLiveAudioSource() || audioBands.level < AUDIO_SILENCE_THRESHOLD;
    const maxAttempts = nearSilent ? 1 : 12;
    let best = null, bestCoverage = -1, accepted = false;
    // During audible passages, preview each candidate at low resolution and reject near-empty views.
    // In near-silence we intentionally relax the guard so negative-space scenes remain possible.
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
        const candidate = buildProceduralCandidate();
        const coverage = nearSilent ? null : probeSceneCoverage(candidate);
        if (coverage === null || coverage >= MIN_VISIBLE_COVERAGE) {
            best = { ...candidate };
            bestCoverage = coverage ?? -1;
            accepted = true;
            break;
        }
        if (coverage > bestCoverage) {
            best = { ...candidate };
            bestCoverage = coverage;
        }
    }
    if (!nearSilent && !accepted) {
        // Try the curated seed family as a visual safety net, with fresh camera positions.
        const fallbackPool = [...audioScenes].sort(() => Math.random() - .5);
        for (const seed of fallbackPool) {
            const candidate = { ...seed, yaw: wrapAngle(seed.yaw + randRange(-32, 32)), pitch: clamp(seed.pitch + randRange(-15, 15), -55, 55), zoom: randRange(3.2, 5.8) };
            const vector = Object.keys(ranges).map(k => (candidate[k] ?? state[k]) / ranges[k]);
            let novelty = Infinity;
            for (const old of proceduralHistory) {
                let sum = 0;
                for (let i = 0; i < vector.length; i++)
                    sum += (vector[i] - old[i]) ** 2;
                novelty = Math.min(novelty, Math.sqrt(sum));
            }
            const coverage = probeSceneCoverage(candidate);
            if ((coverage === null || coverage >= MIN_VISIBLE_COVERAGE) && novelty > 1.05) {
                best = { ...candidate };
                bestCoverage = coverage ?? -1;
                accepted = true;
                break;
            }
            if (coverage > bestCoverage) {
                best = { ...candidate };
                bestCoverage = coverage;
            }
        }
    }
    if (!best) {
        best = captureSceneState();
        best.name = 'CURRENT VIEW';
        best.theme = colorThemeIndex;
    }
    // If every generated option is extremely sparse, hold the current view instead of transitioning
    // to a blank one. This guard is only active when the music has meaningful energy.
    if (!nearSilent && !accepted && bestCoverage < MIN_VISIBLE_COVERAGE) {
        // No valid candidate this round: skip this scene change. Do not snap to a
        // fallback view or force the animation into a recovery state.
        return null;
    }
    const vector = Object.keys(ranges).map(k => (best[k] ?? state[k]) / ranges[k]);
    // Keep scene history bounded while still avoiding recent repeats for long sessions.
    proceduralHistory.push(vector);
    if (proceduralHistory.length > 180)
        proceduralHistory.shift();
    proceduralSequence++;
    const prefixes = ['LIQUID', 'HOLLOW', 'ELECTRIC', 'SILK', 'ABYSSAL', 'LUMINOUS', 'FRACTURED', 'ORGANIC', 'CELESTIAL', 'MOLTEN', 'GLASS', 'VELVET', 'SINGULAR', 'CHROMATIC', 'TIDAL', 'INFINITE'];
    const forms = ['CATHEDRAL', 'REEF', 'HELIX', 'GARDEN', 'FOLD', 'MONOLITH', 'CURRENT', 'BLOOM', 'ARCHIVE', 'TIDELINE', 'LABYRINTH', 'VEIL', 'CAVERN', 'ORBIT', 'MEMBRANE', 'SPIRE'];
    return { ...best, name: `${best.name || pickOne(prefixes) + ' ' + pickOne(forms)} / ${String(proceduralSequence).padStart(4, '0')}`, coverage: bestCoverage >= 0 ? bestCoverage : null };
}
function startSceneDirector() {
    const now = performance.now();
    sceneDirector = { active: true, index: -1, name: 'INITIALIZING', from: captureSceneState(), to: null, transitionStart: now, transitionDuration: 7200, motionStart: now, phase: Math.random() * Math.PI * 2, phase2: Math.random() * Math.PI * 2, phase3: Math.random() * Math.PI * 2, beatsInPhrase: 0, phraseLength: pickOne([4, 8, 12, 16]), lastSceneAt: now, nextSceneAt: now + 12000, lastBeatSeen: audioBands.beatCount, lastZoomBeatSeen: audioBands.beatCount, beatZoomKick: 0, zoomOffset: 0, zoomTarget: 0, zoomEase: .8, lastZoomChange: now, nextZoomChange: now + 2200, lastMotionTime: now, orbitDirection: Math.random() < .5 ? -1 : 1, orbitRate: randRange(9, 25), orbitAmpA: randRange(24, 46), orbitAmpB: randRange(12, 28), orbitAmpC: randRange(5, 16), orbitFreqA: randRange(.075, .19), orbitFreqB: randRange(.21, .39), orbitFreqC: randRange(.041, .093), pitchAmpA: randRange(12, 24), pitchAmpB: randRange(5, 13), pitchFreqA: randRange(.085, .18), pitchFreqB: randRange(.22, .37) };
    advanceAudioScene(now, true);
}
function advanceAudioScene(now = performance.now(), initial = false) {
    const audible = hasLiveAudioSource() && audioBands.level >= AUDIO_SILENCE_THRESHOLD;
    const from = captureSceneState();
    let target = null, idx = -1;
    if (proceduralMode) {
        target = createProceduralScene();
        if (target && audible && !isSceneTransitionVisible(from, target))
            target = null;
    }
    else {
        const candidates = audioScenes.map((scene, index) => ({ scene, index }));
        for (let i = candidates.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            [candidates[i], candidates[j]] = [candidates[j], candidates[i]];
        }
        // Try a small handful instead of making a long sequence of GPU readbacks.
        for (const candidate of candidates.slice(0, 5)) {
            if (candidate.index === sceneDirector.index && candidates.length > 1)
                continue;
            if (!audible || isSceneTransitionVisible(from, candidate.scene)) {
                target = candidate.scene;
                idx = candidate.index;
                break;
            }
        }
    }
    // A rejected destination simply leaves the current choreography running.
    if (!target) {
        sceneDirector.lastSceneAt = now;
        sceneDirector.nextSceneAt = now + randRange(2600, 4200);
        sceneDirector.beatsInPhrase = 0;
        return false;
    }
    sceneDirector.from = from;
    sceneDirector.to = { ...target, panX: target.panX ?? 0, panY: target.panY ?? 0 };
    sceneDirector.index = idx;
    sceneDirector.name = target.name;
    sceneDirector.transitionStart = now;
    sceneDirector.transitionDuration = proceduralMode ? randRange(5200, 9200) : (initial ? 8500 : 6500 + Math.random() * 6500);
    sceneDirector.motionStart = now;
    sceneDirector.lastSceneAt = now;
    sceneDirector.nextSceneAt = now + (proceduralMode ? randRange(10500, 16500) : randRange(15500, 22500));
    sceneDirector.beatsInPhrase = 0;
    sceneDirector.phraseLength = pickOne(proceduralMode ? [4, 8, 12, 16, 20] : [8, 12, 16]);
    sceneDirector.phase = Math.random() * Math.PI * 2;
    sceneDirector.phase2 = Math.random() * Math.PI * 2;
    sceneDirector.phase3 = Math.random() * Math.PI * 2;
    sceneDirector.lastBeatSeen = audioBands.beatCount;
    sceneDirector.orbitDirection = Math.random() < .5 ? -1 : 1;
    sceneDirector.orbitRate = randRange(proceduralMode ? 10 : 8, proceduralMode ? 31 : 20);
    sceneDirector.orbitAmpA = randRange(22, 52);
    sceneDirector.orbitAmpB = randRange(12, 32);
    sceneDirector.orbitAmpC = randRange(6, 19);
    sceneDirector.orbitFreqA = randRange(.061, .201);
    sceneDirector.orbitFreqB = randRange(.193, .421);
    sceneDirector.orbitFreqC = randRange(.031, .103);
    sceneDirector.pitchAmpA = randRange(12, 28);
    sceneDirector.pitchAmpB = randRange(5, 16);
    sceneDirector.pitchFreqA = randRange(.071, .193);
    sceneDirector.pitchFreqB = randRange(.201, .391);
    sceneDirector.motionStyle = pickNonRepeatingStyle(CAMERA_MOTION_STYLES, recentCameraMotionStyles, 2);
    if (proceduralMode && audioReactiveEnabled && hasLiveAudioSource())
        retargetProceduralPalette(now);
    else if (!proceduralMode && randomScenePalettes)
        pickRandomScenePalette(now);
    updatePaletteHud();
    sceneDirector.zoomOffset = 0;
    sceneDirector.zoomStartOffset = 0;
    sceneDirector.zoomMoveStart = now;
    sceneDirector.zoomMoveDuration = 1;
    sceneDirector.zoomTarget = 0;
    planZoomMotion(sceneDirector, now, target, audioBands, false);
    sliceDirty = true;
    if (page === 'audio')
        refreshAudioPanel();
    if (!initial)
        log((proceduralMode ? 'Procedural scene → ' : 'Scene transition → ') + target.name + ' / ' + colorThemes[colorThemeIndex].name + ' · ' + sceneDirector.motionStyle + ' · ' + (sceneDirector.zoomStyle || 'ZOOM') + (Number.isFinite(target.coverage) ? ' · ' + (target.coverage * 100).toFixed(1) + '% VIEW' : '') + '.');
    return true;
}
function updateAudioBands(now = performance.now()) {
    if (!audioAnalyser || !audioSpectrumData)
        return;
    audioAnalyser.getFloatFrequencyData(audioSpectrumData);
    const hzPerBin = audioContext.sampleRate / audioAnalyser.fftSize;
    function bandDb(lo, hi) { const a = Math.max(1, Math.floor(lo / hzPerBin)), b = Math.min(audioSpectrumData.length - 1, Math.ceil(hi / hzPerBin)); let power = 0, n = 0; for (let i = a; i <= b; i++) {
        const db = audioSpectrumData[i];
        if (Number.isFinite(db) && db > -120) {
            power += Math.pow(10, db / 10);
            n++;
        }
    } return n ? 10 * Math.log10(Math.max(power / n, 1e-12)) : -100; }
    const norm = (db, floor, ceiling) => { const x = clamp((db - floor) / (ceiling - floor), 0, 1); return x * x * (3 - 2 * x); };
    const targets = { bass: norm(bandDb(38, 155), -76, -29), mid: norm(bandDb(155, 1900), -79, -35), high: norm(bandDb(1900, 10000), -84, -39) };
    const dt = audioBands.lastUpdate ? clamp((now - audioBands.lastUpdate) / 1000, .008, .12) : .033;
    audioBands.lastUpdate = now;
    for (const k of Object.keys(targets)) {
        const attack = k === 'bass' ? .58 : .48, release = .17, coef = targets[k] > audioBands[k] ? attack : release;
        audioBands[k] += (targets[k] - audioBands[k]) * coef;
    }
    // Transient detector: a fast bass envelope rising above its slower moving average.
    audioBands.fastBass += (targets.bass - audioBands.fastBass) * (targets.bass > audioBands.fastBass ? .68 : .16);
    audioBands.slowBass += (targets.bass - audioBands.slowBass) * .035;
    if (audioBands.fastBass > Math.max(.24, audioBands.slowBass + .105) && now - audioBands.lastBeat > 235) {
        audioBands.lastBeat = now;
        audioBands.beatCount++;
        audioBands.beatPulse = 1;
    }
    else
        audioBands.beatPulse *= Math.exp(-dt * 4.2);
    audioBands.level = (audioBands.bass * .42 + audioBands.mid * .36 + audioBands.high * .22);
    const set = (id, v) => { const el = $(id); if (el)
        el.style.width = (v * 100).toFixed(1) + '%'; const rd = $(id.replace('Meter', 'Read')); if (rd)
        rd.textContent = Math.round(v * 100) + '%'; };
    set('bassMeter', audioBands.bass);
    set('midMeter', audioBands.mid);
    set('highMeter', audioBands.high);
}
function updateAudioDrivenState(now) {
    updateAudioBands(now);
    if (!audioReactiveEnabled)
        return;
    if (!sceneDirector.active)
        startSceneDirector();
    const d = sceneDirector, b = audioBands, elapsed = now - d.transitionStart, p = clamp(elapsed / d.transitionDuration, 0, 1), ease = p * p * (3 - 2 * p), from = d.from, to = d.to || d.from;
    const sceneValue = {};
    for (const k of sceneKeys) {
        const a = from[k] ?? state[k], z = to[k] ?? a;
        sceneValue[k] = k === 'yaw' ? lerpAngle(a, z, ease) : lerp(a, z, ease);
    }
    const live = (audioInputStream !== null) || (audioInputElement && !audioInputElement.paused && !audioInputElement.ended) || audioEnabled;
    if (!live) {
        audioMotionApplying = false;
        return;
    }
    const newBeats = b.beatCount - d.lastBeatSeen;
    if (newBeats > 0) {
        d.beatsInPhrase += newBeats;
        d.lastBeatSeen = b.beatCount;
    }
    const phraseReady = d.beatsInPhrase >= d.phraseLength && now - d.lastSceneAt > 5200;
    // Do not depend solely on beat detection: tracks with soft percussion still evolve on a phrase-length timer.
    const fallbackReady = now >= d.nextSceneAt;
    if (phraseReady || fallbackReady) {
        advanceAudioScene(now, false);
        return;
    }
    const dt = d.lastMotionTime ? clamp((now - d.lastMotionTime) / 1000, .008, .08) : .033;
    d.lastMotionTime = now;
    // Zoom vocabulary: punchy dives, slow descents, snap pullbacks, long reveals and floating close-ups.
    // Beat accents may trigger a short movement, while longer moves remain phrase-aware and non-repeating.
    // Large, musical camera accents: kick-driven zoom pulses follow a four-beat phrase.
    // Beat 1 dives toward the fractal; beat 3 opens back out; the other beats add lighter motion.
    const newZoomBeats = b.beatCount - (d.lastZoomBeatSeen ?? b.beatCount);
    if (newZoomBeats > 0) {
        d.lastZoomBeatSeen = b.beatCount;
        const beatSlot = (b.beatCount - 1) % 4;
        const accent = clamp(.62 + b.fastBass * .62 + b.level * .28, .55, 1.35) * state.beatZoomAmount;
        const beatShape = [-1.08, .22, .82, .16][beatSlot];
        d.beatZoomKick = clamp((d.beatZoomKick || 0) * .20 + beatShape * accent, -1.7, 1.7);
    }
    d.beatZoomKick = (d.beatZoomKick || 0) * Math.exp(-dt * 5.2);
    if (now > d.nextZoomChange)
        planZoomMotion(d, now, sceneValue, b, false);
    const zp = clamp((now - d.zoomMoveStart) / Math.max(1, d.zoomMoveDuration), 0, 1);
    let ze = zp;
    if (d.zoomCurve === 'outCubic')
        ze = 1 - Math.pow(1 - zp, 3);
    else
        ze = zp * zp * (3 - 2 * zp);
    d.zoomOffset = lerp(d.zoomStartOffset, d.zoomTarget, ze);
    updateAudioVisibilityDamping(now);
    const t = (now - d.motionStart) / 1000, amt = state.motionAmount * audioVisibilityDamping, energy = Math.max(.025, b.level), beat = b.beatPulse;
    audioMotionApplying = true;
    // Continuously morph the actual quaternion and 4D slice from one freshly generated target to the next.
    state.cx = clamp(sceneValue.cx + (b.mid - .38) * .43 * amt + beat * .095 * amt, -1.2, 1.2);
    state.cy = clamp(sceneValue.cy + (b.mid - .42) * .35 * amt + Math.sin(t * .31 + d.phase) * .075 * amt, -1.2, 1.2);
    state.cz = clamp(sceneValue.cz + (b.high - .32) * .48 * amt + beat * .13 * amt, -1.2, 1.2);
    state.cw = clamp(sceneValue.cw + (b.bass - b.high) * .42 * amt + Math.sin(t * .19 + d.phase2) * .09 * amt, -1.2, 1.2);
    state.slice = clamp(sceneValue.slice + (b.bass - b.mid) * .32 * amt + beat * .11 * amt, -1.5, 1.5);
    state.iterations = Math.round(clamp(sceneValue.iterations + (b.mid - .42) * 5.5 * amt, 5, 30));
    state.bailout = clamp(sceneValue.bailout + (b.high - .4) * .58 * amt, 2, 10);
    // Each new scene gets a different camera choreography. Music energy accelerates or opens the movement.
    const drive = (.52 + energy * 1.45) * amt;
    const drift = d.orbitDirection * t * (d.orbitRate + energy * 21);
    const waveA = Math.sin(t * d.orbitFreqA + d.phase) * d.orbitAmpA;
    const waveB = Math.sin(t * d.orbitFreqB + d.phase2) * d.orbitAmpB;
    const waveC = Math.sin(t * d.orbitFreqC + d.phase3) * d.orbitAmpC;
    let yawMotion = drift + waveA + waveB + waveC;
    let pitchMotion = Math.sin(t * d.pitchFreqA + d.phase2) * d.pitchAmpA + Math.sin(t * d.pitchFreqB + d.phase3) * d.pitchAmpB;
    switch (d.motionStyle) {
        case 'QUICK SWEEP':
            yawMotion = d.orbitDirection * t * (d.orbitRate * 2.15 + energy * 27) + waveB * .65 + waveC;
            pitchMotion = Math.sin(t * .31 + d.phase2) * d.pitchAmpA * 1.35 + Math.sin(t * .57 + d.phase3) * d.pitchAmpB;
            break;
        case 'PENDULUM':
            yawMotion = Math.sin(t * (.19 + energy * .045) + d.phase) * d.orbitAmpA * 1.75 + waveB * .38;
            pitchMotion = Math.sin(t * (.13 + energy * .025) + d.phase2) * d.pitchAmpA * 1.45;
            break;
        case 'CORKSCREW':
            yawMotion = drift * .72 + waveA + waveB * .8;
            pitchMotion = Math.sin(t * d.orbitFreqA * 1.18 + d.phase) * d.pitchAmpA * 1.5 + Math.sin(t * d.orbitFreqB + d.phase2) * d.pitchAmpB;
            break;
        case 'FIGURE EIGHT':
            yawMotion = Math.sin(t * d.orbitFreqA + d.phase) * d.orbitAmpA * 1.4 + Math.sin(t * d.orbitFreqA * 2.03 + d.phase2) * d.orbitAmpB;
            pitchMotion = Math.sin(t * d.pitchFreqA + d.phase2) * d.pitchAmpA + Math.sin(t * d.pitchFreqA * 2.07 + d.phase3) * d.pitchAmpB * 1.4;
            break;
        case 'TUMBLE':
            yawMotion = drift * 1.35 + waveA * .8 + waveC * 1.4;
            pitchMotion = Math.sin(t * .24 + d.phase2) * d.pitchAmpA * 1.7 + Math.sin(t * .49 + d.phase3) * d.pitchAmpB * 1.5;
            break;
        default: break; // WIDE ORBIT
    }
    state.yaw = wrapAngle(sceneValue.yaw + yawMotion * drive + (b.high - .35) * 22 * amt + beat * 14 * amt);
    state.pitch = clamp(sceneValue.pitch + pitchMotion * (.58 + energy * .95) * amt + (b.mid - .4) * 17 * amt + beat * 8 * amt, -85, 85);
    // A small continuous breathing motion layers underneath the larger, deliberately varied zoom moves.
    const zoomBreath = Math.sin(t * .163 + d.phase3) * .20 * amt + (b.bass - .35) * .36 * amt + beat * .52 * amt;
    const zoomBase = sceneValue.zoom + d.zoomOffset * audioVisibilityDamping + zoomBreath;
    const beatKick = clamp(d.beatZoomKick * audioVisibilityDamping, 2.2 - zoomBase, 9 - zoomBase);
    state.zoom = clamp(zoomBase + beatKick, 2.2, 9);
    panX = clamp(lerp(from.panX ?? 0, to.panX ?? 0, ease) + Math.sin(t * .107 + d.phase) * .31 * drive + (b.mid - .4) * .23 * amt, -4, 4);
    panY = clamp(lerp(from.panY ?? 0, to.panY ?? 0, ease) + Math.sin(t * .139 + d.phase2) * .24 * drive + (b.high - .4) * .16 * amt, -4, 4);
    audioMotionApplying = false;
    sliceDirty = true;
}
function disposeAudioInput() { if (audioReactiveEnabled)
    releaseProceduralPaletteOverride(performance.now()); if (audioReactiveEnabled && audioMotionBase) {
    audioMotionApplying = true;
    for (const k of Object.keys(audioMotionBase))
        if (k in state)
            state[k] = audioMotionBase[k];
    audioMotionApplying = false;
} if (audioInputNode) {
    try {
        audioInputNode.disconnect();
    }
    catch { }
    audioInputNode = null;
} if (audioStreamNode) {
    try {
        audioStreamNode.disconnect();
    }
    catch { }
    audioStreamNode = null;
} if (audioInputStream) {
    audioInputStream.getTracks().forEach(t => t.stop());
    audioInputStream = null;
} if (audioInputElement) {
    audioInputElement.pause();
    audioInputElement.removeAttribute('src');
    audioInputElement.load();
    audioInputElement.remove();
    audioInputElement = null;
} if (audioInputUrl) {
    URL.revokeObjectURL(audioInputUrl);
    audioInputUrl = null;
} audioTrackName = ''; audioInputKind = 'NONE'; updateNowPlayingHud(performance.now(), true); updateAudioGlobalStatus(); audioReactiveEnabled = false; updatePaletteHud(); audioMotionBase = null; sceneDirector.active = false; sceneDirector.name = 'STANDBY'; if (audioOutput && audioContext)
    smoothParam(audioOutput.gain, 1, .08); renderPage(); }
async function loadAudioFile(file) { if (!file)
    return; try {
    disposeAudioInput();
    audioTrackName = file.name || 'Audio file';
    const ctx = ensureAudioContext();
    await ctx.resume();
    audioInputUrl = URL.createObjectURL(file);
    audioInputElement = document.createElement('audio');
    audioInputElement.controls = true;
    audioInputElement.loop = true;
    audioInputElement.preload = 'auto';
    audioInputElement.src = audioInputUrl;
    audioInputElement.addEventListener('play', () => { ctx.resume(); updateAudioGlobalStatus(); updatePaletteHud(); if (audioReactiveEnabled)
        ensureAnimation(); });
    audioInputElement.addEventListener('pause', updateAudioGlobalStatus);
    audioInputElement.addEventListener('ended', updateAudioGlobalStatus);
    audioInputElement.addEventListener('loadedmetadata', () => updateNowPlayingHud(performance.now(), true));
    audioInputNode = ctx.createMediaElementSource(audioInputElement);
    audioInputNode.connect(audioAnalyser);
    $('mediaDock').appendChild(audioInputElement);
    audioInputKind = 'FILE';
    updateAudioGlobalStatus();
    updateNowPlayingHud(performance.now(), true);
    audioReactiveEnabled = true;
    audioMotionBase = captureSceneState();
    startSceneDirector();
    updatePaletteHud();
    renderPage();
    ensureAnimation();
    log('Audio file loaded. Press play; fractal and camera will follow its frequency bands. Playback remains mounted across page changes.');
}
catch (e) {
    console.error(e);
    log('Could not load audio file: ' + e.message);
} }
function fmtTime(seconds) { if (!Number.isFinite(seconds) || seconds < 0)
    return '0:00'; const n = Math.floor(seconds); return Math.floor(n / 60) + ':' + String(n % 60).padStart(2, '0'); }
function updateNowPlayingHud(now = performance.now(), force = false) {
    if (!force && now - lastNowPlayingUpdate < 450)
        return;
    lastNowPlayingUpdate = now;
    const panel = $('nowPlaying');
    if (!panel)
        return;
    const title = $('npTitle'), artist = $('npArtist'), source = $('npSource'), elapsed = $('npElapsed'), duration = $('npDuration'), progress = $('npProgress');
    let active = false, t = 0, d = 0, known = false, trackTitle = '', trackArtist = '', label = '';
    if (audioInputElement) {
        active = true;
        label = 'FILE';
        t = audioInputElement.currentTime || 0;
        d = audioInputElement.duration || 0;
        known = Number.isFinite(d) && d > 0;
        const name = audioTrackName || 'Audio file';
        const clean = name.replace(/\.[^.]+$/, '');
        const split = clean.split(/\s[-–—]\s/);
        trackTitle = split.length > 1 ? split.slice(1).join(' - ') : clean;
        trackArtist = split.length > 1 ? split[0] : 'LOCAL AUDIO FILE';
    }
    else if (audioInputStream) {
        active = true;
        label = 'SHARED TAB';
        trackTitle = 'Shared browser tab';
        trackArtist = 'Track metadata is hidden by browser privacy';
        t = Math.max(0, (performance.now() - tabCaptureStartedAt) / 1000);
    }
    panel.classList.toggle('active', active);
    if (!active)
        return;
    if (title)
        title.textContent = trackTitle || 'Audio track';
    if (artist)
        artist.textContent = trackArtist || 'ARTIST UNAVAILABLE';
    if (source)
        source.textContent = label;
    if (elapsed)
        elapsed.textContent = fmtTime(t);
    if (duration)
        duration.textContent = known ? fmtTime(d) : audioInputStream ? 'CAPTURE ELAPSED' : 'LIVE';
    if (progress)
        progress.style.width = known ? clamp(t / d, 0, 1) * 100 + '%' : '0%';
}
async function captureTabAudio() { try {
    if (location.protocol === 'file:' || !window.isSecureContext)
        throw new Error('Tab audio capture needs a secure local origin. Run START_QJOS.bat and open http://127.0.0.1:8765/ instead of opening the HTML as file://.');
    if (!navigator.mediaDevices?.getDisplayMedia)
        throw new Error('Tab capture is not available in this browser/context.');
    disposeAudioCaptureOnly();
    const stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
    const tracks = stream.getAudioTracks();
    if (!tracks.length) {
        stream.getTracks().forEach(t => t.stop());
        throw new Error('No tab audio track received. Choose a browser tab and enable Share tab audio.');
    }
    const ctx = ensureAudioContext();
    await ctx.resume();
    audioInputStream = stream;
    tabCaptureStartedAt = performance.now();
    audioStreamNode = ctx.createMediaStreamSource(stream);
    audioStreamNode.connect(audioAnalyser);
    audioOutput.gain.setTargetAtTime(0, ctx.currentTime, .04);
    stream.getVideoTracks().forEach(t => t.stop());
    audioInputKind = 'TAB AUDIO';
    updateAudioGlobalStatus();
    audioReactiveEnabled = true;
    audioMotionBase = captureSceneState();
    startSceneDirector();
    updatePaletteHud();
    tracks[0].addEventListener('ended', () => { if (audioInputStream !== stream)
        return; if (audioReactiveEnabled)
        releaseProceduralPaletteOverride(performance.now()); disposeAudioCaptureOnly(); audioInputKind = 'NONE'; updateAudioGlobalStatus(); if (audioReactiveEnabled)
        setAudioReactive(false); if (page === 'audio')
        refreshAudioPanel();
    else
        renderPage(); log('Tab audio capture ended.'); });
    if (page === 'audio')
        refreshAudioPanel();
    else
        renderPage();
    ensureAnimation();
    log('Tab audio captured. Audio bands now drive the fractal and camera.');
}
catch (e) {
    console.error(e);
    log('Tab audio capture unavailable: ' + e.message);
} }
function disposeAudioCaptureOnly() { if (audioStreamNode) {
    try {
        audioStreamNode.disconnect();
    }
    catch { }
    audioStreamNode = null;
} if (audioInputStream) {
    audioInputStream.getTracks().forEach(t => t.stop());
    audioInputStream = null;
} if (audioOutput && audioContext)
    smoothParam(audioOutput.gain, 1, .08); }
function setStereo(mode) { if (mode === 'off') {
    stereo = false;
    crossEye = false;
}
else {
    stereo = true;
    crossEye = mode === 'cross';
} renderPage(); updateStatus(); requestRender(); log(stereo ? (crossEye ? 'Cross-eye image order enabled.' : 'Parallel stereo enabled.') : 'Stereo disabled.'); }
function toggleStereo() { setStereo(stereo ? 'off' : 'parallel'); }
function toggleEyeOrder() { setStereo(crossEye ? 'parallel' : 'cross'); }
function toggleColors() { colorEnabled = !colorEnabled; sliceDirty = true; renderPage(); log('Color waves ' + (colorEnabled ? 'enabled.' : 'disabled.')); if (colorEnabled)
    ensureAnimation();
else if (!autoRunning)
    requestRender(); }
function persistIdleAutoPreference() { try {
    localStorage.setItem('qjos.idleAutoEnabled', String(idleAutoEnabled));
}
catch { } }
function scheduleIdleAutoResume() {
    clearTimeout(idleAutoTimer);
    idleAutoTimer = 0;
    if (!idleAutoEnabled || autoRunning)
        return;
    const remaining = AUTO_IDLE_DELAY_MS - (performance.now() - lastManualControlAt);
    idleAutoTimer = setTimeout(() => {
        idleAutoTimer = 0;
        if (!idleAutoEnabled || autoRunning)
            return;
        // Audio-reactive mode already owns scene motion. Let it finish before enabling Auto Explorer.
        if (document.hidden || audioReactiveEnabled)
            return;
        if (performance.now() - lastManualControlAt < AUTO_IDLE_DELAY_MS) {
            scheduleIdleAutoResume();
            return;
        }
        startAuto(true);
    }, Math.max(80, remaining));
}
function registerManualControlActivity() {
    lastManualControlAt = performance.now();
    if (autoRunning) {
        autoRunning = false;
        autoBase = null;
        renderPage();
        sliceDirty = true;
        log('Manual control resumed · Auto Explorer will restart after 12 s of inactivity.');
        if (colorEnabled || audioReactiveEnabled || hasLiveAudioSource())
            ensureAnimation();
        else
            requestRender(1);
    }
    scheduleIdleAutoResume();
}
function startAuto(automatic = false) {
    if (audioReactiveEnabled) {
        scheduleIdleAutoResume();
        return;
    }
    autoBase = { cx: state.cx, cy: state.cy, cz: state.cz, cw: state.cw, slice: state.slice, yaw: state.yaw, pitch: state.pitch, zoom: state.zoom };
    autoStart = performance.now();
    autoRunning = true;
    renderPage();
    log(automatic ? 'Idle timeout · autonomous exploration resumed.' : 'Autonomous exploration started.');
    ensureAnimation();
}
function stopAuto(silent = false) {
    autoRunning = false;
    autoBase = null;
    renderPage();
    sliceDirty = true;
    if (!silent)
        log('Autonomous exploration paused.');
    if (colorEnabled || audioReactiveEnabled || hasLiveAudioSource())
        ensureAnimation();
    else
        requestRender();
}
function toggleAuto() {
    if (autoRunning) {
        idleAutoEnabled = false;
        persistIdleAutoPreference();
        clearTimeout(idleAutoTimer);
        idleAutoTimer = 0;
        stopAuto();
        log('Idle auto-resume disabled.');
    }
    else {
        idleAutoEnabled = true;
        persistIdleAutoPreference();
        lastManualControlAt = performance.now();
        startAuto(false);
    }
}
function updateAuto(now) { if (!autoBase)
    return; const t = (now - autoStart) / 1000; state.cx = clamp(autoBase.cx + .23 * Math.sin(t * .19), -1.2, 1.2); state.cy = clamp(autoBase.cy + .2 * Math.sin(t * .16 + 1.1), -1.2, 1.2); state.cz = clamp(autoBase.cz + .22 * Math.cos(t * .14 + .7), -1.2, 1.2); state.cw = clamp(autoBase.cw + .19 * Math.sin(t * .12 + 2.2), -1.2, 1.2); state.slice = clamp(autoBase.slice + .24 * Math.sin(t * .17 + .5), -1.5, 1.5); state.yaw = ((autoBase.yaw + t * 7 + 180) % 360 + 360) % 360 - 180; state.pitch = clamp(autoBase.pitch + 7 * Math.sin(t * .11), -85, 85); state.zoom = clamp(autoBase.zoom + .18 * Math.sin(t * .08), 2.2, 9); sliceDirty = true; }
let lastMeterRefresh = 0, lastLiveUiRefresh = 0;
function renderAudioMeterLabels() { const el = $('audioSourceStatus'); if (el)
    el.textContent = audioInputKind; const stateEl = $('inputState'); if (stateEl)
    stateEl.textContent = audioInputKind; }
function hasLiveAudioSource() { return audioInputStream !== null || (audioInputElement && !audioInputElement.paused && !audioInputElement.ended) || audioEnabled; }
let musicVizStyle = (() => { try {
    const n = Number(localStorage.getItem('qjos.musicVizStyle'));
    return Number.isInteger(n) && n >= 0 && n < 4 ? n : 0;
}
catch {
    return 0;
} })();
const musicVizStyles = ['BARS', 'WAVE', 'RADIAL', 'SPECTROGRAM'];
function cycleMusicVizStyle() {
    musicVizStyle = (musicVizStyle + 1) % musicVizStyles.length;
    try {
        localStorage.setItem('qjos.musicVizStyle', String(musicVizStyle));
    }
    catch { }
    const label = $('musicVizStyle');
    if (label)
        label.textContent = musicVizStyles[musicVizStyle];
    renderMusicVisualizer(performance.now());
}
function drawMusicVizMode(ctx, w, h, levels) {
    ctx.clearRect(0, 0, w, h);
    const bg = ctx.createLinearGradient(0, 0, 0, h);
    bg.addColorStop(0, '#08191c');
    bg.addColorStop(1, '#050d11');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = '#193438';
    ctx.lineWidth = 1;
    for (let q = 1; q <= 3; q++) {
        const y = Math.round(h * q / 4) + .5;
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(w, y);
        ctx.stroke();
    }
    const count = levels.length, bc = (t, l) => `hsl(${(144 + t * 58).toFixed(1)} ${(48 + l * 18).toFixed(1)}% ${(29 + l * 27).toFixed(1)}%)`;
    if (musicVizStyle === 0) {
        const gap = Math.max(2, w > 300 ? 3 : 2), bw = (w - gap * (count - 1)) / count, base = h - 3, usable = h - 10;
        for (let i = 0; i < count; i++) {
            const v = levels[i], bh = Math.max(2, v * usable), x = i * (bw + gap), y = base - bh;
            const grad = ctx.createLinearGradient(0, y, 0, base);
            grad.addColorStop(0, bc(i / (count - 1), v));
            grad.addColorStop(1, '#326c59');
            ctx.save();
            ctx.shadowColor = bc(i / (count - 1), v);
            ctx.shadowBlur = v > .12 ? 5 : 0;
            ctx.fillStyle = grad;
            ctx.fillRect(x, y, bw, bh);
            ctx.restore();
        }
        ctx.strokeStyle = '#6b9b84';
        ctx.globalAlpha = .45;
        ctx.beginPath();
        ctx.moveTo(0, base + .5);
        ctx.lineTo(w, base + .5);
        ctx.stroke();
        ctx.globalAlpha = 1;
    }
    else if (musicVizStyle === 1) {
        ctx.beginPath();
        for (let i = 0; i < count; i++) {
            const x = i / (count - 1) * w, y = h * .86 - levels[i] * (h * .73);
            i ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
        }
        ctx.strokeStyle = '#8de7bf';
        ctx.lineWidth = 2.2;
        ctx.shadowColor = '#65d9ad';
        ctx.shadowBlur = 6;
        ctx.stroke();
        ctx.shadowBlur = 0;
    }
    else if (musicVizStyle === 2) {
        const cx = w / 2, cy = h / 2, r0 = Math.min(w, h) * .10, r1 = Math.min(w, h) * .43;
        for (let i = 0; i < count; i++) {
            const a = i / count * Math.PI * 2 - Math.PI / 2, r = r0 + levels[i] * (r1 - r0);
            ctx.beginPath();
            ctx.moveTo(cx + Math.cos(a) * r0, cy + Math.sin(a) * r0);
            ctx.lineTo(cx + Math.cos(a) * r, cy + Math.sin(a) * r);
            ctx.strokeStyle = bc(i / (count - 1), levels[i]);
            ctx.lineWidth = 2;
            ctx.stroke();
        }
    }
    else {
        const bw = w / count;
        for (let i = 0; i < count; i++) {
            ctx.fillStyle = bc(i / (count - 1), levels[i]);
            ctx.globalAlpha = .22 + levels[i] * .78;
            ctx.fillRect(i * bw, h * (1 - levels[i]), Math.max(1, bw - 1), h * levels[i]);
        }
        ctx.globalAlpha = 1;
    }
    const st = $('musicVizStyle');
    if (st)
        st.textContent = musicVizStyles[musicVizStyle];
}
function renderMusicVisualizer(now) {
    const active = hasLiveAudioSource(), panel = $('musicVizPanel');
    if (!panel)
        return;
    panel.classList.toggle('active', active);
    const ctx = musicVizCtx, w = musicViz.width, h = musicViz.height, levels = [], count = musicVizPeaks.length;
    const hzPerBin = audioContext && audioAnalyser ? audioContext.sampleRate / audioAnalyser.fftSize : 0;
    const lowHz = 32, highHz = audioContext ? Math.min(15000, audioContext.sampleRate * .46) : 8000;
    for (let i = 0; i < count; i++) {
        let level = 0;
        if (audioSpectrumData && hzPerBin > 0) {
            const hz = lowHz * Math.pow(highHz / lowHz, (i + .5) / count);
            const bin = Math.max(1, Math.min(audioSpectrumData.length - 1, Math.round(hz / hzPerBin)));
            const db = audioSpectrumData[bin];
            level = Number.isFinite(db) ? clamp((db + 84) / 60, 0, 1) : 0;
            level = level * level * (3 - 2 * level);
        }
        else
            level = [audioBands.bass, audioBands.mid, audioBands.high][Math.min(2, Math.floor(i / (count / 3)))] || 0;
        const attack = level > musicVizPeaks[i] ? .68 : .20;
        musicVizPeaks[i] += (level - musicVizPeaks[i]) * attack;
        levels.push(musicVizPeaks[i]);
    }
    drawMusicVizMode(ctx, w, h, levels);
    const mode = $('musicVizMode');
    if (mode) {
        mode.textContent = audioInputStream ? 'TAB' : audioInputElement ? 'FILE' : audioEnabled ? 'SYNTH' : 'OFF';
        mode.title = audioInputStream ? 'Shared tab audio' : audioInputElement ? 'Audio file input' : audioEnabled ? 'Local synthesizer' : 'No live audio source';
    }
}
function updateMathHud() {
    const norm = Math.hypot(state.cx, state.cy, state.cz, state.cw), b2 = state.bailout * state.bailout;
    let q = [0, 0, 0, state.slice], seq = [0];
    for (let n = 0; n < 5; n++) {
        const [a, b, c, d] = q;
        q = [a * a - b * b - c * c - d * d + state.cx, 2 * a * b + state.cy, 2 * a * c + state.cz, 2 * a * d + state.cw];
        seq.push(Math.hypot(...q));
    }
    const set = (id, v) => { const e = $(id); if (e)
        e.textContent = v; };
    set('mathCnorm', norm.toFixed(3));
    set('mathBail2', b2.toFixed(2));
    set('mathPlane', '3D · w = ' + state.slice.toFixed(2));
    set('mathOrbit', seq[5].toFixed(3));
    set('mathOrbitLine', seq.map(v => v.toFixed(2)).join(' → '));
    set('sliceReadout', 'z=0 · w₂D=' + slice2dOffset.toFixed(2));
    set('sliceOffsetValue', slice2dOffset.toFixed(2));
    const sl = $('sliceOffset');
    if (sl && document.activeElement !== sl)
        sl.value = slice2dOffset;
    for (const k of ['cx', 'cy', 'cz', 'cw']) {
        const id = 'mini' + k[0].toUpperCase() + k.slice(1), el = $(id), v = $(id + 'V');
        if (el && document.activeElement !== el)
            el.value = state[k];
        if (v)
            v.textContent = state[k].toFixed(2);
    }
}
function applyOrbitDelta(dyaw, dpitch) { state.yaw = wrapAngle(state.yaw + dyaw); state.pitch = clamp(state.pitch + dpitch, -85, 85); if (audioReactiveEnabled && audioMotionBase) {
    audioMotionBase.yaw = state.yaw;
    audioMotionBase.pitch = state.pitch;
} if (audioReactiveEnabled && sceneDirector.active && sceneDirector.from && sceneDirector.to) {
    sceneDirector.from.yaw = wrapAngle(sceneDirector.from.yaw + dyaw);
    sceneDirector.to.yaw = wrapAngle(sceneDirector.to.yaw + dyaw);
    sceneDirector.from.pitch = clamp(sceneDirector.from.pitch + dpitch, -85, 85);
    sceneDirector.to.pitch = clamp(sceneDirector.to.pitch + dpitch, -85, 85);
} }
function updateOrbitInertia(now) { if (!inertiaActive)
    return; const dt = lastInertiaFrame ? clamp((now - lastInertiaFrame) / 1000, 0, .05) : .016; lastInertiaFrame = now; if (dt <= 0)
    return; const dyaw = orbitVelocityYaw * dt, dpitch = orbitVelocityPitch * dt; applyOrbitDelta(dyaw, dpitch); const damping = Math.exp(-dt / .22); orbitVelocityYaw *= damping; orbitVelocityPitch *= damping; if (Math.hypot(orbitVelocityYaw, orbitVelocityPitch) < 2.2) {
    orbitVelocityYaw = orbitVelocityPitch = 0;
    inertiaActive = false;
} refreshParameterRows(); }
function ensureAnimation() { if (animationActive || document.hidden)
    return; animationActive = true; perfWindowStart = performance.now(); perfFrames = 0; lastAnimatedFrame = 0; requestAnimationFrame(animationFrame); }
function animationFrame(now) { if (document.hidden) {
    animationActive = false;
    return;
} if (!autoRunning && !colorEnabled && !inertiaActive && !hasLiveAudioSource() && !paletteTransitionActive(now) && !paletteSourceFadeActive(now)) {
    animationActive = false;
    requestRender();
    renderMusicVisualizer(now);
    updateNowPlayingHud(now);
    updateFormulaHud(now);
    updatePerfHud(now);
    return;
} if (now - lastAnimatedFrame > 16) {
    if (autoRunning)
        updateAuto(now);
    if (audioReactiveEnabled)
        updateAudioDrivenState(now);
    else if (hasLiveAudioSource())
        updateAudioBands(now);
    if (inertiaActive)
        updateOrbitInertia(now);
    draw(interacting ? .72 : 1.0, now / 1000);
    renderMusicVisualizer(now);
    updateNowPlayingHud(now);
    updateFormulaHud(now);
    if (now - lastSliceTime > 820)
        renderSlicePreview(now / 1000);
    else if (sliceDirty)
        renderSlicePreviewThrottled();
    if (audioEnabled && (autoRunning || audioReactiveEnabled) && now - lastAudioSync > 180) {
        syncAudio();
        lastAudioSync = now;
    }
    if (now - lastLiveUiRefresh > 33 && (page === 'fractal' || page === 'camera' || page === 'audio')) {
        refreshParameterRows();
        lastLiveUiRefresh = now;
    }
    if (page === 'audio' && now - lastMeterRefresh > 180) {
        renderAudioMeterLabels();
        refreshAudioPanel();
        lastMeterRefresh = now;
    }
    lastAnimatedFrame = now;
} requestAnimationFrame(animationFrame); }
function resetCamera() { registerManualControlActivity(); Object.assign(state, { yaw: defaults.yaw, pitch: defaults.pitch, zoom: defaults.zoom }); panX = panY = 0; renderPage(); updateStatus(); requestRender(); log('Camera reset.'); }
function applyPreset() { registerManualControlActivity(); Object.assign(state, { iterations: 19, bailout: 4, slice: .08, cx: -.18, cy: .72, cz: .28, cw: -.12, yaw: 48, pitch: 14, zoom: 4.1 }); panX = panY = 0; renderPage(); sliceDirty = true; updateAll(); log('Exploration preset loaded.'); }
function exportStereoPNG() { if (!stereo)
    setStereo('parallel'); draw(1 / Math.max(.35, state.quality)); const w = canvas.width, h = canvas.height, pixels = new Uint8Array(w * h * 4); gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, pixels); const out = document.createElement('canvas'); out.width = w; out.height = h; const ctx = out.getContext('2d'), image = ctx.createImageData(w, h); for (let y = 0; y < h; y++) {
    const src = (h - 1 - y) * w * 4, dst = y * w * 4;
    image.data.set(pixels.subarray(src, src + w * 4), dst);
} ctx.putImageData(image, 0, 0); out.toBlob(blob => { if (!blob) {
    log('PNG export failed.');
    return;
} const url = URL.createObjectURL(blob), a = document.createElement('a'); a.href = url; a.download = 'qjos-stereo-' + (crossEye ? 'cross-eye' : 'parallel') + '.png'; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1200); log('Stereo PNG exported.'); }, 'image/png'); }
function setBinding(action, code) { const actionAliases = { 'param.dec': 'paramDec', 'param.inc': 'paramInc', 'param.prev': 'paramPrev', 'param.next': 'paramNext', 'camera.pan.left': 'panLeft', 'camera.pan.right': 'panRight', 'camera.pan.up': 'panUp', 'camera.pan.down': 'panDown', 'camera.yaw.left': 'yawLeft', 'camera.yaw.right': 'yawRight', 'camera.pitch.up': 'pitchUp', 'camera.pitch.down': 'pitchDown', 'camera.zoom.in': 'zoomIn', 'camera.zoom.out': 'zoomOut', 'stereo.toggle': 'stereoToggle', 'stereo.swap': 'stereoSwap', 'colors.toggle': 'colorToggle', 'auto.toggle': 'autoToggle', 'audio.toggle': 'audioToggle', 'mouse.toggle': 'mouseToggle' }; action = actionAliases[action] || action; if (!actionLabels[action]) {
    log('Unknown action: ' + action);
    return;
} for (const [a, c] of Object.entries(bindings))
    if (c === code && a !== action)
        bindings[a] = 'Unbound'; bindings[action] = code; try {
    localStorage.setItem('qjos.bindings', JSON.stringify(bindings));
}
catch { } bindCapture = null; renderPage(); log(actionLabels[action] + ' mapped to ' + keyName(code) + '.'); }
function executeCommand(raw) {
    const input = raw.trim();
    if (!input)
        return;
    log('$ ' + input);
    const parts = input.split(/\s+/), cmd = parts[0].toLowerCase(), args = parts.slice(1);
    if (cmd === 'help' || cmd === '?') {
        setPage('help');
        log('Command manual opened in HELP.');
        return;
    }
    if (cmd === 'clear') {
        $('log').innerHTML = '';
        return;
    }
    if (cmd === 'page') {
        const p = (args[0] || 'system').toLowerCase();
        const aliases = { sys: 'system', view: 'camera', cam: 'camera', params: 'fractal', keys: 'input' };
        setPage(aliases[p] || p);
        log('Opened ' + (aliases[p] || p) + ' page.');
        return;
    }
    if (cmd === 'set') {
        const id = args[0], value = Number(args[1]);
        if (!specs.some(s => s.id === id) || !Number.isFinite(value)) {
            log('Usage: set <parameter> <number>');
            return;
        }
        setParam(id, value);
        log(id + ' = ' + fmt(id));
        return;
    }
    if (cmd === 'inc' || cmd === 'dec') {
        const id = args[0], amount = args[1] === undefined ? null : Number(args[1]), s = specs.find(x => x.id === id);
        if (!s || (amount !== null && !Number.isFinite(amount))) {
            log('Usage: inc|dec <parameter> [steps]');
            return;
        }
        setParam(id, state[id] + s.step * (cmd === 'inc' ? 1 : -1) * (amount === null ? 1 : amount));
        return;
    }
    if (cmd === 'bind') {
        if ((args[0] || '').toLowerCase() === 'reset') {
            bindings = { ...defaultBindings };
            try {
                localStorage.removeItem('qjos.bindings');
            }
            catch { }
            renderPage();
            log('Default keyboard map restored.');
            return;
        }
        if (args.length < 2) {
            setPage('input');
            log('Usage: bind <key> <action> · or bind reset.');
            return;
        }
        const code = codeFromToken(args[0]), action = args[1];
        setBinding(action, code);
        return;
    }
    if (cmd === 'stereo') {
        const m = (args[0] || 'toggle').toLowerCase();
        if (m === 'off' || m === 'mono')
            setStereo('off');
        else if (m === 'cross' || m === 'cross-eye')
            setStereo('cross');
        else if (m === 'parallel' || m === 'on')
            setStereo('parallel');
        else if (m === 'sep') {
            const v = Number(args[1]);
            if (Number.isFinite(v))
                setParam('eyeSeparation', v);
            else
                log('Usage: stereo sep <0..1.5>');
        }
        else
            toggleStereo();
        return;
    }
    if (cmd === 'sound' || cmd === 'audio') {
        const sub = (args[0] || 'toggle').toLowerCase();
        if (sub === 'on' || sub === 'off' || sub === 'toggle') {
            if ((sub === 'on' && !audioEnabled) || (sub === 'off' && audioEnabled) || sub === 'toggle')
                toggleAudio();
            else
                log('Audio already ' + (audioEnabled ? 'on.' : 'off.'));
            return;
        }
        const map = { volume: 'volume', bass: 'bassMix', sub: 'bassHz', filter: 'filterHz', motion: 'modDepth' };
        const id = map[sub], v = Number(args[1]);
        if (id && Number.isFinite(v)) {
            setParam(id, v);
            log(sub + ' = ' + fmt(id));
        }
        else
            log('Usage: sound on|off|volume <0..1>|bass <0..1>|sub <32..68>|filter <Hz>|motion <0..1>');
        return;
    }
    if (cmd === 'camera') {
        if ((args[0] || '').toLowerCase() === 'reset')
            resetCamera();
        else
            log('Usage: camera reset');
        return;
    }
    if (cmd === 'present' || cmd === 'presentation') {
        const sub = (args[0] || 'toggle').toLowerCase();
        setPresentationMode(sub === 'on' ? true : sub === 'off' ? false : !presentationEnabled(), true);
        return;
    }
    if (cmd === 'render' || cmd === 'mode') {
        const m = (args[0] || 'normal').toUpperCase();
        if (m === 'ADAPTIVE') {
            const v = (args[1] || 'toggle').toLowerCase();
            adaptiveQualityEnabled = v === 'on' ? true : v === 'off' ? false : !adaptiveQualityEnabled;
            if (adaptiveQualityEnabled)
                adaptiveRenderScale = Math.max(adaptiveRenderScale, .72);
            log('Adaptive quality ' + (adaptiveQualityEnabled ? 'ON' : 'OFF') + ' · scale ' + adaptiveRenderScale.toFixed(2) + 'x');
            requestRender();
        }
        else if (renderModes.includes(m))
            setRenderMode(m);
        else
            log('Usage: render normal|crt|ascii|contour · render adaptive on|off');
        return;
    }
    if (cmd === 'reset') {
        const target = (args[0] || '').toLowerCase();
        if (target === 'fractal') {
            registerManualControlActivity();
            Object.assign(state, { iterations: defaults.iterations, bailout: defaults.bailout, slice: defaults.slice, cx: defaults.cx, cy: defaults.cy, cz: defaults.cz, cw: defaults.cw });
            updateAll();
            log('Fractal parameters reset.');
        }
        else if (target === 'audio') {
            for (const id of ['volume', 'bassMix', 'bassHz', 'filterHz', 'modDepth', 'beatZoomAmount'])
                state[id] = defaults[id];
            updateAll();
            log('Audio settings reset.');
        }
        else
            resetCamera();
        return;
    }
    if (cmd === 'scene') {
        const sub = (args[0] || 'next').toLowerCase();
        if (sub === 'next') {
            if (!audioReactiveEnabled) {
                audioReactiveEnabled = true;
                audioMotionBase = captureSceneState();
            }
            if (!sceneDirector.active)
                startSceneDirector();
            else
                advanceAudioScene(performance.now(), false);
            ensureAnimation();
        }
        else if (sub === 'list') {
            log(proceduralMode ? 'Procedural director ON: fresh parameter targets, session history avoids revisiting prior scenes.' : 'Curated scenes: ' + audioScenes.map(x => x.name).join(' / '));
        }
        else
            log('Usage: scene next|list');
        return;
    }
    if (cmd === 'theme' || cmd === 'palette') {
        const sub = args.slice(0).join(' ').toLowerCase();
        if (!sub || sub === 'next') {
            nextColorTheme();
        }
        else if (sub === 'list') {
            log('Palettes: ' + colorThemes.map(x => x.name).join(' / '));
        }
        else {
            const name = args.join(' ').toLowerCase(), idx = colorThemes.findIndex(x => x.name.toLowerCase() === name || x.name.toLowerCase().replace(/\s+/g, '-') === name);
            if (idx >= 0)
                setColorTheme(idx);
            else
                log('Unknown palette. Use theme list or theme next.');
        }
        return;
    }
    if (cmd === 'preset') {
        applyPreset();
        return;
    }
    if (cmd === 'export') {
        exportStereoPNG();
        return;
    }
    if (cmd === 'auto') {
        toggleAuto();
        return;
    }
    if (cmd === 'colors' || cmd === 'color') {
        toggleColors();
        return;
    }
    if (cmd === 'mouse') {
        mouseOrbit = (args[0] || 'toggle') === 'on' ? true : (args[0] || 'toggle') === 'off' ? false : !mouseOrbit;
        renderPage();
        log('Mouse orbit ' + (mouseOrbit ? 'enabled.' : 'disabled.'));
        return;
    }
    if (cmd === 'reactive') {
        setAudioReactive((args[0] || 'toggle') === 'on' ? true : (args[0] || 'toggle') === 'off' ? false : !audioReactiveEnabled);
        return;
    }
    if (cmd === 'procedural' || cmd === 'proc') {
        const mode = (args[0] || 'toggle').toLowerCase();
        setProceduralMode(mode === 'on' ? true : mode === 'off' ? false : !proceduralMode);
        return;
    }
    if (cmd === 'music' && (args[0] || '').toLowerCase() === 'stop') {
        disposeAudioInput();
        log('External music input stopped. Local synth state was not changed.');
        return;
    }
    log('Unknown command. Type help.');
}
function runAction(action, e) {
    if (['panLeft', 'panRight', 'panUp', 'panDown', 'yawLeft', 'yawRight', 'pitchUp', 'pitchDown', 'zoomIn', 'zoomOut'].includes(action))
        registerManualControlActivity();
    const step = e && e.shiftKey ? .55 : .18;
    if (action === 'panLeft')
        panX = clamp(panX - step, -4, 4);
    else if (action === 'panRight')
        panX = clamp(panX + step, -4, 4);
    else if (action === 'panUp')
        panY = clamp(panY + step, -4, 4);
    else if (action === 'panDown')
        panY = clamp(panY - step, -4, 4);
    else if (action === 'yawLeft')
        state.yaw = clamp(state.yaw - 2, -180, 180);
    else if (action === 'yawRight')
        state.yaw = clamp(state.yaw + 2, -180, 180);
    else if (action === 'pitchUp')
        state.pitch = clamp(state.pitch + 2, -85, 85);
    else if (action === 'pitchDown')
        state.pitch = clamp(state.pitch - 2, -85, 85);
    else if (action === 'zoomIn')
        state.zoom = clamp(state.zoom - .15, 2.2, 9);
    else if (action === 'zoomOut')
        state.zoom = clamp(state.zoom + .15, 2.2, 9);
    else if (action === 'paramPrev') {
        changeSelection(-1);
        return;
    }
    else if (action === 'paramNext') {
        changeSelection(1);
        return;
    }
    else if (action === 'paramDec') {
        changeSelected(-1, e && e.shiftKey ? 5 : 1);
        return;
    }
    else if (action === 'paramInc') {
        changeSelected(1, e && e.shiftKey ? 5 : 1);
        return;
    }
    else if (action === 'stereoToggle') {
        toggleStereo();
        return;
    }
    else if (action === 'stereoSwap') {
        toggleEyeOrder();
        return;
    }
    else if (action === 'colorToggle') {
        toggleColors();
        return;
    }
    else if (action === 'autoToggle') {
        toggleAuto();
        return;
    }
    else if (action === 'audioToggle') {
        toggleAudio();
        return;
    }
    else if (action === 'mouseToggle') {
        mouseOrbit = !mouseOrbit;
        renderPage();
        log('Mouse orbit ' + (mouseOrbit ? 'enabled.' : 'disabled.'));
        return;
    }
    if (audioReactiveEnabled && audioMotionBase) {
        audioMotionBase.yaw = state.yaw;
        audioMotionBase.pitch = state.pitch;
        audioMotionBase.zoom = state.zoom;
    }
    if (page === 'audio')
        refreshParameterRows();
    else
        renderPage();
    updateStatus();
    if (audioGraph)
        syncAudio();
    if (colorEnabled || autoRunning || audioReactiveEnabled)
        ensureAnimation();
    else
        requestRender();
}
let presentationNativeActive = false;
function presentationEnabled() { return document.documentElement.classList.contains('presentation-mode'); }
function updatePresentationButton() { const b = $('presentationToggle'); if (!b)
    return; const active = presentationEnabled(); b.innerHTML = active ? 'EXIT PRESENT <b>[P]</b>' : 'PRESENT <b>[P]</b>'; b.setAttribute('aria-label', active ? 'Exit presentation mode' : 'Enter presentation mode'); b.title = active ? 'Exit presentation mode · P / Esc' : 'Presentation mode · P'; }
function setPresentationMode(active, requestNative = true) {
    const root = document.documentElement;
    // Save the current arrangement against its own viewport mode before changing geometry.
    saveHudLayout(hudLayoutMode());
    if (active) {
        root.classList.add('presentation-mode');
        updatePresentationButton();
        if (requestNative && !document.fullscreenElement && root.requestFullscreen) {
            try {
                const req = root.requestFullscreen();
                if (req && typeof req.then === 'function')
                    req.then(() => { presentationNativeActive = true; requestAnimationFrame(() => restoreHudLayout('presentation')); }).catch(err => { console.warn('Fullscreen API unavailable; using presentation layout:', err); });
            }
            catch (err) {
                console.warn('Fullscreen API unavailable; using presentation layout:', err);
            }
        }
        log('Presentation mode ON · visual HUD retained, workstation panels hidden.');
    }
    else {
        root.classList.remove('presentation-mode');
        updatePresentationButton();
        if (document.fullscreenElement && document.exitFullscreen) {
            try {
                const req = document.exitFullscreen();
                if (req && typeof req.catch === 'function')
                    req.catch(() => { });
            }
            catch { }
        }
        presentationNativeActive = false;
        log('Presentation mode OFF · workstation restored.');
    }
    const targetMode = active ? 'presentation' : 'regular';
    // Wait for CSS mode changes and native fullscreen sizing, then restore that mode's saved layout.
    requestAnimationFrame(() => requestAnimationFrame(() => {
        restoreHudLayout(targetMode);
        applyHudVisibility(targetMode);
        sliceDirty = true;
        updateStatus();
        requestRender(1);
        if (colorEnabled || autoRunning || inertiaActive || hasLiveAudioSource())
            ensureAnimation();
    }));
}
function togglePresentationMode() { setPresentationMode(!presentationEnabled(), true); }
$('presentationToggle').addEventListener('click', togglePresentationMode);
$('presentationToggle').addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    togglePresentationMode();
} });
document.addEventListener('fullscreenchange', () => {
    if (document.fullscreenElement) {
        presentationNativeActive = true;
        requestAnimationFrame(() => restoreHudLayout('presentation'));
    }
    else if (presentationNativeActive && presentationEnabled()) {
        presentationNativeActive = false;
        setPresentationMode(false, false);
    }
});
function onKeyDown(e) {
    if (bindCapture) {
        e.preventDefault();
        e.stopPropagation();
        if (e.code === 'Escape') {
            bindCapture = null;
            renderPage();
            log('Key capture cancelled.');
        }
        else if (e.code !== 'Enter' && e.code !== 'Tab')
            setBinding(bindCapture, e.code);
        return;
    }
    if (document.activeElement === $('command')) {
        if (e.key === 'Escape') {
            e.preventDefault();
            $('command').blur();
            $('command').value = '';
            log('Terminal focus released.');
        }
        else if (e.key === 'Enter') {
            e.preventDefault();
            const v = $('command').value;
            $('command').value = '';
            $('command').blur();
            executeCommand(v);
        }
        return;
    }
    const typingTarget = e.target && e.target.closest && e.target.closest('input,textarea,select,[contenteditable="true"]');
    if (!typingTarget && !e.ctrlKey && !e.altKey && !e.metaKey && e.code === 'KeyP') {
        e.preventDefault();
        togglePresentationMode();
        return;
    }
    if (!typingTarget && e.key === 'Escape' && presentationEnabled() && !document.fullscreenElement) {
        e.preventDefault();
        setPresentationMode(false, false);
        return;
    }
    if (!typingTarget && !e.ctrlKey && !e.altKey && !e.metaKey) {
        const topDigit = e.code.match(/^Digit([1-7])$/) && /^[1-6]$/.test(e.key); // AZERTY top row needs Shift to type digits.
        const numpadDigit = e.code.match(/^Numpad([1-6])$/);
        const digit = topDigit ? Number(e.key) : (numpadDigit ? Number(numpadDigit[1]) : 0);
        if (digit) {
            e.preventDefault();
            setPage(pageNames[digit - 1]);
            return;
        }
    }
    if (!typingTarget && !e.ctrlKey && !e.altKey && !e.metaKey && e.code === 'KeyM') {
        e.preventDefault();
        cycleRenderMode();
        return;
    }
    if (e.code === 'Tab') {
        e.preventDefault();
        setPage(pageNames[(pageNames.indexOf(page) + 1) % pageNames.length]);
        return;
    }
    if ((e.code === 'Backquote' || e.code === 'Slash') && !e.shiftKey) {
        e.preventDefault();
        $('command').focus();
        return;
    }
    if (e.code === 'Escape') {
        if (autoRunning) {
            idleAutoEnabled = false;
            persistIdleAutoPreference();
            clearTimeout(idleAutoTimer);
            stopAuto();
            log('Idle auto-resume disabled.');
        }
        return;
    }
    if (page === 'input' && e.code === 'Enter') {
        e.preventDefault();
        const actions = Object.keys(actionLabels);
        bindCapture = actions[bindIndex];
        renderPage();
        log('Press a new key for ' + actionLabels[bindCapture] + '.');
        return;
    }
    if (page === 'input' && (e.code === 'ArrowUp' || e.code === 'ArrowDown')) {
        e.preventDefault();
        const n = Object.keys(actionLabels).length;
        bindIndex = (bindIndex + (e.code === 'ArrowUp' ? -1 : 1) + n) % n;
        renderPage();
        return;
    }
    let action = null;
    for (const [a, code] of Object.entries(bindings)) {
        if (code === e.code) {
            action = a;
            break;
        }
    }
    if (action) {
        e.preventDefault();
        runAction(action, e);
        return;
    }
}
window.addEventListener('keydown', onKeyDown);
document.querySelectorAll('.tab').forEach(t => { t.addEventListener('click', () => setPage(t.dataset.page)); t.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    setPage(t.dataset.page);
} }); });
function cycleRenderMode() { setRenderMode(renderModes[(renderModes.indexOf(renderMode) + 1) % renderModes.length]); }
$('renderModeHud').addEventListener('click', cycleRenderMode);
$('renderModeHud').addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    cycleRenderMode();
} });
$('page').addEventListener('change', e => { if (e.target.id === 'randomScenePalettes') {
    randomScenePalettes = !!e.target.checked;
    try {
        localStorage.setItem('qjos.randomScenePalettes', String(randomScenePalettes));
    }
    catch { }
    log('Random palette on scene ' + (randomScenePalettes ? 'enabled.' : 'disabled.'));
}
else if (e.target.id === 'audioFile' && e.target.files?.[0]) {
    const file = e.target.files[0];
    e.target.value = '';
    loadAudioFile(file);
}
else if (e.target.id === 'renderModeSelect') {
    setRenderMode(e.target.value);
} });
$('page').addEventListener('click', e => { if (e.target.id === 'captureTabAudio') {
    captureTabAudio();
}
else if (e.target.id === 'reactiveToggle') {
    setAudioReactive(!audioReactiveEnabled);
}
else if (e.target.id === 'nextAudioScene') {
    if (!audioReactiveEnabled) {
        audioReactiveEnabled = true;
        audioMotionBase = captureSceneState();
    }
    if (!sceneDirector.active)
        startSceneDirector();
    else
        advanceAudioScene(performance.now(), false);
    ensureAnimation();
    refreshAudioPanel();
}
else if (e.target.id === 'procModeToggle') {
    setProceduralMode(!proceduralMode);
}
else if (e.target.id === 'stopInput') {
    disposeAudioInput();
    log('External audio input stopped.');
} });
$('page').addEventListener('input', e => { if (e.target.id === 'motionAmount') {
    state.motionAmount = clamp(Number(e.target.value) || 0, 0, 2);
    const out = $('motionAmountRead');
    if (out)
        out.textContent = state.motionAmount.toFixed(2) + 'x';
    if (audioReactiveEnabled)
        ensureAnimation();
} });
function setParamFromPointer(id, clientX, rect) { const spec = specs.find(x => x.id === id); if (!spec)
    return; const ratio = clamp((clientX - rect.left) / rect.width, 0, 1); const raw = spec.min + ratio * (spec.max - spec.min); const snapped = spec.min + Math.round((raw - spec.min) / spec.step) * spec.step; selected = specs.indexOf(spec); setParam(id, snapped); }
$('page').addEventListener('pointerdown', e => { const row = e.target.closest('.paramRow[data-param]'); if (!row)
    return; e.preventDefault(); const rect = row.getBoundingClientRect(); paramDrag = { id: row.dataset.param, rect }; setParamFromPointer(paramDrag.id, e.clientX, rect); });
window.addEventListener('pointermove', e => { if (paramDrag)
    setParamFromPointer(paramDrag.id, e.clientX, paramDrag.rect); });
window.addEventListener('pointerup', () => { if (paramDrag) {
    paramDrag = null;
    renderPage();
    if (colorEnabled || autoRunning || audioReactiveEnabled)
        ensureAnimation();
    else
        requestRender(1);
} });
$('page').addEventListener('keydown', e => { const row = e.target.closest('.paramRow[data-param]'); if (!row)
    return; const spec = specs.find(x => x.id === row.dataset.param); if (!spec)
    return; if (['ArrowLeft', 'ArrowDown', 'ArrowRight', 'ArrowUp'].includes(e.key)) {
    e.preventDefault();
    selected = specs.indexOf(spec);
    setParam(spec.id, state[spec.id] + spec.step * ((e.key === 'ArrowRight' || e.key === 'ArrowUp') ? 1 : -1) * (e.shiftKey ? 10 : 1));
} });
// Mouse orbit is enabled by default; hold Shift while dragging for slower, more precise orbit.
canvas.addEventListener('pointerdown', e => { if (!mouseOrbit)
    return; registerManualControlActivity(); dragging = true; interacting = true; inertiaActive = false; orbitVelocityYaw = orbitVelocityPitch = 0; lastX = e.clientX; lastY = e.clientY; lastPointerTime = performance.now(); canvas.setPointerCapture(e.pointerId); });
function endDrag() { if (!dragging)
    return; dragging = false; interacting = false; lastInertiaFrame = performance.now(); inertiaActive = Math.hypot(orbitVelocityYaw, orbitVelocityPitch) > 12; if (inertiaActive)
    ensureAnimation();
else if (colorEnabled || autoRunning || audioReactiveEnabled)
    ensureAnimation();
else
    requestRender(1); }
canvas.addEventListener('pointerup', endDrag);
canvas.addEventListener('pointercancel', endDrag);
canvas.addEventListener('lostpointercapture', endDrag);
canvas.addEventListener('pointermove', e => { if (!dragging || !mouseOrbit)
    return; const now = performance.now(), dt = clamp((now - lastPointerTime) / 1000, .008, .08), s = e.shiftKey ? .14 : .28, dx = e.clientX - lastX, dy = e.clientY - lastY, dyaw = dx * s, dpitch = -dy * s; applyOrbitDelta(dyaw, dpitch); const targetYaw = clamp(dyaw / dt, -260, 260), targetPitch = clamp(dpitch / dt, -190, 190); orbitVelocityYaw = lerp(orbitVelocityYaw, targetYaw, .50); orbitVelocityPitch = lerp(orbitVelocityPitch, targetPitch, .50); lastPointerTime = now; lastX = e.clientX; lastY = e.clientY; refreshParameterRows(); if (audioGraph)
    syncAudio(); if (colorEnabled || autoRunning || audioReactiveEnabled || hasLiveAudioSource())
    ensureAnimation();
else
    requestRender(.72); });
canvas.addEventListener('wheel', e => { e.preventDefault(); registerManualControlActivity(); inertiaActive = false; orbitVelocityYaw = orbitVelocityPitch = 0; const dz = Math.sign(e.deltaY) * .18; state.zoom = clamp(state.zoom + dz, 2.2, 9); if (audioReactiveEnabled && audioMotionBase)
    audioMotionBase.zoom = state.zoom; if (audioReactiveEnabled && sceneDirector.active && sceneDirector.from && sceneDirector.to) {
    sceneDirector.from.zoom = clamp(sceneDirector.from.zoom + dz, 2.2, 9);
    sceneDirector.to.zoom = clamp(sceneDirector.to.zoom + dz, 2.2, 9);
} if (page === 'audio')
    refreshParameterRows();
else
    renderPage(); if (colorEnabled || autoRunning || audioReactiveEnabled)
    ensureAnimation();
else
    requestRender(); }, { passive: false });
window.addEventListener('resize', () => { if (colorEnabled || autoRunning || inertiaActive || hasLiveAudioSource())
    ensureAnimation();
else
    requestRender(); });
if ('ResizeObserver' in window)
    new ResizeObserver(() => { if (colorEnabled || autoRunning || inertiaActive || hasLiveAudioSource())
        ensureAnimation();
    else
        requestRender(); }).observe(stage);
document.addEventListener('visibilitychange', () => { if (!document.hidden) {
    lastManualControlAt = performance.now();
    scheduleIdleAutoResume();
    sliceDirty = true;
    if (colorEnabled || autoRunning || inertiaActive || hasLiveAudioSource())
        ensureAnimation();
    else
        requestRender();
}
else {
    clearTimeout(idleAutoTimer);
    idleAutoTimer = 0;
} });
// Resizable viewport/settings split: drag the narrow divider. Width persists locally.
const workspace = $('workspace'), splitter = $('workspaceSplitter');
let splitDrag = false;
try {
    const savedWidth = Number(localStorage.getItem('qjos.panelWidth'));
    if (Number.isFinite(savedWidth) && savedWidth >= 220)
        workspace.style.setProperty('--panel-width', Math.round(savedWidth) + 'px');
}
catch { }
function setPanelWidth(clientX) { const r = workspace.getBoundingClientRect(); const maxPanel = Math.max(220, Math.min(620, r.width - 307, innerWidth * .58)); const width = clamp(r.right - clientX, 220, maxPanel); workspace.style.setProperty('--panel-width', Math.round(width) + 'px'); try {
    localStorage.setItem('qjos.panelWidth', String(Math.round(width)));
}
catch { } }
splitter.addEventListener('pointerdown', e => { splitDrag = true; splitter.classList.add('dragging'); splitter.setPointerCapture(e.pointerId); e.preventDefault(); });
splitter.addEventListener('pointermove', e => { if (splitDrag)
    setPanelWidth(e.clientX); });
function endSplitDrag() { splitDrag = false; splitter.classList.remove('dragging'); }
splitter.addEventListener('pointerup', endSplitDrag);
splitter.addEventListener('pointercancel', endSplitDrag);
splitter.addEventListener('keydown', e => { if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
    e.preventDefault();
    e.stopPropagation();
    const w = parseFloat(getComputedStyle(workspace).getPropertyValue('--panel-width')) || 352;
    const maxPanel = Math.max(220, Math.min(620, workspace.clientWidth - 307, innerWidth * .58));
    const next = clamp(w + (e.key === 'ArrowLeft' ? -16 : 16), 220, maxPanel);
    workspace.style.setProperty('--panel-width', next + 'px');
    try {
        localStorage.setItem('qjos.panelWidth', String(next));
    }
    catch { }
} });
// Slice viewport is larger by default and its backing resolution follows its resized dimensions.
const sliceFrame = $('sliceFrame');
try {
    const sw = Number(localStorage.getItem('qjos.sliceWidth')), sh = Number(localStorage.getItem('qjos.sliceHeight'));
    if (sw > 0)
        sliceFrame.style.width = clamp(sw, 210, Math.max(210, Math.round(innerWidth * .58))) + 'px';
    if (sh > 0)
        sliceFrame.style.height = clamp(sh, 145, Math.max(145, Math.round(innerHeight * .52))) + 'px';
}
catch { }
if ('ResizeObserver' in window) {
    new ResizeObserver(() => { const r = sliceCanvas.getBoundingClientRect(), d = Math.min(devicePixelRatio || 1, 1.35), w = Math.max(160, Math.round(r.width * d)), h = Math.max(90, Math.round(r.height * d)); if (w !== sliceCanvas.width || h !== sliceCanvas.height) {
        sliceCanvas.width = w;
        sliceCanvas.height = h;
        sliceDirty = true;
        if (!colorEnabled && !autoRunning && !audioReactiveEnabled)
            renderSlicePreview();
    } try {
        localStorage.setItem('qjos.sliceWidth', String(Math.round(sliceFrame.getBoundingClientRect().width)));
        localStorage.setItem('qjos.sliceHeight', String(Math.round(sliceFrame.getBoundingClientRect().height)));
    }
    catch { } }).observe(sliceFrame);
    // The orthogonal slice used to stay at 190×112 and be stretched by CSS; match its panel like the x-y slice.
    const orthCanvas = $('sliceOrth2d'), orthFrame = $('sliceOrthFrame');
    if (orthCanvas && orthFrame)
        new ResizeObserver(() => { const r = orthCanvas.getBoundingClientRect(), d = Math.min(devicePixelRatio || 1, 1.35), w = Math.max(120, Math.round(r.width * d)), h = Math.max(70, Math.round(r.height * d)); if (w !== orthCanvas.width || h !== orthCanvas.height) {
            orthCanvas.width = w;
            orthCanvas.height = h;
            sliceDirty = true;
            if (!colorEnabled && !autoRunning && !audioReactiveEnabled)
                renderSlicePreview();
        } }).observe(orthFrame);
}
// Draggable presentation windows (drag their title bars; resize from the lower-right corner).
// Phones start with only the palette switcher over the view; the rest can be switched on in the HUD settings.
const MOBILE_HUD_DEFAULTS = { mathHud: false, sliceFrame: false, sliceOrthFrame: false, miniParams: false, formulaHud: false, perfHud: false, nowPlaying: false, musicVizPanel: false };
const hudWindowIds = ['paletteHud', 'mathHud', 'sliceFrame', 'sliceOrthFrame', 'miniParams', 'formulaHud', 'perfHud', 'nowPlaying', 'musicVizPanel'];
const hudPanelCatalog = [
    { id: 'paletteHud', label: 'FRACTAL PALETTE', description: 'Global manual colour theme selector' },
    { id: 'mathHud', label: 'ORBITAL SIGNATURE', description: 'Quaternion norm, bailout and orbit values' },
    { id: 'sliceFrame', label: 'MAIN 2D SLICE', description: 'XY complex cross-section and independent W slider' },
    { id: 'sliceOrthFrame', label: 'ORTHOGONAL SLICE', description: 'Perpendicular XZ cross-section' },
    { id: 'miniParams', label: 'PARAMETER VECTOR', description: 'Compact Cx / Cy / Cz / Cw editors' },
    { id: 'formulaHud', label: 'LIVE FORMULA', description: 'Current quaternion equation and dancing parameters' },
    { id: 'perfHud', label: 'PERFORMANCE', description: 'FPS, frame time, GPU timer and render scale' },
    { id: 'nowPlaying', label: 'NOW PLAYING', description: 'Track title, artist and playback progress' },
    { id: 'musicVizPanel', label: 'LIVE SPECTRUM', description: 'Audio signal visualization and mode cycle' }
];
const hudMinimumSizes = {
    paletteHud: { w: 190, h: 76 },
    mathHud: { w: 205, h: 126 },
    sliceFrame: { w: 210, h: 145 },
    sliceOrthFrame: { w: 175, h: 115 },
    miniParams: { w: 185, h: 100 },
    formulaHud: { w: 260, h: 114 },
    perfHud: { w: 152, h: 56 },
    nowPlaying: { w: 205, h: 90 },
    musicVizPanel: { w: 212, h: 84 },
};
let hudEditMode = 'regular';
function hudLayoutMode() { return presentationEnabled() ? 'presentation' : 'regular'; }
function hudLayoutKey(mode) { return 'qjos.hudLayout.' + mode; }
function hudVisibilityKey(mode) { return 'qjos.hudVisibility.' + mode; }
function readHudVisibility(mode = hudLayoutMode()) {
    try {
        const parsed = JSON.parse(localStorage.getItem(hudVisibilityKey(mode)) || '{}');
        const saved = parsed && typeof parsed === 'object' ? parsed : {};
        // On a phone the floating panels would cover the whole view: start with them hidden. Any panel the user
        // switched on or off in the HUD settings keeps that choice.
        return IS_MOBILE && mode === 'regular' ? { ...MOBILE_HUD_DEFAULTS, ...saved } : saved;
    }
    catch {
        return {};
    }
}
function isHudVisible(id, mode = hudLayoutMode()) { return readHudVisibility(mode)[id] !== false; }
function applyHudVisibility(mode = hudLayoutMode()) {
    const settings = readHudVisibility(mode);
    for (const id of hudWindowIds) {
        const el = $(id);
        if (!el)
            continue;
        const hidden = settings[id] === false;
        el.dataset.hudHidden = hidden ? 'true' : 'false';
        el.setAttribute('aria-hidden', hidden ? 'true' : 'false');
    }
}
function setHudVisibility(id, visible, mode = hudEditMode || hudLayoutMode()) {
    if (!hudWindowIds.includes(id))
        return;
    const settings = readHudVisibility(mode);
    settings[id] = !!visible;
    try {
        localStorage.setItem(hudVisibilityKey(mode), JSON.stringify(settings));
    }
    catch { }
    if (mode === hudLayoutMode())
        applyHudVisibility(mode);
}
function resetHudLayout(mode = hudEditMode || hudLayoutMode(), both = false) {
    const modes = both ? ['regular', 'presentation'] : [mode];
    for (const m of modes) {
        try {
            localStorage.removeItem(hudLayoutKey(m));
            localStorage.removeItem(hudVisibilityKey(m));
        }
        catch { }
    }
    const active = hudLayoutMode();
    if (modes.includes(active)) {
        restoreHudLayout(active);
        applyHudVisibility(active);
        requestAnimationFrame(() => saveHudLayout(active));
    }
    if (page === 'hud')
        renderPage();
    log(both ? 'HUD layouts reset for Regular and Presentation modes.' : `HUD layout reset to defaults for ${mode.toUpperCase()}.`);
}
let hudLayoutSuppressSaveUntil = 0;
function saveHudLayout(mode = hudLayoutMode()) {
    // Ignore geometry changes caused by browser fullscreen / viewport reflow.
    if (performance.now() < hudLayoutSuppressSaveUntil)
        return;
    const sr = stage.getBoundingClientRect();
    if (!sr.width || !sr.height)
        return;
    let layout = {};
    try {
        layout = JSON.parse(localStorage.getItem(hudLayoutKey(mode)) || '{}') || {};
    }
    catch { }
    layout.__version = 3; // v3 stores edge anchors + pixel dimensions (stable across browser fullscreen).
    for (const id of hudWindowIds) {
        const el = $(id);
        if (!el)
            continue;
        const cs = getComputedStyle(el);
        if (cs.display === 'none' || cs.visibility === 'hidden')
            continue;
        const r = el.getBoundingClientRect();
        if (r.width < 2 || r.height < 2)
            continue;
        const w = Math.round(r.width), h = Math.round(r.height);
        const left = clamp(Math.round(r.left - sr.left), 0, Math.max(0, Math.round(sr.width) - w));
        const top = clamp(Math.round(r.top - sr.top), 0, Math.max(0, Math.round(sr.height) - h));
        const right = Math.max(0, Math.round(sr.width) - left - w);
        const bottom = Math.max(0, Math.round(sr.height) - top - h);
        // Save the nearest edge, not a viewport-relative top-left pixel. A bottom-anchored
        // window therefore stays bottom-anchored when the browser enters/exits fullscreen.
        const anchorX = left <= right ? 'left' : 'right';
        const anchorY = top <= bottom ? 'top' : 'bottom';
        layout[id] = {
            anchorX, anchorY,
            x: anchorX === 'left' ? left : right,
            y: anchorY === 'top' ? top : bottom,
            w, h
        };
    }
    try {
        localStorage.setItem(hudLayoutKey(mode), JSON.stringify(layout));
    }
    catch { }
}
function restoreHudLayout(mode = hudLayoutMode()) {
    let layout = {};
    try {
        layout = JSON.parse(localStorage.getItem(hudLayoutKey(mode)) || '{}') || {};
    }
    catch { }
    const sr = stage.getBoundingClientRect();
    if (!sr.width || !sr.height)
        return;
    const version = Number(layout.__version) || 1;
    const upgradedLayout = { __version: 3 };
    // Suppress ResizeObserver persistence while the browser is changing viewport dimensions.
    hudLayoutSuppressSaveUntil = performance.now() + 850;
    for (const id of hudWindowIds) {
        const el = $(id);
        if (!el)
            continue;
        // Remove the previous mode's inline geometry so the target mode's CSS defaults can apply.
        el.style.left = '';
        el.style.top = '';
        el.style.right = '';
        el.style.bottom = '';
        el.style.width = '';
        el.style.height = '';
        const v = layout[id];
        if (!v || ![v.x, v.y, v.w, v.h].every(Number.isFinite))
            continue;
        const legacy = version < 2;
        const anchored = version >= 3 && ['left', 'right'].includes(v.anchorX) && ['top', 'bottom'].includes(v.anchorY);
        const minimum = hudMinimumSizes[id] || { w: 150, h: 80 };
        let w = Math.max(minimum.w, legacy ? v.w * sr.width : v.w);
        let h = Math.max(minimum.h, legacy ? v.h * sr.height : v.h);
        // Respect content minimums even when the viewport is temporarily smaller.
        w = Math.min(w, Math.max(minimum.w, sr.width - 8));
        h = Math.min(h, Math.max(minimum.h, sr.height - 8));
        let rawX, rawY;
        if (anchored) {
            rawX = v.anchorX === 'right' ? sr.width - w - v.x : v.x;
            rawY = v.anchorY === 'bottom' ? sr.height - h - v.y : v.y;
        }
        else {
            // v1 was normalized; v2 used absolute pixels. Both migrate to nearest-edge anchors.
            rawX = legacy ? v.x * sr.width : v.x;
            rawY = legacy ? v.y * sr.height : v.y;
        }
        const x = clamp(rawX, 0, Math.max(0, sr.width - w));
        const y = clamp(rawY, 0, Math.max(0, sr.height - h));
        const right = Math.max(0, sr.width - x - w), bottom = Math.max(0, sr.height - y - h);
        const anchorX = anchored ? v.anchorX : (x <= right ? 'left' : 'right');
        const anchorY = anchored ? v.anchorY : (y <= bottom ? 'top' : 'bottom');
        el.style.left = Math.round(x) + 'px';
        el.style.top = Math.round(y) + 'px';
        el.style.right = 'auto';
        el.style.bottom = 'auto';
        el.style.width = Math.round(w) + 'px';
        el.style.height = Math.round(h) + 'px';
        upgradedLayout[id] = {
            anchorX, anchorY,
            x: Math.round(anchorX === 'left' ? x : right),
            y: Math.round(anchorY === 'top' ? y : bottom),
            w: Math.round(w), h: Math.round(h)
        };
    }
    applyHudVisibility(mode);
    // Upgrade both v1 and v2 layouts, and normalize any legacy edge cases exactly once.
    if (version < 3) {
        try {
            localStorage.setItem(hudLayoutKey(mode), JSON.stringify(upgradedLayout));
        }
        catch { }
    }
}
function makeHudWindowDraggable(el, handle) {
    if (!el || !handle)
        return;
    let drag = null;
    handle.addEventListener('pointerdown', e => {
        if (e.target.closest('input,button,select'))
            return;
        const sr = stage.getBoundingClientRect(), r = el.getBoundingClientRect();
        drag = { x: e.clientX, y: e.clientY, left: r.left - sr.left, top: r.top - sr.top };
        try {
            handle.setPointerCapture(e.pointerId);
        }
        catch { }
        e.preventDefault();
    });
    handle.addEventListener('pointermove', e => {
        if (!drag)
            return;
        el.style.left = clamp(drag.left + e.clientX - drag.x, 0, Math.max(0, stage.clientWidth - el.offsetWidth)) + 'px';
        el.style.top = clamp(drag.top + e.clientY - drag.y, 0, Math.max(0, stage.clientHeight - el.offsetHeight)) + 'px';
        el.style.right = 'auto';
        el.style.bottom = 'auto';
    });
    const stop = () => { if (drag) {
        scheduleHudLayoutSave(0);
        drag = null;
    } };
    handle.addEventListener('pointerup', stop);
    handle.addEventListener('pointercancel', stop);
}
let hudResizeSaveTimer = 0;
function scheduleHudLayoutSave(delay = 220) {
    clearTimeout(hudResizeSaveTimer);
    hudResizeSaveTimer = setTimeout(() => {
        const wait = hudLayoutSuppressSaveUntil - performance.now();
        if (wait > 0) {
            scheduleHudLayoutSave(Math.min(wait + 35, 950));
            return;
        }
        saveHudLayout();
    }, Math.max(0, delay));
}
function installHudLayoutPersistence() {
    // First-run migration: preserve the user's former single-layout qjos.hud.* positions as regular view.
    let hasRegular = false;
    try {
        hasRegular = !!localStorage.getItem(hudLayoutKey('regular'));
    }
    catch { }
    if (!hasRegular) {
        let migrated = false;
        for (const id of hudWindowIds) {
            const el = $(id);
            if (!el)
                continue;
            try {
                const old = JSON.parse(localStorage.getItem('qjos.hud.' + id) || 'null');
                if (old) {
                    for (const k of ['left', 'top', 'right', 'bottom', 'width', 'height'])
                        if (typeof old[k] === 'string' && old[k])
                            el.style[k] = old[k];
                    migrated = true;
                }
            }
            catch { }
        }
        saveHudLayout('regular');
    }
    restoreHudLayout('regular');
    applyHudVisibility('regular');
    if ('ResizeObserver' in window) {
        const observer = new ResizeObserver(() => {
            scheduleHudLayoutSave(220);
        });
        hudWindowIds.forEach(id => { const el = $(id); if (el)
            observer.observe(el); });
    }
    let hudViewportRestoreTimer = 0;
    window.addEventListener('resize', () => {
        clearTimeout(hudViewportRestoreTimer);
        hudLayoutSuppressSaveUntil = performance.now() + 850;
        hudViewportRestoreTimer = setTimeout(() => {
            requestAnimationFrame(() => requestAnimationFrame(() => restoreHudLayout(hudLayoutMode())));
        }, 90);
    });
}
[['paletteHud', '.floatHead'], ['mathHud', '.floatHead'], ['sliceFrame', '.floatHead'], ['sliceOrthFrame', '.floatHead'], ['miniParams', '.floatHead'], ['formulaHud', '.formulaTitle'], ['perfHud', '.perfLine:first-child'], ['nowPlaying', '.np-kicker'], ['musicVizPanel', '.musicVizHead']].forEach(([id, sel]) => { const el = $(id); makeHudWindowDraggable(el, el?.querySelector(sel)); });
installHudLayoutPersistence();
updatePaletteHud();
$('palettePrev')?.addEventListener('click', () => setColorTheme(colorThemeIndex - 1));
$('paletteNext')?.addEventListener('click', () => setColorTheme(colorThemeIndex + 1));
$('paletteSelect')?.addEventListener('change', e => setColorTheme(Number(e.target.value)));
$('musicVizCycle')?.addEventListener('click', e => { e.stopPropagation(); cycleMusicVizStyle(); });
$('sliceOffset')?.addEventListener('input', e => {
    slice2dOffset = clamp(Number(e.target.value), -1.5, 1.5);
    try {
        localStorage.setItem('qjos.slice2dOffset', String(slice2dOffset));
    }
    catch { }
    sliceDirty = true;
    updateMathHud();
    renderSlicePreviewThrottled();
});
for (const k of ['cx', 'cy', 'cz', 'cw'])
    $('mini' + k[0].toUpperCase() + k.slice(1))?.addEventListener('input', e => setParam(k, Number(e.target.value)));
$('page').addEventListener('change', e => {
    if (e.target.id === 'hudProfileSelect') {
        hudEditMode = e.target.value === 'presentation' ? 'presentation' : 'regular';
        renderPage();
        return;
    }
    if (e.target.matches('[data-hud-toggle]')) {
        setHudVisibility(e.target.dataset.hudToggle, e.target.checked, hudEditMode);
        return;
    }
});
$('page').addEventListener('click', e => {
    const action = e.target.closest('[data-hud-action]')?.dataset.hudAction;
    if (action === 'reset-profile')
        resetHudLayout(hudEditMode, false);
    else if (action === 'reset-both')
        resetHudLayout(hudEditMode, true);
});
const startedAt = Date.now();
setInterval(() => { const s = Math.floor((Date.now() - startedAt) / 1000); $('uptime').textContent = String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0'); }, 1000);
renderPage();
renderSlicePreview();
updateMathHud();
updatePaletteHud();
requestRender();
renderMusicVisualizer(performance.now());
scheduleIdleAutoResume();
log('AZERTY keymap loaded. Procedural audio director ' + (proceduralMode ? 'ON' : 'OFF') + '; local audio + tab capture, presentation mode, live parameter meters and performance HUD ready.');
if (location.protocol === 'file:')
    log('LOCAL FILE MODE: audio file playback works, but tab capture may need START_QJOS.bat (localhost).');
