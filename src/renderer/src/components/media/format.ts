/** "6.2 GB" / "6,2 Go" above a gigabyte, whole megabytes below it. Decimal units, as the spec shows them. */
export function formatSize(bytes: number, language: string): string {
  const gb = bytes / 1e9
  if (gb >= 1) {
    return new Intl.NumberFormat(language, { style: 'unit', unit: 'gigabyte', unitDisplay: 'short', maximumFractionDigits: 1 }).format(gb)
  }
  const mb = Math.max(1, Math.round(bytes / 1e6))
  return new Intl.NumberFormat(language, { style: 'unit', unit: 'megabyte', unitDisplay: 'short', maximumFractionDigits: 0 }).format(mb)
}

/** "15 December 2026" from a YYYY-MM-DD date, in the app language, whatever the computer's time zone. */
export function formatDate(date: string, language: string): string {
  const at = new Date(`${date}T00:00:00Z`)
  if (Number.isNaN(at.getTime())) return date
  // The spec writes English dates day first ("15 December 2026").
  return new Intl.DateTimeFormat(language === 'en' ? 'en-GB' : language, { dateStyle: 'long', timeZone: 'UTC' }).format(at)
}

/** Name of a language in the app language, first letter capitalised ("French", "Français"). */
export function languageName(code: string, language: string): string {
  try {
    const name = new Intl.DisplayNames([language], { type: 'language' }).of(code)
    return name ? name.charAt(0).toLocaleUpperCase(language) + name.slice(1) : code.toUpperCase()
  } catch {
    return code.toUpperCase()
  }
}
