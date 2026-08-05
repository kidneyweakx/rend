import { requireOptionalNativeModule } from "expo-modules-core";

interface NativeEmbeddingBenchmarkModule {
  exportText(fileName: string, contents: string): string | null;
  getHardwareIdentifier(): string | null;
  getResidentSetSizeBytes(): number | null;
  isPhysicalDevice(): boolean;
}

const nativeModule =
  requireOptionalNativeModule<NativeEmbeddingBenchmarkModule>(
    "EmbeddingBenchmark",
  );

/** Returns null loudly through the report when the local native probe was not linked. */
export function getResidentSetSizeBytes(): number | null {
  const value = nativeModule?.getResidentSetSizeBytes() ?? null;
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? value
    : null;
}

export function getHardwareIdentifier(): string | null {
  const value = nativeModule?.getHardwareIdentifier() ?? null;
  return typeof value === "string" && value.length > 0 ? value : null;
}

export function isPhysicalDevice(): boolean {
  return nativeModule?.isPhysicalDevice() === true;
}

export function exportBenchmarkText(
  fileName: string,
  contents: string,
): string | null {
  const value = nativeModule?.exportText(fileName, contents) ?? null;
  return typeof value === "string" && value.length > 0 ? value : null;
}
