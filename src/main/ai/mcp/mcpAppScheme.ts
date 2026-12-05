export const MCP_APP_SCHEME = 'cherry-mcp-app'
export const MCP_APP_PARTITION_PREFIX = 'mcp-app:'
export const MCP_APP_SHELL_URL = `${MCP_APP_SCHEME}://view/shell`
export const MCP_APP_VIEW_URL = `${MCP_APP_SCHEME}://view/content`

export const MCP_APP_SCHEME_DECLARATION = {
  scheme: MCP_APP_SCHEME,
  privileges: { standard: true, secure: true }
}
