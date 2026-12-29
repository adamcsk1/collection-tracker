import { MAX_API_BODY_BYTES } from '@shared/constants/api-const';

// Leave space for the JSON-RPC envelope around a full import.
export const MAX_MESSAGE_BYTES = MAX_API_BODY_BYTES + 1024 * 1024;
export const REQUEST_TIMEOUT_MS = 300_000;

export const TOKEN_FIELDS = new Map([
  ['signUp', 'token'],
  ['changeUserToken', 'newToken'],
  ['createAccessToken', 'accessToken'],
]);

export const SESSION_CHANGES = new Set(['signIn', 'logout', 'refreshAccessToken', 'changeUserToken', 'deleteUser']);
export const READ_ONLY_POSTS = new Set([
  'searchItemsByFilters',
  'getMatchedItems',
  'itemExistsByIdentities',
  'proxyAiQuery',
  'recognizePhoto',
]);
export const ADDITIVE_OPERATIONS = new Set([
  'signUp',
  'signIn',
  'refreshAccessToken',
  'createAccessToken',
  'createItem',
  'importCollectionItemsByImdbId',
]);
