const { buildSync } = require('esbuild');
const { load } = require('js-yaml');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');

const root = resolve(__dirname, '../../..');
const api = load(readFileSync(resolve(root, 'apps/server/public/server-api.yaml'), 'utf8'));

// MCP clients receive standalone schemas, without references into the OpenAPI document.
const inlineSchema = (value) => {
  if (Array.isArray(value)) return value.map(inlineSchema);
  if (!value || typeof value !== 'object') return value;
  const { $ref, ...fields } = value;
  if ($ref) {
    const name = $ref.match(/^#\/components\/schemas\/([^/]+)$/)?.[1];
    if (!name || !Object.hasOwn(api.components.schemas, name)) throw new Error(`Unknown schema: ${$ref}`);
    return inlineSchema({ ...api.components.schemas[name], ...fields });
  }
  return Object.fromEntries(Object.entries(fields).map(([key, field]) => [key, inlineSchema(field)]));
};

const names = new Set();
const operations = [];
for (const [path, methods] of Object.entries(api.paths)) {
  for (const [method, operation] of Object.entries(methods)) {
    const { operationId, summary, description, parameters = [], requestBody, responses } = operation;
    if (!operationId || names.has(operationId)) throw new Error(`Missing or duplicate operationId: ${method} ${path}`);
    names.add(operationId);
    const body = requestBody?.content['application/json']?.schema;
    if (requestBody && !body) throw new Error(`Unsupported request content: ${operationId}`);
    if (parameters.some((parameter) => !['query', 'path'].includes(parameter.in))) {
      throw new Error(`Unsupported parameter: ${operationId}`);
    }
    operations.push({
      name: operationId,
      method: method.toUpperCase(),
      path,
      summary,
      description,
      parameters: inlineSchema(parameters),
      body: inlineSchema(body),
      bodyRequired: requestBody?.required,
      authenticated: (operation.security ?? api.security).length > 0,
      responseTypes: Object.keys(responses['200']?.content ?? {}),
    });
  }
}

buildSync({
  absWorkingDir: root,
  entryPoints: ['apps/mcp/src/bootstrap.ts'],
  outfile: 'dist/apps/mcp/bootstrap.cjs',
  platform: 'node',
  target: 'node26',
  bundle: true,
  format: 'cjs',
  define: {
    TRACKER_OPERATIONS: JSON.stringify(operations),
    TRACKER_VERSION: JSON.stringify(require('../../../package.json').version),
  },
});
