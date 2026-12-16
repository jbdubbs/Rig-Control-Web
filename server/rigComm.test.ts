// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { formatExtendedCommand, normalizeVfoName, parseDumpCapsIntoContext, parseExtendedResponse, resetRigState, sendToRig } from './rigComm.ts';
import { createInitialContext } from './context.ts';

describe('normalizeVfoName', () => {
  it('maps Main/Sub to VFOA/VFOB', () => {
    expect(normalizeVfoName('Main')).toBe('VFOA');
    expect(normalizeVfoName('Sub')).toBe('VFOB');
  });

  it('passes through already-normalized or unrecognized names', () => {
    expect(normalizeVfoName('VFOA')).toBe('VFOA');
    expect(normalizeVfoName('VFOB')).toBe('VFOB');
    expect(normalizeVfoName('Other')).toBe('Other');
  });

  it('trims whitespace before comparing', () => {
    expect(normalizeVfoName('  Main  ')).toBe('VFOA');
    expect(normalizeVfoName('  Sub\n')).toBe('VFOB');
  });
});

describe('formatExtendedCommand', () => {
  it('prefixes single-letter short-form commands with +', () => {
    expect(formatExtendedCommand('f')).toBe('+f');
    expect(formatExtendedCommand('  t  ')).toBe('+t');
  });

  it('prefixes multi-letter long-form commands with +\\', () => {
    expect(formatExtendedCommand('get_powerstat')).toBe('+\\get_powerstat');
  });

  it('preserves arguments after a single-letter command name', () => {
    expect(formatExtendedCommand('F 14074000')).toBe('+F 14074000');
  });

  it('preserves arguments after a long-form command name', () => {
    expect(formatExtendedCommand('set_freq 14074000')).toBe('+\\set_freq 14074000');
  });
});

describe('parseExtendedResponse', () => {
  it('returns the raw response unchanged if it has fewer than 3 lines', () => {
    expect(parseExtendedResponse('RPRT 0')).toBe('RPRT 0');
    expect(parseExtendedResponse('Frequency: 14074000\nRPRT 0')).toBe(
      'Frequency: 14074000\nRPRT 0',
    );
  });

  it('throws on an RPRT 1 error response', () => {
    expect(() =>
      parseExtendedResponse('get_freq:\nFrequency: 14074000\nRPRT 1'),
    ).toThrow('Rig command error (RPRT 1)');
  });

  it('strips the echoed command line and trailing RPRT line, extracting labeled values', () => {
    const resp = 'get_freq:\nFrequency: 14074000\nRPRT 0';
    expect(parseExtendedResponse(resp)).toBe('14074000');
  });

  it('joins multiple labeled value lines with newlines', () => {
    const resp = 'get_mode:\nMode: USB\nPassband: 2400\nRPRT 0';
    expect(parseExtendedResponse(resp)).toBe('USB\n2400');
  });

  it('passes through lines with no colon label as-is', () => {
    const resp = 'dump_state:\nplain line\nRPRT 0';
    expect(parseExtendedResponse(resp)).toBe('plain line');
  });
});

