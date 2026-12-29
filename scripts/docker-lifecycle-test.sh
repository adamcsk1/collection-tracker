#!/usr/bin/env bash
set -euo pipefail

IMAGE=${DOCKER_LIFECYCLE_IMAGE:-}
METADATA_IMAGE=${DOCKER_LIFECYCLE_METADATA_IMAGE:-}
BUILT_IMAGE=false
CONTAINER_NAME="collection-tracker-lifecycle-${$}"
METADATA_CONTAINER_NAME="collection-tracker-lifecycle-metadata-${$}"
NETWORK_NAME="collection-tracker-lifecycle-${$}"
VOLUME_NAME="collection-tracker-lifecycle-${$}"
METADATA_VOLUME_NAME="collection-tracker-lifecycle-metadata-${$}"
TEMP_DIR=''

cleanup() {
  status=$?
  trap - EXIT INT TERM

  if [ "$status" -ne 0 ]; then
    echo "Docker lifecycle test failed. Container logs:" >&2
    docker logs "$CONTAINER_NAME" >&2 || true
    docker logs "$METADATA_CONTAINER_NAME" >&2 || true
  fi

  docker rm --force "$CONTAINER_NAME" >/dev/null 2>&1 || true
  docker rm --force "$METADATA_CONTAINER_NAME" >/dev/null 2>&1 || true
  docker network rm "$NETWORK_NAME" >/dev/null 2>&1 || true
  docker volume rm --force "$VOLUME_NAME" >/dev/null 2>&1 || true
  docker volume rm --force "$METADATA_VOLUME_NAME" >/dev/null 2>&1 || true
  if [ -n "$TEMP_DIR" ]; then
    rm -rf "$TEMP_DIR" || true
  fi
  if [ "$BUILT_IMAGE" = true ]; then
    docker image rm "$IMAGE" >/dev/null 2>&1 || true
    docker image rm "$METADATA_IMAGE" >/dev/null 2>&1 || true
  fi

  exit "$status"
}

trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

if ! docker info >/dev/null 2>&1; then
  echo 'Docker daemon is unavailable.' >&2
  exit 1
fi

if [ -z "$IMAGE" ]; then
  IMAGE="collection-tracker:lifecycle-${$}"
  METADATA_IMAGE="collection-tracker-metadata-provider:lifecycle-${$}"
  BUILT_IMAGE=true

  if docker buildx version >/dev/null 2>&1; then
    docker buildx build --load --tag "$IMAGE" .
    docker buildx build --load -f Dockerfile.metadata-provider --tag "$METADATA_IMAGE" .
  else
    DOCKER_BUILDKIT=${DOCKER_BUILDKIT:-1} docker build --tag "$IMAGE" .
    DOCKER_BUILDKIT=${DOCKER_BUILDKIT:-1} docker build -f Dockerfile.metadata-provider --tag "$METADATA_IMAGE" .
  fi
else
  if [ -z "$METADATA_IMAGE" ]; then
    METADATA_IMAGE="${IMAGE}-metadata"
  fi
  if ! docker image inspect "$IMAGE" >/dev/null 2>&1; then
    echo "Docker lifecycle image does not exist locally: $IMAGE" >&2
    exit 1
  fi
  if ! docker image inspect "$METADATA_IMAGE" >/dev/null 2>&1; then
    echo "Docker lifecycle metadata image does not exist locally: $METADATA_IMAGE" >&2
    exit 1
  fi
fi

TEMP_DIR=$(mktemp -d)
docker network create "$NETWORK_NAME" >/dev/null
docker volume create "$VOLUME_NAME" >/dev/null
docker volume create "$METADATA_VOLUME_NAME" >/dev/null

