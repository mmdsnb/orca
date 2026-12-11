import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { removeTreeSync } from '../../../../../shared/file-write/windows-transient-lock-removal'
import { DeviceRegistry } from './device-registry'

let dir: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'orca-device-label-claim-'))
})

afterEach(() => {
  removeTreeSync(dir)
})

describe('a paired desktop claims its computer name', () => {
  it('renames the runtime row durably without touching its credential', () => {
    const registry = new DeviceRegistry(dir)
    const desktop = registry.addDevice('Runtime 2026/12/11', 'runtime')

    expect(registry.claimDeviceLabel(desktop.deviceId, 'freedom')).toBe(true)
    expect(new DeviceRegistry(dir).getDevice(desktop.deviceId)?.name).toBe('freedom')
    expect(registry.validateToken(desktop.token)?.deviceId).toBe(desktop.deviceId)
  })

  it('never renames a phone row', () => {
    const registry = new DeviceRegistry(dir)
    const phone = registry.addDevice('25053RT47C', 'mobile')

    expect(registry.claimDeviceLabel(phone.deviceId, 'freedom')).toBe(false)
    expect(registry.getDevice(phone.deviceId)?.name).toBe('25053RT47C')
  })
})
