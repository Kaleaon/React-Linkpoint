// Serialisation of simulator data for the viewer (objects, environment, terrain, friends).
//
// One implementation shared by every host: the Electron main process and the web server both send
// exactly these shapes, and the client reads them without caring which one it is talking to.
const { PCode } = require('@caspertech/node-metaverse');
const actions = require('./sl-actions.cjs');
const { PERM_MODIFY, normalizePermissions } = require('./permissions.cjs');

function finite(value, fallback = 0) {
  return Number.isFinite(value) ? value : fallback;
}

function vector(value, fallback = [0, 0, 0]) {
  return value ? [finite(value.x), finite(value.y), finite(value.z)] : fallback;
}

function serializableValue(value) {
  if (value == null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
  if (Array.isArray(value) || ArrayBuffer.isView(value))
    return Array.from(value, serializableValue);
  if (value instanceof Map)
    return Object.fromEntries(
      [...value].map(([key, item]) => [String(key), serializableValue(item)]),
    );
  if (typeof value?.toArray === 'function') return value.toArray().map(serializableValue);
  if (typeof value?.toJSON === 'function') return serializableValue(value.toJSON());
  if (typeof value === 'object') {
    const result = {};
    for (const [key, item] of Object.entries(value)) {
      if (typeof item !== 'function' && !key.startsWith('_')) result[key] = serializableValue(item);
    }
    return result;
  }
  return undefined;
}

function serializeEnvironment(environment) {
  if (!environment) return null;
  const cycle = environment.dayCycle;
  const frames = cycle?.frames instanceof Map ? [...cycle.frames.values()] : [];
  const sky =
    frames.find((frame) => frame?.type === 'sky') ||
    frames.find((frame) => frame?.sunlightColor || frame?.blueHorizon);
  const water =
    frames.find((frame) => frame?.type === 'water') || frames.find((frame) => frame?.waterFogColor);
  return {
    regionId: environment.regionID?.toString?.() || null,
    parcelId: (environment.parcelID?.toString?.() || environment.parcelID) ?? null,
    dayLength: finite(environment.dayLength),
    dayOffset: finite(environment.dayOffset),
    trackAltitudes: serializableValue(environment.trackAltitudes) || null,
    currentSky: serializableValue(sky),
    water: serializableValue(water),
    dayCycle: serializableValue(cycle),
  };
}

function serializeTerrain(region) {
  const size = 256;
  if (!region?.terrain || region.terrain.length < size) return null;
  const heights = new Array(size * size);
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) heights[y * size + x] = finite(region.terrain[y]?.[x]);
  return { size, heights };
}

function parseTextureAnim(raw) {
  if (!raw) return null;
  if (typeof raw === 'object' && !Buffer.isBuffer(raw) && !(raw instanceof Uint8Array)) {
    if (raw.mode === undefined) return null;
    const mode = finite(raw.mode) & 0xff;
    if ((mode & 0x01) === 0) return null;
    return {
      mode,
      face: finite(raw.face, -1),
      sizeX: finite(raw.sizeX) & 0xff,
      sizeY: finite(raw.sizeY) & 0xff,
      start: finite(raw.start),
      length: finite(raw.length),
      rate: finite(raw.rate),
    };
  }
  const bytes = Buffer.isBuffer(raw) ? raw : raw instanceof Uint8Array ? Buffer.from(raw) : null;
  if (!bytes || bytes.length < 16) return null;
  const mode = bytes.readUInt8(0);
  if ((mode & 0x01) === 0) return null;
  return {
    mode,
    face: bytes.readInt8(1),
    sizeX: bytes.readUInt8(2),
    sizeY: bytes.readUInt8(3),
    start: bytes.readFloatLE(4),
    length: bytes.readFloatLE(8),
    rate: bytes.readFloatLE(12),
  };
}

