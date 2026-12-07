import ExpoModulesCore
import Foundation

public class DravyaBackupExclusionModule: Module {
  public func definition() -> ModuleDefinition {
    Name("DravyaBackupExclusion")

    /// Sets NSURLIsExcludedFromBackupKey on a file or directory. A directory flag covers everything inside it,
    /// including files created later (e.g. SQLite -wal / -shm sidecars). Returns false if the path does not exist.
    AsyncFunction("excludeFromBackup") { (path: String) -> Bool in
      let fileUrl = DravyaBackupExclusionModule.fileUrl(from: path)
      guard FileManager.default.fileExists(atPath: fileUrl.path) else {
        return false
      }
      var url = fileUrl
      var values = URLResourceValues()
      values.isExcludedFromBackup = true
      try url.setResourceValues(values)
      return true
    }

    AsyncFunction("isExcludedFromBackup") { (path: String) -> Bool in
      let url = DravyaBackupExclusionModule.fileUrl(from: path)
      guard FileManager.default.fileExists(atPath: url.path) else {
        return false
      }
      let values = try url.resourceValues(forKeys: [.isExcludedFromBackupKey])
      return values.isExcludedFromBackup ?? false
    }
  }

  private static func fileUrl(from path: String) -> URL {
    if path.hasPrefix("file://"), let url = URL(string: path) {
      return url
    }
    return URL(fileURLWithPath: path)
  }
}