describe('parseDumpCapsIntoContext', () => {
  // Reproduces the Xiegu G90's dump_caps "Get level:" line as seen in a real diagnostics log:
  // RFPOWER is listed but with a degenerate 0..0/0 range, and RF (receiver gain) isn't listed
  // as a distinct token at all — both despite the rig genuinely supporting live get/set for
  // both levels (confirmed by "l RFPOWER"/"l RF" succeeding with RPRT 0 during polling).
  const g90GetLevelLine =
    'Get level: PREAMP(0,0/0) ATT(0,0/0) VOX(0.000000..1.000000/0.000000) AF(0.000000..1.000000/0.000000) ' +
    'SQL(0.000000..1.000000/0.000000) RFPOWER(0.000000..0.000000/0.000000) ' +
    'MICGAIN(0.000000..1.000000/0.000000) AGC(0,0/0) CWPITCH(0.000000..1.000000/0.000000) ' +
    'KEYSPD(0.000000..1.000000/0.000000)\n';

  it('falls back to the default RFPOWER range when dump_caps reports a degenerate 0..0/0 range', () => {
    const ctx = createInitialContext({} as any, '/base', '/data');
    const dump = `Caps dump for model:\nGet functions: NB\n${g90GetLevelLine}`;

    parseDumpCapsIntoContext(dump, ctx);

    expect(ctx.rigctldSettings.rfPowerRange).toEqual({ min: 0, max: 1, step: 0.01 });
  });

  it('reports RF as unsupported when dump_caps has no distinct RF( token', () => {
    const ctx = createInitialContext({} as any, '/base', '/data');
    const dump = `Caps dump for model:\nGet functions: NB\n${g90GetLevelLine}`;

    parseDumpCapsIntoContext(dump, ctx);

    // dump_caps parsing alone reports false here — this is why probeCapabilities() additionally
    // corroborates with a live "l RF" probe before trusting this as the final answer, since the
    // G90 demonstrably supports get_level RF at runtime despite dump_caps staying silent on it.
    expect(ctx.rigctldSettings.rfLevelSupported).toBe(false);
    expect(ctx.rigctldSettings.rfLevelRange).toEqual({ min: 0, max: 1, step: 0.1 });
  });

  it('reports RF as unsupported when dump_caps lists RF( with a degenerate 0..0/0 range', () => {
    // Captured live from a real G90 (2026-07-24): unlike the fixture above, this firmware/
    // dump_caps snapshot DOES include a distinct "RF(" token, but with the same degenerate
    // 0.000000..0.000000/0.000000 range RFPOWER has. Trusting the bare regex match (as an
    // earlier version of this fix did) sets rfLevelSupported=true with rfLevelRange stuck at
    // min=max=0 — broken the same way the unfixed RFPOWER case was, just via a different path
    // (a "present but useless" match rather than "absent"), and one the live-probe
    // corroboration in probeCapabilities() never even reaches, since it's gated on
    // rfLevelSupported already being false.
    const ctx = createInitialContext({} as any, '/base', '/data');
    const dump =
      'Caps dump for model: 3088\nGet functions: NB COMP VOX TONE TSQL SBKIN FBKIN MON MN LOCK VSC TUNER\n' +
      'Get level: PREAMP(0..0/0) ATT(0..0/0) AF(0.000000..0.000000/0.000000) ' +
      'RF(0.000000..0.000000/0.000000) SQL(0.000000..0.000000/0.000000) CWPITCH(0..0/0) ' +
      'RFPOWER(0.000000..0.000000/0.000000) KEYSPD(0..0/0) AGC(0..0/0) RAWSTR(0..255/0) ' +
      'SWR(0.000000..0.000000/0.000000)\n';

    parseDumpCapsIntoContext(dump, ctx);

    expect(ctx.rigctldSettings.rfLevelSupported).toBe(false);
    expect(ctx.rigctldSettings.rfLevelRange).toEqual({ min: 0, max: 1, step: 0.1 });
    expect(ctx.rigctldSettings.rfPowerRange).toEqual({ min: 0, max: 1, step: 0.01 });
  });

  it('parses a well-formed Get level line (e.g. Hamlib Dummy rig) without falling back', () => {
    const ctx = createInitialContext({} as any, '/base', '/data');
    const dump =
      'Caps dump for model:\nGet functions: NB NR ANF\n' +
      'Get level: RF(0.050000..1.000000/0.001957) RFPOWER(0.000000..1.000000/0.001957) ' +
      'NB(0.000000..1.000000/0.100000) NR(0.000000..1.000000/0.066667)\n';

    parseDumpCapsIntoContext(dump, ctx);

    expect(ctx.rigctldSettings.rfLevelSupported).toBe(true);
    expect(ctx.rigctldSettings.rfLevelRange).toEqual({ min: 0.05, max: 1, step: 0.001957 });
    expect(ctx.rigctldSettings.rfPowerRange).toEqual({ min: 0, max: 1, step: 0.001957 });
  });
});

