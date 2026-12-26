import { describe, expect, it, vi } from 'vitest';
import { BASIC_FRAGMENT_SHADER } from '../graphics-3d';
import { evaluateTextureAnim, selectMeshLod } from '../scene-3d';

const { Message } = require('@caspertech/node-metaverse/dist/lib/enums/Message');

const { watchRegionTerrain } = require('../../../core/sl-terrain.cjs');

const { serializeObject } = require('../../../core/serializers.cjs');

describe('Web & core rendering parity', () => {
  describe('watchRegionTerrain region/circuit transitions', () => {
    it('re-emits world-data and terrain when region or circuit transitions', () => {
      const makeRegion = (name: string) => {
        let handler: ((packet: any) => void) | null = null;
        const circuit = {
          subscribeToMessages: (_ids: any, cb: (packet: any) => void) => {
            handler = cb;
            return { unsubscribe: vi.fn() };
          },
          emitPacket: (packet: any) => handler?.(packet),
        };
        return {
          regionName: name,
          circuit,
          terrain: Array.from({ length: 256 }, () => new Array(256).fill(21)),
          terrainBase0: '11111111-1111-1111-1111-111111111111',
        };
      };

      let currentRegion = makeRegion('RegionA');
      const onRegionChange = vi.fn();
      const onTerrainReady = vi.fn();

      const watcher = watchRegionTerrain(() => currentRegion, {
        onRegionChange,
        onTerrainReady,
        intervalMs: 10000,
      });

      // Initial region bind fires immediately
      expect(onRegionChange).toHaveBeenCalledTimes(1);
      expect(onRegionChange).toHaveBeenLastCalledWith(currentRegion);

      // Simulate teleport / region crossing to RegionB
      currentRegion = makeRegion('RegionB');
      watcher.check();

      expect(onRegionChange).toHaveBeenCalledTimes(2);
      expect(onRegionChange).toHaveBeenLastCalledWith(currentRegion);

      // Simulate RegionHandshake on new circuit
      currentRegion.circuit.emitPacket({ message: { id: Message.RegionHandshake } });
      expect(onRegionChange).toHaveBeenCalledTimes(3);

      watcher.unsubscribe();
    });
  });

  describe('core/serializers.cjs TextureAnim and face properties', () => {
    it('decodes TextureAnim buffer and serializes bump, shiny, glow, alphaMode, and face.materialID', () => {
      const animBuf = Buffer.alloc(16);
      animBuf.writeUInt8(0x13, 0); // ANIM_ON | LOOP | SMOOTH
      animBuf.writeInt8(-1, 1); // ALL_SIDES
      animBuf.writeUInt8(4, 2);
      animBuf.writeUInt8(4, 3);
      animBuf.writeFloatLE(0, 4);
      animBuf.writeFloatLE(16, 8);
      animBuf.writeFloatLE(2.5, 12);

      const serialized = serializeObject({
        localID: 42,
        object: {
          FullID: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
          PCode: 9,
          Position: { x: 1, y: 2, z: 3 },
          Rotation: { x: 0, y: 0, z: 0, w: 1 },
          Scale: { x: 1, y: 1, z: 1 },
          TextureAnim: animBuf,
          TextureEntry: {
            defaultTexture: {
              textureID: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
              materialID: 'cccccccc-cccc-cccc-cccc-cccccccccccc',
              bump: 4,
              shiny: 3,
              glow: 0.25,
              alphaMode: 2,
              alphaMaskCutoff: 0.4,
              repeatU: 1,
              repeatV: 1,
              offsetU: 0,
              offsetV: 0,
              rotation: 0,
              fullBright: false,
              rgba: { red: 1, green: 1, blue: 1, alpha: 1 },
            },
            faces: [],
          },
        },
      });

      expect(serialized.textureAnim).toEqual({
        mode: 0x13,
        face: -1,
        sizeX: 4,
        sizeY: 4,
        start: 0,
        length: 16,
        rate: 2.5,
      });
      expect(serialized.faceTextures[0].materialId).toBe('cccccccc-cccc-cccc-cccc-cccccccccccc');
      expect(serialized.faceTextures[0].bump).toBe(4);
      expect(serialized.faceTextures[0].shiny).toBe(3);
      expect(serialized.faceTextures[0].glow).toBe(0.25);
      expect(serialized.faceTextures[0].alphaMode).toBe(2);
      expect(serialized.faceTextures[0].alphaCutoff).toBe(0.4);
    });
  });

  describe('BASIC_FRAGMENT_SHADER PBR & legacy parity', () => {
    it('includes EEP sky reflections, orm.r AO, uUsePbr/uShininess gating, and alpha mask discard', () => {
      expect(BASIC_FRAGMENT_SHADER).toContain('uniform vec3 uSkyColor;');
      expect(BASIC_FRAGMENT_SHADER).toContain('uniform vec3 uHorizonColor;');
      expect(BASIC_FRAGMENT_SHADER).toContain('uniform float uShininess;');
      expect(BASIC_FRAGMENT_SHADER).toContain(
        'float ao = uUseMetallicRoughnessTexture ? orm.r : 1.0;',
      );
      expect(BASIC_FRAGMENT_SHADER).toContain('vec3 ambient = uAmbientColor * ao;');
      expect(BASIC_FRAGMENT_SHADER).toContain('vec3 reflDir = reflect(-viewDir, normal);');
      expect(BASIC_FRAGMENT_SHADER).toContain('if (uUsePbr)');
      expect(BASIC_FRAGMENT_SHADER).toContain('if (uShininess > 0.0)');
      expect(BASIC_FRAGMENT_SHADER).toContain(
        'if (uAlphaMode == 1 && baseColor.a < uAlphaCutoff) discard;',
      );
    });
  });

  describe('selectMeshLod and evaluateTextureAnim', () => {
    it('selects across all 4 LOD tiers with hysteresis', () => {
      const lods = ['high_lod', 'medium_lod', 'low_lod', 'lowest_lod'];
      expect(selectMeshLod(lods, 2, 5, null)).toBe('high_lod');
      expect(selectMeshLod(lods, 1, 200, null)).toBe('lowest_lod');
      // Hysteresis band at ratio = 0.14
      expect(selectMeshLod(lods, 1.4, 10, 'high_lod')).toBe('high_lod');
      expect(selectMeshLod(lods, 1.4, 10, 'medium_lod')).toBe('medium_lod');
    });

    it('evaluates smooth and frame-based TextureAnim UVs', () => {
      const base = {
        repeat: [1, 1] as [number, number],
        offset: [0, 0] as [number, number],
        rotation: 0,
      };
      const smooth = evaluateTextureAnim(
        { mode: 0x13, face: -1, sizeX: 1, sizeY: 1, start: 0, length: 0, rate: 0.5 },
        0.5,
        base,
        0,
      );
      expect(smooth.offset[0]).toBeCloseTo(0.25, 4);

      const frame = evaluateTextureAnim(
        { mode: 0x03, face: 0, sizeX: 2, sizeY: 2, start: 0, length: 4, rate: 1 },
        1.1,
        base,
        0,
      );
      expect(frame.repeat).toEqual([0.5, 0.5]);
      // Face 1 is unaffected when anim.face === 0
      const unaffected = evaluateTextureAnim(
        { mode: 0x03, face: 0, sizeX: 2, sizeY: 2, start: 0, length: 4, rate: 1 },
        1.1,
        base,
        1,
      );
      expect(unaffected).toEqual(base);
    });
  });
});
