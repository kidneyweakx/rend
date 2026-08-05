package app.xrend.embeddingbenchmark

import android.system.Os
import android.system.OsConstants
import android.os.Build
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File

class EmbeddingBenchmarkModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("EmbeddingBenchmark")

    Function("getResidentSetSizeBytes") {
      residentSetSizeBytes()
    }

    Function("getHardwareIdentifier") {
      "${Build.MANUFACTURER}|${Build.MODEL}|${Build.DEVICE}|api${Build.VERSION.SDK_INT}"
    }

    Function("isPhysicalDevice") {
      !isProbablyEmulator()
    }

    Function("exportText") { fileName: String, contents: String ->
      require(fileName.matches(Regex("[a-zA-Z0-9._-]+"))) { "Invalid benchmark export file name" }
      val context = appContext.reactContext
        ?: throw IllegalStateException("React context is unavailable")
      val externalRoot = context.getExternalFilesDir(null)
        ?: throw IllegalStateException("External app files directory is unavailable")
      val directory = File(externalRoot, "embedding-benchmark")
      if (!directory.exists() && !directory.mkdirs()) {
        throw IllegalStateException("Could not create benchmark export directory")
      }
      val output = File(directory, fileName)
      output.writeText(contents, Charsets.UTF_8)
      output.absolutePath
    }
  }

  private fun residentSetSizeBytes(): Double? {
    return try {
      val fields = File("/proc/self/statm").readText().trim().split(Regex("\\s+"))
      val residentPages = fields.getOrNull(1)?.toLongOrNull() ?: return null
      val pageSize = Os.sysconf(OsConstants._SC_PAGESIZE)
      if (pageSize <= 0L) null else residentPages.toDouble() * pageSize.toDouble()
    } catch (_: Exception) {
      null
    }
  }

  private fun isProbablyEmulator(): Boolean {
    val fingerprint = Build.FINGERPRINT.lowercase()
    val model = Build.MODEL.lowercase()
    val manufacturer = Build.MANUFACTURER.lowercase()
    val hardware = Build.HARDWARE.lowercase()
    val product = Build.PRODUCT.lowercase()
    return fingerprint.startsWith("generic") ||
      fingerprint.contains("emulator") ||
      model.contains("google_sdk") ||
      model.contains("emulator") ||
      model.contains("android sdk built for") ||
      manufacturer.contains("genymotion") ||
      hardware.contains("goldfish") ||
      hardware.contains("ranchu") ||
      product.contains("sdk")
  }
}