describe('resetRigState', () => {
  it('resets power/capability flags and lastStatus to their documented defaults', () => {
    const ctx = createInitialContext({} as any, '/base', '/data');

    // Dirty the fields resetRigState is responsible for clearing.
    ctx.vfoSupported = false;
    ctx.powerSupported = true;
    ctx.powerState = 'off';
    ctx.powerOpInProgress = true;
    ctx.lastPowerCheck = 123456;
    ctx.powerOffProbeFailureCount = 3;
    ctx.pendingCapabilityProbe = true;
    ctx.knownPoweredOff = true;
    ctx.lastStatus = { ...ctx.lastStatus, frequency: '7074000', ptt: true, mode: 'CW' };

    resetRigState(ctx);

    expect(ctx.vfoSupported).toBe(true);
    expect(ctx.powerSupported).toBe(false);
    expect(ctx.powerState).toBe('unknown');
    expect(ctx.powerOpInProgress).toBe(false);
    expect(ctx.lastPowerCheck).toBe(0);
    expect(ctx.powerOffProbeFailureCount).toBe(0);
    expect(ctx.pendingCapabilityProbe).toBe(false);
    expect(ctx.knownPoweredOff).toBe(false);
    expect(ctx.lastStatus).toEqual({
      frequency: '14074000',
      mode: 'USB',
      bandwidth: '2400',
      ptt: false,
      smeter: -54,
      swr: 1.0,
      alc: 0,
      powerMeter: 0,
      rfpower: 0.5,
      vdd: 13.8,
      vfo: 'VFOA',
      isSplit: false,
      txVFO: 'VFOB',
      rfLevel: 0,
      agc: 6,
      attenuation: 0,
      preamp: 0,
      nb: false,
      nbLevel: 0,
      nr: false,
      nrLevel: 8 / 15,
      anf: false,
      tuner: false,
      powerState: 'unknown',
      powerPending: false,
    });
  });
});

describe('sendToRig queue ordering', () => {
  // isRigBusy = true stops processRigQueue from draining, so the queue can be inspected.
  const makeCtx = () => {
    const ctx = createInitialContext({} as any, '/tmp', '/tmp');
    ctx.isRigBusy = true;
    return ctx;
  };
  const cmds = (ctx: ReturnType<typeof makeCtx>) => ctx.rigCommandQueue.map((e) => e.cmd);

  it('keeps CW edges FIFO and ahead of polling, so a key-up never overtakes its key-down', () => {
    const ctx = makeCtx();
    void sendToRig(ctx, 'f', true);
    void sendToRig(ctx, 'T 1', false, true, undefined, true);
    void sendToRig(ctx, 'T 0', false, true, undefined, true);
    expect(cmds(ctx)).toEqual(['T 1', 'T 0', 'f']);
  });

  it('leaves non-CW priority commands LIFO at the front and normal commands at the back', () => {
    const ctx = makeCtx();
    void sendToRig(ctx, 'f', true);
    void sendToRig(ctx, 'm', true);
    void sendToRig(ctx, 'F 14074000', true, true);
    void sendToRig(ctx, 'M USB 2400', true, true);
    expect(cmds(ctx)).toEqual(['M USB 2400', 'F 14074000', 'f', 'm']);
  });

  it('keeps CW edges in order even after another priority command was unshifted ahead of them', () => {
    const ctx = makeCtx();
    void sendToRig(ctx, 'T 1', false, true, undefined, true);
    void sendToRig(ctx, 'F 14074000', true, true);
    void sendToRig(ctx, 'T 0', false, true, undefined, true);
    expect(cmds(ctx)).toEqual(['F 14074000', 'T 1', 'T 0']);
  });
});

