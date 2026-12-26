import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { WorldViewer } from '../world';
import { Utils } from '../utils';
import { AvatarAnimator } from '../avatar-animator';
import { parseBodyPart, type BodyPartMeta } from '../avatar-body';
import type { KeyframeAnimation } from '../avatar-animation';

const dir = `${__dirname}/../../../public/avatar/`;
const meta = JSON.parse(readFileSync(`${dir}meshes.json`, 'utf8')) as Record<string, BodyPartMeta>;
const loadParts = () =>
  new Map(
    Object.keys(meta).map((part) => {
      const b = readFileSync(`${dir}${part}.bin`);
      return [
        part,
        parseBodyPart(
          b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer,
          meta[part],
        ),
      ] as const;
    }),
  );

class ProtocolStub extends Utils.EventEmitter {
  connected = true;
  authReply: Record<string, any> | null = null;
}

function setup(withBody: boolean) {
  const protocol = new ProtocolStub();
  const world = new WorldViewer(protocol);
  const objects = new Map<string, any>();
  const scene: any = {
    objects,
    graphics: { maxJoints: 110 },
    addObject: (id: string, c: any) => {
      objects.set(id, { ...c });
    },
    updateObject: (id: string, u: any) => {
      Object.assign(objects.get(id) || {}, u);
    },
    removeObject: (id: string) => {
      objects.delete(id);
    },
    addAssetMesh: () => [],
    addSkinnedMesh: () => '',
    addAssetTexture: () => undefined,
  };
  (world as any).scene3d = scene;
  if (withBody) {
    (world as any).bodyParts = loadParts();
    (world as any).bodyMeshesReadyFor = scene;
  }
  return { protocol, world, scene };
}

const avatar = {
  id: 'av',
  localId: 1,
  avatar: true,
  position: [10, 20, 31],
  rotation: [0, 0, 0, 1],
  scale: [0.45, 0.6, 1.9],
};
const bodyIds = (scene: any) =>
  [...scene.objects.keys()].filter((id: string) => id.startsWith('av:body:')).sort();

