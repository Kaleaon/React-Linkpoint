import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import React from 'react';
import Search from '../../screens/Search.jsx';
import { slBridge } from '../sl-bridge';
import { app } from '../app';
import { mountScreen, unmount, click, typeInto, flush, Mounted } from './ui-helpers';
import { createRequire } from 'node:module';
import { act } from 'react';

const { METHODS, callViewer } = createRequire(import.meta.url)('../../../core/viewer-api.cjs');
const { ViewerSession } = createRequire(import.meta.url)('../../../core/viewer-session.cjs');
const { UUID } = createRequire(import.meta.url)('@caspertech/node-metaverse');
const { Message } = createRequire(import.meta.url)(
  '@caspertech/node-metaverse/dist/lib/enums/Message',
);
const { FilterResponse } = createRequire(import.meta.url)(
  '@caspertech/node-metaverse/dist/lib/enums/FilterResponse',
);

describe('SLBridge directory search', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    (slBridge as any).connected = false;
  });

  it('throws error when not connected to grid', async () => {
    await expect(slBridge.searchDir({ category: 'people', query: 'test' })).rejects.toThrow(
      'Not connected to Second Life',
    );
  });

  it('dispatches call to searchDir method when connected', async () => {
    (slBridge as any).connected = true;
    const callSpy = vi.spyOn(slBridge, 'call').mockResolvedValue({
      results: [
        {
          id: '123',
          name: 'Jane Resident',
          displayName: 'Jane Resident',
          username: 'Jane',
          type: 'people',
        },
      ],
      hasMore: false,
    });

    const res = await slBridge.searchDir({ category: 'people', query: 'Jane' });
    expect(callSpy).toHaveBeenCalledWith('searchDir', { category: 'people', query: 'Jane' });
    expect(res.results).toHaveLength(1);
    expect(res.results[0].name).toBe('Jane Resident');
  });
});

describe('ViewerSession and viewer-api searchDir', () => {
  it('registers searchDir in allowed METHODS set', () => {
    expect(METHODS.has('searchDir')).toBe(true);
  });

  it('defines searchDir on ViewerSession instance', () => {
    const session = new ViewerSession(() => undefined);
    expect(typeof session.searchDir).toBe('function');
  });

  it('throws not connected when calling searchDir without bot', async () => {
    const session = new ViewerSession(() => undefined);
    await expect(
      callViewer(session, 'searchDir', { category: 'people', query: 'test' }),
    ).rejects.toThrow('Not connected to Second Life');
  });

  it('registers resolveDirectoryTarget in allowed METHODS set', () => {
    expect(METHODS.has('resolveDirectoryTarget')).toBe(true);
  });

  it('resolves place, event, and classified coordinates via ParcelInfoRequest, EventInfoRequest, and ClassifiedInfoRequest', async () => {
    const AGENT_UUID = '11111111-2222-3333-4444-555555555555';
    const SESSION_UUID = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
    const PARCEL_UUID = '22222222-3333-4444-5555-666666666666';
    const CLASSIFIED_UUID = '33333333-4444-5555-6666-777777777777';

    const sent: any[] = [];
    const mockCircuit = {
      sessionID: new UUID(SESSION_UUID),
      sendMessage: vi.fn((msg: any) => sent.push(msg)),
      waitForMessage: vi.fn(
        async (msgType: number, _timeout: number, filterFn: (m: any) => any) => {
          if (msgType === Message.ParcelInfoReply) {
            const reply = {
              Data: {
                ParcelID: new UUID(PARCEL_UUID),
                Name: Buffer.from('Ahern Welcome Area\0'),
                SimName: Buffer.from('Ahern\0'),
                GlobalX: 256000 + 73,
                GlobalY: 256000 + 211,
                GlobalZ: 27.5,
              },
            };
            expect(filterFn(reply)).toBe(FilterResponse.Finish);
            return reply;
          }
          if (msgType === Message.EventInfoReply) {
            const reply = {
              EventData: {
                EventID: 4242,
                Name: Buffer.from('Live Jazz Night\0'),
                SimName: Buffer.from('Morris\0'),
                GlobalPos: { x: 256256 + 19, y: -12, z: 45 },
              },
            };
            expect(filterFn(reply)).toBe(FilterResponse.Finish);
            return reply;
          }
          if (msgType === Message.ClassifiedInfoReply) {
            const reply = {
              Data: {
                ClassifiedID: new UUID(CLASSIFIED_UUID),
                Name: Buffer.from('Skyline Mall\0'),
                SimName: Buffer.from('Kama City\0'),
                PosGlobal: [512000 + 200, 512000 + 44, 62],
              },
            };
            expect(filterFn(reply)).toBe(FilterResponse.Finish);
            return reply;
          }
          throw new Error(`Unexpected message type ${msgType}`);
        },
      ),
    };

    const session = new ViewerSession(() => undefined);
    session.bot = {
      agent: { agentID: new UUID(AGENT_UUID) },
      currentRegion: { regionName: 'Ahern', circuit: mockCircuit },
    };

    const place = await session.resolveDirectoryTarget({ type: 'places', id: PARCEL_UUID });
    expect(place).toMatchObject({
      type: 'places',
      parcelId: PARCEL_UUID,
      region: 'Ahern',
      x: 73,
      y: 211,
      z: 27.5,
    });
    expect(sent[0].id).toBe(Message.ParcelInfoRequest);

    const ev = await session.resolveDirectoryTarget({ type: 'events', id: 4242 });
    expect(ev).toMatchObject({
      type: 'events',
      eventId: 4242,
      region: 'Morris',
      x: 19,
      y: 244, // ((-12 % 256) + 256) % 256
      z: 45,
    });
    expect(sent[1].id).toBe(Message.EventInfoRequest);

    const cls = await session.resolveDirectoryTarget({
      type: 'classifieds',
      id: CLASSIFIED_UUID,
    });
    expect(cls).toMatchObject({
      type: 'classifieds',
      classifiedId: CLASSIFIED_UUID,
      region: 'Kama City',
      x: 200,
      y: 44,
      z: 62,
    });
    expect(sent[2].id).toBe(Message.ClassifiedInfoRequest);
  });
});