// ---- Issue #140 ----------------------------------------------------------------------------
// Trimmed from `rigctld -m N -u` of the bundled Hamlib (5.0.0~git); only the lines the parser reads.
const DUMP_IC7300 = [
  'Model name:\tIC-7300', 'Mfg name:\tIcom', 'AGC levels: 0=OFF 2=FAST 5=MEDIUM 3=SLOW',
  'Set functions: NB NR ANF TUNER',
  'Get level: AGC(0..0/0) NR(0.000000..1.000000/0.066667) NB(0.000000..10.000000/1.000000) AGC_TIME(0.000000..8.000000/0.100000) ',
  'Set level: AGC(0..0/0) NR(0.000000..1.000000/0.066667) NB(0.000000..10.000000/1.000000) AGC_TIME(0.000000..8.000000/0.100000) ',
].join('\n');
const DUMP_FT710 = [
  'Model name:\tFT-710', 'Mfg name:\tYaesu', 'AGC levels: 0=OFF 2=FAST 5=MEDIUM 3=SLOW 6=AUTO',
  'Set functions: NB NR ANF TUNER',
  'Get level: AGC(0..0/0) NB(0.000000..10.000000/1.000000) NR(0.000000..1.000000/0.066667) ',
  'Set level: AGC(0..0/0) NB(0.000000..10.000000/1.000000) NR(0.000000..1.000000/0.066667) ',
].join('\n');
const DUMP_TS590S = [
  'Model name:\tTS-590S', 'Mfg name:\tKenwood', 'AGC levels: 0=OFF 3=SLOW 5=MEDIUM 2=FAST 1=SUPERFAST 8=ON',
  'Set functions: NB NR ANF',
  'Get level: AGC(0..0/0) NB(0.000000..1.000000/0.100000) NR(0.000000..1.000000/0.066667) ',
  'Set level: AGC(0..0/0) NB(0.000000..1.000000/0.100000) NR(0.000000..1.000000/0.066667) ',
].join('\n');
const DUMP_IC7800 = [
  'Model name:\tIC-7800', 'Mfg name:\tIcom', 'AGC levels: 0=OFF 2=FAST 5=MEDIUM 3=SLOW',
  'Set functions: NB NR ANF',
  'Get level: AGC(0..0/0) NB(0.000000..10.000000/1.000000) AGC_TIME(0.000000..8.000000/0.100000) ',
  'Set level: AGC(0..0/0) NB(0.000000..10.000000/1.000000) AGC_TIME(0.000000..8.000000/0.100000) ',
].join('\n');
const DUMP_IC705 = [
  'Model name:\tIC-705', 'Mfg name:\tIcom', 'AGC levels: 0=OFF 2=FAST 5=MEDIUM 3=SLOW',
  'Set functions: NB NR ANF',
  'Get level: AGC(0..0/0) NB(0.000000..10.000000/1.000000) ',
  'Set level: AGC(0..0/0) NB(0.000000..10.000000/1.000000) ',
].join('\n');

describe('per-radio NB scaling and AGC OFF mode from dump_caps (#140)', () => {
  const parse = (dump: string) => {
    const ctx = createInitialContext({} as any, '/base', '/nonexistent-agc-dir');
    parseDumpCapsIntoContext(dump, ctx);
    return ctx;
  };

  it('scales Icom NB by 0.1 but leaves the slider range at 0..10', () => {
    const ctx = parse(DUMP_IC7300);
    expect(ctx.rigctldSettings.nbLevelScale).toBe(0.1);
    expect(ctx.rigctldSettings.nbLevelRange).toEqual({ min: 0, max: 10, step: 1 });
  });

  it('does not scale Yaesu (0..10 is real) or Kenwood (0..1 is real) NB', () => {
    expect(parse(DUMP_FT710).rigctldSettings.nbLevelScale).toBe(1);
    expect(parse(DUMP_TS590S).rigctldSettings.nbLevelScale).toBe(1);
  });

  it('uses the time constant for IC-7300 and keeps OFF in its AGC list', () => {
    const ctx = parse(DUMP_IC7300);
    expect(ctx.agcOffMode).toBe('timeConstant');
    expect(ctx.agcModel).toBe('IC-7300');
    expect(ctx.rigctldSettings.agcCapabilities).toContain('0=OFF');
  });

  it('keeps plain AGC OFF for Yaesu, Kenwood and older Icoms', () => {
    for (const dump of [DUMP_FT710, DUMP_TS590S, DUMP_IC7800, DUMP_IC705]) {
      const ctx = parse(dump);
      expect(ctx.agcOffMode).toBe('plain');
      expect(ctx.rigctldSettings.agcCapabilities).toContain('0=OFF');
    }
  });
});

// A minimal rigctld stand-in: answers each extended-protocol command through `answer`.
function attachFakeRig(ctx: ReturnType<typeof createInitialContext>, answer: (cmd: string) => string | null) {
  const { EventEmitter } = require('events');
  const sock = new EventEmitter() as any;
  sock.destroyed = false;
  sock.destroy = () => { sock.destroyed = true; };
  sock.sent = [] as string[];
  sock.write = (line: string) => {
    const cmd = line.trim().replace(/^\+\\?/, '');
    sock.sent.push(cmd);
    const body = answer(cmd);
    setImmediate(() => sock.emit('data', Buffer.from(body === null ? `${cmd}:\nRPRT -11\n` : body)));
  };
  ctx.rigSocket = sock;
  ctx.isConnected = true;
  return sock as { sent: string[] };
}
const ok = (value = '') => `cmd:\n${value ? value + '\n' : ''}RPRT 0\n`;

