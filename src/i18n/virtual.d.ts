/** Turkish catalog split at build time (vite.config.ts, i18nSplit; #344). */
declare module 'virtual:i18n/tr-core' {
  const catalog: Record<string, unknown>
  export default catalog
}
declare module 'virtual:i18n/tr-rest' {
  const catalog: Record<string, unknown>
  export default catalog
}
