/* Interactive orthographic globe for the campaign world. Needs d3 v7 + common.js.
   Layers: a WebGL-rendered planet surface (terrain, clouds, light) with an SVG tactical overlay on top
   (faction territories, front lines, borders, labels). Without WebGL it falls back to flat SVG. */
(function () {
  const G = (window.WarGlobe = {});
  const RAD = Math.PI / 180;
  const DEG = 180 / Math.PI;
  let uid = 0;

  function mulberry32(a) {
    return function () {
      a |= 0;
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function destination(lon, lat, bearingDeg, distDeg) {
    const p1 = lat * RAD,
      l1 = lon * RAD,
      th = bearingDeg * RAD,
      d = distDeg * RAD;
    const p2 = Math.asin(Math.sin(p1) * Math.cos(d) + Math.cos(p1) * Math.sin(d) * Math.cos(th));
    const l2 = l1 + Math.atan2(Math.sin(th) * Math.sin(d) * Math.cos(p1), Math.cos(d) - Math.sin(p1) * Math.sin(p2));
    return [((((l2 * DEG + 540) % 360) + 360) % 360) - 180, p2 * DEG];
  }

  // ------------------------------------------------------------------ shapes
  /** Organic blob around a centre point (used for islands and newly added continents). */
  function blobRing(s) {
    const lon = Number(s.lon) || 0,
      lat = Math.max(-89, Math.min(89, Number(s.lat) || 0)),
      size = Math.max(0.5, Number(s.size) || 25),
      stretch = Math.max(0.5, Number(s.stretch) || 1),
      rot = (Number(s.rotation) || 0) * RAD;
    const rnd = mulberry32((Number(s.seed) || 1) * 9973 + 7);
    const harm = [];
    for (let k = 2; k <= 6; k++) harm.push({ k, a: (rnd() * 0.24) / (0.6 * k), p: rnd() * Math.PI * 2 });
    for (let k = 7; k <= 29; k += 2) harm.push({ k, a: (rnd() * 0.05) / Math.sqrt(k / 7), p: rnd() * Math.PI * 2 });
    const N = Math.max(48, Math.min(240, Math.round(size * 8))),
      ring = [];
    const a = stretch,
      b = 1 / stretch;
    for (let i = 0; i < N; i++) {
      const t = (i / N) * Math.PI * 2;
      let r = 1;
      harm.forEach((h) => (r += h.a * Math.sin(h.k * t + h.p)));
      const ct = Math.cos(t - rot),
        st = Math.sin(t - rot);
      const ell = 1 / Math.sqrt((ct / a) ** 2 + (st / b) ** 2);
      ring.push(destination(lon, lat, t * DEG, Math.max(size * 0.15, size * r * ell)));
    }
    ring.push(ring[0].slice());
    return ring;
  }

  /** Midpoint-displacement coastline between two control points. Deterministic for the (unordered) pair,
      so two continents sharing a border edge get exactly the same wiggly line. Works across the date line
      (the hash uses normalised longitudes, the shape is translation-invariant) and at the poles. */
  const normLon = (l) => ((((l + 180) % 360) + 360) % 360) - 180;
  function fractalEdge(a, b, rough) {
    if (Math.abs(a[1]) >= 89.9 && Math.abs(b[1]) >= 89.9) return [a];
    const na = [normLon(a[0]), a[1]],
      nb = [normLon(b[0]), b[1]];
    const fwd = na[0] < nb[0] || (na[0] === nb[0] && na[1] <= nb[1]);
    const k0 = fwd ? na : nb,
      k1 = fwd ? nb : na;
    let h = 2166136261;
    [k0[0], k0[1], k1[0], k1[1]].forEach((v) => {
      h ^= Math.round(v * 100) & 0xffffffff;
      h = Math.imul(h, 16777619);
    });
    const rnd = mulberry32(h);
    const p0 = fwd ? a : b,
      p1 = fwd ? b : a;
    const pts = [p0];
    (function sub(u, v, depth) {
      const dx = v[0] - u[0],
        dy = v[1] - u[1],
        len = Math.hypot(dx, dy);
      if (len < 0.42 || depth > 11) return;
      const off = (rnd() * 2 - 1) * rough * len * (depth < 2 ? 0.42 : 0.55);
      const m = [(u[0] + v[0]) / 2 - (dy / len) * off, Math.max(-89.95, Math.min(89.95, (u[1] + v[1]) / 2 + (dx / len) * off))];
      sub(u, m, depth + 1);
      pts.push(m);
      sub(m, v, depth + 1);
    })(p0, p1, 0);
    pts.push(p1);
    if (!fwd) pts.reverse();
    pts.pop();
    return pts;
  }
  function fractalRing(points, rough) {
    // unwrap longitudes so consecutive points are never more than 180 degrees apart
    const pts = points.map((p) => [Number(p[0]), Number(p[1])]);
    for (let i = 1; i < pts.length; i++) {
      while (pts[i][0] - pts[i - 1][0] > 180) pts[i][0] -= 360;
      while (pts[i][0] - pts[i - 1][0] < -180) pts[i][0] += 360;
    }
    const ring = [];
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i];
      const b = pts[(i + 1) % pts.length].slice();
      while (b[0] - a[0] > 180) b[0] -= 360;
      while (b[0] - a[0] < -180) b[0] += 360;
      ring.push(...fractalEdge(a, b, rough));
    }
    ring.push(ring[0].slice());
    return ring;
  }

  const shapeCache = new Map();
  /** GeoJSON polygon for a continent (or world feature) from its `shape` settings. */
  G.shapeFeature = function (c) {
    const s = c.shape || {};
    const key = (c.id || "") + JSON.stringify(s);
    if (shapeCache.has(key)) return shapeCache.get(key);
    const ring = Array.isArray(s.points) && s.points.length >= 3 ? fractalRing(s.points, s.rough != null ? Number(s.rough) : 0.32) : blobRing(s);
    const f = { type: "Feature", id: c.id, properties: { id: c.id }, geometry: { type: "Polygon", coordinates: [ring] } };
    if (d3.geoArea(f) > 2 * Math.PI) ring.reverse();
    if (shapeCache.size > 500) shapeCache.clear();
    shapeCache.set(key, f);
    return f;
  };

  // ------------------------------------------------------------------ surface mask (equirectangular texture)
  function boxBlur(src, W, H, r) {
    if (r < 1) return src;
    const tmp = new Float32Array(W * H),
      out = new Uint8Array(W * H),
      d = 2 * r + 1;
    for (let pass = 0; pass < 2; pass++) {
      const inp = pass === 0 ? src : out;
      for (let y = 0; y < H; y++) {
        const o = y * W;
        let s = 0;
        for (let k = -r; k <= r; k++) s += inp[o + ((k + W) % W)];
        for (let x = 0; x < W; x++) {
          tmp[o + x] = s / d;
          s += inp[o + ((x + r + 1) % W)] - inp[o + ((x - r + W) % W)];
        }
      }
      for (let x = 0; x < W; x++) {
        let s = 0;
        for (let k = -r; k <= r; k++) s += tmp[Math.min(H - 1, Math.max(0, k)) * W + x];
        for (let y = 0; y < H; y++) {
          out[y * W + x] = s / d;
          s += tmp[Math.min(H - 1, y + r + 1) * W + x] - tmp[Math.max(0, y - r) * W + x];
        }
      }
    }
    return out;
  }

  let maskCache = null;
  /** Rasterises land / terrain types into two RGBA textures that the planet shader reads. */
  G.worldMask = function (data) {
    const world = data.world || {};
    const key = JSON.stringify([data.continents.map((c) => [c.id, c.shape, c.terrain]), world.features || []]);
    if (maskCache && maskCache.key === key) return maskCache;
    const W = 2048,
      H = 1024;
    const cv = document.createElement("canvas");
    cv.width = W;
    cv.height = H;
    const ctx = cv.getContext("2d", { willReadFrequently: true });
    const proj = d3.geoEquirectangular().scale(W / (2 * Math.PI)).translate([W / 2, H / 2]).precision(0.1);
    const path = d3.geoPath(proj, ctx);
    const items = [];
    data.continents.forEach((c) => items.push({ f: G.shapeFeature(c), land: true, terrain: c.terrain || "temperate" }));
    (world.features || []).forEach((ft, i) =>
      items.push({ f: G.shapeFeature({ id: "feat" + i, shape: ft.shape }), land: ft.kind !== "biome", terrain: ft.terrain || "temperate" })
    );
    function layer(pred, blur) {
      ctx.fillStyle = "#000";
      ctx.fillRect(0, 0, W, H);
      ctx.fillStyle = "#fff";
      items.filter(pred).forEach((it) => {
        ctx.beginPath();
        path(it.f);
        ctx.fill();
      });
      const img = ctx.getImageData(0, 0, W, H).data;
      const ch = new Uint8Array(W * H);
      for (let i = 0; i < ch.length; i++) ch[i] = img[i * 4];
      return boxBlur(ch, W, H, blur);
    }
    const land = layer((it) => it.land, 1);
    const shelf = layer((it) => it.land, 9);
    const arid = layer((it) => it.terrain === "arid", 5);
    const ice = layer((it) => it.terrain === "ice", 4);
    const jungle = layer((it) => it.terrain === "jungle", 7);
    const t0 = new Uint8Array(W * H * 4),
      t1 = new Uint8Array(W * H * 4);
    for (let i = 0, j = 0; i < W * H; i++, j += 4) {
      t0[j] = land[i];
      t0[j + 1] = arid[i];
      t0[j + 2] = ice[i];
      t0[j + 3] = shelf[i];
      t1[j] = jungle[i];
      t1[j + 3] = 255;
    }
    maskCache = { key, W, H, t0, t1, id: Math.random() };
    return maskCache;
  };

  // ------------------------------------------------------------------ WebGL planet renderer
  const VERT = "attribute vec2 a; void main(){ gl_Position = vec4(a, 0.0, 1.0); }";
  const FRAG = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
uniform sampler2D uMask; uniform sampler2D uMask2;
uniform vec2 uCenter; uniform float uRadius; uniform vec2 uRot;
float hash(vec3 p){ p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
float noise(vec3 x){
  vec3 i = floor(x); vec3 f = fract(x); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(hash(i), hash(i + vec3(1,0,0)), f.x), mix(hash(i + vec3(0,1,0)), hash(i + vec3(1,1,0)), f.x), f.y),
             mix(mix(hash(i + vec3(0,0,1)), hash(i + vec3(1,0,1)), f.x), mix(hash(i + vec3(0,1,1)), hash(i + vec3(1,1,1)), f.x), f.y), f.z);
}
float fbm(vec3 p){ float a = 0.5, s = 0.0; for (int i = 0; i < 5; i++){ s += a * noise(p); p = p * 2.07 + vec3(1.7, 9.2, 3.1); a *= 0.5; } return s; }
vec3 toPlanet(vec2 p, out float lon, out float lat){
  float sz = sqrt(max(0.0, 1.0 - dot(p, p)));
  float cp = cos(uRot.y), sp = sin(uRot.y);
  lon = atan(p.x, sz * cp + p.y * sp) - uRot.x;
  lat = asin(clamp(p.y * cp - sz * sp, -1.0, 1.0));
  return vec3(cos(lat) * cos(lon), cos(lat) * sin(lon), sin(lat));
}
float relief(vec2 p){
  float lo, la; vec3 q = toPlanet(p, lo, la);
  float land = texture2D(uMask, vec2(lo / 6.2831853 + 0.5, 0.5 - la / 3.1415927)).r;
  float h = 0.0, a = 0.55; vec3 x = q * 7.0;
  for (int i = 0; i < 4; i++){ float r = 1.0 - abs(2.0 * noise(x) - 1.0); h += a * r * r; x = x * 2.1 + vec3(3.1, 7.7, 1.3); a *= 0.5; }
  return h * smoothstep(0.3, 0.7, land);
}
void main(){
  vec2 p = (gl_FragCoord.xy - uCenter) / uRadius;
  float r = length(p);
  vec3 atmo = vec3(0.36, 0.50, 0.58);
  if (r > 1.0) {
    float g = exp(-(r - 1.0) * 34.0) * 0.5;
    gl_FragColor = vec4(atmo * g, g);
    return;
  }
  float sz = sqrt(max(0.0, 1.0 - r * r));
  vec3 n = vec3(p, sz);
  float e = 1.2 / uRadius;
  float h0 = relief(p);
  float hx = relief(p + vec2(e, 0.0)) - h0, hy = relief(p + vec2(0.0, e)) - h0;
  n = normalize(n - vec3(hx, hy, 0.0) / e * 0.014 * (0.4 + sz));
  float X = sz, Y = p.x, Z = p.y;
  float cp = cos(uRot.y), sp = sin(uRot.y);
  float lon = atan(Y, X * cp + Z * sp) - uRot.x;
  float lat = asin(clamp(Z * cp - X * sp, -1.0, 1.0));
  vec2 uv = vec2(lon / 6.2831853 + 0.5, 0.5 - lat / 3.1415927);
  vec4 m = texture2D(uMask, uv);
  float jungle = texture2D(uMask2, uv).r;
  vec3 q = vec3(cos(lat) * cos(lon), cos(lat) * sin(lon), sin(lat));
  float n1 = fbm(q * 3.0);
  float n2 = fbm(q * 9.0 + 5.0);
  float n3 = fbm(q * 26.0 + 11.0);
  float land = smoothstep(0.38, 0.62, m.r);
  // ocean
  vec3 ocean = mix(vec3(0.035, 0.060, 0.078), vec3(0.075, 0.125, 0.140), m.a * 0.9);
  ocean *= 0.82 + 0.35 * n2;
  // land types
  float mix1 = n1 * 0.55 + n2 * 0.45;
  vec3 temperate = mix(vec3(0.13, 0.16, 0.13), vec3(0.30, 0.36, 0.27), smoothstep(0.28, 0.62, mix1));
  temperate = mix(temperate, vec3(0.52, 0.62, 0.45), smoothstep(0.56, 0.72, n2) * 0.7);
  temperate = mix(temperate, vec3(0.62, 0.63, 0.59), smoothstep(0.62, 0.78, n3) * 0.65);
  temperate = mix(temperate, vec3(0.42, 0.40, 0.36), smoothstep(0.35, 0.8, h0) * 0.6);
  vec3 jung = mix(vec3(0.09, 0.14, 0.09), vec3(0.17, 0.25, 0.14), smoothstep(0.3, 0.7, n2));
  vec3 desert = mix(vec3(0.24, 0.16, 0.11), vec3(0.45, 0.33, 0.22), smoothstep(0.30, 0.70, mix1));
  desert = mix(desert, vec3(0.16, 0.13, 0.12), smoothstep(0.58, 0.76, n3) * 0.65);
  desert = mix(desert, vec3(0.55, 0.42, 0.30), smoothstep(0.4, 0.85, h0) * 0.5);
  vec3 icec = mix(vec3(0.50, 0.54, 0.56), vec3(0.76, 0.79, 0.80), smoothstep(0.30, 0.70, mix1));
  icec = mix(icec, vec3(0.36, 0.38, 0.38), smoothstep(0.60, 0.78, n3) * 0.6);
  icec = mix(icec, vec3(0.88, 0.90, 0.91), smoothstep(0.45, 0.9, h0) * 0.5);
  vec3 lc = temperate;
  lc = mix(lc, jung, smoothstep(0.1, 0.9, jungle));
  lc = mix(lc, desert, smoothstep(0.1, 0.9, m.g));
  lc = mix(lc, icec, smoothstep(0.1, 0.9, m.b));
  vec3 col = mix(ocean, lc, land);
  // light
  vec3 L = normalize(vec3(-0.55, 0.50, 0.67));
  float diff = max(dot(n, L), 0.0);
  float light = 0.30 + 0.85 * diff;
  vec3 R = reflect(-L, n);
  float spec = pow(max(R.z, 0.0), 28.0) * 0.20 * (1.0 - land);
  col = col * light + spec * vec3(0.55, 0.65, 0.70);
  // clouds
  float cl = fbm(q * 2.3 + vec3(4.0, 1.0, 7.0));
  cl = smoothstep(0.56, 0.86, cl + 0.12 * n3);
  col = mix(col, vec3(0.72, 0.75, 0.76) * (0.35 + 0.75 * diff), cl * 0.42);
  // atmosphere at the limb
  float fres = pow(1.0 - sz, 2.6);
  col = mix(col, atmo * (0.5 + 0.6 * diff), fres * 0.6);
  float aa = smoothstep(1.0, 1.0 - 1.5 / uRadius, r);
  gl_FragColor = vec4(col * aa, aa);
}`;

  function createPlanetGL(canvas) {
    let gl = null;
    try {
      gl = canvas.getContext("webgl", { premultipliedAlpha: true, alpha: true, antialias: false }) || canvas.getContext("experimental-webgl");
    } catch (e) {}
    if (!gl) return null;
    function sh(type, src) {
      const s = gl.createShader(type);
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
        console.warn(gl.getShaderInfoLog(s));
        return null;
      }
      return s;
    }
    const vs = sh(gl.VERTEX_SHADER, VERT),
      fs = sh(gl.FRAGMENT_SHADER, FRAG);
    if (!vs || !fs) return null;
    const prog = gl.createProgram();
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return null;
    gl.useProgram(prog);
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(prog, "a");
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    const U = {};
    ["uMask", "uMask2", "uCenter", "uRadius", "uRot"].forEach((n) => (U[n] = gl.getUniformLocation(prog, n)));
    const tex = [gl.createTexture(), gl.createTexture()];
    let maskId = null;
    return {
      setMask(mask) {
        if (mask.id === maskId) return;
        maskId = mask.id;
        [mask.t0, mask.t1].forEach((data, i) => {
          gl.activeTexture(gl.TEXTURE0 + i);
          gl.bindTexture(gl.TEXTURE_2D, tex[i]);
          gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, mask.W, mask.H, 0, gl.RGBA, gl.UNSIGNED_BYTE, data);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        });
        gl.uniform1i(U.uMask, 0);
        gl.uniform1i(U.uMask2, 1);
      },
      render(cssW, cssH, dpr, translate, scale, rotation) {
        if (maskId == null) return;
        gl.viewport(0, 0, canvas.width, canvas.height);
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT);
        gl.uniform2f(U.uCenter, translate[0] * dpr, (cssH - translate[1]) * dpr);
        gl.uniform1f(U.uRadius, scale * dpr);
        gl.uniform2f(U.uRot, rotation[0] * RAD, rotation[1] * RAD);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
      },
    };
  }

  /**
   * Splits a continent into faction territories that match its presence %.
   * Deterministic: same shape + presence always gives the same map, so changes read as advances/retreats.
   * The biggest faction grows from the heartland, the others push in from points on the coast.
   */
  const terrCache = new Map();
  G.territories = function (c, data, feature) {
    const key = JSON.stringify([c.shape, c.presence, (data.factions || []).map((f) => f.id + f.color)]);
    if (terrCache.has(key)) return terrCache.get(key);
    const s = c.shape || {};
    const fac = WarData.sortedPresence(data, c.presence);
    const out = { factions: [], fronts: null };
    if (!fac.length) return out;

    const gc = d3.geoCentroid(feature);
    const local = d3.geoAzimuthalEquidistant().rotate([-gc[0], -gc[1]]).scale(1).translate([0, 0]);
    const ring = feature.geometry.coordinates[0].map((p) => local(p));
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    ring.forEach(([x, y]) => { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); });
    const padX = (x1 - x0) * 0.08, padY = (y1 - y0) * 0.08;
    x0 -= padX; x1 += padX; y0 -= padY; y1 += padY;
    const box = [x0, y0, x1, y1];

    const rnd = mulberry32((Number(s.seed) || 1) * 31 + 5);
    const N = 120;
    let pts = [];
    for (let tries = 0; pts.length < N && tries < N * 80; tries++) {
      const p = [x0 + rnd() * (x1 - x0), y0 + rnd() * (y1 - y0)];
      if (d3.polygonContains(ring, p)) pts.push(p);
    }
    if (pts.length < 4) return out;
    for (let it = 0; it < 2; it++) {
      const v = d3.Delaunay.from(pts).voronoi(box);
      pts = pts.map((p, i) => {
        const poly = v.cellPolygon(i);
        if (!poly) return p;
        const cen = d3.polygonCentroid(poly);
        return d3.polygonContains(ring, cen) ? cen : p;
      });
    }
    const del = d3.Delaunay.from(pts);
    const vor = del.voronoi(box);
    const n = pts.length;
    const nb = pts.map((_, i) => Array.from(del.neighbors(i)));

    // land area of each cell (sampled on a grid, so coastal cells count only their land part)
    const wt = new Float64Array(n);
    const GS = 70;
    for (let gx = 0; gx < GS; gx++) for (let gy = 0; gy < GS; gy++) {
      const p = [x0 + ((gx + 0.5) / GS) * (x1 - x0), y0 + ((gy + 0.5) / GS) * (y1 - y0)];
      if (d3.polygonContains(ring, p)) wt[del.find(p[0], p[1])] += 1;
    }
    const totalW = wt.reduce((a, b) => a + b, 0) || 1;
    const quota = fac.map((f) => (f.value / WarData.total(c.presence)) * totalW);
    const got = fac.map(() => 0);
    const halfCell = totalW / n / 2;

    // seed points
    const cen = d3.polygonCentroid(ring);
    const R = d3.max(ring, (p) => Math.hypot(p[0] - cen[0], p[1] - cen[1])) * 0.85;
    const th0 = rnd() * Math.PI * 2;
    const assign = new Int16Array(n).fill(-1);
    const members = fac.map(() => []);
    const seedPt = [];
    const nearestFree = (t) => {
      let bi = -1, bd = Infinity;
      for (let i = 0; i < n; i++) {
        if (assign[i] !== -1) continue;
        const d = (pts[i][0] - t[0]) ** 2 + (pts[i][1] - t[1]) ** 2;
        if (d < bd) { bd = d; bi = i; }
      }
      return bi;
    };
    fac.forEach((f, k) => {
      const t = k === 0 ? cen : [cen[0] + R * Math.cos(th0 + ((k - 1) * 2 * Math.PI) / Math.max(1, fac.length - 1)),
                                 cen[1] + R * Math.sin(th0 + ((k - 1) * 2 * Math.PI) / Math.max(1, fac.length - 1))];
      seedPt[k] = t;
      const i = nearestFree(t);
      if (i >= 0) { assign[i] = k; members[k].push(i); got[k] += wt[i]; }
    });
    // grow regions round-robin (smallest factions pick first), each taking the free neighbour closest to its seed
    const order = fac.map((_, k) => k).reverse();
    let progress = true;
    while (progress) {
      progress = false;
      for (const k of order) {
        if (got[k] >= quota[k] - halfCell) continue;
        let bi = -1, bd = Infinity;
        for (const p of members[k]) for (const q of nb[p]) {
          if (assign[q] !== -1) continue;
          const d = (pts[q][0] - seedPt[k][0]) ** 2 + (pts[q][1] - seedPt[k][1]) ** 2;
          if (d < bd) { bd = d; bi = q; }
        }
        if (bi >= 0 && got[k] + wt[bi] / 2 > quota[k] && got[k] > 0 && members[k].length > 1) bi = -1;
        if (bi >= 0) { assign[bi] = k; members[k].push(bi); got[k] += wt[bi]; progress = true; }
      }
    }
    // leftovers (a region got boxed in): give to a neighbouring faction, preferring the one furthest below quota
    let left = true;
    while (left) {
      left = false;
      for (let i = 0; i < n; i++) {
        if (assign[i] !== -1) continue;
        let bk = -1, need = -Infinity;
        for (const q of nb[i]) {
          const k = assign[q];
          if (k >= 0 && quota[k] - got[k] > need) { need = quota[k] - got[k]; bk = k; }
        }
        if (bk >= 0) { assign[i] = bk; members[bk].push(i); got[bk] += wt[i]; }
        else left = true;
      }
      if (left && !members.some((m) => m.length)) break;
    }

    const toGeo = (poly) => {
      const coords = poly.map((q) => local.invert(q));
      const g = { type: "Polygon", coordinates: [coords] };
      if (d3.geoArea(g) > 2 * Math.PI) coords.reverse();
      return coords;
    };
    const polys = pts.map((_, i) => vor.cellPolygon(i));
    out.factions = fac.map((f, k) => ({
      id: f.id,
      color: f.color,
      geo: { type: "MultiPolygon", coordinates: members[k].filter((i) => polys[i]).map((i) => [toGeo(polys[i])]) },
    }));
    // frontlines: shared Voronoi edges between cells of different factions
    const lines = [];
    const same = (a, b) => Math.abs(a[0] - b[0]) < 1e-9 && Math.abs(a[1] - b[1]) < 1e-9;
    for (let i = 0; i < n; i++) for (const j of nb[i]) {
      if (j <= i || assign[i] === assign[j] || !polys[i] || !polys[j]) continue;
      const shared = [];
      for (const a of polys[i].slice(0, -1)) if (polys[j].some((b) => same(a, b))) shared.push(a);
      if (shared.length === 2) lines.push(shared.map((q) => local.invert(q)));
    }
    out.fronts = { type: "MultiLineString", coordinates: lines };
    if (terrCache.size > 300) terrCache.clear();
    terrCache.set(key, out);
    return out;
  };

  /**
   * opts: { onSelect(id), autoRotate (bool), labels: 'full'|'name'|'none', interactive (bool), tooltip (bool) }
   */
  const TERRAIN_FLAT = { temperate: "#3c463a", jungle: "#24321f", arid: "#5a4030", ice: "#8d9497" };

  G.create = function (container, opts) {
    opts = Object.assign({ autoRotate: true, labels: "full", interactive: true, tooltip: true, markers: true, seaLabels: true }, opts || {});
    const id = ++uid;
    const root = d3.select(container).classed("globe-wrap", true);
    root.selectAll("*").remove();

    const canvas = root.append("canvas").attr("class", "planet-gl").node();
    const planet = createPlanetGL(canvas);
    root.classed("nogl", !planet);

    const svg = root.append("svg").attr("class", "globe").attr("role", "img").attr("aria-label", "Campaign world map");
    const defs = svg.append("defs");
    const ocean = defs.append("radialGradient").attr("id", `ocean${id}`).attr("cx", "38%").attr("cy", "32%").attr("r", "75%");
    ocean.append("stop").attr("offset", "0%").attr("stop-color", "#1a2a33");
    ocean.append("stop").attr("offset", "100%").attr("stop-color", "#070c10");

    const gSphere = svg.append("path").attr("class", "sphere").attr("fill", planet ? "none" : `url(#ocean${id})`);
    const gGrat = svg.append("path").attr("class", "graticule");
    const gIsle = svg.append("g").attr("class", "isles");
    const gLand = svg.append("g").attr("class", "land");
    const gSea = svg.append("g").attr("class", "sealabels").style("pointer-events", "none");
    const gMark = svg.append("g").attr("class", "markers").style("pointer-events", "none");
    const gLabels = svg.append("g").attr("class", "labels").style("pointer-events", "none");
    const gRim = svg.append("circle").attr("class", "rim");
    const tip = opts.tooltip ? root.append("div").attr("class", "globe-tip").style("opacity", 0) : null;

    const projection = d3.geoOrthographic().precision(0.3).clipAngle(90);
    const path = d3.geoPath(projection);
    const graticule = d3.geoGraticule().step([15, 15])();

    let data = null,
      features = [],
      isles = [],
      selected = null,
      width = 400,
      height = 400,
      dpr = 1,
      rotation = [4, -6, 0],
      rotationSet = false,
      timer = null,
      lastInteract = 0,
      spinning = false,
      frame = null;

    function size() {
      const r = container.getBoundingClientRect();
      width = Math.max(120, r.width);
      height = Math.max(120, r.height || r.width);
      dpr = Math.min(2, window.devicePixelRatio || 1);
      const radius = Math.min(width, height) / 2 - Math.max(10, Math.min(width, height) * 0.04);
      svg.attr("viewBox", `0 0 ${width} ${height}`).attr("width", width).attr("height", height);
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      canvas.style.width = width + "px";
      canvas.style.height = height + "px";
      projection.translate([width / 2, height / 2]).scale(radius);
      gRim.attr("cx", width / 2).attr("cy", height / 2).attr("r", radius);
      svg.classed("small", radius < 260);
      draw();
    }

    function render() {
      if (!data) return;
      const world = data.world || {};
      if (!rotationSet && Array.isArray(world.view)) rotation = [Number(world.view[0]) || 0, Number(world.view[1]) || 0, 0];
      if (planet) {
        try {
          planet.setMask(G.worldMask(data));
        } catch (e) {
          console.warn(e);
        }
      }
      features = data.continents.map((c, i) => {
        const f = G.shapeFeature(c);
        const center = d3.geoCentroid(f);
        let reach = 0;
        f.geometry.coordinates[0].forEach((pt) => (reach = Math.max(reach, d3.geoDistance(center, pt))));
        const s = c.shape || {};
        return {
          c, f, center, reach,
          labelCands: Array.isArray(s.label) && s.label.length ? (Array.isArray(s.label[0]) ? s.label : [s.label]) : [center],
          t: G.territories(c, data, f),
          clip: `clip${id}_${i}`,
        };
      });
      isles = (world.features || []).filter((x) => x.kind === "island").map((x, i) => ({ x, f: G.shapeFeature({ id: "feat-isle" + i, shape: x.shape }) }));
      const is = gIsle.selectAll("path").data(isles);
      is.exit().remove();
      is.enter().append("path").merge(is).attr("fill", (d) => TERRAIN_FLAT[d.x.terrain] || TERRAIN_FLAT.temperate);

      const grp = gLand.selectAll("g.cgroup").data(features, (d) => d.c.id);
      grp.exit().remove();
      const ge = grp.enter().append("g").attr("class", "cgroup");
      ge.append("clipPath").append("path").attr("class", "clipshape");
      ge.append("path").attr("class", "landfill");
      const inner = ge.append("g").attr("class", "terr");
      inner.append("g").attr("class", "fac");
      inner.append("path").attr("class", "front");
      ge.append("path").attr("class", "cont");
      const all = ge.merge(grp);
      all.select("clipPath").attr("id", (d) => d.clip);
      all.select("g.terr").attr("clip-path", (d) => `url(#${d.clip})`);
      all.select("path.landfill").attr("fill", (d) => TERRAIN_FLAT[d.c.terrain] || TERRAIN_FLAT.temperate);
      all.each(function (d) {
        const fp = d3.select(this).select("g.fac").selectAll("path").data(d.t.factions, (x) => x.id);
        fp.exit().remove();
        fp.enter().append("path").merge(fp).attr("fill", (x) => x.color);
      });
      ge.select("path.cont")
        .attr("tabindex", opts.interactive ? 0 : null)
        .on("click", (ev, d) => {
          if (!opts.interactive) return;
          ev.stopPropagation();
          opts.onSelect && opts.onSelect(d.c.id);
        })
        .on("keydown", (ev, d) => {
          if (opts.interactive && (ev.key === "Enter" || ev.key === " ")) {
            ev.preventDefault();
            opts.onSelect && opts.onSelect(d.c.id);
          }
        })
        .on("mousemove", (ev, d) => showTip(ev, d.c))
        .on("mouseleave", hideTip);
      all.each(function (d) {
        const dom = WarData.dominant(data, d.c.presence);
        d3.select(this).classed("sel", d.c.id === selected);
        d3.select(this)
          .select("path.cont")
          .classed("contested", !!(dom && dom.contested))
          .classed("selected", d.c.id === selected)
          .attr("aria-label", `${d.c.name}${dom ? ", held by " + dom.name : ""}`);
      });

      // sea labels & markers
      const sl = gSea.selectAll("text").data(opts.labels === "none" || !opts.seaLabels ? [] : world.labels || []);
      sl.exit().remove();
      sl.enter().append("text").merge(sl).text((d) => d.text);
      const mk = gMark.selectAll("g.mk").data(opts.markers && opts.labels !== "none" ? world.markers || [] : []);
      mk.exit().remove();
      const me = mk.enter().append("g").attr("class", "mk");
      me.append("rect").attr("x", -2.5).attr("y", -2.5).attr("width", 5).attr("height", 5).attr("transform", "rotate(45)");
      me.append("text").attr("x", 6).attr("y", 3);
      me.merge(mk).select("text").text((d) => d.name);

      // continent labels
      const lab = gLabels.selectAll("g.lab").data(opts.labels === "none" ? [] : features, (d) => d.c.id);
      lab.exit().remove();
      const le = lab.enter().append("g").attr("class", "lab");
      le.append("text").attr("class", "lname");
      le.append("g").attr("class", "lbar");
      le.append("text").attr("class", "lsub");
      le.merge(lab).each(function (d) {
        const g = d3.select(this);
        const dom = WarData.dominant(data, d.c.presence);
        g.select(".lname").text(d.c.name.toUpperCase());
        if (opts.labels === "full") {
          const segs = WarData.sortedPresence(data, d.c.presence);
          const W = 64;
          let x = -W / 2;
          const bar = g.select(".lbar").attr("transform", "translate(0,5)");
          const rects = bar.selectAll("rect").data(segs);
          rects.exit().remove();
          rects
            .enter()
            .append("rect")
            .merge(rects)
            .attr("x", (s) => {
              const v = x;
              x += (s.value / 100) * W;
              return v;
            })
            .attr("y", 0)
            .attr("height", 3)
            .attr("width", (s) => (s.value / 100) * W)
            .attr("fill", (s) => s.color);
          g.select(".lsub")
            .attr("y", 19)
            .text(dom ? (dom.contested ? `CONTESTED · ${dom.name.toUpperCase()} ${WarData.fmtPct(dom.value)}` : `${dom.name.toUpperCase()} ${WarData.fmtPct(dom.value)}`) : "");
        } else {
          g.select(".lbar").selectAll("*").remove();
          g.select(".lsub").text("");
        }
      });
      svg.classed("has-sel", !!selected);
      draw();
    }

    function nearest(cands, center) {
      let best = cands[0], bd = Infinity;
      cands.forEach((c) => {
        const dd = d3.geoDistance(c, center);
        if (dd < bd) { bd = dd; best = c; }
      });
      return best;
    }
    function visibleAt(lonlat, center, margin) {
      return d3.geoDistance(lonlat, center) < Math.PI / 2 - (margin || 0);
    }

    function draw() {
      if (frame) return;
      frame = requestAnimationFrame(drawNow);
    }
    function drawNow() {
      frame = null;
      projection.rotate(rotation);
      if (planet) planet.render(width, height, dpr, projection.translate(), projection.scale(), rotation);
      gSphere.attr("d", path({ type: "Sphere" }));
      gGrat.attr("d", path(graticule));
      const center = [-rotation[0], -rotation[1]];
      gIsle.selectAll("path").attr("d", (d) => path(d.f));
      gLand.selectAll("g.cgroup").each(function (d) {
        const g = d3.select(this);
        const vis = d3.geoDistance(d.center, center) < Math.PI / 2 + d.reach;
        g.attr("display", vis ? null : "none");
        if (!vis) return;
        const outline = path(d.f);
        g.select("path.clipshape").attr("d", outline);
        if (!planet) g.select("path.landfill").attr("d", outline);
        g.select("path.cont").attr("d", outline);
        g.select("g.fac").selectAll("path").attr("d", (x) => path(x.geo));
        g.select("path.front").attr("d", d.t.fronts ? path(d.t.fronts) : null);
      });
      const place = (sel, ll, margin, dy) =>
        sel.each(function (d) {
          const pt = ll(d);
          const dist = d3.geoDistance(pt, center);
          const lim = Math.PI / 2 - margin;
          const p = dist < lim ? projection(pt) : null;
          d3.select(this)
            .attr("display", p ? null : "none")
            .attr("transform", p ? `translate(${p[0]},${p[1] + (dy || 0)})` : null)
            .attr("opacity", p ? Math.min(1, (lim - dist) * 4) : 0);
        });
      place(gLabels.selectAll("g.lab"), (d) => nearest(d.labelCands, center), 0.3, -6);
      place(gSea.selectAll("text"), (d) => [d.lon, d.lat], 0.35);
      place(gMark.selectAll("g.mk"), (d) => [d.lon, d.lat], 0.15);
    }

    function showTip(ev, c) {
      if (!tip) return;
      const dom = WarData.dominant(data, c.presence);
      const rect = container.getBoundingClientRect();
      tip
        .html(
          `<b>${WarData.esc(c.name)}</b>${WarData.barHTML(data, c.presence, { thin: true })}<span>${
            dom ? (dom.contested ? "Contested — " : "Held by ") + WarData.esc(dom.name) : ""
          }</span>`
        )
        .style("left", ev.clientX - rect.left + 14 + "px")
        .style("top", ev.clientY - rect.top + 14 + "px")
        .style("opacity", 1);
    }
    function hideTip() {
      tip && tip.style("opacity", 0);
    }

    function startSpin() {
      if (timer) return;
      let last = null;
      timer = d3.timer((t) => {
        if (last == null) last = t;
        const dt = Math.min(100, t - last);
        last = t;
        if (spinning && !selected && Date.now() - lastInteract > 5000) {
          rotation = [rotation[0] + dt * 0.005, rotation[1], rotation[2]];
          draw();
        }
      });
    }

    if (opts.interactive) {
      svg.call(
        d3
          .drag()
          .clickDistance(4)
          .on("start", () => {
            lastInteract = Date.now();
            rotationSet = true;
            svg.interrupt();
            root.classed("dragging", true);
          })
          .on("drag", (ev) => {
            lastInteract = Date.now();
            const k = 70 / projection.scale();
            rotation = [rotation[0] + ev.dx * k, Math.max(-75, Math.min(75, rotation[1] - ev.dy * k)), 0];
            draw();
          })
          .on("end", () => root.classed("dragging", false))
      );
      svg.on("click", () => opts.onBackground && opts.onBackground());
    }

    function focus(cid, ms) {
      const ft = features.find((d) => d.c.id === cid);
      if (!ft) return;
      rotationSet = true;
      const cen = nearest(ft.labelCands, [-rotation[0], -rotation[1]]);
      const target = [-cen[0], -cen[1] * 0.8, 0];
      let dl = target[0] - rotation[0];
      dl = ((((dl + 180) % 360) + 360) % 360) - 180;
      target[0] = rotation[0] + dl;
      const interp = d3.interpolate(rotation.slice(), target);
      svg
        .interrupt()
        .transition()
        .duration(ms == null ? 900 : ms)
        .ease(d3.easeCubicInOut)
        .tween("rotate", () => (t) => {
          rotation = interp(t);
          draw();
        });
    }

    const ro = new ResizeObserver(() => size());
    ro.observe(container);

    const api = {
      setData(d) {
        data = d;
        render();
        return api;
      },
      select(cid, doFocus) {
        selected = cid || null;
        gLand.selectAll("g.cgroup").classed("sel", (d) => d.c.id === selected);
        gLand.selectAll("path.cont").classed("selected", (d) => d.c.id === selected);
        svg.classed("has-sel", !!selected);
        if (selected && doFocus !== false) focus(selected);
        return api;
      },
      focus,
      setRotation(r) {
        rotationSet = true;
        rotation = [Number(r[0]) || 0, Number(r[1]) || 0, 0];
        draw();
      },
      getRotation: () => rotation.slice(),
      setMode(mode) {
        svg.classed("terrain-mode", mode === "terrain");
      },
      setSpin(on) {
        spinning = !!on;
        if (on) startSpin();
      },
      destroy() {
        ro.disconnect();
        timer && timer.stop();
        root.selectAll("*").remove();
      },
    };
    size();
    api.setSpin(opts.autoRotate);
    return api;
  };
})();