function primAppearance(object) {
  const profile = finite(object.ProfileCurve) & 0x0f;
  const path = finite(object.PathCurve) & 0xf0;
  const rgba = object.TextureEntry?.defaultTexture?.rgba;
  const meshData = object.MeshData || object.extraParams?.meshData;
  const sculptData = object.SculptData || object.extraParams?.sculptData;
  const renderMaterials = object.RenderMaterialData || object.extraParams?.renderMaterialData;
  const reflection = object.ReflectionProbeData || object.extraParams?.reflectionProbeData;
  const flexibleData = object.extraParams?.flexibleData;
  // `Drag` is the air friction; `Softness` (0-3) sets how many segments the chain has.
  const flexible = flexibleData
    ? {
        softness: finite(flexibleData.Softness),
        tension: finite(flexibleData.Tension),
        friction: finite(flexibleData.Drag),
        gravity: finite(flexibleData.Gravity),
        wind: finite(flexibleData.Wind),
        force: vector(flexibleData.Force),
      }
    : null;
  const ps = object.Particles;
  const particleColor = (color, fallback) =>
    color
      ? [
          color.getRed?.() ?? color.red,
          color.getGreen?.() ?? color.green,
          color.getBlue?.() ?? color.blue,
          color.getAlpha?.() ?? color.alpha,
        ].map((v, i) => finite(Number(v), fallback[i]))
      : fallback;
  const particles = ps
    ? {
        pattern: finite(ps.pattern),
        maxAge: finite(ps.maxAge),
        burstRate: finite(ps.burstRate, 0.1),
        burstRadius: finite(ps.burstRadius),
        burstSpeedMin: finite(ps.burstSpeedMin),
        burstSpeedMax: finite(ps.burstSpeedMax),
        burstPartCount: finite(ps.burstPartCount),
        acceleration: vector(ps.acceleration),
        targetId: ps.target?.toString?.() || null,
        textureId: ps.texture?.toString?.() || null,
        dataFlags: finite(ps.dataFlags),
        partMaxAge: finite(ps.partMaxAge, 1),
        startColor: particleColor(ps.startColor, [1, 1, 1, 1]),
        endColor: particleColor(ps.endColor, [1, 1, 1, 0]),
        startScale: [finite(ps.startScaleX, 1), finite(ps.startScaleY, 1)],
        endScale: [finite(ps.endScaleX, 1), finite(ps.endScaleY, 1)],
        crc: finite(ps.crc),
        flags: finite(ps.flags),
        startAge: finite(ps.startAge),
        innerAngle: finite(ps.innerAngle),
        outerAngle: finite(ps.outerAngle),
        angularVelocity: vector(ps.angularVelocity),
        startGlow: finite(ps.startGlow),
        endGlow: finite(ps.endGlow),
        blendSource: finite(ps.blendFuncSource),
        blendDest: finite(ps.blendFuncDest),
      }
    : null;
  // The simulator sends meshes as sculpt parameters whose type is 5 (the mesh asset id sits where a
  // sculpt's texture id would); the separate mesh parameter is the same payload. A sculpt is type 1-4.
  const zero = (id) => !id || /^0{8}-0{4}-0{4}-0{4}-0{12}$/.test(String(id));
  const sculptKind = finite(sculptData?.type) & 0x07;
  const meshAsset = !zero(meshData?.meshData)
    ? meshData.meshData
    : sculptData && sculptKind === 5 && !zero(sculptData.texture)
      ? sculptData.texture
      : null;
  const sculptAsset =
    !meshAsset && sculptData && sculptKind >= 1 && sculptKind <= 4 && !zero(sculptData.texture)
      ? sculptData.texture
      : null;
  const asset = meshAsset || sculptAsset;
  const rawTextureId = object.TextureEntry?.defaultTexture?.textureID?.toString?.() || null;
  const textureId =
    rawTextureId && rawTextureId !== '00000000-0000-0000-0000-000000000000' ? rawTextureId : null;
  const component = (method, property, fallback) => {
    const value = typeof rgba?.[method] === 'function' ? rgba[method]() : rgba?.[property];
    return Number.isFinite(Number(value)) ? Number(value) : fallback;
  };
  // Mesh assets can contain up to eight material slots even when every slot inherits the default
  // TextureEntry. `faces.length` then reports zero, which used to serialize only slot 0: the server
  // never requested the inherited texture for the remaining draws and they rendered plain white.
  const materialFaces = Math.max(
    -1,
    ...(renderMaterials?.params || []).map((param) => finite(param.textureIndex, -1)),
  );
  const overridesMap = object.TextureEntry?.gltfMaterialOverrides;
  const overrideKeys =
    overridesMap instanceof Map
      ? Array.from(overridesMap.keys())
      : overridesMap
        ? Object.keys(overridesMap).map(Number)
        : [];
  const overrideFaces = Math.max(-1, ...overrideKeys);
  // Generated prims have up to nine faces; each inherits the full default TE,
  // including repeat/offset/rotation/fullbright. Avatars need all 44 AvatarTextureIndex slots (0..43).
  const faceCount = Math.max(
    object.PCode === PCode.Avatar ? 44 : asset ? 8 : 9,
    object.TextureEntry?.faces?.length || 0,
    materialFaces + 1,
    overrideFaces + 1,
  );
  const faceTextures = Array.from({ length: faceCount }, (_, faceIndex) => {
    const face =
      object.TextureEntry?.getEffectiveEntryForFace?.(faceIndex) ||
      object.TextureEntry?.faces?.[faceIndex] ||
      object.TextureEntry?.defaultTexture;
    const faceRgba = face?.rgba;
    const channel = (method, property, fallback) => {
      const value =
        typeof faceRgba?.[method] === 'function' ? faceRgba[method]() : faceRgba?.[property];
      return Number.isFinite(Number(value)) ? Number(value) : fallback;
    };
    const id = face?.textureID?.toString?.();
    const materialParam = renderMaterials?.params?.find(
      (param) => Number(param.textureIndex) === faceIndex,
    );
    const override =
      overridesMap instanceof Map
        ? overridesMap.get(faceIndex)
        : overridesMap
          ? (overridesMap[faceIndex] ?? overridesMap[String(faceIndex)])
          : null;
    const faceMaterialId = face?.materialID?.toString?.();
    const resolvedMaterialId =
      materialParam?.textureUUID?.toString?.() ||
      (faceMaterialId && !zero(faceMaterialId) ? faceMaterialId : null);
    const rawAlphaMode = face?.alphaMode;
    const alphaMode =
      rawAlphaMode !== undefined && rawAlphaMode !== null ? finite(rawAlphaMode) : undefined;
    const rawCutoff = face?.alphaMaskCutoff ?? face?.alphaCutoff;
    const alphaCutoff =
      rawCutoff !== undefined && rawCutoff !== null ? finite(rawCutoff, 0.5) : undefined;
    return {
      textureId: id && id !== '00000000-0000-0000-0000-000000000000' ? id : null,
      color: [
        channel('getRed', 'red', 1),
        channel('getGreen', 'green', 1),
        channel('getBlue', 'blue', 1),
        channel('getAlpha', 'alpha', 1),
      ],
      repeat: [finite(face?.repeatU, 1), finite(face?.repeatV, 1)],
      offset: [finite(face?.offsetU), finite(face?.offsetV)],
      rotation: finite(face?.rotation),
      fullBright: Boolean(face?.fullBright),
      bump: finite(face?.bump),
      shiny: finite(face?.shiny),
      glow: finite(face?.glow),
      ...(alphaMode !== undefined ? { alphaMode } : null),
      ...(alphaCutoff !== undefined ? { alphaCutoff } : null),
      materialId: resolvedMaterialId,
      materialOverride: override ? JSON.parse(JSON.stringify(override)) : null,
    };
  });
  return {
    shape: asset
      ? 'asset-proxy'
      : path === 0x20 && profile === 0x05
        ? 'sphere'
        : path === 0x20
          ? 'torus'
          : path === 0x10 && (profile === 0x02 || profile === 0x03 || profile === 0x04)
            ? 'prism'
            : path === 0x10 && profile === 0x00
              ? 'cylinder'
              : 'cube',
    assetKind: meshAsset ? 'mesh' : sculptAsset ? 'sculpt' : null,
    sculptType: sculptAsset ? finite(sculptData.type) : null,
    // Animated mesh (Animesh): the ExtendedMesh extra parameter's ANIMATED_MESH_ENABLED flag.
    animatedMesh: Boolean(meshAsset && (object.extraParams?.extendedMeshData?.flags ?? 0) & 1),
    assetId: asset?.toString?.() || null,
    textureId,
    faceTextures,
    textureAnim: parseTextureAnim(object.TextureAnim),
    reflectionProbe: reflection
      ? {
          ambiance: finite(reflection.ambiance),
          clipDistance: finite(reflection.clipDistance),
          flags: finite(reflection.flags),
          box: Boolean(reflection.flags & 1),
          dynamic: Boolean(reflection.flags & 2),
          mirror: Boolean(reflection.flags & 4),
        }
      : null,
    particles,
    flexible,
    color: rgba
      ? [
          component('getRed', 'red', 1),
          component('getGreen', 'green', 1),
          component('getBlue', 'blue', 1),
          component('getAlpha', 'alpha', 1),
        ]
      : [1, 1, 1, 1],
    shapeParams: {
      pathCurve: object.PathCurve,
      profileCurve: object.ProfileCurve,
      pathBegin: object.PathBegin,
      pathEnd: object.PathEnd,
      pathScaleX: object.PathScaleX,
      pathScaleY: object.PathScaleY,
      pathShearX: object.PathShearX,
      pathShearY: object.PathShearY,
      pathTwist: object.PathTwist,
      pathTwistBegin: object.PathTwistBegin,
      pathRadiusOffset: object.PathRadiusOffset,
      pathTaperX: object.PathTaperX,
      pathTaperY: object.PathTaperY,
      pathRevolutions: object.PathRevolutions,
      pathSkew: object.PathSkew,
      profileBegin: object.ProfileBegin,
      profileEnd: object.ProfileEnd,
      profileHollow: object.ProfileHollow,
    },
  };
}

