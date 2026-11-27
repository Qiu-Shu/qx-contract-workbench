// Isolated Electron fixture. No OS-level protocol or default browser registration.
const fs = require('node:fs');
const path = require('node:path');
const { app, safeStorage, shell } = require('electron');
const { openProfiles } = require('../../desktop/personal-profiles.cjs');
const { personalAuth } = require('../../desktop/personal-auth.cjs');
const [scratch, origin] = process.argv.slice(-2);
const anchor = path.join(scratch, 'local-case');
const userData = path.join(scratch, 'electron-user');
app.setPath('userData', userData);
app.setPath('sessionData', path.join(scratch, 'electron-session'));
app.disableHardwareAcceleration();
app.whenReady().then(() => {
  let openedURL;
  shell.openExternal = async url => { openedURL = url; };
  const profiles = openProfiles(anchor);
  const { createClient } = require(path.join(scratch, 'personal-auth-sdk.cjs'));
  const api = personalAuth({origin, profiles, safeStorage, createClient, decide: async ()=>'bind',
    stop:async()=>{}, restart:async()=>{}});
  const operations = {
    async begin() { await api.begin(); return openedURL; },
    async finish(value) { return api.complete(value); },
    async view() { return api.view(); },
    async exitAccount() { return api.signOut(); },
    async saved() {
      const active = profiles.active();
      profiles.checkOwner(active.profileId);
      const result = path.join(active.root, 'synthetic-opinion.txt');
      return fs.existsSync(result) ? fs.readFileSync(result, 'utf8') : null;
    },
    async quit() { app.quit(); }
  };
  process.on('message', async ({operation, input}) => {
    try {
      const value = await operations[operation](input);
      if (operation !== 'quit') process.send({value});
    } catch (e) { process.send({error: e.name + ': ' + e.message}); }
  });
  process.send({ready:true, version:process.versions.electron});
});
