// MacUpdater 6.8.12 streams a verified full ZIP to Squirrel.Mac over its private loopback feed.
// Squirrel enforces the installed app's code-signing requirement before replacing it.
function createMacUpdateController({updater, version, prepareInstall, confirmInstall, recoverInstall, onState = () => {}}) {
  if (!updater && !require('./mac-release.json').updatesEnabled) throw Error('Local candidate updates are disabled');
  updater ??= require('electron-updater').autoUpdater;
  updater.autoDownload = false;
  updater.autoInstallOnAppQuit = false;
  updater.autoRunAppAfterInstall = true;
  updater.disableDifferentialDownload = true;
  updater.allowDowngrade = false;
  updater.allowPrerelease = false;
  updater.logger = null;
  let current = {phase:'idle', version, availableVersion:null, notes:'', ready:false, progress:0, transferred:0, total:0, error:''};
  let info, token, cancelled = false, recovering = false;
  const state = () => ({...current});
  function set(patch) { current = {...current, ...patch}; onState(state()); return state(); }
  async function installFailed() {
    if (recovering || current.phase !== 'installing') return state();
    recovering = true;
    try { await recoverInstall(); }
    catch { /* The setup window can retry startup after relaunch. */ }
    finally {
      // Native updater keeps a queued listener after an asynchronous signature error.
      // Do not arm it again in this process; restarting creates a fresh Squirrel handoff.
      info = null;
      set({phase:'error', ready:false, error:'系统未能安装此更新。请重新启动工作台后重试。'});
      recovering = false;
    }
    return state();
  }
  updater.on('error', () => { if (current.phase === 'installing') void installFailed().catch(() => {}); });
  updater.on('download-progress', ({percent, transferred, total}) => {
    if (current.phase === 'downloading') set({progress:Math.max(0, Math.min(100, percent || 0)), transferred, total});
  });
  let handoffAttempted = false;
  return {
    state,
    async check() {
      if (handoffAttempted || !['idle','available','error'].includes(current.phase) || current.ready) return state();
      info = null;
      set({phase:'checking', error:''});
      try {
        const result = await updater.checkForUpdates();
        if (!result?.isUpdateAvailable) return set({phase:'idle', availableVersion:null, notes:''});
        const update = result.updateInfo;
        const zips = update.files?.filter(file => /\.zip$/i.test(file.url));
        if (zips?.length !== 1 || !/(?:^|[-_])arm64\.zip$/i.test(zips[0].url) || !/^[A-Za-z0-9+/]{86}==$/.test(zips[0].sha512))
          throw Error('Missing ARM64 ZIP with SHA-512');
        info = update;
        return set({phase:'available', availableVersion:update.version, notes:typeof update.releaseNotes === 'string' ? update.releaseNotes : ''});
      } catch { return set({phase:'error', availableVersion:null, error:'暂时无法检查 Mac 更新，请稍后重试。'}); }
    },
    async download() {
      if (!info || current.ready || !['available','error'].includes(current.phase)) return state();
      const {createRequire} = require('node:module');
      const {CancellationToken} = createRequire(require.resolve('electron-updater'))('builder-util-runtime');
      token = new CancellationToken();
      cancelled = false;
      set({phase:'downloading', downloadMode:'full', progress:0, total:0, transferred:0, error:''});
      try {
        await updater.downloadUpdate(token);
        return cancelled ? set({phase:'available'}) : set({phase:'downloaded', ready:true, progress:100});
      } catch {
        return cancelled ? set({phase:'available', error:''}) : set({phase:'error', error:'更新包下载或校验失败，请重试。'});
      } finally { token = null; }
    },
    cancel() { if (token) { cancelled = true; set({phase:'cancelling'}); token.cancel(); } return state(); },
    async install() {
      if (current.phase !== 'downloaded' || !current.ready) return state();
      set({phase:'confirming', error:''});
      try {
        if (!await confirmInstall()) return set({phase:'downloaded'});
      } catch { return set({phase:'downloaded', error:'未能确认安装，请重试。'}); }
      set({phase:'installing'});
      try {
        await prepareInstall();
        handoffAttempted = true;
        await updater.quitAndInstall();
        return state();
      } catch { return installFailed(); }
    }
  };
}
module.exports = {createMacUpdateController, createUpdateController:createMacUpdateController};
