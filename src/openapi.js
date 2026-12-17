const BODY_EXAMPLES = {
  getcases: { startCaseReplyDate: '2026-04-07', endCaseReplyDate: '2026-04-08' },
};

function operation(api, targetDomain) {
  return {
    summary: `${api.apiId} -> ${targetDomain}${api.path}`,
    description: 'Signed with this API ID and its secret. API_ID, API_HC and API_TIME are added by the gateway.',
    requestBody: {
      required: false,
      content: {
        'application/json': {
          schema: {
            type: 'object',
            additionalProperties: true,
            example: BODY_EXAMPLES[api.path] || {},
          },
        },
      },
    },
    responses: {
      default: {
        description: 'Status and body returned by the remote server',
        content: {
          'application/json': {
            schema: {
              type: 'object',
              additionalProperties: true,
            },
          },
          'text/plain': {
            schema: { type: 'string' },
          },
          'application/octet-stream': {
            schema: { type: 'string', format: 'binary' },
          },
        },
      },
      404: { description: 'Path is not configured in config.json apis' },
    },
  };
}

function buildOpenApiSpec(port, targetDomain, apis) {
  const apiPaths = {};
  for (const api of apis.values()) {
    apiPaths[`/${api.path}`] = { post: operation(api, targetDomain) };
  }
  const pathNames = [...apis.keys()];

  return {
    openapi: '3.0.3',
    info: {
      title: 'Authen Gateway',
      version: '1.0.0',
      description: `Forwards each configured endpoint to ${targetDomain} and adds API_ID, API_HC and API_TIME for that endpoint's API ID.`,
    },
    servers: [{ url: `http://localhost:${port}` }],
    paths: {
      '/curl': {
        post: {
          summary: 'Build the curl command for the signed request sent to the target',
          description: 'API_TIME is created when this operation runs. The remote server rejects that timestamp after 30 seconds. The command is for curl.exe in PowerShell.',
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['path'],
                  properties: {
                    method: { type: 'string', example: 'POST' },
                    path: {
                      type: 'string',
                      enum: pathNames,
                      description: 'Configured endpoint appended to targetDomain',
                      example: pathNames[0],
                    },
                    contentType: { type: 'string', example: 'application/json' },
                    body: { type: 'string', example: JSON.stringify(BODY_EXAMPLES.getcases) },
                  },
                },
              },
            },
          },
          responses: {
            200: {
              description: 'curl command for the routed request',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: {
                      curl: { type: 'string' },
                    },
                  },
                },
              },
            },
            400: { description: 'Missing path or an unsupported method' },
            404: { description: 'Path is not configured in config.json apis' },
          },
        },
      },
      ...apiPaths,
    },
  };
}

module.exports = { buildOpenApiSpec };
