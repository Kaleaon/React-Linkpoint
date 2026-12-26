import React from 'react';
import { useApp } from '../context/AppContext.jsx';
import { subView } from '../theme/constants.js';
import TabPanel from '../components/TabPanel';
import DiagnosticsPanel from './DiagnosticsPanel.jsx';
import CapabilityExplorer from './CapabilityExplorer.jsx';

/**
 * Composite DiagnosticsContainer mounting either real-time network telemetry
 * or the protocol capability explorer based on the active sub-navigation tab.
 */
export default function DiagnosticsContainer({ activeTab }) {
  const { state } = useApp();
  const resolvedSub = (activeTab || subView(state, 'Diagnostics') || 'TELEMETRY').toUpperCase();
  const isCapabilities = resolvedSub === 'CAPABILITIES';

  return (
    <div
      style={{
        flex: 1,
        minHeight: 0,
        display: 'flex',
        flexDirection: 'column',
        overflow: 'hidden',
        position: 'relative',
      }}
    >
      <TabPanel
        screen="Diagnostics"
        label={isCapabilities ? 'CAPABILITIES' : 'TELEMETRY'}
        aria-label={isCapabilities ? 'Capabilities Explorer' : 'Telemetry Overview'}
        style={{
          flex: 1,
          minHeight: 0,
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
        }}
      >
        {isCapabilities ? <CapabilityExplorer /> : <DiagnosticsPanel />}
      </TabPanel>
    </div>
  );
}
