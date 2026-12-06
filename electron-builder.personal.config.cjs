const identity = process.env.CHERRY_MAC_SIGNING_IDENTITY
if (!identity || identity === '-') throw new Error('请在 .env.personal-mac 中指定 CHERRY_MAC_SIGNING_IDENTITY')

module.exports = {
  extends: './electron-builder.yml',
  appId: 'com.proton1917.cherrystudio',
  extraMetadata: { productName: 'CherryStudio Personal' },
  forceCodeSigning: true,
  mac: { identity, timestamp: 'none' }
}
