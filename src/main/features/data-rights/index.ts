/** Public surface of the data-rights feature (G82). Other modules reach it only through this file. */
export {
  createDataRightsService,
  type DataRightsScope,
  type DataRightsService,
  type DataRightsServiceDeps
} from './service'
export {
  reportsToOrganisation,
  runErasure,
  type ErasureDeps,
  type OutsideDevice,
  type StoreEraser
} from './erasure-orchestrator'
export { createProductionErasers, eraseDeleteAllResidue, type ErasureHost } from './erasers'
export { createDataExport, type DataExportDeps } from './data-export'
export {
  appendPersonErasureReceipt,
  erasePerson,
  personErasureExceptions,
  personErasureReceiptLogFile,
  type PersonErasureDeps
} from './person-erasure'