describe('set-level AGC / NB end to end against a fake rig (#140)', () => {
  const makeSocket = () => {
    const emitted: Array<[string, unknown]> = [];
    return { emitted, emit: (ev: string, payload: unknown) => { emitted.push([ev, payload]); } } as any;
  };

  it('sends plain `L AGC 0` on a radio that accepts it and never touches AGC_TIME', async () => {
    const ctx = createInitialContext({ emit: () => {} } as any, '/base', '/nonexistent-agc-dir');
    ctx.agcOffMode = 'plain';
    const rig = attachFakeRig(ctx, () => ok());
    const { setAgc } = await import('./rigComm.ts');
    await setAgc(ctx, makeSocket(), 0);
    expect(rig.sent).toEqual(['L AGC 0']);
  });

  it('on a plain rig that rejects OFF, switches to the time constant when the rig has AGC_TIME', async () => {
    const ctx = createInitialContext({ emit: () => {} } as any, '/base', '/nonexistent-agc-dir');
    ctx.agcOffMode = 'plain';
    ctx.agcTimeSettable = true;
    ctx.agcModel = 'IC-XXXX';
    ctx.lastStatus = { ...ctx.lastStatus, mode: 'USB' };
    const rig = attachFakeRig(ctx, (cmd) => {
      if (cmd === 'L AGC 0') return null;
      if (cmd === 'l AGC') return ok('2');
      if (cmd === 'l AGC_TIME') return ok('0.300000');
      return ok();
    });
    const { setAgc } = await import('./rigComm.ts');
    await setAgc(ctx, makeSocket(), 0);
    expect(ctx.agcOffMode).toBe('timeConstant');
    expect(rig.sent).toEqual(['L AGC 0', 'l AGC', 'l AGC_TIME', 'L AGC_TIME 0']);
  });

  it('on a rig that rejects OFF and lacks AGC_TIME, removes OFF and reports it', async () => {
    const emitted: Array<[string, unknown]> = [];
    const ctx = createInitialContext({ emit: (ev: string, p: unknown) => { emitted.push([ev, p]); } } as any, '/base', '/nonexistent-agc-dir');
    ctx.agcOffMode = 'plain';
    ctx.agcTimeSettable = false;
    ctx.rigctldSettings.agcCapabilities = ['0=OFF', '2=FAST', '5=MEDIUM', '3=SLOW'];
    attachFakeRig(ctx, (cmd) => (cmd === 'L AGC 0' ? null : ok()));
    const sock = makeSocket();
    const { setAgc } = await import('./rigComm.ts');
    await setAgc(ctx, sock, 0);
    expect(ctx.agcOffMode).toBe('unavailable');
    expect(emitted).toContainEqual(['agc-capabilities', ['2=FAST', '5=MEDIUM', '3=SLOW']]);
    expect(sock.emitted).toContainEqual(['rig-op-error', 'This radio does not support AGC OFF']);
  });

  it('does not treat a lost connection as a rejection (OFF stays offered)', async () => {
    const ctx = createInitialContext({ emit: () => {} } as any, '/base', '/nonexistent-agc-dir');
    ctx.agcOffMode = 'plain';
    ctx.agcTimeSettable = true;
    ctx.rigSocket = null; // every command now rejects with "Not connected to rig"
    const sock = makeSocket();
    const { setAgc } = await import('./rigComm.ts');
    await setAgc(ctx, sock, 0);
    expect(ctx.agcOffMode).toBe('plain');
    expect(sock.emitted[0][0]).toBe('rig-op-error');
  });

  it('on the time-constant path, selecting a speed restores the zeroed slot first', async () => {
    const ctx = createInitialContext({ emit: () => {} } as any, '/base', '/nonexistent-agc-dir');
    ctx.agcOffMode = 'timeConstant';
    ctx.agcModel = 'IC-7300';
    ctx.lastStatus = { ...ctx.lastStatus, mode: 'USB' };
    ctx.agcSavedSlots = { 'IC-7300|SSB|FAST': 0.3 };
    const rig = attachFakeRig(ctx, (cmd) => {
      if (cmd === 'l AGC_TIME') return ok('0.000000');
      if (cmd === 'l AGC') return ok('2');
      return ok();
    });
    const { setAgc } = await import('./rigComm.ts');
    await setAgc(ctx, makeSocket(), 3);
    expect(rig.sent).toEqual(['l AGC_TIME', 'l AGC', 'L AGC_TIME 0.305', 'L AGC 3']);
    expect(ctx.agcSavedSlots).toEqual({});
  });
});

