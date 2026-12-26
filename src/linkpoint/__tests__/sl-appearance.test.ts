import { createRequire } from 'node:module';
import { afterEach, describe, expect, it, vi } from 'vitest';
const require = createRequire(import.meta.url);
const { watchAvatarAppearance } = require('../../../core/sl-appearance.cjs');
const { TextureEntry } = require('@caspertech/node-metaverse/dist/lib/classes/TextureEntry');
const { Message } = require('@caspertech/node-metaverse/dist/lib/enums/Message');
const { ViewerSession } = require('../../../core/viewer-session.cjs');
const { PCode } = require('@caspertech/node-metaverse');

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});
const packet = {
  message: {
    id: Message.AvatarAppearance,
    Sender: { ID: { toString: () => 'AVATAR' } },
    ObjectData: { TextureEntry: Buffer.from([1]) },
  },
};
function setup() {
  let receive!: (packet: any) => void;
  const object: any = {
    FullID: { toString: () => 'avatar' },
    ID: 7,
    PCode: PCode.Avatar,
    TextureEntry: null,
  };
  const region = {
    circuit: {
      subscribeToMessages: vi.fn((ids, callback) => {
        receive = callback;
        return { unsubscribe: vi.fn() };
      }),
    },
    objects: { getObjectByUUID: vi.fn(() => object) },
  };
  const inherited = { textureID: { toString: () => 'baked-texture' } };
  const entry = { faces: [], defaultTexture: inherited, getEffectiveEntryForFace: () => inherited };
  vi.spyOn(TextureEntry, 'from').mockReturnValue(entry);
  return { region, object, entry, receive: (p: any = packet) => receive(p) };
}

