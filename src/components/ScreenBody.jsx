import { useApp } from '../context/AppContext.jsx';
import { useTheme } from '../context/ThemeContext.jsx';
import { LAYOUTS, PALETTES } from '@linkpoint/design-system/tokens';
import { HEAD } from '../data/content.js';
import { useNavigationAnnouncer } from '../hooks/useNavigationAnnouncer.js';
import Header from './Header.jsx';
import SegmentedTabs from './SegmentedTabs.jsx';
import TabPanel from './TabPanel';
import ChipRow from './ChipRow.jsx';
import { CSUB, subView } from '../theme/constants.js';
import StateBlock from './StateBlock.jsx';
import SplitDetail from './SplitDetail.jsx';
import Chat from '../screens/Chat.jsx';
import Radar from '../screens/Radar.jsx';
import Map from '../screens/Map.jsx';
import World3D, { World3DActionBar } from '../screens/World3D.jsx';
import Inventory from '../screens/Inventory.jsx';
import Profile from '../screens/Profile.jsx';
import Search from '../screens/Search.jsx';
import Login from '../screens/Login.jsx';
import CacheScreen from '../screens/CacheScreen.jsx';
import { CameraScreen, EnvironmentScreen, SnapshotScreen } from '../screens/ViewerControls.jsx';
import ScreenDirectory from '../screens/ScreenDirectory.jsx';
import Settings from '../screens/Settings.jsx';
import ContactsScreen from '../screens/ContactsScreen.jsx';
import CalendarScreen from '../screens/CalendarScreen.jsx';
import OutfitViewer from '../screens/OutfitViewer.jsx';
import {
  FriendsScreen,
  GroupsScreen,
  NoticesScreen,
  MuteListScreen,
  GenericInventoryScreen,
  SearchScreen,
} from '../screens/LiveScreens.jsx';
import DiagnosticsContainer from '../screens/DiagnosticsContainer.jsx';
import LandmarkFloater from './LandmarkFloater.jsx';
import {
  AOScreen,
  AccountsScreen,
  GridsScreen,
  MediaScreen,
  NotecardsScreen,
  ParcelScreen,
  TeleportScreen,
  TransactionsScreen,
} from '../screens/LumiyaTools.jsx';
import ItemPropertiesFloater from './ItemPropertiesFloater.tsx';
import TeleportHistoryFloater from './TeleportHistoryFloater.jsx';

const INTERNAL_TABPANEL_SCREENS = new Set(['Profile', 'Search', 'Radar', 'Diagnostics']);

// Ported from the big content column inside `shellStyle` (headers -> segTabs
// -> chips -> the 13 screens' bodies), plus the split-view detail pane that
// sits beside it on tablet/foldable devices.
export default function ScreenBody() {
  const { state, actions } = useApp();
  const { norm, scr, consoleScene, headLook } = useTheme();
  const activeSub = subView(state, scr);
  const wrapInTabPanel = Boolean(
    norm && CSUB[scr] && scr !== '3D View' && activeSub && !INTERNAL_TABPANEL_SCREENS.has(scr),
  );

  const headMap = HEAD(LAYOUTS[state.layout]?.name || '', PALETTES[state.palette]?.name || '', {
    cleared: state.cacheCleared,
    limit: state.prefs?.cacheLimit,
    loc: state.prefs?.cacheLoc,
  });
  const screenTitle = headMap[scr]?.[0] || scr;

  useNavigationAnnouncer(scr);

  const screenContent = (
    <>
      {norm && scr === 'Chat' && <Chat />}
      {norm && scr === 'Radar' && <Radar />}
      {norm && scr === 'Map' && <Map />}
      {norm && scr === '3D View' && !consoleScene && (
        <>
          <World3D />
          <World3DActionBar />
        </>
      )}
      {norm && scr === 'Inventory' && <Inventory />}
      {norm && scr === 'Profile' && <Profile />}
      {norm && scr === 'Cache' && <CacheScreen />}
      {norm && scr === 'Settings' && <Settings />}
      {norm && scr === 'Screens' && <ScreenDirectory />}
      {norm && scr === 'Camera' && <CameraScreen />}
      {norm && scr === 'Environment' && <EnvironmentScreen />}
      {norm && scr === 'Snapshot' && <SnapshotScreen />}
      {norm && scr === 'Friends' && <FriendsScreen />}
      {norm && scr === 'Contacts' && <ContactsScreen />}
      {norm && scr === 'Calendar' && <CalendarScreen />}
      {norm && scr === 'Groups' && <GroupsScreen />}
      {norm && scr === 'Notices' && <NoticesScreen />}
      {norm && scr === 'Mute List' && <MuteListScreen />}
      {norm && scr === 'Outfits' && <OutfitViewer />}
      {norm && scr === 'Objects' && <GenericInventoryScreen kind="object" />}
      {norm && scr === 'Notecards' && <NotecardsScreen />}
      {norm && scr === 'Media' && <MediaScreen />}
      {norm && scr === 'Accounts' && <AccountsScreen />}
      {norm && scr === 'Grids' && <GridsScreen />}
      {norm && scr === 'Teleport' && <TeleportScreen />}
      {norm && scr === 'Teleport History' && <TeleportHistoryFloater embedded />}
      {norm && scr === 'Parcel' && <ParcelScreen />}
      {norm && scr === 'Transactions' && <TransactionsScreen />}
      {norm && scr === 'Diagnostics' && <DiagnosticsContainer />}
      {norm && scr === 'AO' && <AOScreen />}
      {norm && String(scr).startsWith('ItemPropertiesFloater') && (
        <ItemPropertiesFloater windowId={scr} inline />
      )}
      {scr === 'CreateLandmark' && <LandmarkFloater embedded />}
      {scr === 'Login' && <Login />}
      {scr === 'Search' && <Search />}
      {!norm && <StateBlock />}
    </>
  );

  return (
    <div style={{ flex: 1, minWidth: 0, minHeight: 0, display: 'flex', position: 'relative' }}>
      <div style={{ flex: 1, minWidth: 0, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
        {scr !== 'Login' && <Header />}
        <SegmentedTabs />
        <ChipRow />
        <main
          id="main-content"
          tabIndex={-1}
          style={{
            flex: 1,
            display: 'flex',
            flexDirection: 'column',
            minHeight: 0,
            minWidth: 0,
            overflow: 'hidden',
            outline: 'none',
          }}
        >
          {headLook === 'none' && (
            <h1
              className="sr-only"
              style={{
                position: 'absolute',
                width: 1,
                height: 1,
                overflow: 'hidden',
                clip: 'rect(0,0,0,0)',
              }}
            >
              {screenTitle}
            </h1>
          )}
          {wrapInTabPanel ? (
            <TabPanel
              screen={scr}
              label={activeSub}
              style={{
                flex: 1,
                display: 'flex',
                flexDirection: 'column',
                minHeight: 0,
                minWidth: 0,
                overflow: 'hidden',
              }}
            >
              {screenContent}
            </TabPanel>
          ) : (
            screenContent
          )}
        </main>
      </div>
      <SplitDetail />
    </div>
  );
}
