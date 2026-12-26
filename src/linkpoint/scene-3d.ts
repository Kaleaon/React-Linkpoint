/**
 * Linkpoint PWA - 3D Scene Manager
 */

import { Utils } from './utils';
import { Graphics3D } from './graphics-3d';
import { Camera3D } from './camera-3d';
import { Primitives3D } from './primitives-3d';
import {
  extractFrustum,
  multiplyMat4,
  testAABB,
  transformAABB,
  OUTSIDE,
  type Frustum,
} from './frustum';
import { SpatialPipeline } from './spatial-pipeline';
import { intersectRayOrientedBox } from './ray-pick';
import { HEAVENLY_BODY_RADIUS, atmosphereColor, atmosphereUniforms } from './atmosphere';
import {
  DEFAULT_SKY,
  DEFAULT_WATER,
  dayFraction,
  normalizeSky,
  normalizeWater,
  skyAt,
  skyState,
  waterAt,
  type SkySettings,
  type SkyState,
  type WaterSettings,
} from './eep';
import {
  DETAIL_TILE_METRES,
  FALLBACK_LAYER_COLORS,
  TERRAIN_LAYERS,
  compositionTexture,
  terrainComposition,
  type TerrainParams,
} from './terrain';
import { fitHud, hudExtents, hudProjection, HUD_SIZE, type HudFit } from './hud';
import {
  WATER_WAVES,
  WATER_NORMAL_SCALE,
  DEFAULT_WATER_HEIGHT,
  computeSkyUniforms,
  computeWaterUniforms,
  isUnderWater,
  readVec3,
  createSkyDome,
  createStarField,
  createWaterPlane,
  type SkyUniforms,
  type WaterUniforms,
} from './sky';

const UNIT_CUBE_BOUNDS = { min: [-0.5, -0.5, -0.5], max: [0.5, 0.5, 0.5] };

/** Distance of the sun light from the origin, in metres; far enough to behave as a directional light. */
const SUN_DISTANCE = 10000;

export const MESH_LOD_ORDER = ['high_lod', 'medium_lod', 'low_lod', 'lowest_lod'] as const;

export interface TextureAnimData {
  mode: number;
  face: number;
  sizeX: number;
  sizeY: number;
  start: number;
  length: number;
  rate: number;
}

/**
 * Selects a mesh LOD from the available tiers using projected angular size
 * (radius / distance) with hysteresis to avoid thrashing at threshold boundaries.
 */
export function selectMeshLod(
  available: Record<string, any> | readonly string[],
  radius: number,
  distance: number,
  currentLod?: string | null,
): string {
  const keys = Array.isArray(available) ? available : Object.keys(available);
  if (keys.length === 0) return 'high_lod';
  const availSet = new Set(keys);
  const ratio = Math.max(0.05, radius) / Math.max(0.1, distance);
  const currentIdx = currentLod ? MESH_LOD_ORDER.indexOf(currentLod as any) : -1;
  const targetIdx = (() => {
    if (currentIdx === 0) {
      if (ratio < 0.015) return 3;
      if (ratio < 0.045) return 2;
      if (ratio < 0.13) return 1;
      return 0;
    }
    if (currentIdx === 1) {
      if (ratio > 0.17) return 0;
      if (ratio < 0.015) return 3;
      if (ratio < 0.045) return 2;
      return 1;
    }
    if (currentIdx === 2) {
      if (ratio > 0.17) return 0;
      if (ratio > 0.065) return 1;
      if (ratio < 0.015) return 3;
      return 2;
    }
    if (currentIdx === 3) {
      if (ratio > 0.17) return 0;
      if (ratio > 0.065) return 1;
      if (ratio > 0.025) return 2;
      return 3;
    }
    if (ratio >= 0.15) return 0;
    if (ratio >= 0.055) return 1;
    if (ratio >= 0.02) return 2;
    return 3;
  })();
  for (let i = targetIdx; i < MESH_LOD_ORDER.length; i++) {
    if (availSet.has(MESH_LOD_ORDER[i])) return MESH_LOD_ORDER[i];
  }
  for (let i = targetIdx - 1; i >= 0; i--) {
    if (availSet.has(MESH_LOD_ORDER[i])) return MESH_LOD_ORDER[i];
  }
  return keys[0];
}

/**
 * Evaluates SL llSetTextureAnim UV parameters (repeat, offset, rotation) at `timeSeconds`.
 */
export function evaluateTextureAnim(
  anim: TextureAnimData | null | undefined,
  timeSeconds: number,
  base: { repeat: [number, number]; offset: [number, number]; rotation: number },
  faceIndex: number,
): { repeat: [number, number]; offset: [number, number]; rotation: number } {
  if (!anim || (anim.mode & 0x01) === 0) return base;
  if (anim.face >= 0 && anim.face !== faceIndex) return base;
  const smooth = (anim.mode & 0x10) !== 0;
  const loop = (anim.mode & 0x02) !== 0;
  const reverse = (anim.mode & 0x04) !== 0;
  const pingPong = (anim.mode & 0x08) !== 0;
  const rotate = (anim.mode & 0x20) !== 0;
  const scale = (anim.mode & 0x40) !== 0;

  let t = timeSeconds * anim.rate;
  if (reverse) t = -t;

  if (rotate) {
    let angle = anim.start + t;
    if (anim.length > 0) {
      const span = anim.length;
      let phase = ((t % span) + span) % span;
      if (pingPong) {
        const cycle = Math.floor(Math.abs(t) / span);
        if (cycle % 2 === 1) phase = span - phase;
      }
      angle = anim.start + (loop ? phase : Math.min(Math.max(t, 0), span));
    }
    return { repeat: base.repeat, offset: base.offset, rotation: base.rotation + angle };
  }

  if (scale) {
    const span = anim.length > 0 ? anim.length : 1;
    let phase = ((t % span) + span) % span;
    if (pingPong && Math.floor(Math.abs(t) / span) % 2 === 1) phase = span - phase;
    const s = Math.max(0.01, anim.start + (loop ? phase : Math.min(Math.max(t, 0), span)));
    return {
      repeat: [base.repeat[0] * s, base.repeat[1] * s],
      offset: base.offset,
      rotation: base.rotation,
    };
  }

  if (smooth) {
    const slide = anim.start + t;
    const offsetU = base.offset[0] + (loop ? slide - Math.floor(slide) : slide);
    return { repeat: base.repeat, offset: [offsetU, base.offset[1]], rotation: base.rotation };
  }

  const cols = Math.max(1, anim.sizeX || 1);
  const rows = Math.max(1, anim.sizeY || 1);
  const totalFrames = Math.max(1, Math.round(anim.length > 0 ? anim.length : cols * rows));
  let rawFrame = Math.floor(t);
  if (pingPong && totalFrames > 1) {
    const period = (totalFrames - 1) * 2;
    const m = ((rawFrame % period) + period) % period;
    rawFrame = m < totalFrames ? m : period - m;
  } else if (loop) {
    rawFrame = ((rawFrame % totalFrames) + totalFrames) % totalFrames;
  } else {
    rawFrame = Math.min(Math.max(rawFrame, 0), totalFrames - 1);
  }
  const frame = Math.floor(anim.start) + rawFrame;
  const col = ((frame % cols) + cols) % cols;
  const row = Math.floor(frame / cols) % rows;
  return {
    repeat: [1 / cols, 1 / rows],
    offset: [(col + 0.5) / cols - 0.5, 0.5 - (row + 0.5) / rows],
    rotation: base.rotation,
  };
}

export class Scene3D extends Utils.EventEmitter {
  public graphics: Graphics3D;
  public camera: Camera3D;

  // Scene objects
  public objects: Map<string, any> = new Map();
  public lights: any[] = [];

  // Grid
  public showGrid: boolean = true;
  public gridSize: number = 256;
  public gridDivisions: number = 16;
  public environment: any = null;
  private terrainLoaded = false;
  private terrainHeights: number[] | null = null;
  private terrainSize = 0;
  private terrainMaterials: (TerrainParams & { textureNames: string[] }) | null = null;
  private terrainCompositionReady = false;

  // Sky, water and culling. Sky/water resources are created in init().
  public showSky = true;
  public showWater = true;
  public cullingEnabled = true;
  public drawDistance = Infinity;
  public waterHeight = DEFAULT_WATER_HEIGHT;
  public underWater = false;
  /** Objects drawn / skipped by frustum culling in the most recent frame. */
  public frameStats = { drawn: 0, culled: 0 };
  private environmentMeshesReady = false;

