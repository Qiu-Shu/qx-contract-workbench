// Isolated Electron fixture. No OS-level protocol or default browser registration.
const fs = require('node:fs');
const path = require('node:path');
const { app, safeStorage, shell } = require('electron');
const { openProfiles } = require('../../desktop/personal-profiles.cjs');
const { resolveDataLocation } = require('../../desktop/data-location.cjs');
const { personalAuth } = require('../../desktop/personal-auth.cjs');
const [scratch, origin] = process.argv.slice(-2);
const anchor = path.join(scratch, 'local-case');
const profiles = openProfiles(anchor);
const data = resolveDataLocation(profiles.active().root).data;
const userData = path.join(data, '.local', 'desktop-data');
fs.mkdirSync(userData, {recursive:true});
app.setPath('userData', userData);
app.setPath('sessionData', userData);
app.disableHardwareAcceleration();
app.whenReady().then(() => {
  let openedURL;
  let elapsed = 0;
  shell.openExternal = async url => { openedURL = url; };
  const { createClient } = require(path.join(scratch, 'personal-auth-sdk.cjs'));
  const sessionCipher = require('../../desktop/personal-session-storage.cjs').createSessionCipher(safeStorage);
  const byok = require('../../desktop/model-credentials.cjs').createModelCredentialStore({dataParent:userData,safeStorage});
  const api = personalAuth({origin, profiles, safeStorage, sessionCipher, createClient, now:()=> Date.now()+elapsed, decide: async ()=>'bind',
    stop:async()=>{}, restart:async()=>{}});
  const operations = {
    async begin() { await api.begin(); return openedURL; },
    async expire() { elapsed += 300001; },
    async finish(value) { return api.complete(value); },
    async view() { return api.view(); },
    async location() { return app.getPath('userData'); },
    async exitAccount() { return api.signOut(); },
    async saved() {
      const active = profiles.active();
      profiles.checkOwner(active.profileId);
      const result = path.join(data, 'synthetic-opinion.txt');
      return fs.existsSync(result) ? fs.readFileSync(result, 'utf8') : null;
    },
    async storeSyntheticKey() { return (await byok.save('sk-synthetic-private-key-account-a')).status; },
    async hasSyntheticKey() {
      let matched = false;
      await byok.withSecret(value => { matched = value === 'sk-synthetic-private-key-account-a'; });
      return matched;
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
