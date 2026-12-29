import type { JsonSchemaType } from '@modelcontextprotocol/server';

export interface TrackerOperation {
  name: string;
  method: string;
  path: string;
  summary: string;
  description?: string;
  parameters: {
    name: string;
    in: 'path' | 'query';
    description?: string;
    required?: boolean;
    schema: JsonSchemaType;
  }[];
  body?: JsonSchemaType;
  bodyRequired?: boolean;
  authenticated: boolean;
  responseTypes: string[];
}

export interface TrackerConfig {
  apiUrl: string;
  accessTokenFile?: string;
  userTokenFile?: string;
  secretDirectory?: string;
}

export interface SessionCookies {
  access: string;
  refresh: string;
}

export interface TokenFile {
  filename: string;
  save(token: string): void;
  close(): void;
}

export interface IssuedToken {
  name: string;
  username?: string;
  token: string;
  status: number;
}
