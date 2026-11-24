targetScope = 'resourceGroup'

param location string = 'swedencentral'
param containerImages object = {}

resource staticwebsite_web 'Microsoft.Storage/storageAccounts@2023-05-01' = {
  name: 'stmetis39442127'
  location: location
  sku: { name: 'Standard_LRS' }
  kind: 'StorageV2'
  properties: {
    accessTier: 'Hot'
    allowBlobPublicAccess: false
    minimumTlsVersion: 'TLS1_2'
    supportsHttpsTrafficOnly: true
  }
}

resource staticwebsite_web_blob 'Microsoft.Storage/storageAccounts/blobServices@2023-05-01' = {
  parent: staticwebsite_web
  name: 'default'
  properties: { deleteRetentionPolicy: { enabled: true, days: 7 } }
}

resource staticwebsite_web_container 'Microsoft.Storage/storageAccounts/blobServices/containers@2023-05-01' = {
  parent: staticwebsite_web_blob
  name: 'static-apps'
  properties: { publicAccess: 'None' }
}

output resourceNames array = [
  'stmetis39442127'
]