describe('connect-rig while the server link is already up (#140)', () => {
  it('reuses the probed state and reports it, instead of resetting vfoSupported to true', async () => {
    const { connectToRig, isAlreadyConnectedTo } = await import('./rigComm.ts');
    const emitted: Array<[string, any]> = [];
    const ctx = createInitialContext({ emit: (ev: string, p: unknown) => { emitted.push([ev, p]); } } as any, '/base', '/data');
    ctx.isConnected = true;
    ctx.rigConfig = { host: '127.0.0.1', port: 4532 };
    ctx.vfoSupported = true;
    ctx.vfoReadable = false; // IC-7300-like: can select a VFO, can't read it back
    ctx.powerSupported = true;

    expect(isAlreadyConnectedTo(ctx, '127.0.0.1', 4532)).toBe(true);
    expect(isAlreadyConnectedTo(ctx, '127.0.0.1', 4533)).toBe(false);

    connectToRig(ctx, '127.0.0.1', 4532);
    expect(emitted).toEqual([['rig-connected', { host: '127.0.0.1', port: 4532, vfoSupported: true, vfoReadable: false, splitSupported: true, powerSupported: true }]]);
  });
});

describe('socket handlers for #140', () => {
  async function setup() {
    const { registerRigCommHandlers } = await import('./rigComm.ts');
    const ctx = createInitialContext({ emit: () => {} } as any, '/base', '/nonexistent-agc-dir');
    const handlers = new Map<string, (...a: any[]) => any>();
    const emitted: Array<[string, unknown]> = [];
    const socket = {
      data: {},
      on: (ev: string, fn: (...a: any[]) => any) => { handlers.set(ev, fn); },
      emit: (ev: string, p: unknown) => { emitted.push([ev, p]); },
    } as any;
    registerRigCommHandlers(socket, ctx);
    return { ctx, handlers, emitted };
  }

  it('sends the Icom NB slider value divided by 10 and keeps the UI value in status', async () => {
    const { ctx, handlers } = await setup();
    ctx.rigctldSettings.nbLevelScale = 0.1;
    const rig = attachFakeRig(ctx, () => ok());
    await handlers.get('set-level')!({ level: 'NB', val: 7 });
    expect(rig.sent[0]).toBe('L NB 0.7');
    expect(ctx.lastStatus.nbLevel).toBe(7);
  });

  it('sends NB unscaled on Yaesu and Kenwood', async () => {
    const { ctx, handlers } = await setup();
    ctx.rigctldSettings.nbLevelScale = 1;
    const rig = attachFakeRig(ctx, () => ok());
    await handlers.get('set-level')!({ level: 'NB', val: 7 });
    expect(rig.sent[0]).toBe('L NB 7');
  });

  it('reports a refused TUNE as an operation error, not as a lost connection', async () => {
    const { ctx, handlers, emitted } = await setup();
    attachFakeRig(ctx, (cmd) => (cmd === 'G TUNE' ? null : ok()));
    await handlers.get('vfo-op')!('TUNE');
    expect(emitted).toContainEqual(['rig-op-error', 'Failed to execute VFO operation: TUNE']);
    expect(emitted.some(([ev]) => ev === 'rig-error')).toBe(false);
    expect(ctx.tuneWindow).toBeNull();
  });

  it('reports refused VFO and split changes as operation errors', async () => {
    const { ctx, handlers, emitted } = await setup();
    ctx.vfoSupported = true;
    attachFakeRig(ctx, () => null);
    await handlers.get('set-vfo')!('VFOB');
    await handlers.get('set-split-vfo')!({ split: 1, txVFO: 'VFOB' });
    expect(emitted.map(([ev]) => ev)).toEqual(['rig-op-error', 'rig-op-error']);
  });

  it('keeps PTT failures on rig-error, which the WSJTX bridge listens for', async () => {
    const { ctx, handlers, emitted } = await setup();
    attachFakeRig(ctx, () => null);
    await handlers.get('set-ptt')!(true);
    expect(emitted.some(([ev]) => ev === 'rig-error')).toBe(true);
  });

  it('keeps the probed VFO state when a client reconnects an already-connected rig', async () => {
    const { ctx, handlers, emitted } = await setup();
    ctx.isConnected = true;
    ctx.rigConfig = { host: '127.0.0.1', port: 4532 };
    ctx.vfoSupported = true;
    ctx.vfoReadable = false;
    ctx.powerSupported = true;
    handlers.get('connect-rig')!({ host: '127.0.0.1', port: 4532 });
    expect(ctx.vfoSupported).toBe(true);
    expect(ctx.vfoReadable).toBe(false);
    expect(ctx.powerSupported).toBe(true);
    expect(emitted).toContainEqual(['rig-connected', { host: '127.0.0.1', port: 4532, vfoSupported: true, vfoReadable: false, splitSupported: true, powerSupported: true }]);
    expect(emitted.some(([ev]) => ev === 'rig-status')).toBe(true);
  });
});