describe('avatar appearance circuit bridge', () => {
  it('streams changed baked textures and requests their assets, including hair and skirt slots', () => {
    const { region, object, receive } = setup();
    const send = vi.fn();
    const session = new ViewerSession(send);
    session.bot = { currentRegion: region };
    session.loadObjectAsset = vi.fn();
    session.loadObjectMaterials = vi.fn();
    session.loadTexture = vi.fn();
    const watcher = watchAvatarAppearance(
      () => region,
      (event: any) => session.streamObject('object-update', event),
    );
    session.appearanceWatcher = watcher;
    receive();
    expect(region.circuit.subscribeToMessages.mock.calls[0][0]).toEqual([Message.AvatarAppearance]);
    expect(send).toHaveBeenCalledWith(
      'object-update',
      expect.objectContaining({ id: 'avatar', avatar: true, faceTextures: expect.any(Array) }),
    );
    const faces = send.mock.calls[0][1].faceTextures;
    expect(faces).toHaveLength(44);
    expect(faces[20].textureId).toBe('baked-texture');
    expect(faces[43].textureId).toBe('baked-texture');
    expect(session.loadTexture).toHaveBeenCalledWith('baked-texture');
    expect(object.TextureEntry).not.toBeNull();
    watcher.unsubscribe();
  });

  it('decodes 218 U8 VisualParam bytes, AppearanceHover vectors, and AppearanceData and forwards them', () => {
    const { region, object, receive } = setup();
    const send = vi.fn();
    const session = new ViewerSession(send);
    session.bot = { currentRegion: region };
    session.loadObjectAsset = vi.fn();
    session.loadObjectMaterials = vi.fn();
    session.loadTexture = vi.fn();
    const watcher = watchAvatarAppearance(
      () => region,
      (event: any) => session.streamObject('object-update', event),
    );
    session.appearanceWatcher = watcher;

    const visualParams = Array.from({ length: 218 }, (_, i) => ({ ParamValue: i % 256 }));
    receive({
      message: {
        id: Message.AvatarAppearance,
        Sender: { ID: { toString: () => 'AVATAR' } },
        ObjectData: { TextureEntry: Buffer.from([1]) },
        VisualParam: visualParams,
        AppearanceHover: [{ HoverHeight: { x: 0, y: 0, z: 0.25 } }],
        AppearanceData: [{ AppearanceVersion: 1, CofVersion: 14, Flags: 2 }],
      },
    });

    expect(object.VisualParam).toHaveLength(218);
    expect(object.VisualParam[33]).toBe(33);
    expect(object.AppearanceHover).toEqual([0, 0, 0.25]);
    expect(object.AppearanceData).toEqual({ appearanceVersion: 1, cofVersion: 14, flags: 2 });
    const emitted = send.mock.calls[0][1];
    expect(emitted.visualParams).toHaveLength(218);
    expect(emitted.appearanceHover).toEqual([0, 0, 0.25]);
    expect(emitted.appearanceData).toEqual({ appearanceVersion: 1, cofVersion: 14, flags: 2 });
    watcher.unsubscribe();
  });

  it('filters all 11 IMG_USE_BAKED_* sentinel UUIDs in loadObjectTexture and loadTexture without HTTP fetches', () => {
    const sentinels = [
      '5a9f4a74-30f2-821c-b88d-70499d3e7183', // head
      'ae2de45c-d252-50b8-5c6e-19f39ce79317', // upper
      '24daea5f-0539-cfcf-047f-fbc40b2786ba', // lower
      '52cc6bb6-2ee5-e632-d3ad-50197b1dcb8a', // eyes
      '43529ce8-7faa-ad92-165a-bc4078371687', // skirt
      '09aac1fb-6bce-0bee-7d44-caac6dbb6c63', // hair
      'ff62763f-d60a-9855-890b-0c96f8f8cd98', // leftarm
      '8e915e25-31d1-cc95-ae08-d58a47488251', // leftleg
      '9742065b-19b5-297c-858a-29711d539043', // aux1
      '03642e83-2bd1-4eb9-34b4-4c47ed586d2d', // aux2
      'edd51b77-fc10-ce7a-4b3d-011dfc349e4f', // aux3
    ];
    const realTex = '11111111-2222-3333-4444-555555555555';
    const session = new ViewerSession(vi.fn());
    const streamSpy = vi.spyOn(session, 'streamAsset').mockImplementation(() => {});
    const loadSpy = vi.spyOn(session, 'loadTexture');

    // Direct loadTexture calls for sentinels must be dropped before streamAsset
    for (const sentinel of sentinels) {
      session.loadTexture(sentinel.toUpperCase());
    }
    expect(streamSpy).not.toHaveBeenCalled();

    // loadObjectTexture must strip all 11 sentinels from diffuse faces & glTF overrides
    const attachment = {
      TextureEntry: {
        defaultTexture: { textureID: { toString: () => sentinels[0] } },
        faces: sentinels.map((id) => ({ textureID: { toString: () => id } })),
        gltfMaterialOverrides: {
          0: { textures: [{ textureId: sentinels[6] }, { textureId: realTex }] },
        },
      },
    };
    loadSpy.mockClear();
    session.loadObjectTexture(attachment);

    expect(loadSpy).toHaveBeenCalledTimes(1);
    expect(loadSpy).toHaveBeenCalledWith(realTex);
    expect(streamSpy).toHaveBeenCalledTimes(1);
  });

  it('retains appearance received before an object, then applies it to object updates and snapshots', () => {
    const { region, object, entry, receive } = setup();
    region.objects.getObjectByUUID.mockImplementation(() => {
      throw new Error('not found');
    });
    const update = vi.fn();
    const watcher = watchAvatarAppearance(() => region, update);
    receive();
    expect(update).not.toHaveBeenCalled();
    watcher.apply(object);
    expect(object.TextureEntry).toBe(entry);
    watcher.unsubscribe();
  });

  it('moves the subscription when the circuit changes on the same region and discards stale appearances', () => {
    vi.useFakeTimers();
    const { region, object, receive } = setup();
    const watcher = watchAvatarAppearance(() => region, vi.fn(), 100);
    receive();
    const old = region.circuit.subscribeToMessages.mock.results[0].value;
    const nextUnsubscribe = vi.fn();
    region.circuit = {
      subscribeToMessages: vi.fn(() => ({ unsubscribe: nextUnsubscribe })),
    } as any;
    object.TextureEntry = null;
    vi.advanceTimersByTime(100);
    expect(old.unsubscribe).toHaveBeenCalledOnce();
    watcher.apply(object);
    expect(object.TextureEntry).toBeNull();
    watcher.unsubscribe();
    expect(nextUnsubscribe).toHaveBeenCalledOnce();
  });

  it('ignores malformed appearance packets without disrupting subsequent updates', () => {
    const { region, receive } = setup();
    const update = vi.fn();
    const watcher = watchAvatarAppearance(() => region, update);
    receive({ message: { ...packet.message, ObjectData: { TextureEntry: Buffer.alloc(0) } } });
    vi.mocked(TextureEntry.from).mockImplementationOnce(() => {
      throw new Error('truncated');
    });
    receive();
    expect(update).not.toHaveBeenCalled();
    receive();
    expect(update).toHaveBeenCalledOnce();
    watcher.unsubscribe();
  });
});
