import Darwin
import ExpoModulesCore
import Foundation

public final class EmbeddingBenchmarkModule: Module {
  public func definition() -> ModuleDefinition {
    Name("EmbeddingBenchmark")

    Function("getResidentSetSizeBytes") { () -> Double? in
      var info = mach_task_basic_info()
      var count = mach_msg_type_number_t(
        MemoryLayout<mach_task_basic_info>.size / MemoryLayout<natural_t>.size
      )
      let result = withUnsafeMutablePointer(to: &info) { pointer in
        pointer.withMemoryRebound(to: integer_t.self, capacity: Int(count)) { rebound in
          task_info(
            mach_task_self_,
            task_flavor_t(MACH_TASK_BASIC_INFO),
            rebound,
            &count
          )
        }
      }
      guard result == KERN_SUCCESS else { return nil }
      return Double(info.resident_size)
    }


    Function("getHardwareIdentifier") { () -> String? in
      var size = 0
      guard sysctlbyname("hw.machine", nil, &size, nil, 0) == 0, size > 1 else { return nil }
      var value = [CChar](repeating: 0, count: size)
      guard sysctlbyname("hw.machine", &value, &size, nil, 0) == 0 else { return nil }
      return String(cString: value)
    }

    Function("isPhysicalDevice") { () -> Bool in
#if targetEnvironment(simulator)
      return false
#else
      return true
#endif
    }

    Function("exportText") { (fileName: String, contents: String) -> String? in
      let allowed = CharacterSet.alphanumerics.union(CharacterSet(charactersIn: "._-"))
      guard !fileName.isEmpty, fileName.unicodeScalars.allSatisfy({ allowed.contains($0) }) else {
        throw NSError(domain: "EmbeddingBenchmark", code: 1)
      }
      let fileManager = FileManager.default
      guard let documents = fileManager.urls(for: .documentDirectory, in: .userDomainMask).first else {
        return nil
      }
      let directory = documents.appendingPathComponent("embedding-benchmark", isDirectory: true)
      try fileManager.createDirectory(at: directory, withIntermediateDirectories: true)
      let output = directory.appendingPathComponent(fileName, isDirectory: false)
      try contents.write(to: output, atomically: true, encoding: .utf8)
      return output.path
    }
  }
}
