const LOOPBACK_ORIGIN = /^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i;

/**
 * The hub only accepts connections from Foundry on the same machine.
 *
 * Browser/Electron clients always send an Origin header; a missing origin is
 * allowed so that local Node clients (tests, CLI tools) can connect. Anything
 * that names a non-loopback origin is rejected.
 */
export function isAllowedOrigin(origin: string | undefined): boolean {
  if (origin === undefined || origin === "") {
    return true;
  }
  return LOOPBACK_ORIGIN.test(origin);
}
