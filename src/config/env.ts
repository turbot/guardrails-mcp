import { resolveConfig } from "./credentialResolver.js";
import { loadEnvFile } from "./envFile.js";

// Load the package root's .env (never the launch directory's). It adds no
// Turbot credential or profile variable when the client's environment sets one.
loadEnvFile();

const resolved = resolveConfig();

// Metadata about which credential method resolved at startup. Exposed so
// index.ts can report it in startup logs without re-deriving.
export const configSource = {
  authMethod: resolved.authMethod,
  profile: resolved.profile,
  credentialsPath: resolved.credentialsPath,
};

export default resolved.config;
