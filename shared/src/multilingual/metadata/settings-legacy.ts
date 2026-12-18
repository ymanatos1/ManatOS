import { resolveMetadataText, type MetadataLanguage } from './index.js';

/** Explicit compatibility only for trusted, API-owned Storage descriptive metadata. */
const LEGACY_STORAGE_METADATA_KEYS: Readonly<Record<string, string>> = {
  Configuration: '@SETTINGS.StorageMetadataConfiguration',
  'Connection verified.': '@SETTINGS.StorageMetadataConnectionVerified',
  'Database catalogue loaded.': '@SETTINGS.StorageMetadataDatabaseCatalogueLoaded',
  'Database available.': '@SETTINGS.StorageMetadataDatabaseAvailable',
  'Database not found.': '@SETTINGS.StorageMetadataDatabaseNotFound',
  'Schema ready.': '@SETTINGS.StorageMetadataSchemaReady',
  'Schema changes required.': '@SETTINGS.StorageMetadataSchemaChangesRequired',
  Capabilities: '@SETTINGS.StorageMetadataCapabilities',
  Files: '@SETTINGS.StorageMetadataFiles',
  Connection: '@SETTINGS.StorageMetadataConnection',
  Database: '@SETTINGS.StorageMetadataDatabase',
  Schema: '@SETTINGS.StorageMetadataSchema',
  Data: '@SETTINGS.StorageMetadataData',
  'Database file': '@SETTINGS.StorageMetadataDatabaseFile',
  'In-memory / JSON file': '@SETTINGS.StorageMetadataMemoryJsonFile',
  'Database JSON file': '@SETTINGS.StorageMetadataDatabaseJsonFile',
  'Binary resources folder': '@SETTINGS.StorageMetadataBinaryResourcesFolder',
  Host: '@SETTINGS.StorageMetadataHost',
  'MariaDB host name or network address.': '@SETTINGS.StorageMetadataMariaDBHostNameNetworkAddress',
  Port: '@SETTINGS.StorageMetadataPort',
  'TCP port. The normal MariaDB default is 3306.':
    '@SETTINGS.StorageMetadataTcpPortNormalMariaDBDefault3306',
  'Use SSL/TLS': '@SETTINGS.StorageMetadataUseSslTls',
  'Use TLS for the MariaDB connection.': '@SETTINGS.StorageMetadataUseTlsMariaDBConnection',
  Server: '@SETTINGS.StorageMetadataServer',
  'SQL Server host name or network address.':
    '@SETTINGS.StorageMetadataSqlServerHostNameNetworkAddress',
  Instance: '@SETTINGS.StorageMetadataInstance',
  'Driver / transport': '@SETTINGS.StorageMetadataDriverTransport',
  'Native Windows / ODBC (msnodesqlv8)': '@SETTINGS.StorageMetadataNativeWindowsOdbcMsnodesqlv8',
  'TDS / Tedious (cross-platform)': '@SETTINGS.StorageMetadataTdsTediousCrossPlatform',
  'ODBC driver': '@SETTINGS.StorageMetadataOdbcDriver',
  'ODBC Driver 18 for SQL Server': '@SETTINGS.StorageMetadataOdbcDriver18SqlServer',
  'ODBC Driver 17 for SQL Server': '@SETTINGS.StorageMetadataOdbcDriver17SqlServer',
  'SQL Server Native Client 11.0 (legacy)':
    '@SETTINGS.StorageMetadataSqlServerNativeClient110Legacy',
  Authentication: '@SETTINGS.StorageMetadataAuthentication',
  'SQL Server user name / password': '@SETTINGS.StorageMetadataSqlServerUserNamePassword',
  'Windows integrated authentication': '@SETTINGS.StorageMetadataWindowsIntegratedAuthentication',
  Encryption: '@SETTINGS.StorageMetadataEncryption',
  Optional: '@SETTINGS.StorageMetadataOptional',
  Mandatory: '@SETTINGS.StorageMetadataMandatory',
  'Trust server certificate': '@SETTINGS.StorageMetadataTrustServerCertificate',
  'PostgreSQL host name or network address.':
    '@SETTINGS.StorageMetadataPostgreSQLHostNameNetworkAddress',
  'TCP port. The normal PostgreSQL default is 5432.':
    '@SETTINGS.StorageMetadataTcpPortNormalPostgreSQLDefault5432',
  'SSL mode': '@SETTINGS.StorageMetadataSslMode',
  'PostgreSQL TLS behavior for this connection.':
    '@SETTINGS.StorageMetadataPostgreSQLTlsBehaviorConnection',
  Disable: '@SETTINGS.StorageMetadataDisable',
  Prefer: '@SETTINGS.StorageMetadataPrefer',
  Require: '@SETTINGS.StorageMetadataRequire',
  'Verify full certificate': '@SETTINGS.StorageMetadataVerifyFullCertificate',
  'SQLite database file': '@SETTINGS.StorageMetadataSQLiteDatabaseFile',
  'Data model': '@SETTINGS.StorageMetadataDataModel',
  'Relational model': '@SETTINGS.StorageMetadataRelationalModel',
  'Native relational tables and relationships.':
    '@SETTINGS.StorageMetadataNativeRelationalTablesRelationships',
  'Document records': '@SETTINGS.StorageMetadataDocumentRecords',
  Transactions: '@SETTINGS.StorageMetadataTransactions',
  'Atomic transactions': '@SETTINGS.StorageMetadataAtomicTransactions',
  'Native all-or-nothing transactional writes.':
    '@SETTINGS.StorageMetadataNativeAllNothingTransactionalWrites',
  Savepoints: '@SETTINGS.StorageMetadataSavepoints',
  'Native savepoints inside a transaction.':
    '@SETTINGS.StorageMetadataNativeSavepointsInsideTransaction',
  Tables: '@SETTINGS.StorageMetadataTables',
  'Native table/schema structures.': '@SETTINGS.StorageMetadataNativeTableSchemaStructures',
  Indexes: '@SETTINGS.StorageMetadataIndexes',
  'Native indexes over stored data.': '@SETTINGS.StorageMetadataNativeIndexesOverStoredData',
  Integrity: '@SETTINGS.StorageMetadataIntegrity',
  'Primary keys': '@SETTINGS.StorageMetadataPrimaryKeys',
  'Native primary-key constraints.': '@SETTINGS.StorageMetadataNativePrimaryKeyConstraints',
  'Unique constraints': '@SETTINGS.StorageMetadataUniqueConstraints',
  'Native uniqueness constraints.': '@SETTINGS.StorageMetadataNativeUniquenessConstraints',
  'Foreign keys': '@SETTINGS.StorageMetadataForeignKeys',
  'Native referential-integrity constraints.':
    '@SETTINGS.StorageMetadataNativeReferentialIntegrityConstraints',
  'Check constraints': '@SETTINGS.StorageMetadataCheckConstraints',
  'Native row/value check constraints.': '@SETTINGS.StorageMetadataNativeRowValueCheckConstraints',
  'Calculated data': '@SETTINGS.StorageMetadataCalculatedData',
  'Generated / computed columns': '@SETTINGS.StorageMetadataGeneratedComputedColumns',
  Triggers: '@SETTINGS.StorageMetadataTriggers',
  'Native data-change triggers.': '@SETTINGS.StorageMetadataNativeDataChangeTriggers',
  Programmability: '@SETTINGS.StorageMetadataProgrammability',
  Views: '@SETTINGS.StorageMetadataViews',
  'Native persisted/queryable views.': '@SETTINGS.StorageMetadataNativePersistedQueryableViews',
  'Stored functions': '@SETTINGS.StorageMetadataStoredFunctions',
  'Native database-side stored functions.':
    '@SETTINGS.StorageMetadataNativeDatabaseSideStoredFunctions',
  'Stored procedures': '@SETTINGS.StorageMetadataStoredProcedures',
  'Native database-side stored procedures.':
    '@SETTINGS.StorageMetadataNativeDatabaseSideStoredProcedures',
  Administration: '@SETTINGS.StorageMetadataAdministration',
  'Multiple databases / catalogs': '@SETTINGS.StorageMetadataMultipleDatabasesCatalogs',
  'Document / file': '@SETTINGS.StorageMetadataDocumentFile',
  Relational: '@SETTINGS.StorageMetadataRelational',
  'Server RDBMS': '@SETTINGS.StorageMetadataServerRdbms',
  'Embedded RDBMS': '@SETTINGS.StorageMetadataEmbeddedRdbms',
  'User name': '@SETTINGS.StorageMetadataUserName',
  Password: '@SETTINGS.StorageMetadataPassword',
  idle: '@SETTINGS.StorageMetadataIdle',
  verified: '@SETTINGS.StorageMetadataVerified',
  ready: '@SETTINGS.StorageMetadataReady',
  incomplete: '@SETTINGS.StorageMetadataIncomplete',
  complete: '@SETTINGS.StorageMetadataComplete',
  error: '@SETTINGS.StorageMetadataError',
  'changes-required': '@SETTINGS.StorageMetadataChangesRequired',
  configuration: '@SETTINGS.StorageMetadataConfigurationStage',
  connection: '@SETTINGS.StorageMetadataConnectionStage',
  database: '@SETTINGS.StorageMetadataDatabaseStage',
  schema: '@SETTINGS.StorageMetadataSchemaStage',
  files: '@SETTINGS.StorageMetadataFilesStage',
  data: '@SETTINGS.StorageMetadataDataStage',
  capabilities: '@SETTINGS.StorageMetadataCapabilitiesStage',
  True: '@SETTINGS.StorageMetadataTrue',
  False: '@SETTINGS.StorageMetadataFalse',
  'Keeps records in memory while the API is running and persists the datastore to a JSON file. Binary resources are stored in a filesystem folder.':
    '@SETTINGS.StorageMetadataKeepsRecordsMemoryWhileAPIRunningPersistsDatastore',
  'JSON file used to persist the datastore between API restarts.':
    '@SETTINGS.StorageMetadataJSONFileUsedPersistDatastoreBetweenAPIRestarts',
  'Root folder used for pictures and other filesystem-backed binary resources.':
    '@SETTINGS.StorageMetadataRootFolderUsedPicturesOtherFilesystemBackedBinary',
  'MariaDB relational storage. Configure and validate a target independently of the datastore currently serving ManatOS.':
    '@SETTINGS.StorageMetadataMariaDBRelationalStorageConfigureValidate',
  'Microsoft SQL Server relational storage. Configure and validate a target independently of the datastore currently serving ManatOS.':
    '@SETTINGS.StorageMetadataMicrosoftSQLServerRelationalStorageConfigureValidateTarget',
  'Optional named SQL Server instance. Leave empty when connecting by port.':
    '@SETTINGS.StorageMetadataOptionalNamedSQLServerInstanceLeaveEmptyConnecting',
  'Optional TCP port. Leave empty to let the SQL Server driver use its normal connection resolution.':
    '@SETTINGS.StorageMetadataOptionalTCPPortLeaveEmptyLetSQLServer',
  'SQL Server client transport. Native Windows / ODBC supports Windows integrated authentication; TDS / Tedious is cross-platform and uses SQL Server credentials.':
    '@SETTINGS.StorageMetadataSQLServerClientTransportNativeWindowsODBCSupports',
  'Native Microsoft ODBC driver used for Windows integrated authentication. ODBC Driver 18 is recommended for current SQL Server versions.':
    '@SETTINGS.StorageMetadataNativeMicrosoftODBCDriverUsedWindowsIntegratedAuthentication',
  'Authentication mechanism used by the SQL Server connection.':
    '@SETTINGS.StorageMetadataAuthenticationMechanismUsedSQLServerConnection',
  'SQL Server connection encryption. Mandatory requests TLS; Optional allows an unencrypted connection when the server permits it.':
    '@SETTINGS.StorageMetadataSQLServerConnectionEncryptionMandatoryRequestsTLSOptional',
  'Trust the SQL Server certificate without normal chain validation. Appropriate for a local development server using a self-signed certificate.':
    '@SETTINGS.StorageMetadataTrustSQLServerCertificateWithoutNormalChainValidation',
  'PostgreSQL relational storage. Configure and validate a target independently of the datastore currently serving ManatOS.':
    '@SETTINGS.StorageMetadataPostgreSQLRelationalStorageConfigureValidate',
  'SQLite embedded relational storage. The database is one local file; no database server, host, port or credentials are required.':
    '@SETTINGS.StorageMetadataSQLiteEmbeddedRelationalStorageDatabaseOneLocalFile',
  'Path of the SQLite database file. Testing the target opens the file and creates it when it does not yet exist.':
    '@SETTINGS.StorageMetadataPathSQLiteDatabaseFileTestingTargetOpensFile',
  'Native document/file-oriented record persistence.':
    '@SETTINGS.StorageMetadataNativeDocumentFileOrientedRecordPersistence',
  'Native generated or computed column expressions.':
    '@SETTINGS.StorageMetadataNativeGeneratedComputedColumnExpressions',
  'A server can host and select among multiple databases or catalogs.':
    '@SETTINGS.StorageMetadataServerCanHostSelectAmongMultipleDatabasesCatalogs',
  'Database/catalog ManatOS will use for its business data.':
    '@SETTINGS.StorageMetadataDatabaseCatalogManatOSWillUseBusinessData',
  'Database login name used when the selected authentication mode requires one.':
    '@SETTINGS.StorageMetadataDatabaseLoginNameUsedSelectedAuthenticationModeRequires',
  'Database password. It is encrypted before being stored in system-settings.json.':
    '@SETTINGS.StorageMetadataDatabasePasswordEncryptedBeforeBeingStoredSystemSettings',
};

