import { fromJsonSchema, type JsonSchemaType, type McpServer } from '@modelcontextprotocol/server';
import { addFormats, AjvJsonSchemaValidator } from '@modelcontextprotocol/server/validators/ajv';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { ADDITIVE_OPERATIONS, READ_ONLY_POSTS, TOKEN_FIELDS } from './mcp-const';
import type { TrackerOperation } from './mcp-model';
import type { TrackerClient } from './tracker-client';

const inputSchemaFor = (operation: TrackerOperation): JsonSchemaType => {
  const properties: Record<string, JsonSchemaType> = {};
  const required: string[] = [];
  for (const parameter of operation.parameters) {
    properties[parameter.name] = { description: parameter.description, ...parameter.schema };
    if (parameter.required) required.push(parameter.name);
  }
  if (operation.body) {
    properties.body = operation.body;
    if (operation.bodyRequired) required.push('body');
    if (operation.name === 'signIn' || operation.name === 'signUp') {
      const fields = { ...operation.body.properties };
      delete fields.token;
      properties.body = {
        ...operation.body,
        properties: fields,
        required: operation.body.required?.filter((name) => name !== 'token'),
        additionalProperties: false,
      };
    }
  }
  return { type: 'object', properties, required, additionalProperties: false };
};

const describeOperation = (operation: TrackerOperation): string => {
  if (operation.name === 'signIn')
    return 'Sign in using the user token from CT_USER_TOKEN_FILE. Starts a cookie session.';
  if (operation.name === 'refreshAccessToken') return 'Refresh the current cookie session established by signIn.';
  const description = [operation.summary, operation.description].filter(Boolean).join('. ');
  return TOKEN_FIELDS.has(operation.name)
    ? `${description.replace(/\.$/, '')}. Saves the issued token in CT_SECRET_DIR and returns only its filename.`
    : description;
};

export const registerTools = (server: McpServer, operations: TrackerOperation[], client: TrackerClient): void => {
  // Match Tracker's tolerance for decimal ratings, e.g. 8.2 / 0.1 is not an exact integer in JS.
  const validator = new AjvJsonSchemaValidator(addFormats(new Ajv2020({ strict: false, multipleOfPrecision: 9 })));
  for (const operation of operations) {
    const readOnlyHint = operation.method === 'GET' || READ_ONLY_POSTS.has(operation.name);
    server.registerTool(
      operation.name,
      {
        title: operation.summary,
        description: describeOperation(operation),
        inputSchema: fromJsonSchema<Record<string, unknown>>(inputSchemaFor(operation), validator),
        annotations: {
          readOnlyHint,
          destructiveHint: !readOnlyHint && !ADDITIVE_OPERATIONS.has(operation.name),
        },
      },
      (args, context) => client.call(operation, args, context.mcpReq.signal)
    );
  }
};
