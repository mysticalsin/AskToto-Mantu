import { isPackagedBuild } from './dev-env'
import { stripPlantedLocalKeystoreEnv } from './local-keystore-env'
import { QA_IDENTITY_BUILD } from './qa-identity'

// Side-effect module: imported by index.ts so it runs before index.ts's own body applies the darwin keystore
// default (ES imports evaluate first). See local-keystore-env.ts.
stripPlantedLocalKeystoreEnv({ packaged: isPackagedBuild(), qaIdentity: QA_IDENTITY_BUILD })
