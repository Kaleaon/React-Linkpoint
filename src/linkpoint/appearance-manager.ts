import { AvatarSkeleton, type Mat4 } from './avatar-skeleton';
import type { Vec3 } from './avatar-animation';
import shapeParamsData from './avatar-data/shape-params.json';

interface ShapeParamRange {
  min: number;
  max: number;
  default: number;
}

const SHAPE_PARAM_RANGES = new Map<number, ShapeParamRange>();
for (const entry of shapeParamsData as Array<{
  id: number;
  min: number;
  max: number;
  default: number;
}>) {
  SHAPE_PARAM_RANGES.set(Number(entry.id), {
    min: Number(entry.min),
    max: Number(entry.max),
    default: Number(entry.default),
  });
}

/**
 * AppearanceManager handles visual parameter changes (shape sliders, U8 packet weights,
 * and joint overrides) and triggers hierarchical matrix recalculation across all child Bento bones.
 */
export class AppearanceManager {
  private skeleton: AvatarSkeleton;
  private visualParams = new Map<number | string, number>();
  private visualParamBytes: Uint8Array = new Uint8Array(0);
  private manualPositionOverrides = new Map<string, Vec3>();
  private manualScaleOverrides = new Map<string, Vec3>();
  private positionOverrides = new Map<string, Vec3>();
  private scaleOverrides = new Map<string, Vec3>();
  private cachedWorldMatrices: Mat4[] = [];

  constructor(skeleton?: AvatarSkeleton) {
    this.skeleton = skeleton || new AvatarSkeleton();
    this.recalculate();
  }

  getSkeleton(): AvatarSkeleton {
    return this.skeleton;
  }

  getVisualParams(): Map<number | string, number> {
    return new Map(this.visualParams);
  }

  getVisualParamBytes(): Uint8Array {
    return new Uint8Array(this.visualParamBytes);
  }

  getPositionOverrides(): Map<string, Vec3> {
    return new Map(this.positionOverrides);
  }

  getScaleOverrides(): Map<string, Vec3> {
    return new Map(this.scaleOverrides);
  }

  /**
   * Decode a single U8 packet visual parameter byte (0..255) into its canonical float weight
   * over [min, max] (or [-1, 1] for parameters without an explicit range in shape-params.json).
   */
  static decodeVisualParamByte(byteValue: number, paramId?: number): number {
    const clampedByte = Math.max(0, Math.min(255, Math.round(Number(byteValue) || 0)));
    const unit = clampedByte / 255;
    const range = paramId !== undefined ? SHAPE_PARAM_RANGES.get(paramId) : undefined;
    if (range && range.max > range.min) {
      return range.min + unit * (range.max - range.min);
    }
    return unit * 2 - 1;
  }

  /**
   * Normalize a float slider weight into [-1, 1] monotonically across the parameter's
   * canonical [min, max] range (never misinterpreting float values > 1.0 as U8 bytes).
   */
  static normalizeSliderWeight(paramId: number | string, rawValue: number): number {
    const val = Number(rawValue);
    if (!Number.isFinite(val)) return 0;
    const numId = typeof paramId === 'number' ? paramId : Number(paramId);
    const range = Number.isFinite(numId) ? SHAPE_PARAM_RANGES.get(numId) : undefined;
    if (range && range.max > range.min) {
      const clamped = Math.max(range.min, Math.min(range.max, val));
      return ((clamped - range.min) / (range.max - range.min)) * 2 - 1;
    }
    return Math.max(-1, Math.min(1, val));
  }

  /**
   * Set float visual parameters (shape sliders in [min, max]) and trigger hierarchical matrix
   * propagation down all child Bento bones.
   */
  setVisualParams(params: Map<number | string, number> | Record<string | number, number>): Mat4[] {
    const entries = params instanceof Map ? params.entries() : Object.entries(params);
    for (const [key, val] of entries) {
      const numKey = Number(key);
      const k = Number.isNaN(numKey) ? key : numKey;
      this.visualParams.set(k, Number(val));
    }
    return this.recalculate();
  }

  setVisualParam(paramId: number | string, value: number): Mat4[] {
    const numKey = Number(paramId);
    const k = Number.isNaN(numKey) ? paramId : numKey;
    this.visualParams.set(k, Number(value));
    return this.recalculate();
  }

  /**
   * Decode U8 packet bytes (0..255, typically 218 entries from AvatarAppearance.VisualParam)
   * separately from float slider weights and recalculate joint overrides.
   */
  setVisualParamBytes(bytes: ArrayLike<number>): Mat4[] {
    const len = bytes?.length || 0;
    const copy = new Uint8Array(len);
    for (let i = 0; i < len; i++) {
      const b = Math.max(0, Math.min(255, Math.round(Number(bytes[i]) || 0)));
      copy[i] = b;
      this.visualParams.set(i, AppearanceManager.decodeVisualParamByte(b, i));
    }
    this.visualParamBytes = copy;
    return this.recalculate();
  }

