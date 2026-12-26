// Region terrain data the renderer needs to texture the land and place the water.

const { Message } = require('@caspertech/node-metaverse/dist/lib/enums/Message');

const ZERO_UUID = '00000000-0000-0000-0000-000000000000';
const LAYER_LAND = 0x4c;
const LAYER_LAND_EXTENDED = 0x4d;
const finite = (value, fallback = 0) => (Number.isFinite(Number(value)) ? Number(value) : fallback);

/**
 * From the RegionHandshake: the four detail texture ids (low to high), the start height and height
 * range at each corner in the renderer's order SW, SE, NW, NE (handshake 00, 10, 01, 11),
 * the region's global origin in metres, and the water height.
 */
function serializeTerrainMaterials(region) {
  if (!region) return null;
  const ids = [
    region.terrainDetail0,
    region.terrainDetail1,
    region.terrainDetail2,
    region.terrainDetail3,
  ]
    .map((id) => id?.toString?.() || null)
    .map((id) => (id && id !== ZERO_UUID ? id : null));
  return {
    textureIds: ids,
    startHeights: [
      region.terrainStartHeight00,
      region.terrainStartHeight10,
      region.terrainStartHeight01,
      region.terrainStartHeight11,
    ].map((v) => finite(v, 20)),
    heightRanges: [
      region.terrainHeightRange00,
      region.terrainHeightRange10,
      region.terrainHeightRange01,
      region.terrainHeightRange11,
    ].map((v) => finite(v, 60)),
    origin: [finite(region.xCoordinate), finite(region.yCoordinate)],
    waterHeight: Number.isFinite(Number(region.waterHeight)) ? Number(region.waterHeight) : null,
  };
}

/**
 * Watches region and UDP circuit transitions (teleports, border crossings, RegionHandshake, and
 * land LayerData updates) and invokes callbacks so fresh `world-data` and `terrain` events are
 * emitted on every region change rather than only once at login.
 */
function watchRegionTerrain(getRegion, { onRegionChange, onTerrainReady }, intervalMs = 1500) {
  let activeRegion = null;
  let activeCircuit = null;
  let subscription = null;
  let terrainTimer = null;
  let closed = false;

  const scheduleTerrainEmit = (region) => {
    if (closed || !region) return;
    if (terrainTimer) clearTimeout(terrainTimer);
    terrainTimer = setTimeout(() => {
      terrainTimer = null;
      if (!closed && getRegion() === region) onTerrainReady(region);
    }, 150);
    terrainTimer.unref?.();
  };

  const emitForRegion = (region) => {
    if (closed || !region) return;
    onRegionChange(region);
    const wait = region.waitForTerrain?.();
    if (wait && typeof wait.then === 'function') {
      wait
        .then(() => {
          if (!closed && getRegion() === region) onTerrainReady(region);
        })
        .catch(() => {});
    } else {
      scheduleTerrainEmit(region);
    }
  };

  const check = () => {
    if (closed) return;
    const current = getRegion();
    if (!current) return;
    const circuit = current.circuit || null;
    if (current === activeRegion && circuit === activeCircuit) return;
    subscription?.unsubscribe();
    subscription = null;
    activeRegion = current;
    activeCircuit = circuit;
    emitForRegion(current);
    if (circuit?.subscribeToMessages) {
      subscription = circuit.subscribeToMessages(
        [Message.RegionHandshake, Message.LayerData],
        (packet) => {
          if (closed || getRegion() !== current) return;
          const id = packet?.message?.id;
          if (id === Message.RegionHandshake) {
            onRegionChange(current);
            scheduleTerrainEmit(current);
          } else if (id === Message.LayerData) {
            const type = Number(packet?.message?.LayerID?.Type);
            if (type === LAYER_LAND || type === LAYER_LAND_EXTENDED) {
              scheduleTerrainEmit(current);
            }
          }
        },
      );
    }
  };

  check();
  const timer = setInterval(check, intervalMs);
  timer.unref?.();

  return {
    check,
    unsubscribe() {
      closed = true;
      clearInterval(timer);
      if (terrainTimer) clearTimeout(terrainTimer);
      terrainTimer = null;
      subscription?.unsubscribe();
      subscription = null;
    },
  };
}

module.exports = { serializeTerrainMaterials, watchRegionTerrain, LAYER_LAND, LAYER_LAND_EXTENDED };