// ---- VFO B / SPLIT on radios that can select a VFO but cannot read it (#140 follow-up) ----------
const VFO_FLAGS_IC7300 = 'Can set VFO:\tY\nCan get VFO:\tN\nCan set Split VFO:\tY\nCan get Split VFO:\tY\n';
const VFO_FLAGS_IC706 = 'Can set VFO:\tY\nCan get VFO:\tN\nCan set Split VFO:\tY\nCan get Split VFO:\tN\n';
const VFO_FLAGS_FT891 = 'Can set VFO:\tN\nCan get VFO:\tN\nCan set Split VFO:\tY\nCan get Split VFO:\tY\n';
const VFO_FLAGS_FT710 = 'Can set VFO:\tY\nCan get VFO:\tY\nCan set Split VFO:\tY\nCan get Split VFO:\tY\n';

describe('VFO capabilities from dump_caps (#140 follow-up)', () => {
  const parse = (flags: string, vfoReadable: boolean) => {
    const ctx = createInitialContext({} as any, '/base', '/nonexistent-agc-dir');
    ctx.vfoReadable = vfoReadable;
    ctx.vfoSupported = vfoReadable; // what the v probe leaves behind
    parseDumpCapsIntoContext(`Model name:\tX\nMfg name:\tY\n${flags}Get functions: NB\n`, ctx);
    return ctx;
  };

  it('offers VFO B and split on an IC-7300 even though v fails', () => {
    const ctx = parse(VFO_FLAGS_IC7300, false);
    expect([ctx.vfoSupported, ctx.vfoReadable, ctx.splitSupported, ctx.splitReadable]).toEqual([true, false, true, true]);
  });

  it('offers split without reading it back when the rig can set but not get split', () => {
    const ctx = parse(VFO_FLAGS_IC706, false);
    expect([ctx.vfoSupported, ctx.splitSupported, ctx.splitReadable]).toEqual([true, true, false]);
  });

  it('keeps VFO B and split off for a rig that cannot select a VFO (FT-891)', () => {
    const ctx = parse(VFO_FLAGS_FT891, false);
    expect([ctx.vfoSupported, ctx.splitSupported, ctx.splitReadable]).toEqual([false, false, false]);
  });

  it('changes nothing for a rig whose VFO can be read (FT-710)', () => {
    const ctx = parse(VFO_FLAGS_FT710, true);
    expect([ctx.vfoSupported, ctx.vfoReadable, ctx.splitSupported, ctx.splitReadable]).toEqual([true, true, true, true]);
  });

  it('falls back to the old rule when dump_caps has no VFO lines', () => {
    expect(parse('', false).vfoSupported).toBe(false);
    expect(parse('', true).vfoSupported).toBe(true);
  });

  it('shows the VFO RigControl last selected, not the reset default, after reconnecting', () => {
    const ctx = createInitialContext({} as any, '/base', '/nonexistent-agc-dir');
    ctx.vfoReadable = false;
    ctx.trackedVfo = 'VFOB';
    parseDumpCapsIntoContext(`Model name:\tIC-7300\nMfg name:\tIcom\n${VFO_FLAGS_IC7300}`, ctx);
    expect(ctx.lastStatus.vfo).toBe('VFOB');
  });
});

