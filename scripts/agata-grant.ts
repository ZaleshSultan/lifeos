import { randomBytes } from "node:crypto";
import { open } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import {
  isScope,
  ownerIdPattern,
  tokenHash,
} from "../apps/bot/src/agata-grant.js";

// Files are created exclusively. Existing grants and credentials are never overwritten.
const [owner, scopeList, grantPath, clientPath, daysText = "30"] =
  process.argv.slice(2);
const scopes = [...new Set((scopeList || "").split(","))];
const days = Number(daysText);
if (
  !ownerIdPattern.test(owner ?? "") ||
  !scopes.every(isScope) ||
  !isAbsolute(grantPath || ".") ||
  !isAbsolute(clientPath || ".") ||
  resolve(grantPath) === resolve(clientPath) ||
  !Number.isInteger(days) ||
  days < 1 ||
  days > 365
) {
  console.error(
    "Usage: tsx scripts/agata-grant.ts PROFILE_UUID day,schedule,... ABS_GRANT_FILE ABS_CLIENT_TOKEN_FILE [1..365 days]",
  );
  process.exit(2);
}
const token = "agata1_" + randomBytes(32).toString("base64url");
const expiresAt = new Date(Date.now() + days * 86400000).toISOString();
const grant = {
  version: 1,
  userId: owner,
  scopes,
  expiresAt,
  tokenSha256: tokenHash(token).toString("hex"),
};
try {
  const client = await open(clientPath, "wx", 0o600);
  try {
    await client.writeFile(token + "\n");
  } finally {
    await client.close();
  }
  const server = await open(grantPath, "wx", 0o600);
  try {
    await server.writeFile(JSON.stringify(grant) + "\n");
  } finally {
    await server.close();
  }
  console.log("Grant and client token created. Expiry " + expiresAt);
} catch {
  console.error(
    "Cannot create grant files. Check the private directories and existing files. An unpaired client file may exist.",
  );
  process.exitCode = 1;
}
