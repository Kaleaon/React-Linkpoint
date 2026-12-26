// Apply the simulator's baked avatar textures, visual params, and hover height to the shared object stream.
const { Message } = require('@caspertech/node-metaverse/dist/lib/enums/Message');
const { TextureEntry } = require('@caspertech/node-metaverse/dist/lib/classes/TextureEntry');

function parseVisualParams(list) {
  if (!Array.isArray(list) || list.length === 0) return null;
  return list.map((entry) => {
    const raw = entry && typeof entry === 'object' ? entry.ParamValue : entry;
    const value = Number(raw);
    return Number.isFinite(value) ? Math.max(0, Math.min(255, Math.round(value))) : 0;
  });
}

function parseAppearanceHover(hoverBlock) {
  const entry = Array.isArray(hoverBlock) ? hoverBlock[0] : hoverBlock;
  const vec = entry?.HoverHeight ?? (entry && 'z' in entry ? entry : null);
  if (!vec) return null;
  const x = Number(vec.x);
  const y = Number(vec.y);
  const z = Number(vec.z);
  return [Number.isFinite(x) ? x : 0, Number.isFinite(y) ? y : 0, Number.isFinite(z) ? z : 0];
}

function parseAppearanceData(dataBlock) {
  const entry = Array.isArray(dataBlock) ? dataBlock[0] : dataBlock;
  if (!entry || typeof entry !== 'object') return null;
  return {
    appearanceVersion: Number(entry.AppearanceVersion) || 0,
    cofVersion: Number(entry.CofVersion) || 0,
    flags: Number(entry.Flags) || 0,
  };
}

function watchAvatarAppearance(getRegion, onUpdate, intervalMs = 2000) {
  let region = null,
    circuit = null,
    subscription = null;
  const appearances = new Map();
  const apply = (object) => {
    const id = object?.FullID?.toString?.()?.toLowerCase();
    const record = appearances.get(id);
    if (!record) return;
    if (record.textureEntry) object.TextureEntry = record.textureEntry;
    if (record.visualParams) object.VisualParam = record.visualParams;
    if (record.appearanceHover) object.AppearanceHover = record.appearanceHover;
    if (record.appearanceData) object.AppearanceData = record.appearanceData;
  };
  const refresh = () => {
    const current = getRegion();
    if (current === region && current?.circuit === circuit) return;
    subscription?.unsubscribe();
    subscription = null;
    appearances.clear();
    region = current;
    circuit = current?.circuit;
    if (!circuit?.subscribeToMessages) return;
    subscription = circuit.subscribeToMessages([Message.AvatarAppearance], (packet) => {
      const message = packet?.message;
      const id = message?.Sender?.ID?.toString?.();
      const bytes = message?.ObjectData?.TextureEntry;
      if (message?.id !== Message.AvatarAppearance || !id || !bytes?.length) return;
      let textureEntry;
      try {
        textureEntry = TextureEntry.from(bytes);
      } catch {
        return;
      }
      if (!textureEntry) return;
      const key = id.toLowerCase();
      const previous = appearances.get(key) || {};
      const visualParams = parseVisualParams(message.VisualParam);
      const appearanceHover = parseAppearanceHover(message.AppearanceHover);
      const appearanceData = parseAppearanceData(message.AppearanceData);
      appearances.set(key, {
        textureEntry,
        visualParams: visualParams ?? previous.visualParams ?? null,
        appearanceHover: appearanceHover ?? previous.appearanceHover ?? null,
        appearanceData: appearanceData ?? previous.appearanceData ?? null,
      });
      // Appearance may precede ObjectUpdate; apply() handles it when the object arrives.
      let object;
      try {
        object = region?.objects?.getObjectByUUID?.(id);
      } catch {
        return;
      }
      if (object) {
        apply(object);
        onUpdate({ localID: object.ID || object.localID, object });
      }
    });
  };
  refresh();
  const timer = setInterval(refresh, intervalMs);
  timer.unref?.();
  return {
    apply(object) {
      refresh();
      apply(object);
    },
    unsubscribe() {
      clearInterval(timer);
      subscription?.unsubscribe();
      subscription = null;
      appearances.clear();
    },
  };
}
module.exports = { watchAvatarAppearance };
