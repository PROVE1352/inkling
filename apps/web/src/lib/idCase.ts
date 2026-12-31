/**
 * An address in the app with its workspace and page ids in lower case, as the server writes them (docs/adr/3150-*). Some mail programs and
 * scanners write an address in capitals; the page is found either way, but live editing knows it by one name only.
 */
export const lowerIds = (pathname: string): string => pathname.replace(/^\/w\/[^/]+(?:\/p\/[^/]+)?/i, (s) => s.toLowerCase())
