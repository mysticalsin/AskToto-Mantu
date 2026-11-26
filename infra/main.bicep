targetScope = 'resourceGroup'

param location string = 'swedencentral'
param containerImages object = {}

resource keyvault_vault 'Microsoft.KeyVault/vaults@2023-07-01' = {
  name: 'kv-metis-5d658120'
  location: location
  properties: {
    tenantId: subscription().tenantId
    sku: { family: 'A', name: 'standard' }
    enableRbacAuthorization: false
    accessPolicies: []
    enabledForTemplateDeployment: true
  }
}

resource acr_app 'Microsoft.ContainerRegistry/registries@2023-11-01-preview' = {
  name: 'acrmetis774b7fc5'
  location: location
  sku: { name: 'Basic' }
  properties: { adminUserEnabled: true }
}

resource cae_app 'Microsoft.App/managedEnvironments@2024-03-01' = {
  name: 'cae-metis'
  location: location
  properties: {}
}

resource containerapp_app 'Microsoft.App/containerApps@2024-03-01' = {
  name: 'ca-metis'
  dependsOn: [ keyvault_vault ]
  location: location
  identity: { type: 'SystemAssigned' }
  properties: {
    managedEnvironmentId: cae_app.id
    configuration: {
      secrets: [ { name: 'acr-password', value: acr_app.listCredentials().passwords[0].value } ]
      registries: [ { server: acr_app.properties.loginServer, username: acr_app.listCredentials().username, passwordSecretRef: 'acr-password' } ]
      ingress: { external: true, targetPort: 8080 }
    }
    template: {
      scale: { minReplicas: 1, maxReplicas: 1 }
      containers: [
        {
          name: 'app'
          image: contains(containerImages, 'app') ? containerImages['app'] : 'mcr.microsoft.com/azuredocs/containerapps-helloworld:latest'
          env: [ { name: 'KEYVAULT_URI', value: keyvault_vault.properties.vaultUri } ]
        }
      ]
    }
  }
}

resource kvpolicy_app_vault 'Microsoft.KeyVault/vaults/accessPolicies@2023-07-01' = {
  parent: keyvault_vault
  name: 'add'
  properties: {
    accessPolicies: [
      {
        tenantId: subscription().tenantId
        objectId: containerapp_app.identity.principalId
        permissions: { secrets: [ 'get', 'list' ] }
      }
    ]
  }
}

output resourceNames array = [
  'kv-metis-5d658120'
  'ca-metis'
]