import {
  BackSide, Box3, BufferAttribute, Color, DirectionalLight, HemisphereLight, Mesh, MeshStandardMaterial, NeutralToneMapping,
  PCFShadowMap, PerspectiveCamera, PlaneGeometry, Scene, ShaderMaterial, ShadowMaterial, SphereGeometry, Vector3, WebGLRenderer,
  type Object3D,
} from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import type { AvatarExtras } from "../avatar/assemble.js";
import { AvatarMotion } from "../avatar/motion.js";
import type { RigNode } from "../avatar/rig.js";

/**
 * Shows an assembled avatar and plays its idle. Framework-free, so the web UI can mount
 * several. Light and camera follow the approved render (style-reference/build_avatar.py);
 * fingerprint grain and the soft light bleed are done in the material, not the mesh.
 */
export class AvatarViewer {
  readonly renderer: WebGLRenderer;
  readonly scene = new Scene();
  readonly camera = new PerspectiveCamera(28.8, 1, 0.1, 60);
  readonly controls: OrbitControls;
  extras!: AvatarExtras;
  motion!: AvatarMotion;
  /** Seconds of idle played. */
  time = 0;
  paused = false;
  private nodes = new Map<RigNode, Object3D>();
  private frame = 0;
  private last = 0;
  private resize: ResizeObserver;

  private constructor(private readonly canvas: HTMLCanvasElement) {
    this.renderer = new WebGLRenderer({ canvas, antialias: true });
    this.renderer.toneMapping = NeutralToneMapping;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = PCFShadowMap;
    this.controls = new OrbitControls(this.camera, canvas);
    Object.assign(this.controls, { enablePan: false, enableDamping: true, minDistance: 3.2, maxDistance: 10, minPolarAngle: 0.7, maxPolarAngle: 1.62 });
    this.resize = new ResizeObserver(() => this.fit());
    this.resize.observe(canvas);
  }

  static async mount(canvas: HTMLCanvasElement, glb: ArrayBuffer, opts: { salt?: number } = {}): Promise<AvatarViewer> {
    const gltf = await new GLTFLoader().parseAsync(glb, "");
    const extras = gltf.scene.userData.avatar as AvatarExtras | undefined;
    if (!extras) throw new Error("this .glb was not made by avatar-gen");
    // Only now, so a bad file leaves no renderer behind.
    const v = new AvatarViewer(canvas);
    v.extras = extras;
    v.motion = new AvatarMotion(extras.rig, extras.program, opts.salt ?? 0);
    gltf.scene.traverse((o) => {
      if (o.name in NODE_LOOKUP(extras)) v.nodes.set(o.name as RigNode, o);
      if (o instanceof Mesh) clay(o);
    });
    v.scene.add(gltf.scene);
    v.frameAvatar(gltf.scene);
    v.stage(extras.background);
    v.fit();
    v.seek(0);
    return v;
  }

  start() {
    this.last = performance.now();
    const loop = (now: number) => {
      this.frame = requestAnimationFrame(loop);
      const dt = Math.min(0.1, (now - this.last) / 1000);
      this.last = now;
      if (!this.paused) this.time += dt;
      this.draw();
    };
    this.frame = requestAnimationFrame(loop);
  }

  /** Jumps to a time and draws it once; the thumbnailer uses this. */
  seek(t: number) {
    this.time = t;
    this.draw();
  }

  dispose() {
    cancelAnimationFrame(this.frame);
    this.resize.disconnect();
    this.controls.dispose();
    this.scene.traverse((o) => {
      if (!(o instanceof Mesh)) return;
      o.geometry.dispose();
      for (const m of [o.material].flat()) m.dispose();
    });
    this.renderer.dispose();
    // Browsers keep about 16 WebGL contexts and drop the oldest: hand this one back now.
    this.renderer.forceContextLoss();
  }

