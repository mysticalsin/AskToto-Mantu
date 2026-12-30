// Leaves the identity key the way Métis 2.21 did: sealed with safeStorage, by a program with another signature.
const { app, safeStorage } = require('electron'); const { writeFileSync } = require('node:fs')
app.setPath('userData', process.env.SEAL_DIR)
app.whenReady().then(() => { writeFileSync(process.env.SALT_FILE, safeStorage.encryptString(process.env.SALT_B64)); console.log('sealed as', app.getName()); app.exit(0) }).catch((e) => { console.log(String(e)); app.exit(1) })