function uuidString(value) {
  if (!value) return undefined;
  const str = typeof value === 'string' ? value : value.toString?.();
  if (!str || str === '00000000-0000-0000-0000-000000000000') return undefined;
  return str;
}

function serializeObject(event) {
  const object = event.object;
  const rotation = object.Rotation || { x: 0, y: 0, z: 0, w: 1 };
  const attachment = actions.attachmentInfo(object);
  const updateFlags =
    typeof object.Flags === 'number'
      ? object.Flags >>> 0
      : typeof object.updateFlags === 'number'
        ? object.updateFlags >>> 0
        : 0;
  const creatorId = uuidString(object.creatorID ?? object.CreatorID ?? object.creatorId);
  const ownerId = uuidString(object.OwnerID ?? object.ownerID ?? object.ownerId);
  const groupId = uuidString(object.groupID ?? object.GroupID ?? object.groupId);
  const lastOwnerId = uuidString(object.lastOwnerID ?? object.LastOwnerID ?? object.lastOwnerId);
  const hasHydratedPermissions =
    typeof object.ownerMask === 'number' ||
    typeof object.OwnerMask === 'number' ||
    typeof object.baseMask === 'number' ||
    typeof object.BaseMask === 'number' ||
    (object.permissions && typeof object.permissions === 'object');
  const permissions = hasHydratedPermissions
    ? normalizePermissions(
        object.permissions || {
          baseMask: object.baseMask ?? object.BaseMask,
          ownerMask: object.ownerMask ?? object.OwnerMask,
          groupMask: object.groupMask ?? object.GroupMask,
          everyoneMask: object.everyoneMask ?? object.EveryoneMask,
          nextOwnerMask: object.nextOwnerMask ?? object.NextOwnerMask,
        },
        Boolean(object.groupOwned),
      )
    : undefined;
  const isAvatar = object.PCode === PCode.Avatar;

  return {
    id: object.FullID?.toString() || String(event.localID),
    localId: event.localID,
    parentId: object.ParentID || 0,
    ...attachment,
    // Keep this explicit: parentId alone also describes ordinary linksets.  The
    // renderer uses the flag to decide whether the root's local transform is
    // relative to an avatar attachment joint.
    attachment: Boolean(object.IsAttachment && attachment.attachmentPoint),
    pcode: object.PCode,
    avatar: isAvatar,
    updateFlags,
    position: vector(object.Position),
    scale: vector(object.Scale, [0.5, 0.5, 0.5]),
    rotation: [finite(rotation.x), finite(rotation.y), finite(rotation.z), finite(rotation.w, 1)],
    name: object.name || '',
    description: object.description || '',
    ...(creatorId ? { creatorId } : {}),
    ...(ownerId ? { ownerId } : {}),
    ...(groupId ? { groupId } : {}),
    ...(lastOwnerId ? { lastOwnerId } : {}),
    ...(permissions
      ? {
          permissions,
          ownerMask: permissions.ownerMask,
          canModify: !isAvatar && (permissions.ownerMask & PERM_MODIFY) !== 0,
        }
      : {
          ownerMask: 0,
          canModify: false,
        }),
    ...(Array.isArray(object.VisualParam) ? { visualParams: object.VisualParam } : {}),
    ...(Array.isArray(object.AppearanceHover) ? { appearanceHover: object.AppearanceHover } : {}),
    ...(object.AppearanceData && typeof object.AppearanceData === 'object'
      ? { appearanceData: object.AppearanceData }
      : {}),
    ...primAppearance(object),
  };
}

function serializeFriend(friend, rights = {}) {
  return {
    id: friend?.getKey?.()?.toString?.() || friend?.buddyID?.toString?.() || rights.id || null,
    name: friend?.getName?.() || friend?.name || 'Friend',
    onlineStatus: friend?.online ? 'online' : 'offline',
    rightsGiven: Boolean(rights.rightsGiven ?? friend?.myRights),
    rightsHas: Boolean(rights.rightsHas ?? friend?.theirRights),
  };
}

module.exports = {
  finite,
  vector,
  serializableValue,
  serializeEnvironment,
  serializeTerrain,
  primAppearance,
  serializeObject,
  serializeFriend,
};