  private draw() {
    const pose = this.motion.sample(this.time);
    for (const [name, node] of this.nodes) {
      const p = pose[name];
      if (!p) continue;
      node.position.copy(p.p);
      node.quaternion.copy(p.q);
      node.scale.copy(p.s);
    }
    this.controls.update();
    this.renderer.render(this.scene, this.camera);
  }

  private fit() {
    const { clientWidth: w, clientHeight: h } = this.canvas;
    if (!w || !h) return;
    this.renderer.setPixelRatio(Math.min(2, globalThis.devicePixelRatio || 1));
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    // Keep the whole avatar in a narrow window: widen the view instead of cropping the arms.
    this.camera.fov = w >= h ? 28.8 : (2 * Math.atan(Math.tan((28.8 * Math.PI) / 360) * Math.min(1.7, h / w)) * 180) / Math.PI;
    this.camera.updateProjectionMatrix();
  }

  /** Tall hair must not leave the frame: step back and look a little higher for it. */
  private frameAvatar(avatar: Object3D) {
    const top = Math.max(2.35, new Box3().setFromObject(avatar).max.y);
    const target = new Vector3(0, top * 0.485, 0.05);
    this.controls.target.copy(target);
    this.camera.position.set(2.3, top * 0.89, 6.6).sub(target).multiplyScalar(Math.max(1, top / 2.35) * 0.93).add(target);
    this.controls.update();
  }

  private stage(background: string) {
    const bg = new Color(background);
    this.scene.background = bg;
    this.scene.add(backdrop(bg));
    // Sky light takes a little of the backdrop colour, like light bounced off a paper sweep.
    const sky = new Color("#ffffff").lerp(bg, 0.25);
    this.scene.add(new HemisphereLight(sky, new Color("#b9a99c").lerp(bg, 0.3), 1.5));
    const lamp = (x: number, y: number, z: number, power: number, color = "#ffffff") => {
      const l = new DirectionalLight(color, power);
      l.position.set(x, y, z);
      l.target.position.set(0, 1, 0);
      this.scene.add(l, l.target);
      return l;
    };
    const key = lamp(3.2, 5, 4.5, 2.1, "#fff6ec");
    key.castShadow = true;
    key.shadow.mapSize.set(2048, 2048);
    Object.assign(key.shadow.camera, { left: -2, right: 2, top: 2.2, bottom: -2, near: 1, far: 14 });
    key.shadow.radius = 7;
    key.shadow.bias = -0.0006;
    key.shadow.normalBias = 0.03;
    lamp(-4.5, 2.2, 3, 0.55, "#e8ecff");
    lamp(-2, 4.2, -3.2, 1.1);
    this.scene.add(floor(), contactShadow());
  }
}

const NODE_LOOKUP = (e: AvatarExtras) => ({ ...e.rig.rest, forearm_L: 1, forearm_R: 1, hand_L: 1, hand_R: 1 });

function floor(): Mesh {
  const m = new Mesh(new PlaneGeometry(14, 14), new ShadowMaterial({ opacity: 0.13 }));
  m.rotation.x = -Math.PI / 2;
  m.receiveShadow = true;
  return m;
}

/** A paper sweep: the floor in the backdrop colour, falling off a little towards the top. */
function backdrop(bg: Color): Mesh {
  const far = bg.clone().multiplyScalar(0.72).lerp(new Color("#8f8ba6"), 0.12);
  const m = new Mesh(
    new SphereGeometry(28, 32, 24),
    new ShaderMaterial({
      side: BackSide,
      depthWrite: false,
      uniforms: { near: { value: bg }, far: { value: far } },
      vertexShader: "varying vec3 d; void main(){ d = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }",
      fragmentShader: `uniform vec3 near, far; varying vec3 d;
        void main(){ gl_FragColor = vec4(mix(near, far, smoothstep(-.12, .28, normalize(d).y)), 1.);
        #include <colorspace_fragment>
        }`,
    }),
  );
  m.renderOrder = -2;
  return m;
}

