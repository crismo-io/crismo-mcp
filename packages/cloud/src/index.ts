export type {
  CrismoCredentials,
  Profile,
  Tenant,
  V2Credentials,
  DiagramListItem,
  DiagramDSL,
  PatchInput,
  PatchResponse,
  CreateResponse,
  AuthStatus,
  DiagramComment,
  DiagramCommentStatus,
  DiagramCommentType,
  DiagramCommentSource,
  AddCommentInput,
  AddCommentResponse,
  ListCommentsParams,
  ListCommentsResponse,
} from './types.js';

export {
  // Profile store API (preferred)
  loadStore,
  saveStore,
  migrate,
  getActive,
  setActive,
  findProfileByTenantId,
  addOrRefreshProfile,
  removeProfile,
  renameProfile,
  profileToCredentials,
  // Legacy single-credential API (still works, operates on active profile)
  saveCredentials,
  loadCredentials,
  clearCredentials,
  // Display + endpoint helpers
  parseKeyPrefix,
  getBaseUrl,
  getDefaultEndpoint,
  resolveEndpoint,
  validateEndpoint,
} from './auth.js';
export type { EndpointSource, ResolvedEndpoint } from './auth.js';

export { parseTenantPrefix, slugify, disambiguateSlug } from './util/parse-key.js';

export {
  CrismoCloudClient,
  WORKSPACE_REQUEST_HEADER,
  WORKSPACE_NAME_RESPONSE_HEADER,
  WORKSPACE_ID_RESPONSE_HEADER,
} from './client.js';
export type { CallerWorkspace } from './client.js';
export type { CrismoCloudClientOptions } from './client.js';

export { normalizeXmlLayout } from './util/normalize-layout.js';
export { setUserAgent, getUserAgent } from './util/user-agent.js';
