/**
 * Auth0 Post-Login Action: fail-closed email allowlist for MCP access tokens.
 * Secret MCP_ALLOWED_EMAILS must be a JSON array of strings.
 * Do not log email addresses.
 */
exports.onExecutePostLogin = async (event, api) => {
  const raw = event.secrets.MCP_ALLOWED_EMAILS;
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    api.access.deny('allowlist_invalid');
    return;
  }
  if (!Array.isArray(parsed) || parsed.length === 0) {
    api.access.deny('allowlist_invalid');
    return;
  }
  const normalized = [];
  const seen = new Set();
  for (const entry of parsed) {
    if (typeof entry !== 'string' || !entry.trim()) {
      api.access.deny('allowlist_invalid');
      return;
    }
    const value = entry.trim().toLowerCase();
    if (seen.has(value)) {
      api.access.deny('allowlist_invalid');
      return;
    }
    seen.add(value);
    normalized.push(value);
  }

  const email = event.user.email;
  const verified = event.user.email_verified === true;
  if (!email || !verified) {
    api.access.deny('email_unverified');
    return;
  }
  if (!seen.has(String(email).trim().toLowerCase())) {
    api.access.deny('email_not_allowlisted');
    return;
  }

  api.accessToken.setCustomClaim('https://youtube.openvm067.space/mcp_allowed', true);
};
