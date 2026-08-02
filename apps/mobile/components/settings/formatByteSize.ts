const KIBIBYTE = 1_024;
const MEBIBYTE = KIBIBYTE * KIBIBYTE;

export function formatByteSize(byteSize: number, locale: string): string {
  const unit =
    byteSize >= MEBIBYTE ? 'megabyte' : byteSize >= KIBIBYTE ? 'kilobyte' : 'byte';
  const divisor = unit === 'megabyte' ? MEBIBYTE : unit === 'kilobyte' ? KIBIBYTE : 1;

  return new Intl.NumberFormat(locale, {
    style: 'unit',
    unit,
    unitDisplay: 'short',
    maximumFractionDigits: 1,
  }).format(byteSize / divisor);
}
