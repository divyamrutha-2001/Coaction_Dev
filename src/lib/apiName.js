const BRAND = /^(coaction|prosight)$/i
const CORE = /^coreapi$/i

// Display-only name: drops company prefixes ("Coaction.", "ProSight.CoreAPI.") from assembly-style names. Stored names are unchanged.
export function displayApiName(name) {
  const raw = String(name || '').trim()
  if (!raw.includes('.')) return raw
  const parts = raw.split('.').filter(Boolean)
  const core = parts.some((part) => CORE.test(part))
  const words = parts.filter((part) => !BRAND.test(part) && !CORE.test(part)).map((part) => part.replace(/Api$/, 'API'))
  if (!words.length) return raw
  const label = words.join(' ')
  return core && !/API$/.test(label) ? `${label} API` : label
}
