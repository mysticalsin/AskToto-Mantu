import CryptoKit
import Foundation
import Security

enum DraftKeyError: Error {
    case invalidStoredKey
    case existingDraftsWithoutKey
    case randomUnavailable
    case keychain(OSStatus)
}

/// One stable installation key, kept in the device-only Keychain. A missing Keychain item must
/// never cause a new key to be minted while any draft files exist: that would strand ciphertext.
@MainActor enum DraftKeychainProvider {
    private static let service = "com.mantu.metis.native.encrypted-drafts.v1"
    private static let account = "installation-key"

    static func loadOrCreate(draftsDirectory: URL) throws -> SymmetricKey {
        try resolve(draftsDirectory: draftsDirectory,
            read: { try readExistingKey() },
            add: { try addKey($0) },
            random: { try randomKey() })
    }

    /// The test seam keeps Keychain failure handling deterministic without modifying a runner's
    /// real login Keychain. All three callbacks are production Security-framework calls above.
    static func resolve(
        draftsDirectory: URL,
        read: @MainActor () throws -> Data?,
        add: @MainActor (Data) throws -> Data,
        random: @MainActor () throws -> Data
    ) throws -> SymmetricKey {
        if let existing = try read() {
            guard existing.count == 32 else { throw DraftKeyError.invalidStoredKey }
            return SymmetricKey(data: existing)
        }
        try assertNoExistingDrafts(at: draftsDirectory)
        let fresh = try random()
        guard fresh.count == 32 else { throw DraftKeyError.randomUnavailable }
        let stored = try add(fresh)
        guard stored.count == 32 else { throw DraftKeyError.invalidStoredKey }
        return SymmetricKey(data: stored)
    }

    private static func randomKey() throws -> Data {
        var bytes = [UInt8](repeating: 0, count: 32)
        let randomStatus = bytes.withUnsafeMutableBytes { raw in
            SecRandomCopyBytes(kSecRandomDefault, raw.count, raw.baseAddress!)
        }
        guard randomStatus == errSecSuccess else { throw DraftKeyError.randomUnavailable }
        return Data(bytes)
    }

    private static func addKey(_ keyData: Data) throws -> Data {
        var attributes = baseQuery()
        attributes[kSecValueData as String] = keyData
        attributes[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        attributes[kSecAttrSynchronizable as String] = false
        let addStatus = SecItemAdd(attributes as CFDictionary, nil)
        switch addStatus {
        case errSecSuccess:
            return keyData
        case errSecDuplicateItem:
            // Another process won the create race. Use exactly its key, never overwrite it.
            guard let existing = try readExistingKey() else { throw DraftKeyError.invalidStoredKey }
            return existing
        default:
            throw DraftKeyError.keychain(addStatus)
        }
    }

    static func assertNoExistingDrafts(at draftsDirectory: URL) throws {
        var isDirectory: ObjCBool = false
        guard FileManager.default.fileExists(atPath: draftsDirectory.path, isDirectory: &isDirectory)
        else { return }
        let values = try draftsDirectory.resourceValues(forKeys: [.isDirectoryKey, .isSymbolicLinkKey])
        guard isDirectory.boolValue, values.isDirectory == true, values.isSymbolicLink != true,
              try FileManager.default.contentsOfDirectory(atPath: draftsDirectory.path).isEmpty
        else { throw DraftKeyError.existingDraftsWithoutKey }
    }

    private static func baseQuery() -> [String: Any] {
        [kSecClass as String: kSecClassGenericPassword,
         kSecAttrService as String: service,
         kSecAttrAccount as String: account,
         // Required on macOS for `ThisDeviceOnly` accessibility to apply, without iCloud sync.
         kSecUseDataProtectionKeychain as String: true,
         kSecAttrSynchronizable as String: false]
    }

    private static func readExistingKey() throws -> Data? {
        var query = baseQuery()
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var result: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess else { throw DraftKeyError.keychain(status) }
        guard let data = result as? Data, data.count == 32 else { throw DraftKeyError.invalidStoredKey }
        return data
    }
}