/** Never pass user values, credentials, option values or arbitrary service errors here. */
export function localizeLegacyStorageMetadata(value: string, language: MetadataLanguage): string {
  const key = LEGACY_STORAGE_METADATA_KEYS[value];
  return key ? resolveMetadataText(key, language) : value;
}

/** Only known, machine-owned workflow states and fixed diagnostics are translated. */
const KNOWN_STORAGE_STATUS_KEYS: Readonly<Record<string, string>> = {
  'Connection verified.': '@SETTINGS.StorageMetadataConnectionVerified',
  'Database available.': '@SETTINGS.StorageMetadataDatabaseAvailable',
  'Database catalogue loaded.': '@SETTINGS.StorageMetadataDatabaseCatalogueLoaded',
  'Database not found.': '@SETTINGS.StorageMetadataDatabaseNotFound',
  False: '@SETTINGS.StorageMetadataFalse',
  'Schema changes required.': '@SETTINGS.StorageMetadataSchemaChangesRequired',
  'Schema ready.': '@SETTINGS.StorageMetadataSchemaReady',
  True: '@SETTINGS.StorageMetadataTrue',
  capabilities: '@SETTINGS.StorageMetadataCapabilitiesStage',
  'changes-required': '@SETTINGS.StorageMetadataChangesRequired',
  complete: '@SETTINGS.StorageMetadataComplete',
  configuration: '@SETTINGS.StorageMetadataConfigurationStage',
  connection: '@SETTINGS.StorageMetadataConnectionStage',
  data: '@SETTINGS.StorageMetadataDataStage',
  database: '@SETTINGS.StorageMetadataDatabaseStage',
  error: '@SETTINGS.StorageMetadataError',
  files: '@SETTINGS.StorageMetadataFilesStage',
  idle: '@SETTINGS.StorageMetadataIdle',
  incomplete: '@SETTINGS.StorageMetadataIncomplete',
  ready: '@SETTINGS.StorageMetadataReady',
  schema: '@SETTINGS.StorageMetadataSchemaStage',
  verified: '@SETTINGS.StorageMetadataVerified',
};

export function localizeKnownStorageStatus(value: string, language: MetadataLanguage): string {
  const key = KNOWN_STORAGE_STATUS_KEYS[value];
  return key ? resolveMetadataText(key, language) : value;
}
