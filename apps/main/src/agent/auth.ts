import keytar from 'keytar';

const SERVICE = 'jobhunt';
const ACCOUNT = 'claude-max-oauth';

export async function getStoredToken(): Promise<string | null> {
  return keytar.getPassword(SERVICE, ACCOUNT);
}

export async function setStoredToken(token: string): Promise<void> {
  await keytar.setPassword(SERVICE, ACCOUNT, token);
}

export async function clearStoredToken(): Promise<void> {
  await keytar.deletePassword(SERVICE, ACCOUNT);
}

/**
 * First-run OAuth. Opens the user's browser to the Anthropic authorize URL,
 * listens on a loopback port for the callback, stores the token.
 * Implemented in Task 11.
 */
export async function runOAuthFlow(): Promise<string> {
  throw new Error('Implement using Claude Agent SDK OAuth helpers. If unavailable, delegate to the installed `claude` CLI via `claude login`.');
}
