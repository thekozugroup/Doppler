import path from 'node:path'

import { atomicWriteJson, readJson, withFileLock } from '../fsx.ts'
import { CONFIG_DIR } from '../paths.ts'

/*
 * What agents connected over MCP may do. Reading and checking are always
 * allowed. Deciding on tracks and applying changes write to the music
 * services, so they are refused until the person turns them on in Settings.
 */
export interface McpConfig {
  /** Agents may record decisions and apply changes. */
  writes: boolean
}

const FILE = path.join(CONFIG_DIR, 'mcp.json')

export async function readMcpConfig(): Promise<McpConfig> {
  const saved = await readJson<Partial<McpConfig> | null>(FILE, null)
  return { writes: saved?.writes === true }
}

export async function saveMcpConfig(config: McpConfig): Promise<McpConfig> {
  const next = { writes: config.writes === true }
  await withFileLock(FILE, () => atomicWriteJson(FILE, next))
  return next
}