describe('VFO and split handlers on a rig that cannot read the VFO (#140 follow-up)', () => {
  async function setup(flags: { vfoReadable: boolean; vfoSupported?: boolean; splitSupported?: boolean; splitReadable?: boolean }) {
    const { registerRigCommHandlers } = await import('./rigComm.ts');
    const emitted: Array<[string, unknown]> = [];
    const ctx = createInitialContext({ emit: (ev: string, p: unknown) => { emitted.push([ev, p]); } } as any, '/base', '/nonexistent-agc-dir');
    Object.assign(ctx, { vfoSupported: true, splitSupported: true, splitReadable: false, ...flags });
    const handlers = new Map<string, (...a: any[]) => any>();
    const socket = {
      data: {},
      on: (ev: string, fn: (...a: any[]) => any) => { handlers.set(ev, fn); },
      emit: (ev: string, p: unknown) => { emitted.push([ev, p]); },
    } as any;
    registerRigCommHandlers(socket, ctx);
    return { ctx, handlers, emitted };
  }
  const answers = (cmd: string) => {
    if (cmd === 'f') return ok('7074000');
    if (cmd === 'm') return ok('USB\n2400');
    if (cmd === 's') return ok('1\nVFOA');
    return ok();
  };

  it('set-vfo sends V and refreshes f/m, never the unsupported v, and remembers the VFO', async () => {
    const { ctx, handlers } = await setup({ vfoReadable: false });
    const rig = attachFakeRig(ctx, answers);
    await handlers.get('set-vfo')!('VFOB');
    expect(rig.sent).toEqual(['V VFOB', 'f', 'm']);
    expect(ctx.trackedVfo).toBe('VFOB');
    expect(ctx.lastStatus.vfo).toBe('VFOB');
    expect(ctx.lastStatus.frequency).toBe('7074000');
  });

  it('set-vfo still reads the VFO back on a rig that can report it', async () => {
    const { ctx, handlers } = await setup({ vfoReadable: true, splitReadable: true });
    const rig = attachFakeRig(ctx, (cmd) => (cmd === 'v' ? ok('VFOB') : ok()));
    await handlers.get('set-vfo')!('VFOB');
    expect(rig.sent).toEqual(['V VFOB', 'v']);
    expect(ctx.trackedVfo).toBe('VFOA'); // only unreadable rigs are tracked
  });

  it('set-vfo does nothing when the rig cannot select a VFO', async () => {
    const { ctx, handlers } = await setup({ vfoReadable: false, vfoSupported: false });
    const rig = attachFakeRig(ctx, answers);
    await handlers.get('set-vfo')!('VFOB');
    expect(rig.sent).toEqual([]);
  });

  it('set-split-vfo records the request when split cannot be read back', async () => {
    const { ctx, handlers } = await setup({ vfoReadable: false, splitReadable: false });
    const rig = attachFakeRig(ctx, answers);
    await handlers.get('set-split-vfo')!({ split: 1, txVFO: 'VFOB' });
    expect(rig.sent).toEqual(['S 1 VFOB']);
    expect(ctx.lastStatus.isSplit).toBe(true);
    expect(ctx.lastStatus.txVFO).toBe('VFOB');
  });

  it('set-split-vfo reads split back when the rig can report it', async () => {
    const { ctx, handlers } = await setup({ vfoReadable: false, splitReadable: true });
    const rig = attachFakeRig(ctx, answers);
    await handlers.get('set-split-vfo')!({ split: 1, txVFO: 'VFOB' });
    expect(rig.sent).toEqual(['S 1 VFOB', 's']);
    expect(ctx.lastStatus.isSplit).toBe(true);
    expect(ctx.lastStatus.txVFO).toBe('VFOA');
  });

  it('set-split-vfo does nothing when split is not offered', async () => {
    const { ctx, handlers } = await setup({ vfoReadable: false, splitSupported: false });
    const rig = attachFakeRig(ctx, answers);
    await handlers.get('set-split-vfo')!({ split: 1, txVFO: 'VFOB' });
    expect(rig.sent).toEqual([]);
  });

  it('a refused V is an operation error and leaves the tracked VFO alone', async () => {
    const { ctx, handlers, emitted } = await setup({ vfoReadable: false });
    attachFakeRig(ctx, () => null);
    await handlers.get('set-vfo')!('VFOB');
    expect(ctx.trackedVfo).toBe('VFOA');
    expect(emitted).toContainEqual(['rig-op-error', 'Failed to set VFO']);
  });
});
