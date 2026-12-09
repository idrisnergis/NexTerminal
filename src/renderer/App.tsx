import { useState, useCallback, useEffect } from 'react';
import TitleBar from './components/TitleBar';
import Sidebar from './components/Sidebar';
import TerminalPanel from './components/TerminalPanel';
import ConnectionDialog from './components/ConnectionDialog';
import SettingsDialog from './components/SettingsDialog';
import QuickAuthDialog from './components/QuickAuthDialog';
import ResizeHandle from './components/ResizeHandle';
import SplashScreen from './components/SplashScreen';
import { AppSettings, SavedConnection, TerminalTab } from './types/electron';

function App() {
  const [showSplash, setShowSplash] = useState(true);
  const [tabs, setTabs] = useState<TerminalTab[]>([]);
  const [activeTabId, setActiveTabId] = useState<string | null>(null);
  const [showConnectionDialog, setShowConnectionDialog] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [editingConnection, setEditingConnection] = useState<SavedConnection | null>(null);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [sidebarWidth, setSidebarWidth] = useState(280);
  const [refreshKey, setRefreshKey] = useState(0);
  const [settings, setSettings] = useState<AppSettings>({
    defaultSSHKeyPath: '',
    defaultSSHKeyPassphrase: '',
    defaultUsername: '',
    defaultPort: 22,
    useDefaultKeyForAll: false,
    sidebarFontSize: 11,
    terminalFontSize: 14,
    editorFontSize: 14,
  });

  useEffect(() => {
    window.electronAPI.getSettings().then(setSettings).catch(() => undefined);
  }, []);

  // Quick auth dialog state
  const [quickAuthConnection, setQuickAuthConnection] = useState<SavedConnection | null>(null);
  const [quickAuthError, setQuickAuthError] = useState<string | undefined>(undefined);

  const refreshSidebar = useCallback(() => {
    setRefreshKey((k) => k + 1);
  }, []);

  const handleSidebarResize = useCallback((delta: number) => {
    setSidebarWidth((w) => Math.max(200, Math.min(500, w + delta)));
  }, []);

  // Core connect function — tries to connect and returns success/error
  const tryConnect = useCallback(async (connection: SavedConnection): Promise<{ success: boolean; sessionId?: string; error?: string }> => {
    return await window.electronAPI.sshConnect(connection);
  }, []);

  // After successful connection
  const onConnected = useCallback(async (connection: SavedConnection, sessionId: string) => {
    const newTab: TerminalTab = {
      id: sessionId,
      sessionId,
      connectionName: connection.name,
      host: connection.host,
      isConnected: true,
    };
    setTabs((prev) => [...prev, newTab]);
    setActiveTabId(sessionId);

    // Save credentials so next time it connects without asking
    await window.electronAPI.saveConnection({
      ...connection,
      lastConnected: new Date().toISOString(),
    });
    refreshSidebar();
  }, [refreshSidebar]);

  /**
   * Connect flow:
   * 1. Username var → direkt bağlan (key/keyboard-interactive ile)
   *    - Sunucu password sorarsa terminalde gösterir
   * 2. Username yok → QuickAuth dialog aç, username sor
   * 3. Bağlantı başarılı → kaydedilir
   * 4. Bağlantı hata → QuickAuth dialog'da göster
   */
  const handleConnect = useCallback(async (connection: SavedConnection) => {
    setShowConnectionDialog(false);
    setEditingConnection(null);

    const hasUsername = connection.username && connection.username.trim().length > 0;

    if (!hasUsername) {
      // No username — ask for it
      setQuickAuthConnection(connection);
      setQuickAuthError(undefined);
      return;
    }

    // Has username — try to connect
    const result = await tryConnect(connection);

    if (result.success && result.sessionId) {
      await onConnected(connection, result.sessionId);
    } else {
      // Failed — show login dialog
      setQuickAuthConnection(connection);
      setQuickAuthError(result.error || 'Connection failed');
    }
  }, [tryConnect, onConnected]);

  // Handle connect from QuickAuth dialog
  const handleQuickAuthConnect = useCallback(async (connection: SavedConnection) => {
    const result = await tryConnect(connection);

    if (result.success && result.sessionId) {
      await onConnected(connection, result.sessionId);
      setQuickAuthConnection(null);
      setQuickAuthError(undefined);
    } else {
      // Stay on dialog, show error
      setQuickAuthError(result.error || 'Authentication failed. Try different credentials.');
    }
  }, [tryConnect, onConnected]);

  const handleDisconnect = useCallback(async (tabId: string) => {
    await window.electronAPI.sshDisconnect(tabId);
    setTabs((prev) => {
      const remaining = prev.filter((t) => t.id !== tabId);
      setActiveTabId((currentActive) => {
        if (currentActive === tabId) {
          return remaining.length > 0 ? remaining[remaining.length - 1].id : null;
        }
        return currentActive;
      });
      return remaining;
    });
  }, []);

  const handleCloseTab = useCallback((tabId: string) => {
    handleDisconnect(tabId);
  }, [handleDisconnect]);

  const handleNewConnection = useCallback(() => {
    setEditingConnection(null);
    setShowConnectionDialog(true);
  }, []);

  const handleEditConnection = useCallback((connection: SavedConnection) => {
    setEditingConnection(connection);
    setShowConnectionDialog(true);
  }, []);

  const handleSaveOnly = useCallback(async (connection: SavedConnection) => {
    await window.electronAPI.saveConnection(connection);
    refreshSidebar();
    setShowConnectionDialog(false);
    setEditingConnection(null);
  }, [refreshSidebar]);

  const handleSettingsClose = useCallback(() => {
    setShowSettings(false);
    refreshSidebar();
  }, [refreshSidebar]);

  const handleQuickConnect = useCallback(async (input: string | SavedConnection) => {
    if (typeof input !== 'string') {
      handleConnect(input);
      return;
    }

    const value = input.trim();
    const sshMatch = /^ssh\s+(?:-p\s+(\d{1,5})\s+)?([^\s@]+)@([a-zA-Z0-9._:-]+)$/i.exec(value);
    const directTarget = sshMatch ? sshMatch[3] : value;
    const connections = await window.electronAPI.getConnections();

    if (sshMatch) {
      const port = Number(sshMatch[1] ?? 22);
      const username = sshMatch[2];
      if (!Number.isInteger(port) || port < 1 || port > 65535) return;

      // Reuse the exact saved profile first, including its SSH key and passphrase.
      const saved = connections.find((connection) =>
        connection.host.toLowerCase() === directTarget.toLowerCase()
        && connection.username === username
        && connection.port === port,
      );
      handleConnect(saved ?? {
        id: `quick-${Date.now().toString(36)}`,
        name: `${username}@${directTarget}`,
        host: directTarget,
        port,
        username,
        authType: 'key',
      });
      return;
    }

    const saved = connections.find((connection) =>
      connection.name.toLowerCase() === value.toLowerCase()
      || connection.host.toLowerCase() === value.toLowerCase(),
    );
    if (saved) {
      handleConnect(saved);
      return;
    }

    if (/^[a-zA-Z0-9._:-]+$/.test(directTarget)) {
      handleConnect({
        id: `quick-${Date.now().toString(36)}`,
        name: directTarget,
        host: directTarget,
        port: 22,
        username: '',
        authType: 'password',
      });
    }
  }, [handleConnect]);

  return (
    <div className="h-screen w-screen flex flex-col bg-terminal-bg select-none">
      {showSplash && <SplashScreen onFinish={() => setShowSplash(false)} />}
      <TitleBar onOpenSettings={() => setShowSettings(true)} />

      <div className="flex flex-1 overflow-hidden">
        {!sidebarCollapsed ? (
          <>
            <div style={{ width: sidebarWidth, minWidth: sidebarWidth }} className="h-full">
              <Sidebar
                refreshTrigger={refreshKey}
                collapsed={false}
                onToggle={() => setSidebarCollapsed(true)}
                onConnect={handleConnect}
                onNewConnection={handleNewConnection}
                onEditConnection={handleEditConnection}
                onOpenSettings={() => setShowSettings(true)}
                fontSize={settings.sidebarFontSize}
              />
            </div>
            <ResizeHandle direction="horizontal" onResize={handleSidebarResize} />
          </>
        ) : (
          <Sidebar
            refreshTrigger={refreshKey}
            collapsed={true}
            onToggle={() => setSidebarCollapsed(false)}
            onConnect={handleConnect}
            onNewConnection={handleNewConnection}
            onEditConnection={handleEditConnection}
            onOpenSettings={() => setShowSettings(true)}
            fontSize={settings.sidebarFontSize}
          />
        )}

        <main className="flex-1 flex flex-col overflow-hidden">
          <TerminalPanel
            tabs={tabs}
            activeTabId={activeTabId}
            onTabSelect={(id) => { if (id) setActiveTabId(id); else setActiveTabId(null); }}
            onTabClose={handleCloseTab}
            onReconnect={(tab) => {
              handleCloseTab(tab.id);
            }}
            onQuickConnect={handleQuickConnect}
            terminalFontSize={settings.terminalFontSize}
            sidebarFontSize={settings.sidebarFontSize}
          />
        </main>
      </div>

      {showConnectionDialog && (
        <ConnectionDialog
          connection={editingConnection}
          onConnect={handleConnect}
          onSave={handleSaveOnly}
          onClose={() => {
            setShowConnectionDialog(false);
            setEditingConnection(null);
          }}
        />
      )}

      {showSettings && (
        <SettingsDialog
          onClose={handleSettingsClose}
          onSettingsChange={setSettings}
        />
      )}

      {quickAuthConnection && (
        <QuickAuthDialog
          connection={quickAuthConnection}
          errorMessage={quickAuthError}
          onConnect={handleQuickAuthConnect}
          onClose={() => {
            setQuickAuthConnection(null);
            setQuickAuthError(undefined);
          }}
        />
      )}
    </div>
  );
}

export default App;