  setJointOverride(jointName: string, position?: Vec3, scale?: Vec3): Mat4[] {
    const resolved = this.skeleton.resolve(jointName);
    if (resolved) {
      if (position) this.manualPositionOverrides.set(resolved, position);
      if (scale) this.manualScaleOverrides.set(resolved, scale);
    }
    return this.recalculate();
  }

  private computeOverridesFromVisualParams() {
    this.positionOverrides.clear();
    this.scaleOverrides.clear();
    for (const [joint, pos] of this.manualPositionOverrides) {
      this.positionOverrides.set(joint, pos);
    }
    for (const [joint, scale] of this.manualScaleOverrides) {
      this.scaleOverrides.set(joint, scale);
    }

    for (const [paramId, rawValue] of this.visualParams.entries()) {
      const id = String(paramId);
      const lower = id.toLowerCase();
      const factor = AppearanceManager.normalizeSliderWeight(paramId, rawValue);

      // Canonical avatar_lad.xml parameter IDs from src/linkpoint/avatar-data/shape-params.json
      if (id === '682' || lower.includes('head size')) {
        const s = Math.max(0.2, 1 + factor * 0.4);
        const scale: Vec3 = [s, s, s];
        for (const j of ['mHead', 'mSkull', 'mFaceRoot']) {
          const resolved = this.skeleton.resolve(j);
          if (resolved) this.scaleOverrides.set(resolved, scale);
        }
      } else if (id === '33' || lower.includes('height')) {
        const resolved = this.skeleton.resolve('mPelvis');
        if (resolved) {
          const rest = this.skeleton.bones[this.skeleton.indexOf(resolved)]?.rest || [0, 0, 0];
          this.positionOverrides.set(resolved, [rest[0], rest[1], rest[2] + factor * 0.15]);
        }
      } else if (id === '38' || lower.includes('torso length')) {
        const s = Math.max(0.5, 1 + factor * 0.3);
        for (const j of ['mTorso', 'mChest']) {
          const resolved = this.skeleton.resolve(j);
          if (resolved) this.scaleOverrides.set(resolved, [1, 1, s]);
        }
      } else if (id === '36' || lower.includes('shoulder')) {
        const s = Math.max(0.5, 1 + factor * 0.35);
        for (const j of ['mCollarLeft', 'mCollarRight', 'mShoulderLeft', 'mShoulderRight']) {
          const resolved = this.skeleton.resolve(j);
          if (resolved) this.scaleOverrides.set(resolved, [s, 1, 1]);
        }
      } else if (id === '693' || lower.includes('arm length')) {
        const s = Math.max(0.5, 1 + factor * 0.3);
        for (const j of ['mShoulderLeft', 'mShoulderRight', 'mElbowLeft', 'mElbowRight']) {
          const resolved = this.skeleton.resolve(j);
          if (resolved) this.scaleOverrides.set(resolved, [1, 1, s]);
        }
      } else if (id === '692' || lower.includes('leg length')) {
        const s = Math.max(0.5, 1 + factor * 0.3);
        for (const j of ['mHipLeft', 'mHipRight', 'mKneeLeft', 'mKneeRight']) {
          const resolved = this.skeleton.resolve(j);
          if (resolved) this.scaleOverrides.set(resolved, [1, 1, s]);
        }
      } else if (id === '37' || lower.includes('hip width')) {
        const s = Math.max(0.5, 1 + factor * 0.35);
        for (const j of ['mHipLeft', 'mHipRight']) {
          const resolved = this.skeleton.resolve(j);
          if (resolved) this.scaleOverrides.set(resolved, [s, 1, 1]);
        }
      } else if (id === '690' || lower.includes('eye size')) {
        const s = Math.max(0.2, 1 + factor * 0.4);
        for (const j of ['mEyeLeft', 'mEyeRight']) {
          const resolved = this.skeleton.resolve(j);
          if (resolved) this.scaleOverrides.set(resolved, [s, s, s]);
        }
      } else if (id === '515' || lower.includes('foot size')) {
        const s = Math.max(0.2, 1 + factor * 0.4);
        for (const j of ['mAnkleLeft', 'mAnkleRight', 'mFootLeft', 'mFootRight']) {
          const resolved = this.skeleton.resolve(j);
          if (resolved) this.scaleOverrides.set(resolved, [s, s, s]);
        }
      } else if (
        id === '34' ||
        id === '637' ||
        lower.includes('thickness') ||
        lower.includes('fat')
      ) {
        const s = Math.max(0.5, 1 + factor * 0.25);
        for (const j of ['mTorso', 'mChest', 'mPelvis']) {
          const resolved = this.skeleton.resolve(j);
          if (resolved) this.scaleOverrides.set(resolved, [s, s, 1]);
        }
      }
    }
  }

  recalculate(): Mat4[] {
    this.computeOverridesFromVisualParams();
    this.cachedWorldMatrices = this.skeleton.worldMatrices(
      new Map(),
      this.positionOverrides,
      [0, 0, 0],
      this.scaleOverrides,
    );
    return this.cachedWorldMatrices;
  }

  getWorldMatrices(): Mat4[] {
    return this.cachedWorldMatrices;
  }
}
