import { describe, expect, it } from 'vitest';

import { addressFromLink, displayAddress, isPrivateHost, neighbours, parseAddress } from '../src/session/address';
import { readLink } from '../src/lib/link-target';

const origin = (text: string) => {
  const r = parseAddress(text);
  return r.ok ? r.origin : `no: ${r.reason}`;
};

describe('the address of the computer', () => {
  it('fills in what is left out', () => {
    expect(origin('192.168.1.20')).toBe('http://192.168.1.20:8787');
    expect(origin('  192.168.1.20:9000 ')).toBe('http://192.168.1.20:9000');
    expect(origin('Homebox')).toBe('http://homebox:8787');
    expect(origin('homebox.local/phone')).toBe('http://homebox.local:8787');
    expect(origin('prisms.example.com')).toBe('https://prisms.example.com');
    expect(origin('https://prisms.example.com:443/')).toBe('https://prisms.example.com');
    expect(origin('http://192.168.1.20')).toBe('http://192.168.1.20');
  });

  it('never sends a password over the internet unencrypted', () => {
    expect(origin('http://prisms.example.com')).toMatch(/^no: .*https/);
    expect(origin('http://8.8.8.8')).toMatch(/^no: .*https/);
    expect(origin('8.8.8.8')).toBe('https://8.8.8.8');
  });

  it('says what is wrong with it', () => {
    expect(origin('')).toMatch(/^no: Type the address/);
    expect(origin('192.168.1')).toMatch(/^no: .*missing a part/);
    expect(origin('my computer')).toMatch(/^no: .*look like an address/);
    expect(origin('192.168.1.20:99999')).toMatch(/^no: .*port/);
  });

  it('knows which hosts stay at home', () => {
    for (const h of ['localhost', '10.0.0.4', '172.16.0.1', '172.31.255.255', '192.168.0.1', '169.254.1.1', '100.64.0.1', '100.127.0.1', 'my-pc', 'my-pc.lan', 'my-pc.tail1234.ts.net']) expect(isPrivateHost(h), h).toBe(true);
    for (const h of ['172.15.0.1', '172.32.0.1', '100.63.0.1', '100.128.0.1', '11.0.0.1', '192.169.0.1', '300.1.1.1', 'example.com', 'localhost.evil.com']) expect(isPrivateHost(h), h).toBe(false);
  });

  it('is shown without the parts nobody types', () => {
    expect(displayAddress('http://192.168.1.20:8787')).toBe('192.168.1.20');
    expect(displayAddress('http://192.168.1.20:9000')).toBe('192.168.1.20:9000');
    expect(displayAddress('https://prisms.example.com')).toBe('https://prisms.example.com');
  });

  it('is looked for among the nearest numbers first', () => {
    const list = neighbours('192.168.20.57/24');
    expect(list).toHaveLength(253);
    expect(list.slice(0, 4)).toEqual(['192.168.20.56', '192.168.20.58', '192.168.20.55', '192.168.20.59']);
    expect(list).not.toContain('192.168.20.57');
    expect(neighbours('192.168.20.57')).toEqual(list);
    expect(neighbours('fe80::1')).toEqual([]);
  });

  it('is looked for on all of a bigger network, and never beyond it', () => {
    // a mesh router: the phone in one part, the computer in another
    const mesh = neighbours('192.168.22.12/22');
    expect(mesh).toHaveLength(1021);
    expect(mesh).toContain('192.168.20.57');
    expect(mesh).toContain('192.168.23.254');
    expect(mesh.filter((ip) => !/^192\.168\.(20|21|22|23)\.\d+$/.test(ip))).toEqual([]);
    expect(mesh).not.toContain('192.168.23.255');
    // the phone's own hotspot, and the first and last addresses of a network
    expect(neighbours('10.54.116.105/28')).toHaveLength(13);
    expect(neighbours('192.168.1.1/24').at(-1)).toBe('192.168.1.254');
    expect(neighbours('192.168.1.254/24').at(-1)).toBe('192.168.1.1');
    // a company's network is not knocked on from end to end
    expect(neighbours('10.0.5.5/8')).toHaveLength(1022);
  });

  it('comes out of a connect link only when it is a usable one', () => {
    expect(addressFromLink('prisms://connect?server=http%3A%2F%2F192.168.20.57%3A8787')).toBe('http://192.168.20.57:8787');
    expect(addressFromLink('prisms://connect?name=x&server=192.168.20.57')).toBe('http://192.168.20.57:8787');
    expect(addressFromLink('prisms://connect?server=http://evil.example.com')).toBeNull();
    expect(addressFromLink('prisms://connect?server=%E0%A4%A')).toBeNull();
    expect(addressFromLink('https://connect?server=192.168.20.57')).toBeNull();
  });
});

describe('links into the app', () => {
  it('reads the ones it knows', () => {
    expect(readLink('prisms://today')).toEqual({ kind: 'today' });
    expect(readLink('prisms://clock-out')).toEqual({ kind: 'clock-out' });
    expect(readLink('PRISMS://Agenda')).toEqual({ kind: 'agenda' });
    expect(readLink('prisms://add?text=Call%20Ana%20%26%20Bo')).toEqual({ kind: 'add', text: 'Call Ana & Bo' });
    expect(readLink('prisms://add?text=Call+Ana')).toEqual({ kind: 'add', text: 'Call Ana' });
    expect(readLink('prisms://add')).toEqual({ kind: 'add', text: '' });
    expect(readLink('prisms://task/01a2a953-8ac6-76a3-895d-5822a5240b98')).toEqual({ kind: 'task', id: '01a2a953-8ac6-76a3-895d-5822a5240b98' });
    expect(readLink('prisms://connect?server=192.168.20.57')).toEqual({ kind: 'connect', origin: 'http://192.168.20.57:8787' });
  });

  it('ignores everything else', () => {
    for (const url of ['https://example.com', 'prisms://', 'prisms://delete-everything', 'prisms://task/', 'prisms://task/../../x', 'prisms://connect?server=http://example.com', 'javascript:alert(1)', '']) expect(readLink(url), url).toBeNull();
    expect(readLink('prisms://add?text=%E0%A4%A')).toEqual({ kind: 'add', text: '' });
  });
});
