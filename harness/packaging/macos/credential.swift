import Foundation
import Security
import CryptoKit

// Only ciphertext is persisted by the plugins. The wrapping key stays in this user's Keychain.
func wrappingKey(_ provider: String, create: Bool) throws -> SymmetricKey {
    let query: [String: Any] = [
        kSecClass as String: kSecClassGenericPassword,
        kSecAttrService as String: "cn.qunxing.harness.plugin-encryption",
        kSecAttrAccount as String: provider
    ]
    var read = query
    read[kSecReturnData as String] = true
    var value: CFTypeRef?
    let status = SecItemCopyMatching(read as CFDictionary, &value)
    if status == errSecSuccess, let bytes = value as? Data, bytes.count == 32 {
        return SymmetricKey(data: bytes)
    }
    guard create, status == errSecItemNotFound else { throw Failure.unavailable }
    let key = SymmetricKey(size: .bits256)
    var item = query
    item[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
    item[kSecValueData as String] = key.withUnsafeBytes { Data($0) }
    let added = SecItemAdd(item as CFDictionary, nil)
    if added == errSecDuplicateItem { return try wrappingKey(provider, create: false) }
    guard added == errSecSuccess else { throw Failure.unavailable }
    return key
}
enum Failure: Error { case unavailable }
do {
    let args = Array(CommandLine.arguments.dropFirst())
    guard args.count == 2, ["seal", "open"].contains(args[0]),
          ["feishu", "content-watch"].contains(args[1]) else { throw Failure.unavailable }
    let bytes = FileHandle.standardInput.readDataToEndOfFile()
    guard !bytes.isEmpty, bytes.count <= 16384 else { throw Failure.unavailable }
    let sealing = args[0] == "seal"
    let key = try wrappingKey(args[1], create: sealing)
    let output: Data
    if sealing {
        guard let combined = try AES.GCM.seal(bytes, using: key).combined else { throw Failure.unavailable }
        output = combined.base64EncodedData()
    } else {
        guard let sealed = Data(base64Encoded: bytes) else { throw Failure.unavailable }
        output = try AES.GCM.open(AES.GCM.SealedBox(combined: sealed), using: key)
    }
    FileHandle.standardOutput.write(output)
} catch { exit(1) }
