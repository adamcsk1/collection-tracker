export const API_BASE_PREFIX = '/api';
export const API_PREFIX = `${API_BASE_PREFIX}/v1`;
export const MAX_API_BODY_BYTES = 50 * 1024 * 1024;
// Leave space for the HTTP method and protocol in an 8 KiB request-line buffer.
export const MAX_API_GET_URL_LENGTH = 8_000;
export const WRITE_CONTRACT_HEADER = 'X-Tracker-Write-Contract';
export const WRITE_CONTRACT_VERSION = '4';
export const WRITE_CONTRACT_MEDIA_TYPE = `application/vnd.collection-tracker.write-v${WRITE_CONTRACT_VERSION}+json`;
