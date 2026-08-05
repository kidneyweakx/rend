import { Directory, File, Paths } from "expo-file-system";
import { exportBenchmarkText } from "../../modules/embedding-benchmark";
import type { EmbeddingBenchmarkReport } from "./report";

const reportDirectory = new Directory(Paths.document, "embedding-benchmark");
const reportFile = new File(reportDirectory, "device-report.json");
let exportedReportPath: string | null = null;

export function benchmarkReportUri(): string {
  return exportedReportPath ?? reportFile.uri;
}

export function writeBenchmarkReport(report: EmbeddingBenchmarkReport): void {
  reportDirectory.create({ idempotent: true, intermediates: true });
  reportFile.create({ intermediates: true, overwrite: true });
  const contents = `${JSON.stringify(report, null, 2)}\n`;
  reportFile.write(contents);
  exportedReportPath = exportBenchmarkText("device-report.json", contents);
}
