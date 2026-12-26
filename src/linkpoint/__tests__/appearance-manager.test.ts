import { describe, expect, it } from 'vitest';
import { AppearanceManager } from '../appearance-manager';
import { AvatarSkeleton } from '../avatar-skeleton';

describe('AppearanceManager & Hierarchical Matrix Propagation', () => {
  it('creates an instance with default skeleton matrices', () => {
    const mgr = new AppearanceManager();
    expect(mgr.getSkeleton()).toBeInstanceOf(AvatarSkeleton);
    const matrices = mgr.getWorldMatrices();
    expect(matrices).toHaveLength(159); // 159 total bones
  });

  it('triggers hierarchical matrix recalculations across child Bento bones on setVisualParams', () => {
    const mgr = new AppearanceManager();
    const skeleton = mgr.getSkeleton();

    const initialJawIndex = skeleton.indexOf('mFaceJaw');
    const initialJawMatrix = Array.from(mgr.getWorldMatrices()[initialJawIndex]);

    // Apply joint overrides or visual parameters on parent head joint
    mgr.setJointOverride('mHead', [0, 0, 0.2]); // shift head up
    const updatedMatrices = mgr.getWorldMatrices();
    const updatedJawMatrix = Array.from(updatedMatrices[initialJawIndex]);

    // Child Bento bone (mFaceJaw) matrix must shift hierarchically along with parent mHead
    expect(updatedJawMatrix[14]).toBeGreaterThan(initialJawMatrix[14]);
    expect(updatedJawMatrix[14] - initialJawMatrix[14]).toBeGreaterThan(0.1);
  });

  it('completes matrix recalculation within 2 milliseconds on visual parameter updates', () => {
    const mgr = new AppearanceManager();
    const start = performance.now();
    for (let i = 0; i < 50; i++) {
      mgr.setVisualParams({ 33: 0.5 + (i % 10) * 0.01, 102: 0.2 + (i % 5) * 0.05 });
    }
    const elapsed = performance.now() - start;
    const perCall = elapsed / 50;
    expect(perCall).toBeLessThan(2.0); // Success Metric: < 2 ms
  });

  it('maps canonical avatar_lad.xml shape visual parameters to joint position and scale overrides', () => {
    const mgr = new AppearanceManager();
    mgr.setVisualParams({
      33: 1.0, // Height
      34: 1.0, // Thickness
      36: 1.0, // Shoulders
      37: 1.0, // Hip Width
      38: 0.8, // Torso Length
      515: 2.0, // Foot Size (> 1.0)
      637: 0.9, // Body Fat
      682: 0.9, // Head Size
      690: 0.8, // Eye Size
      692: 0.7, // Leg Length
      693: 0.9, // Arm Length
    });

    const scaleOverrides = mgr.getScaleOverrides();
    const positionOverrides = mgr.getPositionOverrides();

    expect(positionOverrides.get('mPelvis')).toBeDefined();
    expect(scaleOverrides.get('mHead')).toBeDefined();
    expect(scaleOverrides.get('mEyeLeft')).toBeDefined();
    expect(scaleOverrides.get('mFootLeft')).toBeDefined();
    expect(scaleOverrides.get('mTorso')).toBeDefined();
    expect(scaleOverrides.get('mCollarLeft')).toBeDefined();
    expect(scaleOverrides.get('mElbowLeft')).toBeDefined();
    expect(scaleOverrides.get('mKneeLeft')).toBeDefined();
    expect(scaleOverrides.get('mHipLeft')).toBeDefined();
  });

  it('scales bones monotonically for float slider values above 1.0 without flipping negative', () => {
    // Foot Size (515): canonical range [-1, 3]
    const footScales = [-1, 0, 1.0, 1.5, 2.0, 3.0].map((v) => {
      const mgr = new AppearanceManager();
      mgr.setVisualParam(515, v);
      return mgr.getScaleOverrides().get('mFootLeft')![0];
    });
    for (let i = 1; i < footScales.length; i++) {
      expect(footScales[i]).toBeGreaterThan(footScales[i - 1]);
    }

    // Height (33): canonical range [-2.3, 2.0]
    const pelvisZ = [-2.0, 0.0, 1.0, 1.5, 2.0].map((v) => {
      const mgr = new AppearanceManager();
      mgr.setVisualParam(33, v);
      return mgr.getPositionOverrides().get('mPelvis')![2];
    });
    for (let i = 1; i < pelvisZ.length; i++) {
      expect(pelvisZ[i]).toBeGreaterThan(pelvisZ[i - 1]);
    }
  });

  it('decodes 218 U8 packet bytes separately from float slider weights', () => {
    const mgr = new AppearanceManager();
    const bytes = new Array(218).fill(128);
    bytes[33] = 255; // max Height
    bytes[38] = 255; // max Torso Length
    mgr.setVisualParamBytes(bytes);

    expect(mgr.getVisualParamBytes()).toHaveLength(218);
    expect(mgr.getVisualParamBytes()[33]).toBe(255);
    const maxPelvisZ = mgr.getPositionOverrides().get('mPelvis')![2];

    bytes[33] = 0; // min Height
    mgr.setVisualParamBytes(bytes);
    const minPelvisZ = mgr.getPositionOverrides().get('mPelvis')![2];

    expect(maxPelvisZ).toBeGreaterThan(minPelvisZ);
  });
});