describe('avatar body in the world', () => {
  it('draws an avatar as skinned body parts standing on the ground and hides the placeholder', () => {
    const { protocol, scene } = setup(true);
    protocol.emit('scene:object-add', avatar);
    expect(bodyIds(scene)).toEqual(
      [
        'av:body:eyeLeft',
        'av:body:eyeRight',
        'av:body:hair',
        'av:body:head',
        'av:body:eyelashes',
        'av:body:lowerBody',
        'av:body:upperBody',
      ].sort(),
    );
    const head = scene.objects.get('av:body:head');
    expect(head.skin).toBeInstanceOf(Float32Array);
    expect(head.position).toEqual([10, 20, 31 - 0.95]); // feet = centre minus half the body height
    expect(head.scale).toEqual([1, 1, 1]);
    expect(head.meshes).toEqual([{ mesh: 'avatar-body:head', materialIndex: 0 }]);
    expect(scene.objects.get('av').visible).toBe(false);
    expect(scene.objects.has('av:legs')).toBe(false);
  });

  it('does not regress to block and cylinder placeholders while body meshes load', () => {
    const { protocol, world, scene } = setup(false);
    // Keep this test focused on the synchronous loading state rather than issuing real fetches.
    (world as any).loadBody = () => new Promise(() => undefined);
    protocol.emit('scene:object-add', avatar);
    expect(bodyIds(scene)).toEqual([]);
    expect(scene.objects.has('av:legs')).toBe(false);
    expect(scene.objects.get('av').visible).toBe(false);
  });

  it('shows a marker after a body download fails, then replaces it when a retry succeeds', async () => {
    const { protocol, world, scene } = setup(false);
    vi.spyOn(world as any, 'loadBody').mockImplementation(async () => {});
    protocol.emit('scene:object-add', avatar);
    await Promise.resolve();
    expect(scene.objects.get('av').visible).toBe(true);
    (world as any).bodyParts = loadParts();
    (world as any).installBodyMeshes(scene);
    protocol.emit('scene:object-update', { id: 'av', position: [11, 20, 31] });
    expect(scene.objects.get('av').visible).toBe(false);
    expect(bodyIds(scene)).toHaveLength(7);
    expect(scene.objects.get('av:body:head').position[0]).toBe(11);
  });

  it('resolves baked texture IDs to the same GPU name regardless of case', () => {
    const { protocol, scene } = setup(true);
    protocol.emit('scene:object-add', { ...avatar, faceTextures: faces({ 9: 'UPPER-BAKE' }) });
    protocol.emit('scene:texture-ready', {
      assetId: 'Upper-Bake',
      width: 1,
      height: 1,
      rgba: btoa('\xff\xff\xff\xff'),
    });
    expect(scene.objects.get('av:body:upperBody').faces[0].texture).toBe('texture:upper-bake');
  });

  it('re-poses the body from running animations and removes every part with the avatar', async () => {
    const { protocol, world, scene } = setup(true);
    let t = 0;
    const turn: KeyframeAnimation = {
      priority: 4,
      length: 2,
      expression: '',
      inPoint: 0,
      outPoint: 2,
      loop: true,
      easeIn: 0,
      easeOut: 0.5,
      handPose: 0,
      joints: [
        {
          name: 'mTorso',
          priority: 4,
          rotations: [{ time: 0, value: [0, 0, Math.SQRT1_2, Math.SQRT1_2] }],
          positions: [],
        },
      ],
    };
    (world as any).animator = new AvatarAnimator(
      async () => turn,
      () => t,
    );
    protocol.emit('scene:object-add', avatar);
    protocol.emit('scene:animations', {
      kind: 'avatar',
      id: 'av',
      animations: [{ id: 'turn', seq: 1 }],
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    // upperBody's second joint is mTorso (the first, mPelvis, does not move with a torso turn)
    const before = Array.from(scene.objects.get('av:body:upperBody').skin.slice(12, 24));
    t = 1;
    (world as any).updateAnimatedAvatars();
    const after = Array.from(scene.objects.get('av:body:upperBody').skin.slice(12, 24));
    expect(after).not.toEqual(before);

    protocol.emit('scene:object-remove', { id: 'av', localId: 1 });
    expect(bodyIds(scene)).toEqual([]);
  });

  const faces = (entries: Record<number, string>) => {
    const list: any[] = Array.from({ length: 21 }, () => ({ textureId: null }));
    for (const [index, textureId] of Object.entries(entries)) list[Number(index)] = { textureId };
    return list;
  };

  it('wears baked textures once downloaded: head, upper, lower, eyes and hair slots', () => {
    const { protocol, world, scene } = setup(true);
    for (const id of ['head-bake', 'upper-bake', 'lower-bake', 'eyes-bake', 'hair-bake'])
      (world as any).decodedTextures.set(id, {});
    protocol.emit('scene:object-add', {
      ...avatar,
      faceTextures: faces({
        8: 'head-bake',
        9: 'upper-bake',
        10: 'lower-bake',
        11: 'eyes-bake',
        20: 'hair-bake',
      }),
    });
    expect(scene.objects.get('av:body:head').faces[0].texture).toBe('texture:head-bake');
    expect(scene.objects.get('av:body:eyelashes').faces[0].texture).toBe('texture:head-bake'); // lashes share the head bake
    expect(scene.objects.get('av:body:upperBody').faces[0].texture).toBe('texture:upper-bake');
    expect(scene.objects.get('av:body:lowerBody').faces[0].texture).toBe('texture:lower-bake');
    expect(scene.objects.get('av:body:eyeLeft').faces[0].texture).toBe('texture:eyes-bake');
    expect(scene.objects.get('av:body:eyeRight').faces[0].texture).toBe('texture:eyes-bake');
    expect(scene.objects.get('av:body:hair').faces[0].pbr.alphaMode).toBe('BLEND');
    expect(scene.objects.get('av:body:upperBody').faces[0].pbr.alphaMode).toBe('MASK');
    expect(scene.objects.get('av:body:upperBody').color).toEqual([1, 1, 1, 1]);
  });

  it('keeps flat colours while a bake is missing, undownloaded, or the simulator placeholder', () => {
    const { protocol, world, scene } = setup(true);
    (world as any).decodedTextures.set('c228d1cf-4b5d-4ba8-84f4-899a0796aa97', {});
    protocol.emit('scene:object-add', {
      ...avatar,
      faceTextures: faces({ 8: 'not-downloaded-yet', 9: 'c228d1cf-4b5d-4ba8-84f4-899a0796aa97' }),
    });
    expect(scene.objects.get('av:body:head').faces).toEqual([]);
    expect(scene.objects.get('av:body:upperBody').faces).toEqual([]);
    expect(scene.objects.get('av:body:upperBody').color).not.toEqual([1, 1, 1, 1]);
  });

  it('applies a bake that arrives after the avatar', () => {
    const { protocol, scene } = setup(true);
    protocol.emit('scene:object-add', { ...avatar, faceTextures: faces({ 9: 'late-bake' }) });
    expect(scene.objects.get('av:body:upperBody').faces).toEqual([]);
    protocol.emit('scene:texture-ready', {
      assetId: 'late-bake',
      width: 1,
      height: 1,
      rgba: btoa('\u00ff\u00ff\u00ff\u00ff'),
    });
    expect(scene.objects.get('av:body:upperBody').faces[0].texture).toBe('texture:late-bake');
  });

  it('keeps the last-known-good bake while a replacement is incomplete', () => {
    const { protocol, world, scene } = setup(true);
    (world as any).decodedTextures.set('good-bake', {});
    protocol.emit('scene:object-add', { ...avatar, faceTextures: faces({ 9: 'good-bake' }) });
    expect(scene.objects.get('av:body:upperBody').faces[0].texture).toBe('texture:good-bake');
    protocol.emit('scene:object-update', {
      ...avatar,
      faceTextures: faces({ 9: 'replacement-not-loaded' }),
    });
    expect(scene.objects.get('av:body:upperBody').faces[0].texture).toBe('texture:good-bake');
  });

  it('substitutes all 11 IMG_USE_BAKED_* sentinels on diffuse and glTF attachment faces using wearer bakes', () => {
    const { protocol, world, scene } = setup(true);
    const channels: Array<[string, number, string]> = [
      ['5a9f4a74-30f2-821c-b88d-70499d3e7183', 8, 'bake-head'],
      ['ae2de45c-d252-50b8-5c6e-19f39ce79317', 9, 'bake-upper'],
      ['24daea5f-0539-cfcf-047f-fbc40b2786ba', 10, 'bake-lower'],
      ['52cc6bb6-2ee5-e632-d3ad-50197b1dcb8a', 11, 'bake-eyes'],
      ['43529ce8-7faa-ad92-165a-bc4078371687', 19, 'bake-skirt'],
      ['09aac1fb-6bce-0bee-7d44-caac6dbb6c63', 20, 'bake-hair'],
      ['ff62763f-d60a-9855-890b-0c96f8f8cd98', 39, 'bake-leftarm'],
      ['8e915e25-31d1-cc95-ae08-d58a47488251', 40, 'bake-leftleg'],
      ['9742065b-19b5-297c-858a-29711d539043', 41, 'bake-aux1'],
      ['03642e83-2bd1-4eb9-34b4-4c47ed586d2d', 42, 'bake-aux2'],
      ['edd51b77-fc10-ce7a-4b3d-011dfc349e4f', 43, 'bake-aux3'],
    ];

    const avatarFaces: any[] = Array.from({ length: 44 }, () => ({ textureId: null }));
    for (const [, slot, bakeId] of channels) {
      avatarFaces[slot] = { textureId: bakeId };
      (world as any).decodedTextures.set(bakeId, {});
    }

    protocol.emit('scene:object-add', { ...avatar, faceTextures: avatarFaces });
    protocol.emit('scene:object-add', {
      id: 'bom-body',
      localId: 2,
      parentId: 1,
      attachment: true,
      attachmentPoint: 2,
      position: [0, 0, 0],
      rotation: [0, 0, 0, 1],
      scale: [1, 1, 1],
      textureId: channels[1][0],
      faceTextures: [
        // Diffuse faces for all 11 channels
        ...channels.map(([sentinel]) => ({ textureId: sentinel })),
        // glTF PBR override face using IMG_USE_BAKED_LEFTARM
        {
          textureId: null,
          materialOverride: {
            metallicFactor: 0.1,
            textures: [{ textureId: channels[6][0] }],
          },
        },
      ],
    });

    const rendered = scene.objects.get('bom-body');
    expect(rendered.texture).toBe('texture:bake-upper');
    channels.forEach(([, , bakeId], idx) => {
      expect(rendered.faces[idx].texture).toBe(`texture:${bakeId}`);
    });
    expect(rendered.faces[11].pbr.baseColorTexture).toBe('texture:bake-leftarm');
    expect(rendered.faces[11].texture).toBe('texture:bake-leftarm');
  });

  it('isolates per-avatar AppearanceManager visual params and applies HoverHeight offsets per subject', () => {
    const { protocol, world, scene } = setup(true);
    (protocol as any).agentId = 'av-a';

    const vpA = new Array(218).fill(128);
    vpA[33] = 255; // tall
    const vpB = new Array(218).fill(128);
    vpB[33] = 0; // short

    protocol.emit('scene:object-add', {
      ...avatar,
      id: 'av-a',
      localId: 1,
      position: [10, 20, 31],
      visualParams: vpA,
      appearanceHover: [0, 0, 0.3],
    });
    protocol.emit('scene:object-add', {
      ...avatar,
      id: 'av-b',
      localId: 2,
      position: [15, 20, 31],
      visualParams: vpB,
      appearanceHover: [0, 0, -0.2],
    });

    const mgrA = world.getAppearanceManager('av-a');
    const mgrB = world.getAppearanceManager('av-b');
    expect(mgrA).not.toBe(mgrB);
    expect(mgrA.getPositionOverrides().get('mPelvis')![2]).toBeGreaterThan(
      mgrB.getPositionOverrides().get('mPelvis')![2],
    );

    // Local slider edit only affects av-a, not av-b
    const headBeforeB = mgrB.getScaleOverrides().get('mHead');
    world.setVisualParam(682, 1.0);
    expect(mgrA.getScaleOverrides().get('mHead')).toBeDefined();
    expect(mgrB.getScaleOverrides().get('mHead')).toEqual(headBeforeB);

    // HoverHeight offsets are applied per avatar
    expect(scene.objects.get('av-a:body:head').position[2]).toBeCloseTo(31 - 0.95 + 0.3, 5);
    expect(scene.objects.get('av-b:body:head').position[2]).toBeCloseTo(31 - 0.95 - 0.2, 5);
  });
});
