// node --test can discover files below test/. Only an actual Electron launch runs this app.
if (process.versions.electron && process.type === 'browser') {
  const { app, BrowserWindow } = require('electron');
  const { resolve } = require('node:path');
  const { existsSync } = require('node:fs');
  const profile = process.env.CONTROL_TOWER_USER_DATA;
  if (!profile || !existsSync(resolve(profile, '..', 'pilot-fixture.json'))) {
    console.error('Blank pilot requires a fresh synthetic profile');
    app.exit(1);
  }
  app.setPath('userData', profile);
  app.enableSandbox();
  let win;
  app.whenReady().then(async () => {
    win = new BrowserWindow({
      title: 'Control Tower', width: 1280, height: 840, show: false, autoHideMenuBar: true,
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
    });
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    await win.loadURL("data:text/html,<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'\"><title>Control Tower</title>");
    win.show();
  });
  app.on('window-all-closed', () => app.quit());
}
