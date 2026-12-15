import { describe, expect, it } from 'vitest';
import { deployFixedSupply, deployMintable, toUser } from '../src/simulator.js';

const bytes = (fill: number) => new Uint8Array(32).fill(fill);
const DOMAIN = bytes(1);
const HOLDER = toUser(bytes(9));
const ZERO = toUser(bytes(0));

describe('fixed-supply issuer', () => {
  it('mints its supply once, after deploy', async () => {
    const token = await deployFixedSupply(DOMAIN, HOLDER, 1_000n);
    const color = await token.mintSupply();
    expect(color).toHaveLength(32);
    expect(color.some((b) => b !== 0)).toBe(true);
    await expect(token.mintSupply()).rejects.toThrow(/already minted/);
  });

  it('rejects a zero recipient', async () => {
    const token = await deployFixedSupply(DOMAIN, ZERO, 1_000n);
    await expect(token.mintSupply()).rejects.toThrow(/zero address/);
  });
});

describe('mintable issuer', () => {
  it('mints the same color every time', async () => {
    const token = await deployMintable(DOMAIN);
    expect(await token.mint(HOLDER, 1n)).toEqual(await token.mint(toUser(bytes(10)), 2n));
  });

  it('derives the color from both the domain and the issuer address', async () => {
    const a = await deployMintable(DOMAIN);
    const sameAddressOtherDomain = await deployMintable(bytes(2), a.address);
    const otherAddressSameDomain = await deployMintable(DOMAIN);
    const color = await a.mint(HOLDER, 1n);
    expect(await sameAddressOtherDomain.mint(HOLDER, 1n)).not.toEqual(color);
    expect(await otherAddressSameDomain.mint(HOLDER, 1n)).not.toEqual(color);
  });

  it('rejects a zero recipient', async () => {
    const token = await deployMintable(DOMAIN);
    await expect(token.mint(ZERO, 1n)).rejects.toThrow(/zero address/);
  });
});