describe('Search component UI', () => {
  let mounted: Mounted | null = null;

  beforeEach(() => {
    vi.restoreAllMocks();
    (slBridge as any).connected = true;
    vi.spyOn(app.friends, 'getFriends').mockReturnValue([
      { id: 'f1', name: 'Alice Friend', onlineStatus: 'online' },
    ]);
    if (!app.world) (app as any).world = {};
    app.world.getNearbyUsers = vi
      .fn()
      .mockReturnValue([{ id: 'n1', name: 'Bob Nearby', distance: 12 }]);
  });

  afterEach(async () => {
    await unmount(mounted);
    mounted = null;
  });

  it("renders category tabs ('PEOPLE', 'GROUPS', 'PLACES')", async () => {
    mounted = await mountScreen(Search);
    expect(mounted.host.textContent).toContain('PEOPLE');
    expect(mounted.host.textContent).toContain('GROUPS');
    expect(mounted.host.textContent).toContain('PLACES');
  });

  it('displays local friends and nearby residents at top of People tab', async () => {
    vi.spyOn(slBridge, 'searchDir').mockResolvedValue({
      results: [],
      hasMore: false,
    });

    mounted = await mountScreen(Search);
    expect(mounted.host.textContent).toContain('Alice Friend');
    expect(mounted.host.textContent).toContain('Bob Nearby');
  });

  it('executes grid directory query via slBridge and displays server matches below local matches', async () => {
    vi.spyOn(slBridge, 'searchDir').mockResolvedValue({
      results: [
        {
          id: 's1',
          name: 'Charlie Grid',
          displayName: 'Charlie Grid',
          username: 'charlie.grid',
          online: true,
          type: 'people',
        },
      ],
      hasMore: true,
    });

    mounted = await mountScreen(Search);
    const input = mounted.host.querySelector('input') as HTMLInputElement;
    await typeInto(input, 'Charlie');

    await act(async () => {
      await flush();
    });

    expect(mounted.host.textContent).toContain('Charlie Grid');
    expect(mounted.host.textContent).toContain('@charlie.grid');
  });

  it('switches search tabs and queries correct category', async () => {
    const searchSpy = vi.spyOn(slBridge, 'searchDir').mockImplementation(async (params) => {
      if (params.category === 'groups') {
        return {
          results: [{ id: 'g1', name: 'Builders Club', members: 42, type: 'groups' }],
          hasMore: false,
        };
      }
      return { results: [], hasMore: false };
    });

    mounted = await mountScreen(Search);
    const groupsTabBtn = mounted.host.querySelector('button[data-tab="GROUPS"]');
    await click(groupsTabBtn);

    const input = mounted.host.querySelector('input') as HTMLInputElement;
    await typeInto(input, 'Builders');

    await act(async () => {
      await flush();
    });

    expect(searchSpy).toHaveBeenCalledWith({
      category: 'groups',
      query: 'Builders',
      start: 0,
    });
    expect(mounted.host.textContent).toContain('Builders Club');
    expect(mounted.host.textContent).toContain('42 members');
    expect(mounted.host.textContent).toContain('Join Group');
  });

  it('queries places and resolves coordinates before calling teleportCoordinate under Places tab', async () => {
    const PARCEL_UUID = '22222222-3333-4444-5555-666666666666';
    const searchSpy = vi.spyOn(slBridge, 'searchDir').mockImplementation(async (params) => {
      if (params.category === 'places') {
        return {
          results: [
            {
              id: PARCEL_UUID,
              name: 'Ahern Welcome Area',
              description: 'Public sandbox',
              type: 'places',
            },
          ],
          hasMore: false,
        };
      }
      return { results: [], hasMore: false };
    });
    const resolveSpy = vi.spyOn(slBridge, 'resolveDirectoryTarget').mockResolvedValue({
      type: 'places',
      parcelId: PARCEL_UUID,
      name: 'Ahern Welcome Area',
      region: 'Ahern',
      x: 73,
      y: 211,
      z: 27,
    });
    const coordSpy = vi.spyOn(app.protocol, 'teleportCoordinate').mockResolvedValue({
      requested: { region: 'Ahern', x: 73, y: 211, z: 27 },
      message: 'Teleporting',
    });

    mounted = await mountScreen(Search);
    const placesTabBtn = mounted.host.querySelector('button[data-tab="PLACES"]');
    await click(placesTabBtn);

    const input = mounted.host.querySelector('input') as HTMLInputElement;
    await typeInto(input, 'Ahern');

    await act(async () => {
      await flush();
    });

    expect(searchSpy).toHaveBeenCalledWith({
      category: 'places',
      query: 'Ahern',
      start: 0,
    });
    expect(mounted.host.textContent).toContain('Ahern Welcome Area');

    const tpBtn = [...mounted.host.querySelectorAll('button')].find(
      (b) => (b.textContent || '').trim() === 'Teleport',
    );
    await click(tpBtn);
    expect(resolveSpy).toHaveBeenCalledWith({
      type: 'places',
      id: PARCEL_UUID,
      parcelId: PARCEL_UUID,
    });
    expect(coordSpy).toHaveBeenCalledWith({
      region: 'Ahern',
      x: 73,
      y: 211,
      z: 27,
      destination: 'Ahern Welcome Area',
    });
  });

  it('handles network errors gracefully with retry banner and fallback error UI while keeping local contacts displayed', async () => {
    vi.spyOn(slBridge, 'searchDir').mockRejectedValue(new Error('Connection timeout'));

    mounted = await mountScreen(Search);
    const input = mounted.host.querySelector('input') as HTMLInputElement;

    await act(async () => {
      await typeInto(input, 'Alice');
      await flush();
    });

    // Transient retry banner is active during backoff
    expect(mounted.host.textContent).toContain('Retrying search... Attempt 1/3');
    expect(mounted.host.textContent).toContain('Alice Friend');

    // Wait for retries to exhaust in act chunks (500 + 1000 + 2000 = 3500ms)
    for (let i = 0; i < 40; i++) {
      await act(async () => {
        await new Promise((r) => setTimeout(r, 100));
      });
    }

    // Persistent error banner rendered with manual retry control and bridge connection status
    expect(mounted.host.textContent).toContain('Connection timeout');
    expect(mounted.host.textContent).toContain('Bridge Status: Connected');
    expect(mounted.host.textContent).toContain('Retry Now');
    expect(mounted.host.textContent).toContain('Alice Friend');
  });

  it('supports manual retry via Retry Now button in persistent error banner', async () => {
    let callCount = 0;
    const _searchSpy = vi.spyOn(slBridge, 'searchDir').mockImplementation(async () => {
      callCount++;
      if (callCount === 1) {
        throw new Error('Transient bridge error');
      }
      return {
        results: [
          {
            id: 's99',
            name: 'Recovered Resident',
            displayName: 'Recovered Resident',
            username: 'recovered',
            type: 'people',
          },
        ],
        hasMore: false,
      };
    });

    mounted = await mountScreen(Search);
    const input = mounted.host.querySelector('input') as HTMLInputElement;

    await act(async () => {
      await typeInto(input, 'Recovered');
      await flush();
    });

    for (let i = 0; i < 10; i++) {
      await act(async () => {
        await new Promise((r) => setTimeout(r, 100));
      });
    }

    expect(mounted.host.textContent).toContain('Recovered Resident');
  });

  it('supports manual retry click after retry exhaustion', async () => {
    let callCount = 0;
    const _searchSpy = vi.spyOn(slBridge, 'searchDir').mockImplementation(async () => {
      callCount++;
      if (callCount <= 4) {
        throw new Error('Persistent failure');
      }
      return {
        results: [
          {
            id: 's100',
            name: 'Manual Success',
            displayName: 'Manual Success',
            username: 'manual',
            type: 'people',
          },
        ],
        hasMore: false,
      };
    });

    mounted = await mountScreen(Search);
    const input = mounted.host.querySelector('input') as HTMLInputElement;

    await act(async () => {
      await typeInto(input, 'Manual');
      await flush();
    });

    // Exhaust initial + 3 retries (4 calls total)
    for (let i = 0; i < 40; i++) {
      await act(async () => {
        await new Promise((r) => setTimeout(r, 100));
      });
    }

    expect(mounted.host.textContent).toContain('Persistent failure');
    const retryBtn = [...mounted.host.querySelectorAll('button')].find(
      (b) => (b.textContent || '').trim() === 'Retry Now',
    );
    expect(retryBtn).not.toBeNull();

    // Click Retry Now button
    await act(async () => {
      await click(retryBtn);
      await flush();
    });

    for (let i = 0; i < 5; i++) {
      await act(async () => {
        await new Promise((r) => setTimeout(r, 50));
      });
    }

    expect(mounted.host.textContent).toContain('Manual Success');
  });

  it('bypasses automated retries for non-transient errors like invalid query syntax', async () => {
    const searchSpy = vi
      .spyOn(slBridge, 'searchDir')
      .mockRejectedValue(new Error('Invalid query syntax'));

    mounted = await mountScreen(Search);
    const input = mounted.host.querySelector('input') as HTMLInputElement;

    await act(async () => {
      await typeInto(input, 'InvalidInput');
      await flush();
    });

    // Non-transient error immediately renders fallback error banner without retry status
    expect(mounted.host.textContent).toContain('Invalid query syntax');
    expect(mounted.host.textContent).not.toContain('Retrying search... Attempt 1/3');
    const errBanner = mounted.host.querySelector('[data-testid="search-error-banner"]');
    expect(errBanner?.getAttribute('role')).toBe('alert');
    expect(errBanner?.getAttribute('aria-live')).toBe('assertive');
    expect(searchSpy).toHaveBeenCalledTimes(1);
  });

  it('cancels active retries immediately when user alters query input', async () => {
    const searchSpy = vi.spyOn(slBridge, 'searchDir').mockRejectedValue(new Error('Bridge glitch'));

    mounted = await mountScreen(Search);
    const input = mounted.host.querySelector('input') as HTMLInputElement;

    await act(async () => {
      await typeInto(input, 'FirstQuery');
      await flush();
    });

    expect(mounted.host.textContent).toContain('Retrying search... Attempt 1/3');
    const retryBanner = mounted.host.querySelector('[data-testid="retry-status-banner"]');
    expect(retryBanner?.getAttribute('role')).toBe('status');
    expect(retryBanner?.getAttribute('aria-live')).toBe('polite');

    // Change input before 1st backoff delay finishes
    await act(async () => {
      await typeInto(input, 'SecondQuery');
      await flush();
    });

    // Verify initial search was not retried further after query changed
    expect(searchSpy).toHaveBeenCalledTimes(2); // initial call for FirstQuery + initial call for SecondQuery
  });

  it('displays inline crystal loader during active search directory query', async () => {
    let resolveSearch: (res: any) => void = () => {};
    const searchPromise = new Promise((resolve) => {
      resolveSearch = resolve;
    });

    vi.spyOn(slBridge, 'searchDir').mockImplementation(() => searchPromise as any);

    mounted = await mountScreen(Search);
    const input = mounted.host.querySelector('input') as HTMLInputElement;

    await act(async () => {
      await typeInto(input, 'Searching');
    });

    // Loading indicator with CrystalLoader should be visible while searchPromise is pending
    const crystal = mounted.host.querySelector('[data-testid="crystal-loader"]') as HTMLElement;
    expect(crystal).not.toBeNull();
    expect(crystal.getAttribute('data-variant')).toBe('inline');
    expect(mounted.host.textContent).toContain('Searching Second Life grid directory...');

    await act(async () => {
      resolveSearch({ results: [], hasMore: false });
      await flush();
    });
  });
});
