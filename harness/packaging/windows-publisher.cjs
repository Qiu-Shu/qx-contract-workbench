const {execFileSync} = require('node:child_process');

function publisher(env = process.env) {
  const thumbprint = env.QX_WINDOWS_CERT_SHA1?.toUpperCase();
  if (thumbprint && !/^[A-F0-9]{40}$/.test(thumbprint)) throw Error('Invalid Windows certificate thumbprint');
  if (env.QX_RELEASE_CHANNEL === 'production' && (!thumbprint || !env.QX_UPDATE_SIGNING_KEY))
    throw Error('Production requires the Windows publisher certificate and original update signing key');
  return thumbprint;
}

function verifyPublisher(file,thumbprint) {
  // Pass paths and certificate selectors through the environment, never through executable script text.
  const command = "$s=Get-AuthenticodeSignature -LiteralPath $env:QX_VERIFY_TARGET; if ($s.Status -ne 'Valid' -or $s.SignerCertificate.Thumbprint -ne $env:QX_VERIFY_PUBLISHER) {throw 'Unexpected or invalid Windows publisher signature'}";
  execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',command],{windowsHide:true,
    env:{...process.env,QX_VERIFY_TARGET:file,QX_VERIFY_PUBLISHER:thumbprint}});
}

function signApplication(file,thumbprint) {
  execFileSync(process.env.QX_SIGNTOOL_PATH || 'signtool.exe',
    ['sign','/sha1',thumbprint,'/fd','SHA256','/tr','http://timestamp.digicert.com','/td','SHA256',file],
    {windowsHide:true,stdio:'pipe'});
  verifyPublisher(file,thumbprint);
}

module.exports = {publisher,verifyPublisher,signApplication};
