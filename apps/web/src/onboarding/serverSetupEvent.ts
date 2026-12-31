/** Asks onboarding/ServerSetup.tsx to open: "General" on the admin screen. */
export const SETUP_EVENT = 'inkling:server-setup'
export const openServerSetup = () => void window.dispatchEvent(new Event(SETUP_EVENT))
