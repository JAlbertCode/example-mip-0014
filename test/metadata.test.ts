import { describe, expect, it } from 'vitest';
import { deployFixedSupply, deployMintable, toUser } from '../src/simulator.js';

const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');
const DOMAIN = Uint8Array.from({ length: 32 }, (_, i) => i + 1); // asymmetric, so byte order shows
const ascii = (s: string) => Buffer.from(s).toString('hex');
// One MIP-0018 record: keyLen | key | valType | valLen | value.
const rec = (key: string, type: number, value: string) =>
  [key.length, ascii(key), type, value.length / 2].map((x) => (typeof x === 'number' ? x.toString(16).padStart(2, '0') : x)).join('') + value;

// The event as MIP-0018 defines it: name (32 bytes), then the 256-byte payload.
// Some sources drop trailing zeros, so pad back to 288 bytes before comparing.
const emitted = (events: unknown[]) => {
  const event = events[0] as { eventType: string; data: { content: { value: Uint8Array[] } } };
  expect(event.eventType).toBe('misc');
  const raw = new Uint8Array(288);
  raw.set(event.data.content.value[0]);
  return { name: Buffer.from(raw.subarray(0, 32)).toString().replace(/\0+$/, ''), payload: hex(raw.subarray(32)) };
};

const expected = (name: string, symbol: string, decimals: number) =>
  (
    hex(DOMAIN) +
    '02' + // kind 2: unshielded UTXO
    rec('name', 1, ascii(name)) +
    rec('symbol', 1, ascii(symbol)) +
    rec('decimals', 2, decimals.toString(16).padStart(2, '0')) +
    rec('standards', 1, ascii('mip-0014'))
  ).padEnd(512, '0');

describe('MIP-0018 metadata', () => {
  it('mintable: emits the exact payload once', async () => {
    const token = await deployMintable(DOMAIN);
    await token.publishMetadata();
    await expect(token.publishMetadata()).rejects.toThrow(/already published/);
    expect(token.events).toHaveLength(1);
    expect(emitted(token.events)).toEqual({
      name: 'mip-0018:token-metadata[v1]',
      payload: expected('MIP-0014 Mintable', 'MMNT', 2),
    });
  });

  it('fixed supply: emits the exact payload once', async () => {
    const token = await deployFixedSupply(DOMAIN, toUser(new Uint8Array(32).fill(9)), 1n);
    await token.publishMetadata();
    await expect(token.publishMetadata()).rejects.toThrow(/already published/);
    expect(token.events).toHaveLength(1);
    expect(emitted(token.events)).toEqual({
      name: 'mip-0018:token-metadata[v1]',
      payload: expected('MIP-0014 Fixed', 'MFIX', 0),
    });
  });
});