  /** The HUD currently overlaid on the view, if any. Its prims are objects flagged `hud` with `hudRoot` set to this id. */
  public displayedHud: { rootId: string; size: number; pan: [number, number] } | null = null;
  private skyUniforms: SkyUniforms = computeSkyUniforms(null);
  private waterUniforms: WaterUniforms = computeWaterUniforms(null);
  private skyClearColor: number[] = [0.53, 0.81, 0.92, 1];
  /** Sky, water and light values for the current time of day (EEP day cycle, or the fallback sky frame). */
  public atmosphere: { sky: SkySettings; state: SkyState; water: WaterSettings } = {
    sky: DEFAULT_SKY,
    state: skyState(DEFAULT_SKY),
    water: DEFAULT_WATER,
  };
  private atmosphereBucket = -1;
  /** Wall-clock seconds, used to find the point in the region's day. Replaceable for tests. */
  public wallClock = () => Date.now() / 1000;
  /** Ambient light on objects: from the environment's ambient term when there is one. */
  private ambientColor: number[] = [0.2, 0.2, 0.2];
  /** Region wind, when the simulator's wind layer has been decoded; null means there is no wind data. */
  public windVector: number[] | null = null;
  private now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now()) / 1000;

  // 3D Transform Gizmo
  public selectedObjectId: string | null = null;
  public gizmoMode: 'translate' | 'rotate' | 'scale' = 'translate';
  public gizmoEnabled: boolean = true;
  public activeGizmoAxis: 'x' | 'y' | 'z' | null = null;
  public gizmoHoverAxis: 'x' | 'y' | 'z' | null = null;
  public canModifySelected: boolean = true;
  public editPipeline: any = null;

  public activeGizmo: {
    targetId: string | null;
    mode: 'translate' | 'rotate' | 'scale' | null;
    activeAxis: 'x' | 'y' | 'z' | null;
  } = {
    targetId: null,
    mode: 'translate',
    activeAxis: null,
  };

  public setEditPipeline(pipeline: any) {
    this.editPipeline = pipeline;
  }

  public setGizmoTarget(objectId: string | null, mode?: 'translate' | 'rotate' | 'scale') {
    this.setGizmoSelectedObject(objectId, true);
    this.activeGizmo.targetId = objectId;
    if (mode !== undefined) {
      this.setGizmoMode(mode);
    }
  }

  public getGizmoTarget(): string | null {
    return this.selectedObjectId || this.activeGizmo.targetId || null;
  }

  public applyGizmoTransform(
    objectIdOrDelta: string | { position?: number[]; rotation?: number[]; scale?: number[] },
    maybeDeltaOrPipeline?: any,
    maybePipeline?: any,
  ) {
    let targetId: string | null = null;
    let delta: { position?: number[]; rotation?: number[]; scale?: number[] } | undefined;
    let pipeline: any = null;

    if (typeof objectIdOrDelta === 'string') {
      targetId = objectIdOrDelta;
      delta = maybeDeltaOrPipeline;
      pipeline = maybePipeline || this.editPipeline;
    } else {
      targetId = this.selectedObjectId || this.activeGizmo.targetId;
      delta = objectIdOrDelta;
      pipeline = maybeDeltaOrPipeline || this.editPipeline;
    }

    if (!targetId || !delta) return null;
    const pipe = pipeline || this.editPipeline;
    const obj = this.objects.get(targetId);
    if (!obj) return null;

    const nextPos = delta.position
      ? [
          (obj.position?.[0] || 0) + delta.position[0],
          (obj.position?.[1] || 0) + delta.position[1],
          (obj.position?.[2] || 0) + delta.position[2],
        ]
      : undefined;

    const nextRot = delta.rotation
      ? [
          (obj.rotation?.[0] || 0) + delta.rotation[0],
          (obj.rotation?.[1] || 0) + delta.rotation[1],
          (obj.rotation?.[2] || 0) + delta.rotation[2],
          obj.rotation?.[3] ?? 1,
        ]
      : undefined;

    const nextScale = delta.scale
      ? [
          Math.max(0.01, (obj.scale?.[0] || 1) + delta.scale[0]),
          Math.max(0.01, (obj.scale?.[1] || 1) + delta.scale[1]),
          Math.max(0.01, (obj.scale?.[2] || 1) + delta.scale[2]),
        ]
      : undefined;

    if (pipe && typeof pipe.modifyObject === 'function') {
      return pipe.modifyObject(targetId, {
        position: nextPos,
        rotation: nextRot,
        scale: nextScale,
      });
    }

    if (nextPos) obj.position = nextPos;
    if (nextRot) obj.rotation = nextRot;
    if (nextScale) obj.scale = nextScale;
    return obj;
  }

  public manipulateGizmo(axis: 'x' | 'y' | 'z', amount: number, pipeline?: any) {
    const mode = this.gizmoMode || this.activeGizmo.mode || 'translate';
    const deltaVec = [
      axis === 'x' ? amount : 0,
      axis === 'y' ? amount : 0,
      axis === 'z' ? amount : 0,
    ];

    if (mode === 'translate') {
      return this.applyGizmoTransform({ position: deltaVec }, pipeline);
    } else if (mode === 'rotate') {
      return this.applyGizmoTransform({ rotation: deltaVec }, pipeline);
    } else if (mode === 'scale') {
      return this.applyGizmoTransform({ scale: deltaVec }, pipeline);
    }
    return null;
  }

  public setWindVector(wind: number[]) {
    if (Array.isArray(wind) && wind.length >= 3) {
      this.windVector = [Number(wind[0]) || 0, Number(wind[1]) || 0, Number(wind[2]) || 0];
    }
  }

  /** Forget session geometry and region state while keeping reusable GPU assets. */
  resetWorld() {
    this.objects.clear();
    this.lights = [];
    this.displayedHud = null;
    this.windVector = null;
    this.terrainLoaded = false;
    this.terrainHeights = null;
    this.terrainSize = 0;
    this.terrainMaterials = null;
    this.terrainCompositionReady = false;
    this.showGrid = true;
    this.underWater = false;
    this.setGizmoSelectedObject(null);
    this.setEnvironment(null);
  }

  constructor(graphics: Graphics3D, camera: Camera3D) {
    super();
    this.graphics = graphics;
    this.camera = camera;
  }

  /**
   * Initialize scene
   */
  async init() {
    // Create default primitives
    this.createDefaultPrimitives();
    this.createEnvironmentMeshes();

    // Create grid
    if (this.showGrid) {
      this.createGrid();
    }

    // Add default light
    this.addLight({
      type: 'directional',
      position: [100, 100, 200],
      color: [1, 1, 1],
      intensity: 1.0,
    });

    this.emit('initialized');
  }

  /**
   * Create default primitive meshes
   */
  createDefaultPrimitives() {
    // Cube
    const cube = Primitives3D.createCube(1);
    this.graphics.createMesh('cube', cube.vertices, cube.indices, cube.normals, cube.texCoords);

    // Sphere
    const sphere = Primitives3D.createSphere(0.5, 32, 16);
    this.graphics.createMesh(
      'sphere',
      sphere.vertices,
      sphere.indices,
      sphere.normals,
      sphere.texCoords,
    );

    // Plane
    const plane = Primitives3D.createPlane(10, 10, 10, 10);
    this.graphics.createMesh(
      'plane',
      plane.vertices,
      plane.indices,
      plane.normals,
      plane.texCoords,
    );
    const particleSprite = Primitives3D.createPlane(1, 1);
    this.graphics.createMesh(
      'particle-sprite',
      particleSprite.vertices,
      particleSprite.indices,
      particleSprite.normals,
      particleSprite.texCoords,
    );

    // Cylinder
    const cylinder = Primitives3D.createCylinder(0.5, 0.5, 1, 32);
    this.graphics.createMesh(
      'cylinder',
      cylinder.vertices,
      cylinder.indices,
      cylinder.normals,
      cylinder.texCoords,
    );

    const prism = Primitives3D.createPrism();
    this.graphics.createMesh(
      'prism',
      prism.vertices,
      prism.indices,
      prism.normals,
      prism.texCoords,
    );

    const torus = Primitives3D.createTorus();
    this.graphics.createMesh(
      'torus',
      torus.vertices,
      torus.indices,
      torus.normals,
      torus.texCoords,
    );

    // Transform Gizmo meshes (Translation arrow, Rotation torus, Scale box)
    const arrow = Primitives3D.createArrow();
    this.graphics.createMesh(
      'gizmo-arrow',
      arrow.vertices,
      arrow.indices,
      arrow.normals,
      arrow.texCoords,
    );

    const gizmoTorus = Primitives3D.createTorus(1.0, 0.03, 32, 12);
    this.graphics.createMesh(
      'gizmo-torus',
      gizmoTorus.vertices,
      gizmoTorus.indices,
      gizmoTorus.normals,
      gizmoTorus.texCoords,
    );

    const gizmoScale = Primitives3D.createScaleHandle();
    this.graphics.createMesh(
      'gizmo-scale',
      gizmoScale.vertices,
      gizmoScale.indices,
      gizmoScale.normals,
      gizmoScale.texCoords,
    );

    // Until LLMesh/JP2 decoding is available in WebGL, uploaded mesh and sculpt
    // assets get an unmistakable non-cube proxy rather than silently vanishing.
    const assetProxy = Primitives3D.createTorus(0.28, 0.22, 16, 8);
    this.graphics.createMesh(
      'asset-proxy',
      assetProxy.vertices,
      assetProxy.indices,
      assetProxy.normals,
      assetProxy.texCoords,
    );
  }

  /** Sky dome, star field and water plane (shaders live in sky.ts). */
  createEnvironmentMeshes() {
    const dome = createSkyDome(2);
    this.graphics.createMesh('sky-dome', dome.vertices, dome.indices);
    const stars = createStarField(500);
    this.graphics.createMesh('sky-stars', stars.vertices, stars.indices);
    const water = createWaterPlane();
    this.graphics.createMesh('water-plane', water.vertices, water.indices);
    this.environmentMeshesReady = true;
  }

  /**
   * Create grid
   */
  createGrid() {
    const grid = Primitives3D.createGrid(this.gridSize, this.gridDivisions);
    this.graphics.createMesh('grid', grid.vertices, grid.indices, grid.normals, grid.texCoords);
  }

  addAssetMesh(
    assetId: string,
    geometry: {
      vertices: number[];
      indices: number[];
      normals?: number[];
      texCoords?: number[];
      parts?: any[];
      lods?: Record<
        string,
        {
          vertices: number[];
          indices: number[];
          normals?: number[];
          texCoords?: number[];
          parts?: any[];
        }
      >;
    },
  ) {
    const registerParts = (
      geom: {
        vertices: number[];
        indices: number[];
        normals?: number[];
        texCoords?: number[];
        parts?: any[];
      },
      prefix: string,
    ) => {
      const parts = geom.parts?.length ? geom.parts : [geom];
      return parts.map((part, index) => {
        const name = `${prefix}:${index}`;
        const skin =
          Array.isArray(part.joints) && Array.isArray(part.jointWeights)
            ? { joints: part.joints, weights: part.jointWeights }
            : undefined;
        try {
          this.graphics.createMesh(
            name,
            part.vertices,
            part.indices,
            part.normals,
            part.texCoords,
            undefined,
            skin,
          );
          return { mesh: name, materialIndex: Number(part.materialIndex ?? index) };
        } catch (err) {
          console.warn(
            `[Scene3D] Failed to register mesh ${name}, falling back to asset proxy:`,
            err,
          );
          return { mesh: 'asset-proxy', materialIndex: Number(part.materialIndex ?? index) };
        }
      });
    };

    const primary = registerParts(geometry, `asset:${assetId}`);
    if (geometry.lods && typeof geometry.lods === 'object') {
      const lodMap: Record<string, Array<{ mesh: string; materialIndex: number }>> = {};
      for (const lodName of MESH_LOD_ORDER) {
        const lodGeom = geometry.lods[lodName];
        if (!lodGeom) continue;
        lodMap[lodName] =
          lodName === 'high_lod' ? primary : registerParts(lodGeom, `asset:${assetId}:${lodName}`);
      }
      if (Object.keys(lodMap).length > 0) {
        (primary as any).lods = lodMap;
      }
    }
    return primary;
  }

  /** Register the faces of a generated prim volume; returns one draw per face (material index = texture-entry face). */
  addVolumeMeshes(
    key: string,
    faces: Array<{
      faceIndex: number;
      vertices: number[];
      indices: number[];
      normals?: number[];
      texCoords?: number[];
    }>,
  ) {
    return faces.map((face) => {
      const name = `volume:${key}:${face.faceIndex}`;
      this.graphics.createMesh(name, face.vertices, face.indices, face.normals, face.texCoords);
      return { mesh: name, materialIndex: face.faceIndex };
    });
  }

  /** Register a skinned mesh (joint indices + weights per vertex) under `name`. */
  addSkinnedMesh(
    name: string,
    geometry: { vertices: number[]; indices: number[]; normals?: number[]; texCoords?: number[] },
    skin: { joints: number[]; weights: number[] },
  ) {
    this.graphics.createMesh(
      name,
      geometry.vertices,
      geometry.indices,
      geometry.normals,
      geometry.texCoords,
      undefined,
      skin,
    );
    return name;
  }

  addAssetTexture(assetId: string, width: number, height: number, rgba: Uint8Array) {
    return this.graphics.createTexture(`texture:${assetId}`, width, height, rgba);
  }

  /** Replace the flat helper grid with the simulator's height field. */
  setTerrain(heights: number[], size = 256) {
    if (!Array.isArray(heights) || size < 2 || heights.length < size * size) return false;
    // A simulator region supplies one height sample per metre.  Keep every sample for the
    // normal 256x256 height field: reducing it to 128 cells moves the intervening vertices onto
    // rounded sample positions and makes the rendered ground cut through (or sit below) prims
    // whose placement was calculated from the original terrain.  255 cells still fit exactly in
    // WebGL's unsigned-short index range (256 * 256 vertices, last index 65535).
    const cells = Math.min(255, size - 1);
    const vertices: number[] = [],
      normals: number[] = [],
      texCoords: number[] = [],
      indices: number[] = [];
    const sample = (x: number, y: number) =>
      Number(heights[Math.min(size - 1, y) * size + Math.min(size - 1, x)]) || 0;
    for (let y = 0; y <= cells; y++) {
      const sy = Math.round((y * (size - 1)) / cells);
      for (let x = 0; x <= cells; x++) {
        const sx = Math.round((x * (size - 1)) / cells);
        vertices.push(sx, sy, sample(sx, sy));
        const dx = sample(Math.min(size - 1, sx + 1), sy) - sample(Math.max(0, sx - 1), sy);
        const dy = sample(sx, Math.min(size - 1, sy + 1)) - sample(sx, Math.max(0, sy - 1));
        const length = Math.hypot(dx, dy, 2) || 1;
        normals.push(-dx / length, -dy / length, 2 / length);
        texCoords.push(sx / (size - 1), sy / (size - 1));
      }
    }
    for (let y = 0; y < cells; y++)
      for (let x = 0; x < cells; x++) {
        const a = y * (cells + 1) + x,
          b = a + 1,
          c = a + cells + 1,
          d = c + 1;
        indices.push(a, b, c, b, d, c);
      }
    this.graphics.createMesh('terrain', vertices, indices, normals, texCoords);
    this.terrainLoaded = true;
    this.terrainHeights = Array.from(heights, Number);
    this.terrainSize = size;
    this.buildTerrainComposition();
    return true;
  }

  /**
   * Texture the terrain like the official viewer: four detail textures blended by height + noise,
   * measured against per-corner start heights and ranges (SW, SE, NW, NE). `textureNames` are the
   * graphics texture names of the four layers; any not loaded yet show a fallback colour.
   */
  setTerrainMaterials(materials: TerrainParams & { textureNames: string[] }) {
    if (!materials || materials.startHeights?.length < 4 || materials.heightRanges?.length < 4)
      return false;
    this.terrainMaterials = materials;
    this.buildTerrainComposition();
    return true;
  }

  private buildTerrainComposition() {
    this.terrainCompositionReady = false;
    const materials = this.terrainMaterials;
    if (!materials || !this.terrainHeights || !this.terrainSize) return;
    const values = terrainComposition(this.terrainHeights, this.terrainSize, materials);
    this.graphics.createTexture(
      'terrain:composition',
      this.terrainSize,
      this.terrainSize,
      compositionTexture(values, this.terrainSize),
    );
    this.terrainCompositionReady = true;
  }

  /** True when the terrain is drawn with height-blended detail textures. */
  get terrainTextured() {
    return this.terrainLoaded && this.terrainCompositionReady;
  }

  setEnvironment(environment: any) {
    this.environment = environment || null;
    const sky = environment?.sky || environment?.currentSky || {};
    this.skyUniforms = computeSkyUniforms(sky);
    this.atmosphereBucket = -1;
    this.updateAtmosphere();
  }

  /**
   * Recompute sky, water and lighting for the current time of day. With a region day cycle the
   * sun, moon and colours follow the clock (as the official viewer does); otherwise the single
   * sky frame the environment carries is used. Cheap enough to call every frame: it only works
   * when the two-second time bucket changes.
   */
  private updateAtmosphere() {
    const environment = this.environment;
    const bucket = Math.floor(this.wallClock() / 2);
    if (bucket === this.atmosphereBucket) return;
    this.atmosphereBucket = bucket;

    let sky: SkySettings, water: WaterSettings, state: SkyState;
    const cycle = environment?.dayCycle;
    const hasCycle = cycle && (cycle.tracks?.length || Object.keys(cycle.frames || {}).length);
    if (hasCycle) {
      const fraction = dayFraction(
        this.wallClock(),
        Number(environment.dayLength),
        Number(environment.dayOffset) || 0,
      );
      sky = skyAt(cycle, fraction);
      water = waterAt(cycle, fraction);
      state = skyState(sky);
    } else {
      const frame = environment?.sky || environment?.currentSky;
      sky = frame ? normalizeSky(frame) : DEFAULT_SKY;
      water = normalizeWater(environment?.water);
      const sun = Array.isArray(frame?.sunDirection)
        ? (frame.sunDirection.slice(0, 3).map(Number) as [number, number, number])
        : undefined;
      state = skyState(
        sky,
        sun ? { sun, moon: sun.map((v: number) => -v) as [number, number, number] } : {},
      );
    }
    this.atmosphere = { sky, state, water };

    // Light on objects: sunlight (or moonlight) after atmospheric attenuation, plus ambient.
    const light = this.lights[0];
    const direction = state.lightDirection;
    const diffuse = state.sunUp ? state.sunDiffuse : state.moonDiffuse;
    const ambient = state.sunUp
      ? state.sunAmbient.map((v) => Math.pow(Math.max(0, v), 0.9) * 0.57)
      : state.moonAmbient;
    if (light) {
      light.position = direction.map((v) => v * SUN_DISTANCE);
      light.color = diffuse.map((v) => Math.max(0, Math.min(1, v)));
    }
    this.ambientColor = ambient.map((v) => Math.max(0, Math.min(1, v)));

    // Clear colour: the sky near the zenith, tone mapped (the dome covers it, but it shows through gaps).
    const zenith = atmosphereColor(sky, state, [0, 0, 1]).map((v) =>
      Math.pow(1 - Math.exp(-v * 1.2), 1 / 2.2),
    );
    this.skyClearColor = [...zenith, 1];
    if (!this.underWater) this.graphics.setClearColor(this.skyClearColor);
    this.waterUniforms = computeWaterUniforms({ waterFogColor: water.fogColor }, this.waterHeight);
  }

  /** Region water level in metres (RegionHandshake WaterHeight). */
  setWaterHeight(height: number) {
    if (!Number.isFinite(height)) return false;
    this.waterHeight = height;
    this.waterUniforms = { ...this.waterUniforms, height };
    return true;
  }

  /**
   * Add object to scene
   */
  /** Show one worn HUD over the world (or none). `size` is the fraction of the view height its largest side fills. */
  setDisplayedHud(
    rootId: string | null,
    size: number = HUD_SIZE.initial,
    pan: [number, number] = [0, 0],
  ) {
    this.displayedHud = rootId
      ? { rootId, size: Math.max(HUD_SIZE.min, Math.min(HUD_SIZE.max, size)), pan }
      : null;
  }

  addObject(id: string, config: any) {
    const object = {
      id,
      mesh: config.mesh || 'cube',
      meshes: config.meshes || null,
      position: config.position || [0, 0, 0],
      rotation: config.rotation || [0, 0, 0],
      scale: config.scale || [1, 1, 1],
      color: config.color || [1, 1, 1, 1],
      material: config.material || 'basic',
      texture: config.texture,
      faces: config.faces || [],
      reflectionProbe: config.reflectionProbe || null,
      visible: config.visible !== false,
      // HUD prims are kept out of the world and drawn only by the HUD pass.
      hud: Boolean(config.hud),
      hudRoot: config.hudRoot ?? null,
      // Packed joint matrices (see skinning.ts packJointRows) for rigged meshes.
      skin: config.skin || null,
      // Flexible prim parameters, and the chain pose the world updates each frame (see flexible.ts).
      flexi: config.flexi || null,
      flexiSections: config.flexiSections || null,
    };

    this.objects.set(id, object);
    this.emit('object_added', object);
    return object;
  }

  /**
   * Remove object from scene
   */
  removeObject(id: string) {
    const object = this.objects.get(id);
    if (object) {
      if (this.selectedObjectId === id) {
        this.setGizmoSelectedObject(null);
      }
      this.objects.delete(id);
      this.emit('object_removed', object);
    }
  }

  setGizmoSelectedObject(id: string | null, canModify: boolean = true) {
    this.selectedObjectId = id;
    this.activeGizmo.targetId = id;
    this.canModifySelected = canModify;
    if (!id || !canModify) {
      this.activeGizmoAxis = null;
      this.gizmoHoverAxis = null;
      this.activeGizmo.activeAxis = null;
    }
  }

  setGizmoMode(mode: 'translate' | 'rotate' | 'scale') {
    this.gizmoMode = mode;
    this.activeGizmo.mode = mode;
  }

  getGizmoMode(): 'translate' | 'rotate' | 'scale' {
    return this.gizmoMode;
  }

  setGizmoEnabled(enabled: boolean) {
    this.gizmoEnabled = enabled;
  }

  setActiveGizmoAxis(axis: 'x' | 'y' | 'z' | null) {
    this.activeGizmoAxis = axis;
    this.activeGizmo.activeAxis = axis;
  }

  setGizmoHoverAxis(axis: 'x' | 'y' | 'z' | null) {
    this.gizmoHoverAxis = axis;
  }

  /**
   * Calculate gizmo scale maintaining uniform pixel-space screen size regardless of camera distance.
   */
  getGizmoScale(position: number[]): number {
    const camPos = this.camera.position;
    const dist = Math.hypot(
      position[0] - camPos[0],
      position[1] - camPos[1],
      position[2] - camPos[2],
    );
    return Math.max(0.1, dist * 0.15);
  }

  /**
   * Get model matrix for a gizmo axis handle aligned to X, Y, or Z.
   */
  getGizmoAxisMatrix(position: number[], scaleFactor: number, axis: 'x' | 'y' | 'z'): Float32Array {
    const m = this.mat4Identity();
    this.mat4Scale(m, [scaleFactor, scaleFactor, scaleFactor]);
    if (axis === 'x') {
      // Rotate +Z to +X: rotate by +90 deg around Y
      this.mat4RotateY(m, Math.PI / 2);
    } else if (axis === 'y') {
      // Rotate +Z to +Y: rotate by -90 deg around X
      this.mat4RotateX(m, -Math.PI / 2);
    }
    // For 'z', identity rotation points along +Z
    this.mat4Translate(m, position);
    return m;
  }

  /**
   * Render 3D transform gizmo handles for the selected object with depth testing configured
   * so handles remain visible through foreground terrain or transparent materials.
   */
  renderGizmo(viewMatrix: Float32Array, projectionMatrix: Float32Array) {
    if (!this.gizmoEnabled || !this.selectedObjectId || !this.canModifySelected) return;
    const object = this.objects.get(this.selectedObjectId);
    if (!object || !object.visible || object.hud) return;

    const gizmoScale = this.getGizmoScale(object.position);
    const meshName =
      this.gizmoMode === 'rotate'
        ? 'gizmo-torus'
        : this.gizmoMode === 'scale'
          ? 'gizmo-scale'
          : 'gizmo-arrow';

    const axes: Array<{ axis: 'x' | 'y' | 'z'; baseColor: [number, number, number, number] }> = [
      { axis: 'x', baseColor: [0.95, 0.2, 0.2, 1.0] },
      { axis: 'y', baseColor: [0.2, 0.85, 0.2, 1.0] },
      { axis: 'z', baseColor: [0.2, 0.45, 1.0, 1.0] },
    ];

    const activeColor: [number, number, number, number] = [1.0, 0.9, 0.15, 1.0];
    const light = this.lights[0] || { position: [100, 100, 200], color: [1, 1, 1] };

    for (const { axis, baseColor } of axes) {
      const isHighlighted = this.activeGizmoAxis === axis || this.gizmoHoverAxis === axis;
      const color = isHighlighted ? activeColor : baseColor;
      const modelMatrix = this.getGizmoAxisMatrix(object.position, gizmoScale, axis);
      const normalMatrix = this.mat3FromMat4(modelMatrix);

      this.graphics.drawMesh(
        meshName,
        'basic',
        {
          uModelMatrix: modelMatrix,
          uViewMatrix: viewMatrix,
          uProjectionMatrix: projectionMatrix,
          uNormalMatrix: normalMatrix,
          uLightPos: new Float32Array(light.position),
          uLightColor: new Float32Array(light.color),
          uAmbientColor: new Float32Array([0.9, 0.9, 0.9]),
          uColor: new Float32Array(color),
          uUseTexture: false,
          uTexTransform: new Float32Array([1, 1, 0, 0]),
          uTexRotation: 0,
          uUsePbr: false,
          uFullBright: true,
          uCameraPos: new Float32Array(this.camera.position),
          uMetallic: 0,
          uRoughness: 1,
          uEmissive: new Float32Array([0, 0, 0]),
          uUseMetallicRoughnessTexture: false,
          uUseNormalTexture: false,
          uUseEmissiveTexture: false,
          uAlphaMode: 0,
          uAlphaCutoff: 0.5,
          uDoubleSided: true,
        },
        { depthTest: false, depthWrite: false, cullFace: false },
      );
    }
  }

  /**
   * Ray-pick against gizmo handles for active transform manipulation.
   */
  pickGizmo(ray: { origin: number[]; direction: number[] }): {
    id: string;
    distance: number;
    point: number[];
    isGizmo: true;
    gizmoAxis: 'x' | 'y' | 'z';
    gizmoMode: 'translate' | 'rotate' | 'scale';
    objectId: string;
  } | null {
    if (!this.gizmoEnabled || !this.selectedObjectId || !this.canModifySelected) return null;
    const object = this.objects.get(this.selectedObjectId);
    if (!object || !object.visible || object.hud) return null;

    const gizmoScale = this.getGizmoScale(object.position);
    const axes: Array<'x' | 'y' | 'z'> = ['x', 'y', 'z'];
    let bestHit: {
      id: string;
      distance: number;
      point: number[];
      isGizmo: true;
      gizmoAxis: 'x' | 'y' | 'z';
      gizmoMode: 'translate' | 'rotate' | 'scale';
      objectId: string;
    } | null = null;

    if (this.gizmoMode === 'translate' || this.gizmoMode === 'scale') {
      const min = [-0.18, -0.18, 0];
      const max = [0.18, 0.18, 1.05];
      for (const axis of axes) {
        const model = this.getGizmoAxisMatrix(object.position, gizmoScale, axis);
        const distance = intersectRayOrientedBox(ray, model, min, max);
        if (distance !== null && distance > 0 && (!bestHit || distance < bestHit.distance)) {
          const point = ray.origin.map(
            (val: number, idx: number) => val + ray.direction[idx] * distance,
          );
          bestHit = {
            id: `gizmo:${this.gizmoMode}:${axis}`,
            distance,
            point,
            isGizmo: true,
            gizmoAxis: axis,
            gizmoMode: this.gizmoMode,
            objectId: this.selectedObjectId,
          };
        }
      }
    } else if (this.gizmoMode === 'rotate') {
      const center = object.position;
      const targetRadius = gizmoScale;
      const ringThickness = gizmoScale * 0.25;

      for (const axis of axes) {
        const normal = axis === 'x' ? [1, 0, 0] : axis === 'y' ? [0, 1, 0] : [0, 0, 1];
        const denom =
          ray.direction[0] * normal[0] +
          ray.direction[1] * normal[1] +
          ray.direction[2] * normal[2];
        if (Math.abs(denom) > 1e-5) {
          const t =
            ((center[0] - ray.origin[0]) * normal[0] +
              (center[1] - ray.origin[1]) * normal[1] +
              (center[2] - ray.origin[2]) * normal[2]) /
            denom;
          if (t > 0 && (!bestHit || t < bestHit.distance)) {
            const hitPoint = [
              ray.origin[0] + ray.direction[0] * t,
              ray.origin[1] + ray.direction[1] * t,
              ray.origin[2] + ray.direction[2] * t,
            ];
            const distFromCenter = Math.hypot(
              hitPoint[0] - center[0],
              hitPoint[1] - center[1],
              hitPoint[2] - center[2],
            );
            if (Math.abs(distFromCenter - targetRadius) <= ringThickness) {
              bestHit = {
                id: `gizmo:rotate:${axis}`,
                distance: t,
                point: hitPoint,
                isGizmo: true,
                gizmoAxis: axis,
                gizmoMode: 'rotate',
                objectId: this.selectedObjectId,
              };
            }
          }
        }
      }
    }

    return bestHit;
  }

  /**
   * Update object
   */
  updateObject(id: string, updates: any) {
    const object = this.objects.get(id);
    if (object) {
      Object.assign(object, updates);
      this.emit('object_updated', object);
    }
  }

  /**
   * Add light
   */
  addLight(config: any) {
    const light = {
      id: config.id || Utils.generateUUID(),
      type: config.type || 'point',
      position: config.position || [0, 0, 0],
      color: config.color || [1, 1, 1],
      intensity: config.intensity || 1.0,
    };

    this.lights.push(light);
    this.emit('light_added', light);
    return light;
  }

  /**
   * Render scene
   */
  render() {
    this.updateAtmosphere();
    this.renderMirrors();
    // Clear
    this.graphics.clear();

    // Get matrices
    const viewMatrix = this.camera.getViewMatrix();
    const projectionMatrix = this.camera.getProjectionMatrix();
    const frustum = this.cullingEnabled
      ? extractFrustum(multiplyMat4(projectionMatrix, viewMatrix))
      : null;

    // Below the surface the sky is not visible; show the water tint instead.
    const waterActive = this.showWater && this.terrainLoaded && this.environmentMeshesReady;
    const underWater = waterActive && isUnderWater(this.camera.position[2], this.waterHeight);
    if (underWater !== this.underWater) {
      this.underWater = underWater;
      const tint = this.waterUniforms.color.map((value) => value * 0.6);
      this.graphics.setClearColor(underWater ? [...tint, 1] : this.skyClearColor);
      this.graphics.clear();
    }

    // Render grid first
    if (this.showGrid || this.terrainLoaded) {
      this.renderGrid(viewMatrix, projectionMatrix);
    }

    // Opaque geometry writes depth first. Alpha-blended faces are rendered
    // back-to-front afterwards so trees, windows and hair do not disappear as
    // insertion order changes while simulator updates stream in.
    let culled = 0;
    const visible = [...this.objects.values()].filter((object) => {
      if (!object.visible || object.hud) return false;
      const bounds = this.objectLocalBounds(object);
      // Account for the whole scaled mesh, so large prims crossing the distance
      // boundary stay visible even when their origin is beyond it.
      const radius = bounds
        ? Math.hypot(
            ...bounds.max.map(
              (v, i) => Math.max(Math.abs(v), Math.abs(bounds.min[i])) * Math.abs(object.scale[i]),
            ),
          )
        : Infinity;
      const distance = Math.hypot(
        ...object.position.map((v: number, i: number) => v - this.camera.position[i]),
      );
      if (distance - radius > this.drawDistance || this.isCulled(object, frustum)) {
        culled++;
        return false;
      }
      return true;
    });
    this.frameStats = { drawn: visible.length, culled };
    const transparent = (object: any) => this.isTransparent(object);
    const distanceSquared = (object: any) =>
      object.position.reduce(
        (sum: number, value: number, index: number) =>
          sum + (value - this.camera.position[index]) ** 2,
        0,
      );
    visible
      .filter((object) => !transparent(object))
      .forEach((object) => this.renderObject(object, viewMatrix, projectionMatrix));

    // The sky is drawn after opaque geometry at the far plane, so it only
    // shades pixels nothing else covered instead of overdrawing the screen.
    if (this.showSky && this.environmentMeshesReady && !underWater)
      this.renderSky(viewMatrix, projectionMatrix);
    if (waterActive && !underWater) this.renderWater(viewMatrix, projectionMatrix);

    visible
      .filter(transparent)
      .sort((a, b) => distanceSquared(b) - distanceSquared(a))
      .forEach((object) => this.renderObject(object, viewMatrix, projectionMatrix));

    // Render 3D transform gizmo for selected object before HUD
    this.renderGizmo(viewMatrix, projectionMatrix);

    // The HUD goes last, over everything, in its own orthographic view.
    this.renderHud();
  }

  /**
   * Whether a face is drawn alpha-blended: an explicit material mode wins; with
   * none, a translucent colour or a texture with transparent pixels blends, as
   * viewers do for legacy faces.
   */
  private faceBlendMode(object: any, face: any): 0 | 1 | 2 {
    const mode = face?.pbr?.alphaMode;
    if (mode === 'MASK' || mode === 1) return 1;
    if (mode === 'BLEND' || mode === 2) return 2;
    if (mode !== undefined && mode !== null) return 0;
    // Legacy SL PRIM_ALPHA_MODE: 0=NONE, 1=BLEND, 2=MASK, 3=EMISSIVE.
    if (face?.alphaMode === 2 || face?.alphaMode === 'MASK') return 1;
    if (face?.alphaMode === 1 || face?.alphaMode === 'BLEND') return 2;
    if (face?.alphaMode === 0 || face?.alphaMode === 3) return 0;
    const colourAlpha = Number((face?.color ?? object.color)?.[3] ?? 1);
    const texture = object.mirrorTexture || face?.texture || object.texture;
    return colourAlpha < 0.99 || this.graphics.textureHasAlpha?.(texture) ? 2 : 0;
  }

  /** True when any face of an object is drawn blended, so it belongs in the back-to-front pass. */
  private isTransparent(object: any) {
    const faces = object.faces?.length ? object.faces : [undefined];
    return faces.some((face: any) => this.faceBlendMode(object, face) === 2);
  }

  /** Placement of the displayed HUD: the fit over its prims' extents and the prims themselves. */
  private hudSetup(): { fit: HudFit; prims: Array<{ object: any; local: Float32Array }> } | null {
    const displayed = this.displayedHud;
    if (!displayed) return null;
    const prims = [...this.objects.values()]
      .filter(
        (object) => object.hud && object.hudRoot === displayed.rootId && object.visible !== false,
      )
      .map((object) => ({
        object,
        local: this.calculateModelMatrix(object.position, object.rotation, object.scale),
      }));
    if (!prims.length) return null;
    // Measure each prim's real mesh bounds (the unit cube when unknown) through the same matrix it is drawn with.
    const boxes = prims.map(({ object, local }) => {
      const bounds = this.objectLocalBounds(object) || UNIT_CUBE_BOUNDS;
      return { local, bounds };
    });
    const extents = hudExtents(
      boxes.map(({ local, bounds }) => {
        // Express the transformed bounds as a prim so the shared extents code can measure it.
        const world = transformAABB(local, bounds.min, bounds.max);
        return {
          position: [
            (world.min[0] + world.max[0]) / 2,
            (world.min[1] + world.max[1]) / 2,
            (world.min[2] + world.max[2]) / 2,
          ],
          rotation: [0, 0, 0, 1],
          scale: [
            world.max[0] - world.min[0],
            world.max[1] - world.min[1],
            world.max[2] - world.min[2],
          ],
        };
      }),
    );
    return { fit: fitHud(extents, displayed.size, displayed.pan), prims };
  }

  private hudAspect() {
    return Number((this.camera as any).aspect) || 1;
  }

  /** Draw the displayed HUD over the finished world frame. */
  renderHud() {
    const setup = this.hudSetup();
    if (!setup) return;
    const { fit, prims } = setup;
    const identity = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
    const projection = hudProjection(this.hudAspect());
    this.graphics.clearDepth?.();
    // Opaque prims first, then blended ones from far to near (screen -z is away from the viewer).
    const depthOf = ({ local }: { local: Float32Array }) =>
      fit.matrix[2] * local[12] +
      fit.matrix[6] * local[13] +
      fit.matrix[10] * local[14] +
      fit.matrix[14];
    const ordered = [
      ...prims.filter(({ object }) => !this.isTransparent(object)),
      ...prims
        .filter(({ object }) => this.isTransparent(object))
        .sort((a, b) => depthOf(a) - depthOf(b)),
    ];
    for (const { object, local } of ordered) {
      // HUDs are not lit by the sun: they are drawn full-bright, as Lumiya does (no Windlight lighting).
      this.renderObject(object, identity, projection, {
        model: multiplyMat4(fit.matrix, local),
        fullBright: true,
      });
    }
  }

  /** Find the HUD prim under a screen point, nearest the viewer first. Distance is in view units. */
  pickHud(screenX: number, screenY: number, width: number, height: number) {
    const setup = this.hudSetup();
    if (!setup || !(width > 0) || !(height > 0)) return null;
    const x = ((2 * screenX) / width - 1) * this.hudAspect();
    const y = 1 - (2 * screenY) / height;
    const ray = { origin: [x, y, 50], direction: [0, 0, -1] };
    let best: { id: string; distance: number; point: number[] } | null = null;
    for (const { object, local } of setup.prims) {
      const bounds = this.objectLocalBounds(object) || UNIT_CUBE_BOUNDS;
      const distance = intersectRayOrientedBox(
        ray,
        multiplyMat4(setup.fit.matrix, local),
        bounds.min,
        bounds.max,
      );
      if (distance === null || (best && distance >= best.distance)) continue;
      best = { id: object.id, distance, point: [x, y, 50 - distance] };
    }
    return best;
  }

  /** Atmospheric sky dome (sun, moon, haze glow) plus optional stars, pinned to the far plane. */
  private renderSky(viewMatrix: Float32Array, projectionMatrix: Float32Array) {
    const skyView = new Float32Array(viewMatrix);
    skyView[12] = 0;
    skyView[13] = 0;
    skyView[14] = 0;
    const { sky, state } = this.atmosphere;
    this.graphics.drawMesh(
      'sky-dome',
      'sky',
      {
        uSkyViewMatrix: skyView,
        uProjectionMatrix: projectionMatrix,
        ...atmosphereUniforms(sky, state),
        uSunDir: new Float32Array(state.sunDirection),
        uMoonDir: new Float32Array(state.moonDirection),
        uSunRadius: HEAVENLY_BODY_RADIUS * Math.max(0.2, Math.min(sky.sunScale, 4)),
        uMoonRadius: HEAVENLY_BODY_RADIUS * Math.max(0.2, Math.min(sky.moonScale, 4)),
        uMoonBrightness: Math.max(0, sky.moonBrightness),
        uMoonUp: state.moonUp ? 1 : 0,
      },
      { depthWrite: false, cullFace: false },
    );
    // EEP star brightness is 0..250 (0 by day); the fallback frames carry 0..1.
    const stars = this.environment?.dayCycle
      ? Math.max(0, Math.min(1, sky.starBrightness / 250))
      : this.skyUniforms.starBrightness;
    if (stars > 0) {
      this.graphics.drawMesh(
        'sky-stars',
        'stars',
        {
          uSkyViewMatrix: skyView,
          uProjectionMatrix: projectionMatrix,
          uStarColor: new Float32Array([1, 1, 1, stars]),
        },
        { mode: 'points', depthWrite: false, blend: true, cullFace: false },
      );
    }
  }

  /** Animated four-wave water surface at the region water level. */
  private renderWater(viewMatrix: Float32Array, projectionMatrix: Float32Array) {
    const light = this.lights[0] || { position: [100, 100, 200], color: [1, 1, 1] };
    this.graphics.drawMesh(
      'water-plane',
      'water',
      {
        uViewMatrix: viewMatrix,
        uProjectionMatrix: projectionMatrix,
        uWaterHeight: this.waterHeight,
        uCameraPos: new Float32Array(this.camera.position),
        ...atmosphereUniforms(this.atmosphere.sky, this.atmosphere.state),
        uFogColor: new Float32Array(this.atmosphere.water.fogColor),
        uFogDensity: this.atmosphere.water.fogDensity,
        uFresnelScale: this.atmosphere.water.fresnelScale,
        uFresnelOffset: this.atmosphere.water.fresnelOffset,
        uLightDir: new Float32Array(this.atmosphere.state.lightDirection),
        uLightColor: new Float32Array(light.color),
        uSurfaceAmbient: new Float32Array(this.ambientColor),
        // Wrap so float precision does not degrade the phase over long sessions.
        uTime: this.now() % 1000,
        uPixelAngle: this.pixelAngle(),
        uNormalScale: WATER_NORMAL_SCALE,
        uFrequency: new Float32Array(WATER_WAVES.frequency),
        uPhase: new Float32Array(WATER_WAVES.phase),
        uAmplitude: new Float32Array(WATER_WAVES.amplitude),
        uDirection: new Float32Array(WATER_WAVES.direction),
      },
      { depthWrite: false, blend: true, cullFace: false },
    );
  }

  /** Approximate angle subtended by one screen pixel, used to filter sub-pixel water ripples. */
  private pixelAngle() {
    const height = (this.graphics as any).canvas?.height || 720;
    const fov = Number(this.camera.fov) || 60;
    return (2 * Math.tan((fov * Math.PI) / 360)) / height;
  }

  /** Meshes drawn for an object, falling back to its single mesh. */
  private objectDraws(object: any) {
    return object.meshes?.length ? object.meshes : [{ mesh: object.mesh, materialIndex: 0 }];
  }

  /** Union of the local-space bounds of every mesh the object draws, or null if any is unknown. */
  private objectLocalBounds(object: any): { min: number[]; max: number[] } | null {
    if (typeof this.graphics.getMeshBounds !== 'function') return null;
    // A posed rig can extend beyond its bind-pose bounds, so never cull or box-pick it by them.
    if (object.skin) return null;
    const min = [Infinity, Infinity, Infinity];
    const max = [-Infinity, -Infinity, -Infinity];
    for (const draw of this.objectDraws(object)) {
      const bounds = this.graphics.getMeshBounds(draw.mesh);
      if (!bounds) return null;
      for (let axis = 0; axis < 3; axis++) {
        min[axis] = Math.min(min[axis], bounds.min[axis]);
        max[axis] = Math.max(max[axis], bounds.max[axis]);
      }
    }
    return min.every(Number.isFinite) ? { min, max } : null;
  }

  /** True when the object's world bounds are entirely outside the frustum. Unknown bounds are never culled. */
  private isCulled(object: any, frustum: Frustum | null) {
    if (!frustum) return false;
    const local = this.objectLocalBounds(object);
    if (!local) return false;
    const pipeline = SpatialPipeline.getInstance();
    const model = this.calculateModelMatrix(object.position, object.rotation, object.scale);
    const world = pipeline.transformAABB(model, local.min, local.max);
    return pipeline.testAABB(frustum, world.min, world.max) === OUTSIDE;
  }

  /**
   * Find the nearest visible object under a screen point using each object's
   * oriented bounding box. Terrain and water are not pickable yet. Distance is
   * in world metres from the camera.
   */
  pick(screenX: number, screenY: number, width: number, height: number) {
    if (typeof this.camera.screenToWorldRay !== 'function') return null;
    const ray = this.camera.screenToWorldRay(screenX, screenY, width, height);
    if (!ray) return null;

    // Check gizmo first so interactive handles always have picking precedence over background objects
    const gizmoHit = this.pickGizmo(ray);
    if (gizmoHit) return gizmoHit;

    let best: { id: string; distance: number; point: number[] } | null = null;
    for (const object of this.objects.values()) {
      if (!object.visible || object.hud) continue;
      // Meshes without known bounds are treated as the unit cube prims are scaled from.
      const local = this.objectLocalBounds(object) || UNIT_CUBE_BOUNDS;
      const model = this.calculateModelMatrix(object.position, object.rotation, object.scale);
      const distance = intersectRayOrientedBox(ray, model, local.min, local.max);
      if (distance === null || (best && distance >= best.distance)) continue;
      best = {
        id: object.id,
        distance,
        point: ray.origin.map(
          (value: number, axis: number) => value + ray.direction[axis] * distance,
        ),
      };
    }
    return best;
  }

  private renderMirrors() {
    const mirrors = [...this.objects.values()].filter(
      (object) => object.visible && object.reflectionProbe?.mirror,
    );
    for (const mirror of mirrors.slice(0, 2)) {
      const targetName = this.graphics.createRenderTarget(`mirror:${mirror.id}`, 256, 256);
      if (!this.graphics.beginRenderTarget(targetName)) continue;
      const [rx, ry, rz] = mirror.rotation;
      const sx = Math.sin(rx),
        cx = Math.cos(rx),
        sy = Math.sin(ry),
        cy = Math.cos(ry),
        sz = Math.sin(rz),
        cz = Math.cos(rz);
      const normal = [cz * sy * cx + sz * sx, sz * sy * cx - cz * sx, cy * cx];
      const reflect = (point: number[]) => {
        const offset = point.map((value, index) => value - mirror.position[index]);
        const distance = offset[0] * normal[0] + offset[1] * normal[1] + offset[2] * normal[2];
        return point.map((value, index) => value - 2 * distance * normal[index]);
      };
      const eye = reflect(this.camera.position);
      const focus = reflect(
        this.camera.mode === 'orbit' ? this.camera.orbitTarget : this.camera.target,
      );
      const view = this.camera.mat4LookAt(eye, focus, [0, 0, 1]);
      if (this.showGrid) this.renderGrid(view, this.camera.getProjectionMatrix());
      const mirrorFrustum = this.cullingEnabled
        ? extractFrustum(multiplyMat4(this.camera.getProjectionMatrix(), view))
        : null;
      for (const object of this.objects.values()) {
        if (
          object.visible &&
          !object.hud &&
          object !== mirror &&
          !object.reflectionProbe?.mirror &&
          !this.isCulled(object, mirrorFrustum)
        )
          this.renderObject(object, view, this.camera.getProjectionMatrix());
      }
      this.graphics.endRenderTarget();
      mirror.mirrorTexture = targetName;
    }
  }

  /**
   * Render grid
   */
  renderGrid(viewMatrix: Float32Array, projectionMatrix: Float32Array) {
    const modelMatrix = this.mat4Identity();
    const normalMatrix = this.mat3FromMat4(modelMatrix);

    const light = this.lights[0] || { position: [100, 100, 200], color: [1, 1, 1] };

    if (this.terrainTextured && this.terrainMaterials) {
      const names = this.terrainMaterials.textureNames;
      const use = [0, 1, 2, 3].map((i) => (this.graphics.hasTexture(names[i]) ? 1 : 0));
      const detail: Record<string, any> = {};
      for (let i = 0; i < TERRAIN_LAYERS; i++) {
        detail[`uDetail${i}Name`] = names[i];
        detail[`uFallback${i}`] = new Float32Array(FALLBACK_LAYER_COLORS[i]);
      }
      this.graphics.drawMesh('terrain', 'terrain', {
        uModelMatrix: modelMatrix,
        uViewMatrix: viewMatrix,
        uProjectionMatrix: projectionMatrix,
        uNormalMatrix: normalMatrix,
        uLightPos: new Float32Array(light.position),
        uLightColor: new Float32Array(light.color),
        uAmbientColor: new Float32Array(this.ambientColor),
        uCompositionName: 'terrain:composition',
        uDetailUse: new Float32Array(use),
        uTileScale: this.terrainSize > 1 ? 256 / DETAIL_TILE_METRES : 16,
        ...detail,
      });
      return;
    }
    this.graphics.drawMesh(this.terrainLoaded ? 'terrain' : 'grid', 'basic', {
      uModelMatrix: modelMatrix,
      uViewMatrix: viewMatrix,
      uProjectionMatrix: projectionMatrix,
      uNormalMatrix: normalMatrix,
      uLightPos: new Float32Array(light.position),
      uLightColor: new Float32Array(light.color),
      uAmbientColor: new Float32Array(this.ambientColor),
      uColor: new Float32Array([0.5, 0.5, 0.5, 0.3]),
      uUseTexture: false,
      // Uniform values persist between WebGL draws. Reset every shader option
      // used by objects so the grid/terrain cannot inherit the previous
      // object's alpha mask, full-bright, or PBR material on the next frame.
      uTexTransform: new Float32Array([1, 1, 0, 0]),
      uTexRotation: 0,
      uUsePbr: false,
      uFullBright: false,
      uCameraPos: new Float32Array(this.camera.position),
      uMetallic: 0,
      uRoughness: 1,
      uEmissive: new Float32Array([0, 0, 0]),
      uUseMetallicRoughnessTexture: false,
      uUseNormalTexture: false,
      uUseEmissiveTexture: false,
      uAlphaMode: 0,
      uAlphaCutoff: 0.5,
      uDoubleSided: false,
    });
  }

  /**
   * Render object
   */
  renderObject(
    object: any,
    viewMatrix: Float32Array,
    projectionMatrix: Float32Array,
    options: { model?: Float32Array; fullBright?: boolean } = {},
  ) {
    const skinned = Boolean(object.skin) && typeof this.graphics.isSkinnedMesh === 'function';
    // WorldViewer has already resolved the correct scale: worn rigged attachments use unit scale,
    // while Animesh keeps its simulator scale. Do not discard that distinction here.
    const modelMatrix =
      options.model || this.calculateModelMatrix(object.position, object.rotation, object.scale);

    const normalMatrix = this.mat3FromMat4(modelMatrix);
    const light = this.lights[0] || { position: [100, 100, 200], color: [1, 1, 1] };

    // A flexible prim draws straight until its chain has a pose (flexiSections), like any other prim.
    const isFlexi = Boolean(object.flexi && object.flexiSections);
    const lodMap = object.lodMeshes || object.meshes?.lods;
    let draws = object.meshes?.length ? object.meshes : [{ mesh: object.mesh, materialIndex: 0 }];
    if (lodMap && typeof lodMap === 'object' && Object.keys(lodMap).length > 1) {
      const pos = object.position || [0, 0, 0];
      const dx = pos[0] - this.camera.position[0];
      const dy = pos[1] - this.camera.position[1];
      const dz = pos[2] - this.camera.position[2];
      const dist = Math.hypot(dx, dy, dz);
      const scale = object.scale || [1, 1, 1];
      const radius = Math.max(0.25, Math.max(scale[0], scale[1], scale[2]) * 0.5);
      const selectedLod = selectMeshLod(lodMap, radius, dist, object._currentLod);
      object._currentLod = selectedLod;
      if (lodMap[selectedLod]?.length) draws = lodMap[selectedLod];
    }
    const timeSec = object.textureAnim ? this.now() : 0;
    const skyColor = new Float32Array(this.skyClearColor.slice(0, 3) || [0.53, 0.81, 0.92]);
    const horizonColor = new Float32Array(
      this.atmosphere?.sky?.blueHorizon?.slice(0, 3) || this.ambientColor,
    );
    for (const draw of draws) {
      const face = object.faces?.[draw.materialIndex];
      const pbr = face?.pbr || {};
      const alphaMode = this.faceBlendMode(object, face);
      const drawSkinned = skinned && this.graphics.isSkinnedMesh(draw.mesh);
      const programMaterial = isFlexi ? 'prim_flexible' : drawSkinned ? 'skinned' : object.material;
      const baseUv = {
        repeat: (face?.repeat || [1, 1]) as [number, number],
        offset: (face?.offset || [0, 0]) as [number, number],
        rotation: face?.rotation || 0,
      };
      const uv = object.textureAnim
        ? evaluateTextureAnim(object.textureAnim, timeSec, baseUv, draw.materialIndex)
        : baseUv;
      const shinyNorm = face?.shiny ? Math.min(1, Number(face.shiny) / 3) : 0;
      this.graphics.drawMesh(draw.mesh, programMaterial, {
        ...(drawSkinned ? { uJointRows: object.skin } : null),
        ...(isFlexi
          ? {
              uFlexPos: object.flexiSections.positions,
              uFlexRot: object.flexiSections.rotations,
              uScale: new Float32Array(object.scale || [1, 1, 1]),
            }
          : null),
        uModelMatrix: modelMatrix,
        uViewMatrix: viewMatrix,
        uProjectionMatrix: projectionMatrix,
        uNormalMatrix: normalMatrix,
        uLightPos: new Float32Array(light.position),
        uLightColor: new Float32Array(light.color),
        uAmbientColor: new Float32Array(this.ambientColor),
        uSkyColor: skyColor,
        uHorizonColor: horizonColor,
        uColor: new Float32Array(face?.color || object.color),
        uUseTexture: Boolean(
          face?.mediaTexture || object.mirrorTexture || face?.texture || object.texture,
        ),
        uTextureName: face?.mediaTexture || object.mirrorTexture || face?.texture || object.texture,
        uTexTransform: new Float32Array([...uv.repeat, ...uv.offset]),
        uTexRotation: uv.rotation,
        uUsePbr: Boolean(face?.pbr),
        uShininess: shinyNorm,
        uGlow: Number(face?.glow || 0),
        ...Object.fromEntries(
          ['baseColor', 'normal', 'metallicRoughness', 'emissive'].flatMap((role) => {
            const transform = pbr.textureTransforms?.[role];
            const name = role[0].toUpperCase() + role.slice(1);
            return [
              [
                `u${name}Transform`,
                new Float32Array([
                  ...(transform?.scale ?? [1, 1]),
                  ...(transform?.offset ?? [0, 0]),
                ]),
              ],
              [`u${name}Rotation`, transform?.rotation ?? 0],
            ];
          }),
        ),
        uFullBright: Boolean(options.fullBright || face?.fullBright),
        uCameraPos: new Float32Array(this.camera.position),
        uMetallic: pbr.metallic ?? 0,
        uRoughness: pbr.roughness ?? 1,
        uEmissive: new Float32Array(pbr.emissive || [0, 0, 0]),
        uMetallicRoughnessTextureName: pbr.metallicRoughnessTexture,
        uNormalTextureName: pbr.normalTexture,
        uEmissiveTextureName: pbr.emissiveTexture,
        uUseMetallicRoughnessTexture: Boolean(pbr.metallicRoughnessTexture),
        uUseNormalTexture: Boolean(pbr.normalTexture),
        uUseEmissiveTexture: Boolean(pbr.emissiveTexture),
        uAlphaMode: alphaMode,
        uAlphaCutoff: pbr.alphaCutoff ?? face?.alphaCutoff ?? 0.5,
        uDoubleSided: Boolean(pbr.doubleSided),
      });
    }
  }

  /**
   * Calculate model matrix from transform
   */
  private calculateModelMatrix(position: number[], rotation: number[], scale: number[]) {
    const matrix = this.mat4Identity();

    // The rotation helpers pre-multiply, so build S, then R, then T. Applying
    // translation first would rotate the object's position around the origin.
    this.mat4Scale(matrix, scale);
    if (rotation[0] !== 0) this.mat4RotateX(matrix, rotation[0]);
    if (rotation[1] !== 0) this.mat4RotateY(matrix, rotation[1]);
    if (rotation[2] !== 0) this.mat4RotateZ(matrix, rotation[2]);
    this.mat4Translate(matrix, position);

    return matrix;
  }

  /**
   * Matrix operations
   */
  private mat4Identity(): Float32Array {
    return new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  }

  private mat4Translate(m: Float32Array, v: number[]) {
    m[12] += v[0];
    m[13] += v[1];
    m[14] += v[2];
  }

  private mat4RotateX(m: Float32Array, angle: number) {
    const c = Math.cos(angle);
    const s = Math.sin(angle);
    for (let column = 0; column < 4; column++) {
      const offset = column * 4;
      const y = m[offset + 1],
        z = m[offset + 2];
      m[offset + 1] = y * c - z * s;
      m[offset + 2] = y * s + z * c;
    }
  }

  private mat4RotateY(m: Float32Array, angle: number) {
    const c = Math.cos(angle);
    const s = Math.sin(angle);
    for (let column = 0; column < 4; column++) {
      const offset = column * 4;
      const x = m[offset],
        z = m[offset + 2];
      m[offset] = x * c + z * s;
      m[offset + 2] = z * c - x * s;
    }
  }

  private mat4RotateZ(m: Float32Array, angle: number) {
    const c = Math.cos(angle);
    const s = Math.sin(angle);
    for (let column = 0; column < 4; column++) {
      const offset = column * 4;
      const x = m[offset],
        y = m[offset + 1];
      m[offset] = x * c - y * s;
      m[offset + 1] = x * s + y * c;
    }
  }

  private mat4Scale(m: Float32Array, v: number[]) {
    m[0] *= v[0];
    m[1] *= v[0];
    m[2] *= v[0];
    m[3] *= v[0];
    m[4] *= v[1];
    m[5] *= v[1];
    m[6] *= v[1];
    m[7] *= v[1];
    m[8] *= v[2];
    m[9] *= v[2];
    m[10] *= v[2];
    m[11] *= v[2];
  }

  private mat3FromMat4(m4: Float32Array): Float32Array {
    // Normals transform by the inverse transpose. Using the model matrix
    // directly visibly breaks lighting on the heavily non-uniform scales used
    // by prims and avatar parts.
    const a00 = m4[0],
      a01 = m4[1],
      a02 = m4[2];
    const a10 = m4[4],
      a11 = m4[5],
      a12 = m4[6];
    const a20 = m4[8],
      a21 = m4[9],
      a22 = m4[10];
    const b01 = a22 * a11 - a12 * a21;
    const b11 = -a22 * a10 + a12 * a20;
    const b21 = a21 * a10 - a11 * a20;
    const determinant = a00 * b01 + a01 * b11 + a02 * b21;
    if (!determinant) return new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1]);
    const inverse = 1 / determinant;
    return new Float32Array([
      b01 * inverse,
      (-a22 * a01 + a02 * a21) * inverse,
      (a12 * a01 - a02 * a11) * inverse,
      b11 * inverse,
      (a22 * a00 - a02 * a20) * inverse,
      (-a12 * a00 + a02 * a10) * inverse,
      b21 * inverse,
      (-a21 * a00 + a01 * a20) * inverse,
      (a11 * a00 - a01 * a10) * inverse,
    ]);
  }
}