start_container() {
  local base_path=${1:-}
  docker run \
    --detach \
    --name "$METADATA_CONTAINER_NAME" \
    --network "$NETWORK_NAME" \
    --network-alias metadata-provider \
    --env "APP_UID=$(id -u)" \
    --env "APP_GID=$(id -g)" \
    --volume "$METADATA_VOLUME_NAME:/data" \
    "$METADATA_IMAGE" >/dev/null

  docker run \
    --detach \
    --name "$CONTAINER_NAME" \
    --network "$NETWORK_NAME" \
    --publish '127.0.0.1::3001' \
    --add-host=host.docker.internal:host-gateway \
    --env "BASE_PATH=$base_path" \
    --env "APP_UID=$(id -u)" \
    --env "APP_GID=$(id -g)" \
    --env METADATA_SERVICE_URL=http://metadata-provider:3002 \
    --volume "$VOLUME_NAME:/data" \
    "$IMAGE" >/dev/null

  PORT_MAPPING=$(docker port "$CONTAINER_NAME" 3001/tcp)
  PORT=${PORT_MAPPING##*:}
  BASE_URL="http://127.0.0.1:${PORT}${base_path}"

  ready=false
  deadline=$(($(date +%s) + 90))
  while [ "$(date +%s)" -lt "$deadline" ]; do
    if curl --fail --silent --show-error --max-time 5 "$BASE_URL/" >/dev/null && \
      curl --fail --silent --show-error --max-time 5 "$BASE_URL/api/v1/health" >/dev/null; then
      ready=true
      break
    fi
    if [ "$(docker inspect --format '{{.State.Running}}' "$CONTAINER_NAME")" != true ]; then
      break
    fi
    sleep 2
  done

  if [ "$ready" != true ]; then
    echo "Container did not become ready at $BASE_URL within 90 seconds." >&2
    return 1
  fi
}

check_api_contract() {
  BASE_URL="$BASE_URL" SIGN_IN_PAYLOAD="$SIGN_IN_PAYLOAD" AVATAR_FILE="$TEMP_DIR/avatar.png" node --input-type=module <<'NODE'
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const api = `${process.env.BASE_URL}/api/v1`;
const health = await fetch(`${api}/health`, { method: 'HEAD', cache: 'no-store' });
assert.equal(health.status, 200);
assert.equal(health.headers.get('x-tracker-write-contract'), '4');
const session = await fetch(`${api}/auth/sign-in`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: process.env.SIGN_IN_PAYLOAD,
});
assert.equal(session.status, 204);
const cookie = session.headers.getSetCookie().map(value => value.split(';')[0]).join('; ');
const headers = { cookie, 'Content-Type': 'application/vnd.collection-tracker.write-v4+json' };
const avatar = JSON.stringify({ imageBase64: readFileSync(process.env.AVATAR_FILE).toString('base64') });
assert.ok(Buffer.byteLength(avatar) > 6 * 1024 * 1024);
const uploaded = await fetch(`${api}/users/me/avatar`, { method: 'PUT', headers, body: avatar });
assert.equal(uploaded.status, 200, `Avatar upload returned ${uploaded.status}`);
assert.ok((await uploaded.json()).data.avatarRevision);
const item = {
  favorite: false, tags: [], genre: [], image: '', actors: '', plot: '',
  year: null, userRate: null, rate: '', rottenTomatoesRate: '', metacriticRate: '',
};
const externalItemId = 'catalog/123?edition=2#disc%1';
if (new URL(api).pathname === '/api/v1') {
  const created = await fetch(`${api}/collection-items`, {
    method: 'POST', headers,
    body: JSON.stringify({
      ...item, externalProvider: 'omdb', externalItemId, title: 'Compound identity', listType: 'up-next', contentType: 'movie',
    }),
  });
  assert.equal(created.status, 200);
  const longTitle = await fetch(`${api}/collection-items`, {
    method: 'POST', headers,
    body: JSON.stringify({
      ...item, externalProvider: 'omdb', externalItemId: 'long-title', title: '\u0001'.repeat(1023) + '📺',
      listType: 'up-next', contentType: 'movie', tags: ['#Álom'], genre: ['Életrajz'],
    }),
  });
  assert.equal(longTitle.status, 200);
}
const alphabetical = `${api}/collection-items?listType=up-next&orderBy=alphabet&orderDirection=asc&limit=1`;
const page = async url => {
  const response = await fetch(url, { headers: { cookie } });
  assert.equal(response.status, 200);
  return response.json();
};
const { nextCursor } = (await page(alphabetical)).page;
assert.ok(nextCursor.length > 8192 && nextCursor.length <= 9216);
assert.equal((await page(`${alphabetical}&cursor=${nextCursor}`)).data[0].externalItemId, externalItemId);
const filters = new URLSearchParams({ tags: '#álom', genres: 'életrajz' });
assert.equal((await page(`${alphabetical}&${filters}`)).data[0].externalItemId, 'long-title');
const shares = await fetch(`${api}/collection-items/omdb/${encodeURIComponent(externalItemId)}/shares?listType=up-next`, {
  headers: { cookie },
});
assert.equal(shares.status, 200);
assert.deepEqual(await shares.json(), { data: [] });

const created = await fetch(`${api}/collection-items`, {
  method: 'POST', headers,
  body: JSON.stringify({
    ...item, externalProvider: 'openlibrary', externalItemId: 'OL123W', title: 'Progress',
    listType: 'tracking', contentType: 'book', progressCurrent: 1, progressTotal: 1,
  }),
});
assert.equal(created.status, 200);
const original = (await created.json()).data.item;
assert.ok(original.watchedAt);
const book = `${api}/collection-items/openlibrary/OL123W`;
const completion = `${book}/tracking/completed?hash=${original.hash}`;
// A proxy that strips Content-Type from a bodyless request would bypass the write guard.
assert.equal((await fetch(completion, {
  method: 'DELETE', headers: { cookie, 'Content-Type': 'application/vnd.collection-tracker.write-v3+json' },
})).status, 415);
assert.equal((await fetch(completion, { method: 'DELETE', headers })).status, 204);
assert.equal((await fetch(completion, { method: 'DELETE', headers })).status, 409);
const remove = hash => fetch(`${book}?listType=tracking&hash=${hash}`, { method: 'DELETE', headers });
assert.equal((await remove(original.hash)).status, 409);
const lookup = await fetch(`${api}/collection-items/exists?externalIdentitySource=openlibrary&externalIdentityId=OL123W&listType=tracking`, {
  headers: { cookie },
});
assert.equal(lookup.status, 200);
const current = (await lookup.json()).data;
assert.equal(current.exists, true);
assert.notEqual(current.hash, original.hash);
assert.equal((await remove(current.hash)).status, 204);

const longId = character => `catalog/${character.repeat(504)}`;
const sourceId = longId('日');
const trackerId = longId('語');
const createMovie = async (id, listType) => {
  const response = await fetch(`${api}/collection-items`, {
    method: 'POST', headers,
    body: JSON.stringify({
      ...item, title: 'Long identity', contentType: 'movie', listType, externalProvider: 'omdb', externalItemId: id,
      externalIds: [{ source: 'omdb', id: sourceId }],
    }),
  });
  assert.equal(response.status, 200);
  return (await response.json()).data.item;
};
const source = await createMovie(sourceId, 'library');
const aliasLookup = {
  externalIdentitySource: 'omdb', externalIdentityId: longId('本'),
  externalIds: ['書', '紙', '日'].map(character => ({ source: 'omdb', id: longId(character) })),
};
const aliases = await fetch(`${api}/collection-items/exists`, {
  method: 'POST', headers: { cookie, 'Content-Type': 'application/json' }, body: JSON.stringify(aliasLookup),
});
assert.equal(aliases.status, 200);
assert.deepEqual((await aliases.json()).data, { exists: true, hash: source.hash });

for (const action of ['completed/from-source', 'from-source']) {
  const tracker = await createMovie(trackerId, 'tracking');
  assert.ok(tracker.watchedAt);
  const scope = new URLSearchParams({
    sourceExternalProvider: 'omdb', sourceExternalItemId: sourceId, sourceOwnerShareCode: source.ownerShareCode,
  });
  scope.set('hash', tracker.hash);
  const target = `${api}/collection-items/omdb/${encodeURIComponent(trackerId)}/tracking/${action}?${scope}`;
  assert.ok(new URL(target).pathname.length + new URL(target).search.length > 8192);
  assert.equal((await fetch(target, { method: 'DELETE', headers })).status, 204);
  const remaining = await fetch(`${api}/collection-items/exists`, {
    method: 'POST', headers: { cookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({ externalIdentitySource: 'omdb', externalIdentityId: trackerId, listType: 'tracking' }),
  });
  assert.equal(remaining.status, 200);
  assert.deepEqual((await remaining.json()).data, { exists: false });
}
const originalSource = `${api}/collection-items/omdb/${encodeURIComponent(sourceId)}?hash=${source.hash}`;
assert.equal((await fetch(originalSource, { method: 'DELETE', headers })).status, 409);
const revised = await fetch(`${api}/collection-items/exists`, {
  method: 'POST', headers: { cookie, 'Content-Type': 'application/json' }, body: JSON.stringify(aliasLookup),
});
assert.equal(revised.status, 200);
const revisedSource = `${api}/collection-items/omdb/${encodeURIComponent(sourceId)}?hash=${(await revised.json()).data.hash}`;
assert.equal((await fetch(revisedSource, { method: 'DELETE', headers })).status, 204);

// The larger restore and upload limits must not apply to ordinary requests.
const backup = await fetch(`${api}/users/me/export`, { headers: { cookie } });
assert.equal(backup.status, 200);
const body = JSON.stringify((await backup.json()).data) + ' '.repeat(1024 * 1024);
assert.equal((await fetch(`${api}/users/me/imports`, { method: 'POST', headers, body })).status, 200);
assert.equal((await fetch(`${api}/collection-items/exists`, {
  method: 'POST', headers: { cookie, 'Content-Type': 'application/json' }, body,
})).status, 413);
NODE
}

start_container

# Generate a nearly 5 MiB PNG with the image's own Sharp installation.
docker exec --workdir /app/server "$CONTAINER_NAME" node -e "
  require('sharp')({ create: { width: 1280, height: 1360, channels: 3, background: 'blue' } })
    .png({ compressionLevel: 0 }).toBuffer().then(image => process.stdout.write(image));
" > "$TEMP_DIR/avatar.png"

docker exec "$CONTAINER_NAME" grep -Eq '^JWT_SECRET=[[:xdigit:]]{64}$' /data/.env
docker exec "$CONTAINER_NAME" grep -Eq '^COOKIE_SECRET=[[:xdigit:]]{64}$' /data/.env
docker exec "$CONTAINER_NAME" grep -Eq '^SALT=[[:xdigit:]]{64}$' /data/.env
test "$(docker exec "$CONTAINER_NAME" grep -E '^(JWT_SECRET|COOKIE_SECRET|SALT)=' /data/.env | cut -d= -f2 | sort -u | wc -l)" -eq 3
test "$(docker exec "$CONTAINER_NAME" stat -c '%a' /data/.env)" = 600
docker exec "$CONTAINER_NAME" node -e "const config = JSON.parse(require('node:fs').readFileSync('/data/ollama.config.json', 'utf8')); if (config.host !== 'http://host.docker.internal:11434' || !config.model || !config.embeddingModel) process.exit(1);"
docker exec "$CONTAINER_NAME" test -s /data/database/collection-tracker.sqlite

USERNAME="docker-lifecycle-${$}"
SIGN_UP_PAYLOAD=$(USERNAME="$USERNAME" node -e \
  "process.stdout.write(JSON.stringify({ username: process.env.USERNAME }))")
SIGN_UP_RESPONSE=$(curl --fail-with-body --silent --show-error \
  --header 'Content-Type: application/json' \
  --data "$SIGN_UP_PAYLOAD" \
  "$BASE_URL/api/v1/auth/sign-up")
TOKEN=$(printf '%s' "$SIGN_UP_RESPONSE" | node -e \
  "let body = ''; process.stdin.on('data', chunk => body += chunk).on('end', () => { const token = JSON.parse(body).data?.token; if (typeof token !== 'string' || !token) process.exit(1); process.stdout.write(token); });")
SIGN_IN_PAYLOAD=$(USERNAME="$USERNAME" TOKEN="$TOKEN" node -e \
  "process.stdout.write(JSON.stringify({ username: process.env.USERNAME, token: process.env.TOKEN }))")

check_api_contract

docker exec "$CONTAINER_NAME" cat /data/.env > "$TEMP_DIR/.env.initial"
docker stop --time 20 "$CONTAINER_NAME" "$METADATA_CONTAINER_NAME" >/dev/null
docker rm "$CONTAINER_NAME" "$METADATA_CONTAINER_NAME" >/dev/null

for prefix in /media /api /tools/media; do
  start_container "$prefix"
  docker exec "$CONTAINER_NAME" cat /data/.env | cmp "$TEMP_DIR/.env.initial" -
  docker exec "$CONTAINER_NAME" test -s /data/database/collection-tracker.sqlite
  check_api_contract
  docker stop --time 20 "$CONTAINER_NAME" "$METADATA_CONTAINER_NAME" >/dev/null
  docker rm "$CONTAINER_NAME" "$METADATA_CONTAINER_NAME" >/dev/null
done

echo 'Docker lifecycle integration test passed.'
