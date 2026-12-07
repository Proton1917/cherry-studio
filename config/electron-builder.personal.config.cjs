const path = require('node:path')

const identity = process.env.CHERRY_MAC_SIGNING_IDENTITY
if (!identity || identity === '-') throw new Error('请在 .env.personal-mac 中指定 CHERRY_MAC_SIGNING_IDENTITY')

module.exports = {
  extends: `file:${path.join(__dirname, 'electron-builder.yml')}`,
  appId: 'com.proton1917.cherrystudio',
  productName: 'Neutron Studio',
  extraMetadata: { productName: 'Neutron Studio' },
  forceCodeSigning: true,
  mac: { identity, timestamp: 'none' }
}