/** A soft dark pool under the feet, which a shadow map alone leaves too crisp. */
function contactShadow(): Mesh {
  const m = new Mesh(
    new PlaneGeometry(3, 3),
    new ShaderMaterial({
      transparent: true,
      depthWrite: false,
      vertexShader: "varying vec2 p; void main(){ p = uv * 2. - 1.; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }",
      fragmentShader:
        "varying vec2 p; void main(){ float d = length(p * vec2(1.35, 1.7)); gl_FragColor = vec4(vec3(.08, .06, .12), .42 * pow(max(0., 1. - d), 1.7)); }",
    }),
  );
  m.rotation.x = -Math.PI / 2;
  m.position.set(0, 0.004, 0.05);
  m.renderOrder = -1;
  return m;
}

/** Glossy little things (eyes, glasses) stay smooth; everything else gets clay grain. */
function clay(mesh: Mesh) {
  // Undo quantization so the grain has one scale on every part.
  mesh.updateMatrix();
  const g = mesh.geometry;
  for (const name of ["position", "normal"]) {
    const a = g.getAttribute(name);
    const out = new Float32Array(a.count * 3);
    for (let i = 0; i < a.count; i++) out.set([a.getX(i), a.getY(i), a.getZ(i)], i * 3);
    g.setAttribute(name, new BufferAttribute(out, 3));
  }
  g.applyMatrix4(mesh.matrix);
  mesh.matrix.identity();
  mesh.position.set(0, 0, 0);
  mesh.quaternion.identity();
  mesh.scale.set(1, 1, 1);
  mesh.castShadow = mesh.receiveShadow = true;

  const m = mesh.material as MeshStandardMaterial;
  if (m.userData.clay) return;
  m.userData.clay = true;
  const grain = m.roughness > 0.6 ? 1 : 0;
  m.onBeforeCompile = (s) => {
    s.vertexShader = s.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vClay;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvClay = position;");
    s.fragmentShader = s.fragmentShader
      .replace("#include <common>", `#include <common>\nvarying vec3 vClay;\n${NOISE}`)
      .replace(
        "#include <normal_fragment_maps>",
        grain
          ? `#include <normal_fragment_maps>
        { // bump from noise fixed to the part, faded out where it would shimmer
          vec3 dx = dFdx(-vViewPosition), dy = dFdy(-vViewPosition);
          float fade = 1. - smoothstep(.006, .03, length(fwidth(vClay)));
          float h = clayNoise(vClay * 26.) * .0022 + clayNoise(vClay * 70.) * .0008;
          vec3 r1 = cross(dy, normal), r2 = cross(normal, dx);
          float det = dot(dx, r1);
          vec3 grad = sign(det) * (dFdx(h) * r1 + dFdy(h) * r2);
          normal = normalize(abs(det) * normal - fade * grad);
        }`
          : "#include <normal_fragment_maps>",
      )
      // Light bleeding through clay: shadows keep some of the material's own warm colour.
      .replace(
        "#include <opaque_fragment>",
        `outgoingLight += diffuseColor.rgb * diffuseColor.rgb * vec3(.10, .07, .06);
        #include <opaque_fragment>`,
      );
  };
  m.customProgramCacheKey = () => `clay${grain}`;
}

const NOISE = /* glsl */ `
float clayHash(vec3 p) { p = fract(p * .3183099 + .1); p *= 17.; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
float clayNoise(vec3 x) {
  vec3 i = floor(x), f = fract(x);
  f = f * f * (3. - 2. * f);
  return mix(mix(mix(clayHash(i), clayHash(i + vec3(1,0,0)), f.x), mix(clayHash(i + vec3(0,1,0)), clayHash(i + vec3(1,1,0)), f.x), f.y),
             mix(mix(clayHash(i + vec3(0,0,1)), clayHash(i + vec3(1,0,1)), f.x), mix(clayHash(i + vec3(0,1,1)), clayHash(i + vec3(1,1,1)), f.x), f.y), f.z);
}`;
