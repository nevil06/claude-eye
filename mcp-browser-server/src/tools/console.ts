import { consoleLogs, networkErrors, clearLogs } from '../browser.js'

export function getConsoleLogs(filterType?: string): string {
  const logs = filterType
    ? consoleLogs.filter((l) => l.type === filterType)
    : consoleLogs

  return JSON.stringify(
    {
      total: logs.length,
      logs,
    },
    null,
    2
  )
}

export function getNetworkErrors(): string {
  return JSON.stringify(
    {
      total: networkErrors.length,
      errors: networkErrors,
    },
    null,
    2
  )
}

export function clearAllLogs(): string {
  clearLogs()
  return 'Logs cleared'
}
