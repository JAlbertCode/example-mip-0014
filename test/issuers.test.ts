import { readFileSync } from 'node:fs';
import { type Effects, rawTokenType } from '@midnight-ntwrk/compact-runtime';
import { describe, expect, it } from 'vitest';
import * as Fixed from '../contracts/managed/fixed-supply-unshielded-token/contract/index.js';
import * as Mintable from '../contracts/managed/mintable-unshielded-token/contract/index.js';
import { deployFixedSupply, deployMintable, toContract, toUser } from '../src/simulator.js';

const bytes = (fill: number) => new Uint8Array(32).fill(fill);
const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');
const DOMAIN = bytes(1);
const HOLDER = toUser(bytes(9));
const ZERO = toUser(bytes(0));
const FIXED = 'fixed-supply-unshielded-token';
const MINTABLE = 'mintable-unshielded-token';

// What a call minted, and the outputs it claimed for the recipients.
const minted = (e: Effects | undefined) => ({
  mints: [...(e?.unshieldedMints ?? [])],
  outputs: [...(e?.claimedUnshieldedSpends ?? [])].map(([[type, to], amount]) => [type, to, amount]),
});

// Issuers mint only after publishing their metadata.
const published = async <T extends { publishMetadata: () => Promise<unknown> }>(token: T) => {
  await token.publishMetadata();
  return token;
};

describe('fixed-supply issuer', () => {
  it('mints its supply once, after deploy, and publishes no metadata after it', async () => {
    const token = await published(await deployFixedSupply(DOMAIN, HOLDER, 1_000n));
    const color = hex(await token.mintSupply());
    expect(color).toBe(rawTokenType(DOMAIN, token.address));
    expect(minted(token.lastEffects())).toEqual({
      mints: [[hex(DOMAIN), 1_000n]],
      outputs: [[{ tag: 'unshielded', raw: color }, { tag: 'user', address: hex(bytes(9)) }, 1_000n]],
    });
    await expect(token.mintSupply()).rejects.toThrow(/already minted/);
    await expect(token.publishMetadata()).rejects.toThrow(/already published/);
    expect(token.events).toHaveLength(1);
  });

  it('rejects minting before its metadata is published', async () => {
    const token = await deployFixedSupply(DOMAIN, HOLDER, 1_000n);
    await expect(token.mintSupply()).rejects.toThrow(/metadata not published/);
  });

  it('rejects a zero recipient', async () => {
    for (const recipient of [ZERO, toContract(bytes(0))]) {
      const token = await published(await deployFixedSupply(DOMAIN, recipient, 1_000n));
      await expect(token.mintSupply()).rejects.toThrow(/zero address/);
    }
  });

  it('rejects a zero amount', async () => {
    const token = await published(await deployFixedSupply(DOMAIN, HOLDER, 0n));
    await expect(token.mintSupply()).rejects.toThrow(/mint of zero/);
  });

  it('has no other minting circuit', () => {
    expect(Object.keys(new Fixed.Contract({}).circuits).sort()).toEqual(['decimals', 'mintSupply', 'publishMetadata', 'tokenColor']);
  });
});

describe('mintable issuer', () => {
  it('mints the amount to the recipient, in the same color every time, and publishes no metadata after it', async () => {
    const token = await published(await deployMintable(DOMAIN));
    const color = hex(await token.mint(HOLDER, 5n));
    expect(minted(token.lastEffects())).toEqual({
      mints: [[hex(DOMAIN), 5n]],
      outputs: [[{ tag: 'unshielded', raw: color }, { tag: 'user', address: hex(bytes(9)) }, 5n]],
    });
    expect(hex(await token.mint(toUser(bytes(10)), 2n))).toBe(color);
    await expect(token.publishMetadata()).rejects.toThrow(/already published/);
    expect(token.events).toHaveLength(1);
  });

  it('mints to a contract recipient', async () => {
    const token = await published(await deployMintable(DOMAIN));
    const color = hex(await token.mint(toContract(bytes(7)), 3n));
    expect(minted(token.lastEffects())).toEqual({
      mints: [[hex(DOMAIN), 3n]],
      outputs: [[{ tag: 'unshielded', raw: color }, { tag: 'contract', address: hex(bytes(7)) }, 3n]],
    });
  });

  it('rejects minting before its metadata is published', async () => {
    const token = await deployMintable(DOMAIN);
    await expect(token.mint(HOLDER, 1n)).rejects.toThrow(/metadata not published/);
  });

  it('rejects a zero recipient', async () => {
    const token = await published(await deployMintable(DOMAIN));
    await expect(token.mint(ZERO, 1n)).rejects.toThrow(/zero address/);
    await expect(token.mint(toContract(bytes(0)), 1n)).rejects.toThrow(/zero address/);
  });

  it('exposes only its mint, publish and getter circuits', () => {
    expect(Object.keys(new Mintable.Contract({}).circuits).sort()).toEqual(['decimals', 'mint', 'publishMetadata', 'tokenColor']);
  });

  it('rejects a zero amount', async () => {
    const token = await published(await deployMintable(DOMAIN));
    await expect(token.mint(HOLDER, 0n)).rejects.toThrow(/mint of zero/);
  });
});

describe('getters', () => {
  for (const [kind, name, deploy, mint, decimals] of [
    ['fixed supply', FIXED, () => deployFixedSupply(DOMAIN, HOLDER, 1_000n), (t: any) => t.mintSupply(), 0],
    ['mintable', MINTABLE, () => deployMintable(DOMAIN), (t: any) => t.mint(HOLDER, 1n), 2],
  ] as const) {
    it(`${kind}: has MIP-0011's getter signatures, with verifier keys so other contracts can call them`, () => {
      const info = JSON.parse(readFileSync(`contracts/managed/${name}/compiler/contract-info.json`, 'utf8'));
      const sig = (c: string) => info.circuits.find((x: { name: string }) => x.name === c);
      expect(sig('tokenColor')).toMatchObject({ proof: true, arguments: [], 'result-type': { 'type-name': 'Bytes', length: 32 } });
      expect(sig('decimals')).toMatchObject({ proof: true, arguments: [], 'result-type': { 'type-name': 'Uint', maxval: 255 } });
    });

    it(`${kind}: tokenColor() is the minted color; decimals() is the same before and after the metadata and the mint`, async () => {
      const token: any = await deploy();
      expect(hex(await token.tokenColor())).toBe(rawTokenType(DOMAIN, token.address));
      expect(await token.decimals()).toBe(BigInt(decimals));
      await token.publishMetadata();
      expect(await token.decimals()).toBe(BigInt(decimals));
      expect(hex(await mint(token))).toBe(hex(await token.tokenColor()));
      expect(await token.decimals()).toBe(BigInt(decimals));
    });
  }
});
