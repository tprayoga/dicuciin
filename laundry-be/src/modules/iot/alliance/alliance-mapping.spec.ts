import {
  canRemoteStart,
  deviceStatusFor,
  lifecycleEventFor,
  lifecycleEventForMachineEvent,
  notStartableReason,
} from './alliance-mapping';

describe('alliance-mapping', () => {
  it('status fisik: gateway offline selalu OFFLINE', () => {
    expect(deviceStatusFor('AVAILABLE', false)).toBe('OFFLINE');
  });

  it.each([
    ['AVAILABLE', 'ONLINE'],
    ['COMPLETE', 'ONLINE'],
    ['IN_USE', 'IN_USE'],
    ['LUCKY_CYCLE', 'IN_USE'],
    ['READY_TO_START', 'IN_USE'],
    ['PARTIAL_VEND', 'IN_USE'],
    ['OUT_OF_ORDER', 'MAINTENANCE'],
    ['RESERVED', 'MAINTENANCE'],
    ['UNAVAILABLE', 'ERROR'],
    ['NETWORK_ERROR', 'OFFLINE'],
    ['UNKNOWN', null],
  ])('status fisik %s → %s', (ald, ours) => {
    expect(deviceStatusFor(ald)).toBe(ours);
  });

  it('lifecycle: tanpa perintah aktif tidak ada event (siklus koin orang lain)', () => {
    expect(lifecycleEventFor('IN_USE', null)).toBeNull();
    expect(lifecycleEventFor('COMPLETE', undefined)).toBeNull();
  });

  it('lifecycle: READY_TO_START → ACK hanya saat PUBLISHED', () => {
    expect(lifecycleEventFor('READY_TO_START', 'PUBLISHED')).toBe('ACK');
    expect(lifecycleEventFor('READY_TO_START', 'ACKED')).toBeNull();
  });

  it('lifecycle: IN_USE → STARTED (termasuk setelah TIMEOUT), tidak berulang saat RUNNING', () => {
    expect(lifecycleEventFor('IN_USE', 'PUBLISHED')).toBe('STARTED');
    expect(lifecycleEventFor('IN_USE', 'ACKED')).toBe('STARTED');
    expect(lifecycleEventFor('IN_USE', 'TIMEOUT')).toBe('STARTED');
    expect(lifecycleEventFor('IN_USE', 'RUNNING')).toBeNull();
  });

  it('lifecycle: COMPLETE/AVAILABLE hanya menyelesaikan perintah yang RUNNING', () => {
    expect(lifecycleEventFor('COMPLETE', 'RUNNING')).toBe('COMPLETED');
    expect(lifecycleEventFor('AVAILABLE', 'RUNNING')).toBe('COMPLETED');
    expect(lifecycleEventFor('AVAILABLE', 'PUBLISHED')).toBeNull();
    expect(lifecycleEventFor('COMPLETE', 'ACKED')).toBeNull();
  });

  it('event mesin realtime', () => {
    expect(lifecycleEventForMachineEvent('cycle_start', 'ACKED')).toBe('STARTED');
    expect(lifecycleEventForMachineEvent('cycle_start', 'RUNNING')).toBeNull();
    expect(lifecycleEventForMachineEvent('cycle_end', 'RUNNING')).toBe('COMPLETED');
    expect(lifecycleEventForMachineEvent('cycle_end', 'ACKED')).toBeNull();
    expect(lifecycleEventForMachineEvent('door_opened', 'RUNNING')).toBeNull();
  });

  it('START hanya saat AVAILABLE/PARTIAL_VEND; alasan ramah untuk lainnya', () => {
    expect(canRemoteStart('AVAILABLE')).toBe(true);
    expect(canRemoteStart('PARTIAL_VEND')).toBe(true);
    expect(canRemoteStart('IN_USE')).toBe(false);
    expect(canRemoteStart('READY_TO_START')).toBe(false);
    expect(notStartableReason('AVAILABLE', false)).toMatch(/tidak terhubung/);
    expect(notStartableReason('COMPLETE', true)).toMatch(/pintu/);
    expect(notStartableReason('IN_USE', true)).toMatch(/sedang dipakai/);
  });
});
